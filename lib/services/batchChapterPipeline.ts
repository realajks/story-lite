import type { AIClient } from "../ai/client.js";
import { getChapter, getVolume, updateChapter, type ChapterRow, type VolumeRow } from "./outline.js";
import { isWorkflowEnabled, resolveClientFor } from "./settings.js";
import { findConflict, launchJob } from "./jobs.js";
import {
  appendWorkLog, createWorkRun, finishWorkRun, finishWorkStep, startWorkStep, updateWorkStep,
  type NewWorkStep
} from "./workRuns.js";
import { generateBatchChapterSettings } from "./batchChapterSettings.js";
import { analyzeChapterSettings, type ChapterAnalyzeSuggestion } from "./chapterAnalyze.js";
import { clearChapterForRewrite } from "./chapterRewrite.js";
import { generateStoryboard } from "./storyboard.js";
import { generateChapterDraftFromPlanStreamed, type WriterPlanResult } from "../review/writerPlan.js";
import { runStoryReviewAuto } from "../review/storyReviewAuto.js";
import { runChapterDigest } from "./proseDigest.js";
import { listStorylines } from "./storylines.js";

/** 批量成章执行到哪个阶段：章纲 → 分镜 → 正文 → 审计 */
export type BatchPipelineStopStage = "outline" | "storyboard" | "prose" | "audit";

export const BATCH_STOP_STAGE_LABEL: Record<BatchPipelineStopStage, string> = {
  outline: "章纲",
  storyboard: "分镜",
  prose: "正文",
  audit: "审计"
};

export function batchStopStageRank(stage: BatchPipelineStopStage): number {
  return stage === "outline" ? 0 : stage === "storyboard" ? 1 : stage === "prose" ? 2 : 3;
}

export interface BatchPipelineInput {
  storyId: string;
  volumeId: string;
  startChapterId: string;
  count: number;
  /** 本批要写到哪个剧情（收束目标） */
  targetPlot?: string;
  /** 用户指定的具体剧情内容，由 AI 拆分进本批各章 */
  specifiedPlot?: string;
  /** 执行到哪个阶段（章纲/分镜/正文/审计）；缺省按 audit 兼容旧调用 */
  stopStage?: BatchPipelineStopStage;
  /** 兼容旧调用：true = 等价于执行到 audit，缺省 false = 执行到 prose */
  audit?: boolean;
  /** 写作要求/风格模板（成章与评分修订使用） */
  style?: string;
  /** 成章附加要求 */
  instruction?: string;
  /** 其它用户意图（可选） */
  userIntent?: string;
}

export interface BatchPipelineSelection {
  volume: VolumeRow;
  selected: ChapterRow[];
  skippedLocked: ChapterRow[];
  /** 从起始章到本批最后一章之间，因已锁定而跳过的章节 */
  scannedLocked: ChapterRow[];
}

function isAbort(e: unknown, signal: AbortSignal): boolean {
  const err = e as Error | undefined;
  return Boolean(signal.aborted) || err?.name === "AbortError" || /已中断|Abort/.test(err?.message || "");
}

function stepLabel(c: { chapter_no: number; title?: string }): string {
  return `第 ${c.chapter_no} 章《${c.title || "未命名"}》`;
}

/** 从起始章向后数 N 个未锁定章；锁定章不计数、不改写，只作为参考事实。 */
export function selectBatchPipelineChapters(
  volumeId: string,
  startChapterId: string,
  count: number
): BatchPipelineSelection {
  const vol = getVolume(volumeId);
  if (!vol) throw new Error("卷不存在");
  if (!Number.isInteger(count) || count < 1) throw new Error("生成章数必须为正整数");
  if (count > 50) throw new Error("单次最多生成 50 章");
  const ordered = [...vol.chapters].sort((a, b) => a.chapter_no - b.chapter_no);
  const startIdx = ordered.findIndex((c) => c.id === startChapterId);
  if (startIdx < 0) throw new Error("起始章不存在");
  const selected: ChapterRow[] = [];
  const scannedLocked: ChapterRow[] = [];
  for (let i = startIdx; i < ordered.length && selected.length < count; i++) {
    const c = ordered[i];
    if (c.locked) { scannedLocked.push(c); continue; }
    selected.push(c);
  }
  if (selected.length === 0) throw new Error("从起始章起本卷没有可重写的未锁定章节。");
  if (selected.length < count) {
    throw new Error(`从起始章起本卷只有 ${selected.length} 个未锁定章节，无法生成 ${count} 章；请减少章数或调整起始章。`);
  }
  return { volume: vol, selected, skippedLocked: scannedLocked, scannedLocked };
}

