import fs from "node:fs";
import path from "node:path";
import type { ZodError } from "zod";
import type { AIClient } from "../ai/client.js";
import {
  STORY_REVIEW_MAX_ISSUES,
  storyReviewReportSchema,
  storyReviewResultSchema,
  storyReviewSourceIsStale,
  storyReviewSourceStamp,
  storyReviewSystemPrompt,
  storyReviewUserPrompt,
  type StoryReviewIssue,
  type StoryReviewFailureStage,
  type StoryReviewModelIssue,
  type StoryReviewReport
} from "../prompts/storyReview.js";
import { buildWritingContext, type WritingContext } from "../services/writingContext.js";
import { chapterDirById, readJSON, storyDir, withWriteLock, writeJSON } from "../services/storage.js";
import { getChapter } from "../services/outline.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "../services/settings.js";
import { scanStoryReviewConnectors, scoreStoryReview } from "./storyReviewToxins.js";
import { DEFAULT_REVIEW_DETECTION, parseReviewDetection } from "./storyReviewDetection.js";
import { readActivePolishRules } from "./styles.js";
import { splitParagraphs, stripHtml } from "./stats.js";
import { readSkill, readSkillSection } from "../skills/skills.js";

export interface StoryReviewView {
  report: StoryReviewReport | null;
  stale: boolean;
}

type StoryReviewFailureExtra = {
  failure_stage?: StoryReviewFailureStage;
  validation_errors?: string[];
  raw_output?: string;
  raw_output_truncated?: boolean;
};

function reviewFileForChapter(chapterId: string): string | null {
  const chapter = getChapter(chapterId);
  if (!chapter) return null;
  const dir = storyDir(chapter.story_id);
  if (!dir) return null;
  const chapterDir = chapterDirById(dir, chapterId);
  return chapterDir ? path.join(chapterDir, "story-review.json") : null;
}

async function persistReport(chapterId: string, report: StoryReviewReport): Promise<void> {
  const file = reviewFileForChapter(chapterId);
  if (!file) throw new Error("找不到章节目录");
  await withWriteLock(() => writeJSON(file, report));
}

function currentPolishRules(): string {
  try {
    return readActivePolishRules(undefined, 9000);
  } catch {
    return "";
  }
}

function currentReviewSkill(): string {
  try {
    return readSkill("review");
  } catch {
    return "";
  }
}

function currentStamp(ctx: WritingContext): ReturnType<typeof storyReviewSourceStamp> {
  return storyReviewSourceStamp(ctx, currentPolishRules(), currentReviewSkill());
}

function incompleteReport(ctx: WritingContext, reason: string, extra: StoryReviewFailureExtra = {}): StoryReviewReport {
  const validationErrors = extra.validation_errors
    ?.map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((item) => (item.length > 800 ? `${item.slice(0, 800)}…` : item));
  const raw = extra.raw_output ? extra.raw_output.slice(0, 20000) : "";
  const rawTruncated = Boolean(extra.raw_output_truncated) || (extra.raw_output?.length ?? 0) > 20000;
  return {
    schema_version: 1,
    status: "incomplete",
    reviewed_at: Date.now(),
    ...currentStamp(ctx),
    issues: [],
    failure_reason: reason.slice(0, 1200),
    ...(extra.failure_stage ? { failure_stage: extra.failure_stage } : {}),
    ...(validationErrors?.length ? { validation_errors: validationErrors } : {}),
    ...(raw ? { raw_output: raw, raw_output_truncated: rawTruncated } : {})
  };
}

function reportView(report: StoryReviewReport, chapterId: string): StoryReviewView {
  try {
    return {
      report,
      stale: storyReviewSourceIsStale(report, currentStamp(buildWritingContext(chapterId)))
    };
  } catch {
    return { report, stale: true };
  }
}

/** Persist a failure as an explicit incomplete result; never convert it into an empty “pass”. */
export async function markStoryReviewIncomplete(
  chapterId: string,
  reason: string,
  extra: StoryReviewFailureExtra = {}
): Promise<StoryReviewView> {
  const ctx = buildWritingContext(chapterId);
  const report = incompleteReport(ctx, reason, extra);
  await persistReport(chapterId, report);
  return { report, stale: false };
}

/** 自动修订回退最高分版本时，把那一版对应的复核报告一并恢复。 */
export async function saveStoryReviewReport(chapterId: string, report: StoryReviewReport): Promise<void> {
  await persistReport(chapterId, report);
}

/** GET path: read-only report lookup with freshness computed from the current writing context. */
export function getStoryReview(chapterId: string): StoryReviewView {
  const ctx = buildWritingContext(chapterId);
  const file = reviewFileForChapter(chapterId);
  if (!file) throw new Error("找不到章节目录");
  if (!fs.existsSync(file)) return { report: null, stale: false };
  const parsed = storyReviewReportSchema.safeParse(readJSON<unknown>(file, null));
  if (!parsed.success) {
    return { report: incompleteReport(ctx, "保存的复核报告格式无效，请重新复核。", { failure_stage: "other" }), stale: false };
  }
  return {
    report: parsed.data,
    stale: storyReviewSourceIsStale(parsed.data, currentStamp(ctx))
  };
}

