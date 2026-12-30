import type { AIClient } from "../ai/client.js";
import { generateChapterDraftFromPlanStreamed, type WriterPlanResult } from "../review/writerPlan.js";
import { runChapterDigest } from "./proseDigest.js";
import { runStoryReview } from "../review/storyReview.js";
import { clearChapterForRewrite } from "./chapterRewrite.js";
import { getChapter } from "./outline.js";
import { CHAPTER_LOCKED_MESSAGE } from "./content.js";
import { getChapterContent } from "./content.js";
import { getSettings, isWorkflowEnabled, resolveClientFor } from "./settings.js";
import { launchJob } from "./jobs.js";
import {
  appendWorkLog, createWorkRun, finishWorkRun, finishWorkStep, startWorkStep,
  updateWorkStep, type NewWorkStep
} from "./workRuns.js";

function isAbort(e: unknown, signal: AbortSignal): boolean {
  const err = e as Error | undefined;
  return Boolean(signal.aborted) || err?.name === "AbortError" || /已中断|Abort/.test(err?.message || "");
}

export interface ChapterWriteRunStart {
  runId: string;
  jobId: string;
}

/**
 * 后台单章成章：正文流式输出/思考链写入工作记录，页面不再自己消费 SSE。
 * 任务与页面的 SSE 连接解耦：刷新/关闭页面后服务端继续执行；完成后页面通过 job 结束刷新内容。
 * 后续如配置开启，定稿归纳与自动复核也作为同一次工作的步骤串行执行。
 */
export function startChapterWriteRun(
  writerClient: AIClient,
  chapterId: string,
  opts: { style?: string; instruction?: string } = {}
): ChapterWriteRunStart {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  if (ch.locked) throw new Error(CHAPTER_LOCKED_MESSAGE);

  const settings = getSettings();
  const digestEnabled = settings.digestEnabled !== false && isWorkflowEnabled("planner");
  const reviewEnabled = settings.autoStoryReview === true && isWorkflowEnabled("polisher");
  let digestClient: AIClient | null = null;
  let reviewClient: AIClient | null = null;
  if (digestEnabled) {
    try { digestClient = resolveClientFor("planner"); } catch { /* 生成步骤会记录失败 */ }
  }
  if (reviewEnabled) {
    try { reviewClient = resolveClientFor("polisher"); } catch { /* 生成步骤会记录失败 */ }
  }

  const stepDefs: NewWorkStep[] = [{ label: "生成正文" }];
  if (digestEnabled) stepDefs.push({ label: "定稿归纳" });
  if (reviewEnabled) stepDefs.push({ label: "文字与剧情复核（自动）" });

  const run = createWorkRun({
    kind: "writer",
    label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
    storyId: ch.story_id,
    chapterId,
    model: writerClient.model,
    workflow: "writer",
    managed: true,
    steps: stepDefs
  });
  const writeStepId = run.steps[0].id;
  const digestStepId = digestEnabled ? run.steps[1].id : "";
  const reviewStepId = reviewEnabled ? run.steps[digestEnabled ? 2 : 1].id : "";

  try {
    const launched = launchJob(
      {
        kind: "writer",
        storyId: ch.story_id,
        chapterId,
        label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
        workflow: "writer",
        model: writerClient.model,
        runId: run.id
      },
      async (_update, signal): Promise<WriterPlanResult> => {
        startWorkStep(run.id, writeStepId);
        let result: WriterPlanResult;
        try {
          const content = getChapterContent(chapterId);
          const hadOld = Boolean(content?.user_version?.trim() || content?.ai_draft?.trim());
          if (hadOld) clearChapterForRewrite(chapterId);
          result = await generateChapterDraftFromPlanStreamed(writerClient, chapterId, {
            style: opts.style,
            instruction: opts.instruction,
            signal,
            onDelta: (text) => appendWorkLog(run.id, writeStepId, "prose", text),
            onReason: (text) => appendWorkLog(run.id, writeStepId, "reasoning", text),
            onPhase: (phase) => {
              if (phase === "mapping") {
                appendWorkLog(run.id, writeStepId, "info", "正文生成完成，正在按剧情点整理分段");
                updateWorkStep(run.id, writeStepId, { progress: { current: 1, total: 1 } });
              }
            }
          });
          finishWorkStep(run.id, writeStepId, "done", {
            result: `约 ${result.word_count} 字${result.warnings.length ? ` · ${result.warnings.length} 条提醒` : ""}`
          });
          if (result.warnings.length) appendWorkLog(run.id, writeStepId, "info", result.warnings.join("\n"));
        } catch (e) {
          const aborted = isAbort(e, signal);
          finishWorkStep(run.id, writeStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "生成失败" });
          throw e;
        }

        if (digestEnabled && digestStepId) {
          startWorkStep(run.id, digestStepId);
          try {
            if (!digestClient || !digestClient.ready().ok) throw new Error("规划 / 定稿归纳模型不可用");
            const digest = await runChapterDigest(digestClient, chapterId, { signal });
            finishWorkStep(run.id, digestStepId, "done", {
              result: `章摘要${digest.chapter_summary ? "✓" : "—"} · 人物经历 ${digest.characters_updated} 位 · 故事线 ${digest.lines_updated} 条`
            });
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, digestStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "定稿归纳失败" });
            if (aborted) throw e;
            appendWorkLog(run.id, digestStepId, "info", "定稿归纳失败，不阻断成章结果");
          }
        }

        if (reviewEnabled && reviewStepId) {
          startWorkStep(run.id, reviewStepId);
          try {
            if (!reviewClient || !reviewClient.ready().ok) throw new Error("润色 / 文字与剧情复核模型不可用");
            const view = await runStoryReview(reviewClient, chapterId, signal);
            const report = view.report;
            if (signal.aborted) {
              finishWorkStep(run.id, reviewStepId, "cancelled", { error: "已中断" });
              throw new Error("已中断（用户取消了自动复核）");
            }
            if (report?.status === "completed") {
              finishWorkStep(run.id, reviewStepId, "done", {
                result: `复核完成 · ${report.score?.total ?? "?"} 分`
              });
            } else {
              finishWorkStep(run.id, reviewStepId, "failed", {
                error: report?.failure_reason || "复核未完成"
              });
            }
          } catch (e) {
            const aborted = isAbort(e, signal);
            finishWorkStep(run.id, reviewStepId, aborted ? "cancelled" : "failed", { error: (e as Error).message || "自动复核失败" });
            if (aborted) throw e;
            appendWorkLog(run.id, reviewStepId, "info", "自动复核失败，不阻断成章结果");
          }
        }
        return result;
      }
    );
    return { runId: run.id, jobId: launched.job.id };
  } catch (e) {
    finishWorkRun(run.id, "failed", { error: (e as Error).message || "无法启动成章任务" });
    throw e;
  }
}