function requireClient(name: "planner" | "chapterOutline" | "writer" | "polisher"): AIClient {
  if (!isWorkflowEnabled(name)) throw new Error(`工作流「${name}」未启用，无法启动批量成章`);
  const client = resolveClientFor(name);
  const ready = client.ready();
  if (!ready.ok) throw new Error(ready.reason || `工作流「${name}」的模型未配置`);
  return client;
}

type StepRole = "settings" | "analysis" | "clear" | "storyboard" | "writer" | "audit" | "digest";

interface StepDesc {
  role: StepRole;
  chapterId?: string;
  chapterNo?: number;
  chapterTitle?: string;
  label: string;
  stage: string;
  model: string;
  workflow: string;
}

function buildSteps(
  selected: ChapterRow[],
  settingsWritable: ChapterRow[],
  clients: { planner: AIClient; chapterOutline: AIClient; writer: AIClient; polisher: AIClient | null },
  stopStage: BatchPipelineStopStage
): StepDesc[] {
  const rank = batchStopStageRank(stopStage);
  const out: StepDesc[] = [];
  if (settingsWritable.length > 0) {
    out.push({
      role: "settings",
      label: `批量生成章设定（${settingsWritable.length} 章${selected.length > settingsWritable.length ? `，跳过 ${selected.length - settingsWritable.length} 章章设定已锁定` : ""}）`,
      stage: "章设定",
      model: clients.planner.model,
      workflow: "planner"
    });
    for (const c of settingsWritable) {
      out.push({
        role: "analysis", chapterId: c.id, chapterNo: c.chapter_no, chapterTitle: c.title,
        label: stepLabel(c), stage: "分析相关信息",
        model: clients.chapterOutline.model, workflow: "chapterOutline"
      });
    }
  }
  if (rank >= 1) {
    out.push({
      role: "clear",
      label: "清理未锁定章节旧稿（留档）",
      stage: "准备",
      model: clients.chapterOutline.model,
      workflow: "chapterOutline"
    });
    for (const c of selected) {
      out.push({
        role: "storyboard", chapterId: c.id, chapterNo: c.chapter_no, chapterTitle: c.title,
        label: stepLabel(c), stage: "分镜细纲",
        model: clients.chapterOutline.model, workflow: "chapterOutline"
      });
    }
  }
  if (rank >= 2) {
    for (const c of selected) {
      out.push({
        role: "writer", chapterId: c.id, chapterNo: c.chapter_no, chapterTitle: c.title,
        label: stepLabel(c), stage: "成章",
        model: clients.writer.model, workflow: "writer"
      });
      if (rank >= 3 && clients.polisher) {
        out.push({
          role: "audit", chapterId: c.id, chapterNo: c.chapter_no, chapterTitle: c.title,
          label: stepLabel(c), stage: "评分修订",
          model: clients.polisher.model, workflow: "polisher"
        });
      }
      out.push({
        role: "digest", chapterId: c.id, chapterNo: c.chapter_no, chapterTitle: c.title,
        label: stepLabel(c), stage: "定稿归纳",
        model: clients.planner.model, workflow: "planner"
      });
    }
  }
  return out;
}

function findStepId(desc: StepDesc, index: number, stepIds: Map<StepDesc, string>): string {
  return stepIds.get(desc) ?? "";
}

