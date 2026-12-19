import path from "node:path";
import type { AIClient } from "../ai/client.js";
import { backupContentFile, getChapterContent, saveChapterContent } from "../services/content.js";
import { clearAllPendingAI } from "../services/pendingAI.js";
import { getChapter } from "../services/outline.js";
import { chapterDirById, readJSON, storyDir, writeJSON } from "../services/storage.js";
import { getStoryReview, runStoryReview, saveStoryReviewReport, type StoryReviewView } from "./storyReview.js";
import { reviseChapterFromReview } from "./reviewRevision.js";
import type { StoryReviewIssue, StoryReviewReport } from "../prompts/storyReview.js";
import { splitParagraphs } from "./stats.js";

/** 自动复核修订的目标分（综合评分满分 100）。 */
export const STORY_REVIEW_AUTO_TARGET = 85;
/** 轮数上限：防止评分卡住时无限调用模型（每轮 = 1 次复核 + 1 次修订）。 */
export const STORY_REVIEW_AUTO_MAX_ROUNDS = 6;

export type StoryReviewAutoPhase = "review" | "revise" | "final_revise" | "final_review";

export interface StoryReviewAutoProgress {
  phase: StoryReviewAutoPhase;
  /** 当前正在进行的轮次（从 1 开始） */
  round: number;
  /** 该轮复核后的综合评分（修订阶段为修订前的评分） */
  score?: number;
  label: string;
}

/** 一版正文的复核结果；round=0 为原稿，round=N 为第 N 轮修订后的版本。 */
export interface StoryReviewAutoVersion {
  round: number;
  score: number;
  max_score: number;
  word_count: number;
  /** 产生这一版的修订说明（仅 round>0；模型未给说明时省略） */
  note?: string;
  reviewed_at: number;
  content_hash: string;
  /** 这一版复核实际发现的问题（记录用；最终统一总修订只取 round=0 的问题） */
  issues: StoryReviewIssue[];
}

/** 6 轮仍未达标时追加的一次“统一总修订”。 */
export interface StoryReviewAutoFinalRevision {
  attempted: boolean;
  /** 最终是否保留这次统一总修订后的正文 */
  applied: boolean;
  base_round: number | null;
  issue_source_round: number | null;
  issue_count: number;
  score?: number;
  max_score?: number;
  word_count?: number;
  issues?: StoryReviewIssue[];
  message: string;
}

export interface StoryReviewAutoHistory {
  schema_version: 1;
  started_at: number;
  finished_at?: number;
  target: number;
  max_rounds: number;
  reached: boolean;
  restored_best: boolean;
  /** 所有已评分版本中分数最高的版本 */
  best_round: number | null;
  /** 最终保留在正文里的版本（统一总修订被采用时为 null） */
  chosen_round: number | null;
  message: string;
  versions: StoryReviewAutoVersion[];
  final_unified?: StoryReviewAutoFinalRevision;
}

export interface StoryReviewAutoResult {
  report: StoryReviewReport | null;
  stale: boolean;
  rounds: number;
  target: number;
  reached: boolean;
  applied: boolean;
  message: string;
  history: StoryReviewAutoHistory;
  best_round: number | null;
  chosen_round: number | null;
  restored_best: boolean;
  content: string;
  updated_at: number;
  word_count: number;
}

function currentContent(chapterId: string): { content: string; updated_at: number; word_count: number } {
  const view = getChapterContent(chapterId);
  return {
    content: view?.user_version || view?.ai_draft || "",
    updated_at: view?.updated_at ?? 0,
    word_count: view?.word_count ?? 0
  };
}

function historyFileForChapter(chapterId: string): string | null {
  const chapter = getChapter(chapterId);
  if (!chapter) return null;
  const dir = storyDir(chapter.story_id);
  if (!dir) return null;
  const chapterDir = chapterDirById(dir, chapterId);
  return chapterDir ? path.join(chapterDir, "story-review-auto.json") : null;
}

/** 读取最近一次自动修订的逐版评分记录（没有记录时返回 null）。 */
export function readStoryReviewAutoHistory(chapterId: string): StoryReviewAutoHistory | null {
  const file = historyFileForChapter(chapterId);
  if (!file) return null;
  const raw = readJSON<StoryReviewAutoHistory | null>(file, null);
  if (!raw || raw.schema_version !== 1 || !Array.isArray(raw.versions)) return null;
  return raw;
}

function persistHistory(chapterId: string, history: StoryReviewAutoHistory): void {
  const file = historyFileForChapter(chapterId);
  if (file) writeJSON(file, history);
}

function versionLabel(round: number): string {
  return round === 0 ? "原稿" : `第 ${round} 轮修订后`;
}