function locationErrors(
  issues: StoryReviewModelIssue[],
  ctx: WritingContext,
  paragraphs: string[]
): string[] {
  const errors: string[] = [];
  const shotIds = new Set((ctx.storyboard?.shots ?? []).map((shot) => shot.id));
  const shotIdList = [...shotIds];
  const sceneCount = ctx.storyboard?.shots.length ?? ctx.brief?.scenes?.length ?? ctx.brief?.acts?.length ?? 0;
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  // 容错匹配：忽略空白与标点/符号，避免引文因全半角标点或引号差异被整份判无效。
  const loose = (text: string) => normalize(text).replace(/[\s\p{P}\p{S}]/gu, "");
  const normalizedParagraphs = paragraphs.map(normalize);
  const looseParagraphs = paragraphs.map(loose);

  issues.forEach((issue, index) => {
    const label = `issues[${index}]（第 ${index + 1} 条）`;
    if (issue.paragraph_index && issue.paragraph_index > paragraphs.length) {
      errors.push(`${label}：paragraph_index=${issue.paragraph_index} 超过正文段落数 ${paragraphs.length}`);
    }
    if (issue.shot_id && !shotIds.has(issue.shot_id)) {
      const valid = shotIdList.length
        ? `（有效 id：${shotIdList.slice(0, 6).join("、")}${shotIdList.length > 6 ? "…" : ""}）`
        : "（本章没有分镜）";
      errors.push(`${label}：shot_id=${JSON.stringify(issue.shot_id)} 不在本章分镜 id 中${valid}`);
    }
    if (issue.scene_index && issue.scene_index > sceneCount) {
      errors.push(`${label}：scene_index=${issue.scene_index} 超过本章场景/分镜数 ${sceneCount}`);
    }
    if (!issue.paragraph_index && issue.quote) {
      const quote = normalize(issue.quote);
      if (!normalizedParagraphs.some((paragraph) => paragraph.includes(quote))) {
        const looseQuote = loose(issue.quote);
        if (!looseQuote || !looseParagraphs.some((paragraph) => paragraph.includes(looseQuote))) {
          const shown = issue.quote.length > 40 ? `${issue.quote.slice(0, 40)}…` : issue.quote;
          errors.push(`${label}：quote=${JSON.stringify(shown)} 未在任何正文段落中找到（忽略空白/标点后仍未找到）；需逐字引用或改用 paragraph_index`);
        }
      }
    }
  });
  return errors;
}

function pathText(pathParts: (string | number)[]): string {
  let out = "";
  for (const part of pathParts) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out ? `.${part}` : part;
  }
  return out || "根对象";
}

function humanizeZodMessage(message: string): string {
  let m = message.match(/^Invalid enum value\. Expected (.+), received (.+)$/);
  if (m) return `值 ${m[2]} 不在允许范围（允许：${m[1]}）`;
  m = message.match(/^Unrecognized key\(s\) in object: (.+)$/);
  if (m) return `包含未允许字段：${m[1]}`;
  if (message === "Required") return "缺少必填字段";
  m = message.match(/^Too big: expected string to have <=(\d+) characters$/);
  if (m) return `超过最大长度 ${m[1]} 字符`;
  m = message.match(/^Too small: expected string to have >=(\d+) characters$/);
  if (m) return `少于最小长度 ${m[1]} 字符`;
  m = message.match(/^Too big: expected number to be <=(\d+)$/);
  if (m) return `数值超过上限 ${m[1]}`;
  m = message.match(/^Too small: expected number to be >=(\d+)$/);
  if (m) return `数值低于下限 ${m[1]}`;
  m = message.match(/^Expected (.+), received (.+)$/);
  if (m) return `期望 ${m[1]}，实际 ${m[2]}`;
  return message;
}

function formatZodErrors(error: ZodError): string[] {
  const errors = error.issues.slice(0, 19).map((issue) => {
    const humanized = humanizeZodMessage(issue.message);
    const message = humanized.length > 300 ? `${humanized.slice(0, 300)}…` : humanized;
    return `${pathText(issue.path)}：${message}`;
  });
  const rest = error.issues.length - 19;
  if (rest > 0) errors.push(`另有 ${rest} 项格式校验错误`);
  return errors;
}

function validationFailureReason(kind: "格式" | "定位", errors: string[]): string {
  const first = errors[0] || "未知校验错误";
  const more = errors.length > 1 ? `（共 ${errors.length} 项，详见校验明细）` : "";
  return `复核结果${kind}校验未通过：${first}${more}`.slice(0, 1200);
}

const REVIEW_SEVERITY_PRIORITY: Record<StoryReviewModelIssue["severity"], number> = {
  critical: 0,
  major: 1,
  minor: 2,
  suggestion: 3
};