function putSuggestionPatch(chapterId: string, suggestion: ChapterAnalyzeSuggestion): {
  changed: string[];
  updated: ReturnType<typeof updateChapter>;
} {
  const lineIds = new Set(listStorylines(getChapter(chapterId)?.story_id ?? "").map((l) => l.id));
  const patch: Partial<ChapterRow> = {};
  const changed: string[] = [];
  if (suggestion.attributes?.length) { patch.attributes = suggestion.attributes; changed.push("属性标签"); }
  if (suggestion.reader_emotion !== undefined) { patch.reader_emotion = suggestion.reader_emotion; changed.push("读者情绪"); }
  if (suggestion.emotion_level !== undefined) { patch.emotion_level = suggestion.emotion_level; changed.push("情绪强度"); }
  if (suggestion.emotion_arc !== undefined) { patch.emotion_arc = suggestion.emotion_arc; changed.push("情绪走向"); }
  if (suggestion.beat_role !== undefined) { patch.beat_role = suggestion.beat_role; changed.push("章级功能"); }
  if (suggestion.intensity !== undefined) { patch.intensity = suggestion.intensity; changed.push("冲突强度"); }
  if (suggestion.value_from !== undefined) { patch.value_from = suggestion.value_from; changed.push("价值轴起点"); }
  if (suggestion.value_to !== undefined) { patch.value_to = suggestion.value_to; changed.push("价值轴终点"); }
  if (suggestion.turn !== undefined) { patch.turn = suggestion.turn; changed.push("局面变化"); }
  if (suggestion.cost !== undefined) { patch.cost = suggestion.cost; changed.push("代价"); }
  if (suggestion.conflict_form !== undefined) { patch.conflict_form = suggestion.conflict_form; changed.push("冲突形式"); }
  if (suggestion.hook !== undefined) { patch.hook = suggestion.hook; changed.push("章末钩子"); }
  if (suggestion.lines?.length) {
    const valid = suggestion.lines.filter((id) => lineIds.has(id));
    if (valid.length) { patch.lines = valid; changed.push("推进故事线"); }
  }
  const updated = Object.keys(patch).length ? updateChapter(chapterId, patch) : null;
  return { changed, updated };
}

function updateChapterStepLabels(runId: string, steps: StepDesc[], stepIds: Map<StepDesc, string>, selected: ChapterRow[]): void {
  const titles = new Map(selected.map((c) => [c.id, c.title || "未命名"]));
  for (const d of steps) {
    if (!d.chapterId || !d.chapterNo) continue;
    const sid = stepIds.get(d);
    if (!sid) continue;
    const title = titles.get(d.chapterId) ?? d.chapterTitle ?? "未命名";
    updateWorkStep(runId, sid, { label: `第 ${d.chapterNo} 章《${title}》`, chapterTitle: title });
  }
}

export interface BatchPipelineStart {
  runId: string;
  jobId: string;
  selection: BatchPipelineSelection;
}

/**
 * 启动批量成章流水线（立即返回）。
 * 严格阶段顺序：章设定 → 逐章分析相关信息 → 清理旧稿留档 → 逐章分镜细纲 → 逐章成章；
 * 执行到 stopStage 指定的阶段为止；正文/审计阶段最后逐章定稿归纳。
 * 锁定章不计数、不写入，只作为规划事实参考。
 */