function pickBest(versions: StoryReviewAutoVersion[]): StoryReviewAutoVersion | null {
  if (!versions.length) return null;
  let best = versions[0];
  for (const version of versions.slice(1)) {
    // 同分优先保留更早的版本，避免无谓的多次改写
    if (version.score > best.score) best = version;
  }
  return best;
}

function totalMax(report: StoryReviewReport | null | undefined): number {
  return report?.score ? report.score.existing.max + report.score.toxic.max : 100;
}

function finish(
  chapterId: string,
  view: StoryReviewView,
  history: StoryReviewAutoHistory,
  state: {
    rounds: number;
    reached: boolean;
    applied: boolean;
    message: string;
    bestRound: number | null;
    chosenRound: number | null;
    restoredBest: boolean;
  }
): StoryReviewAutoResult {
  history.finished_at = Date.now();
  history.reached = state.reached;
  history.restored_best = state.restoredBest;
  history.best_round = state.bestRound;
  history.chosen_round = state.chosenRound;
  history.message = state.message;
  persistHistory(chapterId, history);
  return {
    report: view.report,
    stale: view.stale,
    rounds: state.rounds,
    target: history.target,
    reached: state.reached,
    applied: state.applied,
    message: state.message,
    history,
    best_round: state.bestRound,
    chosen_round: state.chosenRound,
    restored_best: state.restoredBest,
    ...currentContent(chapterId)
  };
}

function normalizeLoose(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, "").toLocaleLowerCase();
}

/** 原稿问题在“最高分底稿”上重新定位段落号（能按引文找到时覆盖原段落号）。 */
function remapIssuesForContent(issues: StoryReviewIssue[], content: string): StoryReviewIssue[] {
  const paragraphs = splitParagraphs(content);
  if (!paragraphs.length) return issues;
  return issues.map((issue) => {
    if (!issue.quote) return issue;
    const quote = issue.quote.trim();
    const looseQuote = normalizeLoose(quote);
    const index = paragraphs.findIndex((paragraph) =>
      paragraph.includes(quote) || (looseQuote !== "" && normalizeLoose(paragraph).includes(looseQuote))
    );
    return index >= 0 ? { ...issue, paragraph_index: index + 1 } : issue;
  });
}

async function restoreVersionContent(chapterId: string, content: string, report: StoryReviewReport): Promise<void> {
  if (currentContent(chapterId).content !== content) {
    if (!backupContentFile(chapterId)) throw new Error("旧稿留档失败，无法恢复指定版本");
    if (!saveChapterContent(chapterId, content)) throw new Error("保存正文失败，无法恢复指定版本");
    clearAllPendingAI(chapterId);
  }
  await saveStoryReviewReport(chapterId, report);
}

/** 把正文与对应复核报告恢复为指定的最高分版本；当前（较低分）正文先留档。 */
async function restoreBestVersion(
  chapterId: string,
  bestRound: number,
  currentRound: number,
  contents: Map<number, string>,
  reports: Map<number, StoryReviewReport>
): Promise<boolean> {
  if (bestRound === currentRound) return false;
  const content = contents.get(bestRound);
  const report = reports.get(bestRound);
  if (content === undefined || !report) return false;
  await restoreVersionContent(chapterId, content, report);
  return true;
}