/** 模型多报几条不应让整轮复核作废：超出上限时按严重度、置信度截取。 */
function selectReviewIssues(issues: StoryReviewModelIssue[]): StoryReviewModelIssue[] {
  if (issues.length <= STORY_REVIEW_MAX_ISSUES) return issues;
  const selected = [...issues]
    .sort((a, b) =>
      REVIEW_SEVERITY_PRIORITY[a.severity] - REVIEW_SEVERITY_PRIORITY[b.severity] ||
      b.confidence - a.confidence ||
      (a.paragraph_index ?? 0) - (b.paragraph_index ?? 0)
    )
    .slice(0, STORY_REVIEW_MAX_ISSUES);
  console.warn(`[storyReview] 模型返回 ${issues.length} 条问题，已按严重度截取前 ${STORY_REVIEW_MAX_ISSUES} 条。`);
  return selected;
}

function rawOutputMeta(raw: string): Pick<StoryReviewFailureExtra, "raw_output" | "raw_output_truncated"> {
  if (!raw) return {};
  const limit = 20000;
  if (raw.length <= limit) return { raw_output: raw, raw_output_truncated: false };
  return { raw_output: raw.slice(0, limit), raw_output_truncated: true };
}

/** Runs a read-only review using the same normalized chapter context as writing and preflight. */
export async function runStoryReview(
  client: AIClient,
  chapterId: string,
  signal?: AbortSignal
): Promise<StoryReviewView> {
  const ctx = buildWritingContext(chapterId);
  const paragraphs = splitParagraphs(ctx.existing);
  if (!stripHtml(ctx.existing).trim() || paragraphs.length === 0) {
    const report = incompleteReport(ctx, "本章还没有正文，复核未完成。", { failure_stage: "no_content" });
    await persistReport(chapterId, report);
    return { report, stale: false };
  }

  let rawOutput = "";
  const polishRules = currentPolishRules();
  const reviewSkill = currentReviewSkill();
  const detectionParsed = parseReviewDetection(reviewSkill);
  if (detectionParsed.errors.length) {
    console.warn("[storyReview] 检测标准格式有误，回落默认检测标准：", detectionParsed.errors.slice(0, 2).join("；"));
  }
  const detection = detectionParsed.errors.length ? DEFAULT_REVIEW_DETECTION : detectionParsed.config;
  const reviewRequirements = readSkillSection("review", "复核");
  try {
    const raw = await client.chatJSON<unknown>([
      { role: "system", content: storyReviewSystemPrompt(reviewRequirements, polishRules) },
      { role: "user", content: storyReviewUserPrompt(ctx, paragraphs) }
    ], {
      // 复核与润色共用「润色 / 文字与剧情复核」工作流的模型与参数
      temperature: getFeatureTemperature("polisher"),
      maxTokens: getFeatureMaxTokens("polisher"),
      signal
    }, (text) => { rawOutput = text; });

    const parsed = storyReviewResultSchema.safeParse(raw);
    if (!parsed.success) {
      const errors = formatZodErrors(parsed.error);
      const report = incompleteReport(ctx, validationFailureReason("格式", errors), {
        failure_stage: "schema",
        validation_errors: errors,
        ...rawOutputMeta(rawOutput)
      });
      await persistReport(chapterId, report);
      return { report, stale: false };
    }

    const selectedIssues = selectReviewIssues(parsed.data.issues);
    const locErrors = locationErrors(selectedIssues, ctx, paragraphs);
    if (locErrors.length) {
      const report = incompleteReport(ctx, validationFailureReason("定位", locErrors), {
        failure_stage: "location",
        validation_errors: locErrors,
        ...rawOutputMeta(rawOutput)
      });
      await persistReport(chapterId, report);
      return { report, stale: false };
    }

    const issues: StoryReviewIssue[] = selectedIssues.map((issue, index) => ({
      ...issue,
      source_field: issue.source_field?.trim() || "未注明",
      id: `issue-${index + 1}`
    }));
    const toxicScan = scanStoryReviewConnectors(paragraphs, detection);
    const score = scoreStoryReview(issues, toxicScan, detection);
    const report = storyReviewReportSchema.parse({
      schema_version: 1,
      status: "completed",
      reviewed_at: Date.now(),
      ...storyReviewSourceStamp(ctx, polishRules, reviewSkill),
      issues,
      score,
      scoring: detection.scoring,
      toxic_scan: toxicScan
    });
    await persistReport(chapterId, report);
    return reportView(report, chapterId);
  } catch (e) {
    const message = (e as Error)?.message || "复核请求失败";
    const aborted = Boolean(signal?.aborted) || /已中断|Abort/.test(message);
    const parseFailure = !aborted && /JSON|解析|未返回任何内容/.test(message);
    const stage: StoryReviewFailureStage = aborted ? "request" : parseFailure ? "parse" : "request";
    const reason = aborted
      ? "复核已中断，未完成。"
      : parseFailure
        ? "模型输出为空或不是合法 JSON，复核未完成。"
        : `复核请求失败，未完成。${message ? `原因：${message.slice(0, 300)}` : ""}`;
    const errors = message ? [message.slice(0, 800)] : [];
    const report = incompleteReport(
      ctx,
      reason,
      {
        failure_stage: stage,
        ...(errors.length ? { validation_errors: errors } : {}),
        ...rawOutputMeta(rawOutput)
      }
    );
    await persistReport(chapterId, report);
    return { report, stale: false };
  }
}