export function startBatchChapterPipeline(input: BatchPipelineInput): BatchPipelineStart {
  const selection = selectBatchPipelineChapters(input.volumeId, input.startChapterId, input.count);
  if (selection.volume.story_id !== input.storyId) throw new Error("卷不属于当前故事");
  const stopStage: BatchPipelineStopStage = input.stopStage ?? (input.audit ? "audit" : "prose");
  const rank = batchStopStageRank(stopStage);
  const audit = stopStage === "audit";
  const stageLabel = BATCH_STOP_STAGE_LABEL[stopStage];
  const settingsLocked = selection.selected.filter((c) => c.settings_locked);
  const settingsWritable = selection.selected.filter((c) => !c.settings_locked);
  if (rank === 0 && settingsWritable.length === 0) {
    throw new Error("本批章节的章设定均已锁定，无法生成章设定；请把执行阶段选到分镜或正文，或先解除章设定锁。");
  }
  const planner = requireClient("planner");
  const chapterOutline = requireClient("chapterOutline");
  const writer = rank >= 2 ? requireClient("writer") : null;
  const polisher = audit ? requireClient("polisher") : null;
  if (rank >= 2 && !writer) throw new Error("成章模型未配置");
  const writerClient = writer as AIClient;
  const clients = { planner, chapterOutline, writer: writerClient, polisher };

  const conflict = findConflict({ kind: "batch_writer", storyId: input.storyId });
  if (conflict) {
    throw new Error(`「${conflict.label}」正在进行中，请等待任务结束后再启动批量成章。`);
  }

  const descs = buildSteps(selection.selected, settingsWritable, clients, stopStage);
  const defs: NewWorkStep[] = descs.map((d) => ({
    label: d.label,
    stage: d.stage,
    chapterId: d.chapterId,
    chapterNo: d.chapterNo,
    chapterTitle: d.chapterTitle,
    model: d.model,
    workflow: d.workflow
  }));
  const run = createWorkRun({
    kind: "batch_pipeline",
    action: "pipeline",
    label: `批量成章（到${stageLabel}）· 第 ${selection.volume.vol_no} 卷《${selection.volume.title || "未命名"}》`,
    storyId: input.storyId,
    volumeId: input.volumeId,
    model: "多工作流",
    workflow: "batch",
    managed: true,
    steps: defs
  });
  const stepIds = new Map<StepDesc, string>();
  descs.forEach((d, i) => stepIds.set(d, run.steps[i].id));

  // 一次流水线中按描述找步骤；设置步骤只有一条、清理步骤只有一条。
  const findId = (role: StepRole, chapterId?: string): string => {
    const d = descs.find((x) => x.role === role && (chapterId === undefined || x.chapterId === chapterId));
    return d ? findStepId(d, 0, stepIds) : "";
  };
  const settingsStepId = findId("settings");
  const clearStepId = findId("clear");
  const targetPlot = input.targetPlot?.trim() ?? "";
  const specifiedPlot = input.specifiedPlot?.trim() ?? "";
  const style = input.style?.trim() || undefined;

  try {
    const launched = launchJob(
      {
        kind: "batch_writer",
        action: "pipeline",
        storyId: input.storyId,
        volumeId: input.volumeId,
        label: `批量成章（到${stageLabel}）· 第 ${selection.volume.vol_no} 卷`,
        workflow: "batch",
        model: "多工作流",
        runId: run.id
      },
      async (update, signal) => {
        // ① 章设定：一次规划调用生成/重写本批未锁定章设定、且未锁章设定的章节的章设定
        if (settingsWritable.length > 0) {
          const label = `批量成章 · 章设定（${settingsWritable.length} 章）`;
          update({ label });
          startWorkStep(run.id, settingsStepId);
          try {
            const r = await generateBatchChapterSettings(
              planner,
              input.storyId,
              input.volumeId,
              settingsWritable.map((c) => c.id),
              { targetPlot, specifiedPlot, signal, userIntent: input.userIntent }
            );
            finishWorkStep(run.id, settingsStepId, "done", {
              result: `已重写 ${r.updated.length} 章章设定${r.warnings.length ? ` · ${r.warnings.length} 条提醒` : ""}`
            });
            // 新章名回填到后续步骤的显示标签
            const fresh = selection.selected.map((c) => getChapter(c.id)).filter(Boolean) as ChapterRow[];
            updateChapterStepLabels(run.id, descs, stepIds, fresh);
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, settingsStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "章设定生成失败" });
            throw e;
          }
        }

        // ② 批量分析相关信息（逐章；章设定已锁定的章节跳过）
        for (let i = 0; i < settingsWritable.length; i++) {
          const c = settingsWritable[i];
          const sid = findId("analysis", c.id);
          if (!sid) continue;
          startWorkStep(run.id, sid);
          update({
            label: `批量成章 · 分析相关信息 第 ${c.chapter_no} 章`,
            progress: { current: i + 1, total: settingsWritable.length, chapterNo: c.chapter_no, chapterTitle: c.title }
          });
          try {
            const r = await analyzeChapterSettings(chapterOutline, c.id, { signal });
            const applied = putSuggestionPatch(c.id, r.suggestion);
            finishWorkStep(run.id, sid, "done", {
              result: applied.changed.length
                ? `已更新：${applied.changed.join("、")}${r.warnings.length ? ` · ${r.warnings.length} 条提醒` : ""}`
                : "AI 未给出可更新字段（保留原设定）"
            });
            if (r.warnings.length) appendWorkLog(run.id, sid, "info", r.warnings.join("\n"));
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, sid, aborted ? "cancelled" : "failed", { error: (e as Error).message || "分析失败" });
            throw e;
          }
        }

        if (rank < 1) {
          return {
            work_summary: `已完成到章纲阶段（${selection.selected.length} 章${settingsLocked.length ? `，其中 ${settingsLocked.length} 章章设定已锁定、未做章设定重写与分析` : ""}）；旧正文/旧分镜未改动。`,
            warnings: []
          };
        }

        // ③ 旧稿留档并清理（未锁定章节）。放在分镜前，避免后续分镜/成章读到旧正文尾部。
        if (rank >= 1) {
          update({ label: "批量成章 · 清理旧稿" });
          startWorkStep(run.id, clearStepId);
          try {
            let cleared = 0;
            for (const c of selection.selected) {
              const r = clearChapterForRewrite(c.id);
              if (r.cleared) cleared += 1;
            }
            finishWorkStep(run.id, clearStepId, "done", { result: `已清理 ${cleared} 章旧稿（原稿保留 .legacy 备份）` });
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, clearStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "清理旧稿失败" });
            throw e;
          }
        }

        // ④ 逐章生成分镜细纲（顺序执行，后一章使用前章新的分镜/前尾）
        if (rank >= 1) for (let i = 0; i < selection.selected.length; i++) {
          const c = selection.selected[i];
          const sid = findId("storyboard", c.id);
          if (!sid) continue;
          startWorkStep(run.id, sid);
          update({
            label: `批量成章 · 分镜细纲 第 ${c.chapter_no} 章`,
            progress: { current: i + 1, total: selection.selected.length, chapterNo: c.chapter_no, chapterTitle: c.title }
          });
          try {
            const r = await generateStoryboard(chapterOutline, c.id, { signal });
            const warnings = Array.isArray(r.warnings) ? r.warnings.length : 0;
            finishWorkStep(run.id, sid, "done", {
              result: `分镜已生成${warnings ? ` · ${warnings} 条提醒` : ""}`
            });
            if (warnings) appendWorkLog(run.id, sid, "info", r.warnings.join("\n"));
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, sid, aborted ? "cancelled" : "failed", { error: (e as Error).message || "分镜细纲生成失败" });
            throw e;
          }
        }

        if (rank < 2) {
          return {
            work_summary: `已完成到分镜阶段（${selection.selected.length} 章）；旧正文已清理留档，尚未生成新正文。`,
            warnings: []
          };
        }

        // ⑤ 逐章成章 →（可选）评分修订 → 定稿归纳
        const warnings: string[] = [];
        for (let i = 0; rank >= 2 && i < selection.selected.length; i++) {
          const c = selection.selected[i];
          const ch = getChapter(c.id);
          const title = ch?.title || c.title || "未命名";
          const writerStepId = findId("writer", c.id);
          update({
            label: `批量成章 · 成章 第 ${c.chapter_no} 章`,
            progress: { current: i + 1, total: selection.selected.length, chapterNo: c.chapter_no, chapterTitle: title }
          });
          startWorkStep(run.id, writerStepId);
          let writeResult: WriterPlanResult;
          try {
            writeResult = await generateChapterDraftFromPlanStreamed(writerClient, c.id, {
              style,
              instruction: input.instruction,
              signal,
              onDelta: (text) => appendWorkLog(run.id, writerStepId, "prose", text),
              onReason: (text) => appendWorkLog(run.id, writerStepId, "reasoning", text),
              onPhase: (phase) => {
                if (phase === "mapping") appendWorkLog(run.id, writerStepId, "info", "正文生成完成，正在按剧情点整理分段");
              }
            });
            finishWorkStep(run.id, writerStepId, "done", {
              result: `约 ${writeResult.word_count} 字${writeResult.warnings?.length ? ` · ${writeResult.warnings.length} 条提醒` : ""}`
            });
            if (writeResult.warnings?.length) appendWorkLog(run.id, writerStepId, "info", writeResult.warnings.join("\n"));
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, writerStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "成章失败" });
            throw e;
          }

          if (audit) {
            const auditStepId = findId("audit", c.id);
            if (auditStepId) {
              startWorkStep(run.id, auditStepId);
              update({
                label: `批量成章 · 评分修订 第 ${c.chapter_no} 章`,
                progress: { current: i + 1, total: selection.selected.length, chapterNo: c.chapter_no, chapterTitle: title }
              });
              try {
                if (!polisher) throw new Error("评分修订模型未配置");
                let stepProgress = { current: 0, total: 6 };
                const auto = await runStoryReviewAuto(polisher, c.id, {
                  signal,
                  style,
                  onProgress: (p) => {
                    stepProgress = { current: Math.min(6, p.round), total: 6 };
                    updateWorkStep(run.id, auditStepId, { progress: stepProgress });
                    appendWorkLog(run.id, auditStepId, "info", p.label);
                  }
                });
                const score = auto.report?.score?.total;
                if (auto.reached) {
                  finishWorkStep(run.id, auditStepId, "done", {
                    result: `评分达标 · ${score ?? "?"} 分 · 修订 ${auto.rounds} 轮`
                  });
                } else {
                  const best = auto.history?.best_round ?? auto.best_round;
                  finishWorkStep(run.id, auditStepId, "done", {
                    result: `未达标，继续批量 · 最终 ${score ?? "?"} 分${best !== null && best !== undefined ? ` · 最佳第 ${best} 版已定稿` : ""}${auto.restored_best ? "（已回滚到最佳版本）" : ""}`
                  });
                  warnings.push(`第 ${c.chapter_no} 章评分修订未达标`);
                }
              } catch (e) {
                const aborted = isAbort(e, signal);
                finishWorkStep(run.id, auditStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "评分修订失败" });
                if (aborted) throw e;
                warnings.push(`第 ${c.chapter_no} 章评分修订失败：${(e as Error).message || "未知错误"}`);
              }
            }
          }

          const digestStepId = findId("digest", c.id);
          if (digestStepId) {
            startWorkStep(run.id, digestStepId);
            update({
              label: `批量成章 · 定稿归纳 第 ${c.chapter_no} 章`,
              progress: { current: i + 1, total: selection.selected.length, chapterNo: c.chapter_no, chapterTitle: title }
            });
            try {
              const digest = await runChapterDigest(planner, c.id, { signal });
              finishWorkStep(run.id, digestStepId, "done", {
                result: `章摘要${digest.chapter_summary ? "✓" : "—"} · 人物经历 ${digest.characters_updated} 位 · 故事线 ${digest.lines_updated} 条`
              });
            } catch (e) {
              const aborted = isAbort(e, signal);
              finishWorkStep(run.id, digestStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "定稿归纳失败" });
              if (aborted) throw e;
              warnings.push(`第 ${c.chapter_no} 章定稿归纳失败：${(e as Error).message || "未知错误"}`);
            }
          }
        }

        if (warnings.length && settingsStepId) appendWorkLog(run.id, settingsStepId, "info", warnings.join("\n"));
        return {
          work_summary:
            stopStage === "audit"
              ? `已完成到审计阶段（${selection.selected.length} 章${settingsLocked.length ? `，其中 ${settingsLocked.length} 章沿用已锁定的章设定` : ""}）。`
              : `已完成到正文阶段（${selection.selected.length} 章${settingsLocked.length ? `，其中 ${settingsLocked.length} 章沿用已锁定的章设定` : ""}）；未开启评分修订。`,
          generated: selection.selected.map((c) => c.id),
          chapters_count: selection.selected.length,
          warnings
        };
      }
    );
    return { runId: run.id, jobId: launched.job.id, selection };
  } catch (e) {
    finishWorkRun(run.id, "failed", { error: (e as Error).message || "无法启动批量成章" });
    throw e;
  }
}