async function stopBelowTarget(args: {
  client: AIClient;
  signal?: AbortSignal;
  style?: string;
  chapterId: string;
  view: StoryReviewView;
  history: StoryReviewAutoHistory;
  contents: Map<number, string>;
  reports: Map<number, StoryReviewReport>;
  rounds: number;
  applied: boolean;
  message: string;
  allowRestore: boolean;
  onProgress?: (progress: StoryReviewAutoProgress) => void;
}): Promise<StoryReviewAutoResult> {
  const {
    client, signal, style, chapterId, view, history, contents, reports, rounds, message, allowRestore, onProgress
  } = args;
  let applied = args.applied;
  const best = pickBest(history.versions);
  let finalView = view;
  let restoredInitial = false;
  if (allowRestore && best && best.round !== rounds) {
    restoredInitial = await restoreBestVersion(chapterId, best.round, rounds, contents, reports);
    if (restoredInitial) finalView = getStoryReview(chapterId);
  }

  const originalReport = reports.get(0) ?? null;
  const baseRound = best?.round ?? null;
  const baseContent = baseRound !== null ? contents.get(baseRound) : undefined;
  const baseReport = baseRound !== null ? reports.get(baseRound) : undefined;
  let finalAttempted = false;
  let finalApplied = false;
  let finalScore: number | undefined;
  let finalMaxScore: number | undefined;
  let finalWordCount: number | undefined;
  let finalIssues: StoryReviewIssue[] | undefined;
  let finalMessage = "";
  let rolledBackUnified = false;

  if (
    allowRestore && best && baseRound !== null && baseContent !== undefined && baseReport &&
    originalReport && originalReport.issues.length > 0 && !signal?.aborted
  ) {
    finalAttempted = true;
    try {
      onProgress?.({ phase: "final_revise", round: rounds, label: "自动复核修订 · 统一总修订（应用原稿问题）" });
      const revision = await reviseChapterFromReview(client, chapterId, {
        signal,
        style,
        source: {
          content: baseContent,
          report: { ...originalReport, issues: remapIssuesForContent(originalReport.issues, baseContent) }
        }
      });
      if (!revision.revised.trim() || revision.revised === revision.original) {
        finalMessage = "统一总修订未改动正文，保持最高分版本。";
      } else if (!backupContentFile(chapterId)) {
        finalMessage = "统一总修订旧稿留档失败，保持最高分版本。";
      } else if (!saveChapterContent(chapterId, revision.revised)) {
        finalMessage = "统一总修订保存失败，保持最高分版本。";
      } else {
        clearAllPendingAI(chapterId);
        applied = true;
        onProgress?.({ phase: "final_review", round: rounds, label: "自动复核修订 · 统一总修订后复核" });
        const unifiedView = await runStoryReview(client, chapterId, signal);
        const unifiedReport = unifiedView.report;
        const unifiedScore = unifiedReport?.status === "completed" ? unifiedReport.score?.total : undefined;
        finalScore = unifiedScore;
        finalMaxScore = unifiedReport ? totalMax(unifiedReport) : undefined;
        finalWordCount = currentContent(chapterId).word_count;
        finalIssues = unifiedReport?.issues;
        if (unifiedReport && unifiedReport.status === "completed" && typeof unifiedScore === "number" && unifiedScore >= best.score) {
          finalApplied = true;
          finalView = unifiedView;
          finalMessage = `统一总修订已应用（原稿 ${originalReport.issues.length} 条问题），评分 ${unifiedScore}/${totalMax(unifiedReport)}（此前最高 ${best.score} 分）。`;
        } else {
          const reason = unifiedReport?.status === "completed" && typeof unifiedScore === "number"
            ? `统一总修订后评分 ${unifiedScore}/${totalMax(unifiedReport)}，低于此前最高 ${best.score} 分`
            : `统一总修订后的复核未完成（${unifiedReport?.failure_reason || "无有效报告"}）`;
          await restoreVersionContent(chapterId, baseContent, baseReport);
          rolledBackUnified = true;
          finalView = getStoryReview(chapterId);
          finalMessage = `${reason}，已回退最高分版本。`;
        }
      }
    } catch (e) {
      const errMessage = (e as Error)?.message || "统一总修订失败";
      try {
        await restoreVersionContent(chapterId, baseContent, baseReport);
        rolledBackUnified = true;
        finalView = getStoryReview(chapterId);
      } catch {
        /* 保留当前状态；失败信息写入记录 */
      }
      finalMessage = `统一总修订失败：${errMessage}；保持最高分版本。`;
    }
    history.final_unified = {
      attempted: true,
      applied: finalApplied,
      base_round: baseRound,
      issue_source_round: 0,
      issue_count: originalReport ? originalReport.issues.length : 0,
      ...(finalScore !== undefined ? { score: finalScore } : {}),
      ...(finalMaxScore !== undefined ? { max_score: finalMaxScore } : {}),
      ...(finalWordCount !== undefined ? { word_count: finalWordCount } : {}),
      ...(finalIssues ? { issues: finalIssues } : {}),
      message: finalMessage
    };
  }

  const finalReached = finalApplied && finalScore !== undefined && finalScore >= history.target;
  const finalRestored = finalApplied ? false : (rolledBackUnified || restoredInitial);
  const chosenRound = finalApplied
    ? null
    : best && (rolledBackUnified || restoredInitial || finalAttempted || best.round === rounds)
      ? best.round
      : null;

  let suffix = "";
  if (allowRestore && best) {
    if (finalAttempted) {
      suffix = ` 以${versionLabel(best.round)}（${best.score}/${best.max_score} 分）为底稿；${finalMessage}`;
    } else if (restoredInitial) {
      suffix = ` 已恢复最高分版本：${versionLabel(best.round)}（${best.score}/${best.max_score} 分）作为最终正文。`;
    } else if (best.round === rounds) {
      suffix = ` 最终采用最高分版本：当前${versionLabel(best.round)}（${best.score}/${best.max_score} 分）。`;
    }
  }
  return finish(chapterId, finalView, history, {
    rounds,
    reached: finalReached,
    applied,
    message: suffix ? `${message}${suffix}` : message,
    bestRound: best?.round ?? null,
    chosenRound,
    restoredBest: finalRestored
  });
}

/**
 * 自动复核修订：复核评分 → 未达目标分则按报告修订并写回正文 → 再复核，直至达到目标分。
 * 每轮修订都会调用 backupContentFile 留下旧稿（content.json.legacy-<时间>）；
 * 达到轮数上限、复核未完成或模型未改动正文时停止，不会无限循环。
 * 每版评分与发现的问题写入 story-review-auto.json；未达目标停止时：
 * - 先回到历史最高分版本；
 * - 再只取“原稿（round=0）发现的问题”做一次统一总修订，复核后分数不低于最高分则采用。
 */
export async function runStoryReviewAuto(
  client: AIClient,
  chapterId: string,
  opts?: {
    signal?: AbortSignal;
    style?: string;
    target?: number;
    maxRounds?: number;
    onProgress?: (progress: StoryReviewAutoProgress) => void;
  }
): Promise<StoryReviewAutoResult> {
  const target = opts?.target ?? STORY_REVIEW_AUTO_TARGET;
  const maxRounds = opts?.maxRounds ?? STORY_REVIEW_AUTO_MAX_ROUNDS;
  const history: StoryReviewAutoHistory = {
    schema_version: 1,
    started_at: Date.now(),
    target,
    max_rounds: maxRounds,
    reached: false,
    restored_best: false,
    best_round: null,
    chosen_round: null,
    message: "",
    versions: []
  };
  persistHistory(chapterId, history);
  /** 每个已评分版本的正文快照与对应报告，供回退最高分版本使用 */
  const contents = new Map<number, string>();
  const reports = new Map<number, StoryReviewReport>();
  let rounds = 0;
  let applied = false;
  let lastRevisionNote: string | undefined;

  const stop = (view: StoryReviewView, message: string, allowRestore: boolean) =>
    stopBelowTarget({
      client,
      signal: opts?.signal,
      style: opts?.style,
      chapterId,
      view,
      history,
      contents,
      reports,
      rounds,
      applied,
      message,
      allowRestore,
      onProgress: opts?.onProgress
    });

  for (;;) {
    const view = await runStoryReview(client, chapterId, opts?.signal);
    const report = view.report;
    const score = report?.status === "completed" ? report.score?.total : undefined;
    opts?.onProgress?.({
      phase: "review",
      round: rounds + 1,
      score,
      label: `自动复核修订 · 第 ${rounds + 1} 轮复核${typeof score === "number" ? ` · 当前 ${score} 分` : ""}`
    });

    if (!report || report.status !== "completed" || typeof score !== "number") {
      return stop(view, report?.failure_reason || "复核未完成，自动修订已停止。", !opts?.signal?.aborted);
    }

    const snapshot = currentContent(chapterId);
    contents.set(rounds, snapshot.content);
    reports.set(rounds, report);
    history.versions.push({
      round: rounds,
      score,
      max_score: totalMax(report),
      word_count: snapshot.word_count,
      ...(lastRevisionNote ? { note: lastRevisionNote } : {}),
      reviewed_at: report.reviewed_at,
      content_hash: report.content_hash,
      issues: report.issues
    });
    persistHistory(chapterId, history);
    const best = pickBest(history.versions);

    if (score >= target) {
      const message = `自动复核修订完成：经过 ${rounds} 轮修订，当前评分 ${score}/${totalMax(report)}，已达 ${target} 分目标。`;
      return finish(chapterId, view, history, {
        rounds,
        reached: true,
        applied,
        message,
        bestRound: best?.round ?? null,
        chosenRound: rounds,
        restoredBest: false
      });
    }

    if (rounds >= maxRounds) {
      return stop(
        view,
        `自动复核修订已停止：完成 ${rounds} 轮修订后评分 ${score}/${totalMax(report)}，仍未达到 ${target} 分（轮数上限 ${maxRounds}）。`,
        true
      );
    }

    opts?.onProgress?.({
      phase: "revise",
      round: rounds + 1,
      score,
      label: `自动复核修订 · 第 ${rounds + 1} 轮修订 · 当前 ${score} 分`
    });

    const revision = await reviseChapterFromReview(client, chapterId, {
      signal: opts?.signal,
      style: opts?.style
    });
    if (!revision.revised.trim() || revision.revised === revision.original) {
      return stop(
        view,
        !revision.revised.trim()
          ? "自动复核修订已停止：模型未返回修订后的正文。"
          : `自动复核修订已停止：模型在第 ${rounds + 1} 轮没有改动正文，当前评分 ${score}。`,
        true
      );
    }

    if (!backupContentFile(chapterId)) {
      throw new Error("旧稿留档失败，自动复核修订已停止，正文未被修改");
    }
    if (!saveChapterContent(chapterId, revision.revised)) {
      throw new Error("保存修订稿失败，自动复核修订已停止");
    }
    clearAllPendingAI(chapterId);
    lastRevisionNote = revision.note.trim() || undefined;
    applied = true;
    rounds += 1;
  }
}
