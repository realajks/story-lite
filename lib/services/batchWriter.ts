import type { AIClient } from "../ai/client.js";
import { generateChapterDraft } from "../review/writer.js";
import { generateChapterDraftFromPlanStreamed } from "../review/writerPlan.js";
import { getVolumes, getChapter, type ChapterRow } from "./outline.js";
import { getChapterContent } from "./content.js";
import { clearChapterForRewrite } from "./chapterRewrite.js";
import { generateChapterDetail, getPlotPoints } from "./detail.js";
import { resolveClientFor, isWorkflowEnabled } from "./settings.js";
import { isBatchCancelRequested } from "./jobs.js";
import { runChapterValidation } from "./chapterCheck.js";

/**
 * 批量成章：从指定章开始，按"卷→章"顺序连续生成 N 章正文（服务端串行）。
 * - 顺序执行（后一章依赖前一章正文尾部做衔接），不做并发。
 * - skipExisting=true 时跳过已有正文的章，且跳过的不计入 N（继续往后找，直到真的生成 N 章）。
 * - withDetail=true 时，缺细纲的章先生成细纲（质量更稳）；细纲失败降级为按章概要直接写，不中断。
 * - 任一章生成失败立即停止（后续章节依赖前文，继续写会脱节），返回已完成部分与失败原因。
 */

export interface BatchChapterRef {
  chapter_id: string;
  volume_no: number;
  chapter_no: number;
  title: string;
}

export interface BatchWriteResult {
  requested: number;
  generated: (BatchChapterRef & { word_count: number })[];
  skipped: BatchChapterRef[];
  failed?: BatchChapterRef & { error: string };
  warnings: string[];
  total_words: number;
  stopped_reason?: "no_more_chapters" | "all_skipped" | "failed" | "cancelled";
}

export interface BatchWriteOptions {
  storyId: string;
  startChapterId: string;
  count: number;
  instruction?: string;
  style?: string;
  skipExisting?: boolean;
  withDetail?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: { current: number; total: number; chapter: ChapterRow; volume_no: number }) => void;
}

function refOf(ch: ChapterRow, volume_no: number): BatchChapterRef {
  return { chapter_id: ch.id, volume_no, chapter_no: ch.chapter_no, title: ch.title };
}

export async function batchWriteChapters(writerClient: AIClient, opts: BatchWriteOptions): Promise<BatchWriteResult> {
  const { storyId, startChapterId, instruction = "", style, skipExisting = true, withDetail = true, signal, onProgress } = opts;
  const count = Math.max(1, Math.min(50, Math.round(Number(opts.count) || 1)));

  // 按 卷→章 顺序展开全书章节（跨卷连续；卷内章号会重复，报告里带 volume_no）
  const ordered: { ch: ChapterRow; volume_no: number }[] = getVolumes(storyId).flatMap((v) =>
    v.chapters.map((ch) => ({ ch, volume_no: v.vol_no }))
  );
  if (!ordered.length) throw new Error("故事还没有章节，请先生成章纲");

  const startIdx = ordered.findIndex((x) => x.ch.id === startChapterId);
  if (startIdx < 0) throw new Error("起始章节不存在（可能已被重新生成章纲）");

  const result: BatchWriteResult = {
    requested: count,
    generated: [],
    skipped: [],
    warnings: [],
    total_words: 0
  };

  let detailClient: AIClient | null = null;
  let i = startIdx;

  while (i < ordered.length && result.generated.length < count) {
    if (signal?.aborted) {
      result.stopped_reason = "cancelled";
      result.warnings.push("已中断（用户取消了批量任务）");
      break;
    }
    if (isBatchCancelRequested(storyId)) {
      result.stopped_reason = "cancelled";
      result.warnings.push("已按请求停止（当前章完成后不再继续）");
      break;
    }
    if (signal?.aborted) {
      result.stopped_reason = "failed";
      result.warnings.push("批量任务已取消");
      break;
    }
    const { ch: rawCh, volume_no } = ordered[i++];
    // 每轮重读章节元数据：避免长任务期间章号/标题被改动后引用旧值
    const ch = getChapter(rawCh.id) ?? rawCh;
    const content = getChapterContent(ch.id);
    const hasContent = Boolean(content?.user_version?.trim() || content?.ai_draft?.trim());

    if (skipExisting && hasContent) {
      result.skipped.push(refOf(ch, volume_no));
      continue;
    }

    const current = result.generated.length + 1;
    onProgress?.({ current, total: count, chapter: ch, volume_no });

    try {
      // 1) 重写语义：有旧稿先清空（旧稿 .legacy 留档；必须早于细纲生成，避免清掉本章新产生的故事线/伏笔记录）
      if (hasContent) clearChapterForRewrite(ch.id);

      // 2) 缺剧情点细纲时先补（失败不中断，降级为按章概要/旧章纲写）
      if (withDetail && getPlotPoints(ch.id).length === 0) {
        if (!isWorkflowEnabled("planner")) {
          result.warnings.push(`第 ${ch.chapter_no} 章缺细纲，且「规划」工作流未启用：按章概要直接写。`);
        } else {
          try {
            detailClient = detailClient ?? resolveClientFor("planner");
          } catch (e) {
            result.warnings.push(`第 ${ch.chapter_no} 章细纲客户端初始化失败：${(e as Error).message}；按章概要直接写。`);
            detailClient = null;
          }
          if (detailClient) {
            const ready = detailClient.ready();
            if (!ready.ok) {
              result.warnings.push(`第 ${ch.chapter_no} 章细纲模型不可用（${ready.reason}）：按章概要直接写。`);
            } else {
              try {
                await generateChapterDetail(detailClient, ch.story_id, ch.id, { signal });
              } catch (e) {
                if ((e as Error).name === "AbortError" || signal?.aborted) {
                  result.stopped_reason = "cancelled";
                  result.warnings.push("已中断（用户取消了批量任务）");
                  break;
                }
                result.warnings.push(`第 ${ch.chapter_no} 章细纲生成失败：${(e as Error).message}；按章概要直接写。`);
              }
            }
          }
        }
      }

      if (result.stopped_reason === "cancelled") break;

      // 3) 成章：优先剧情点细纲；没有剧情点时回退旧章纲/事件；再没有回退旧管线
      const hasPoints = getPlotPoints(ch.id).length > 0;
      const plan = getChapter(ch.id)?.plan;
      const r = hasPoints || plan
        ? await generateChapterDraftFromPlanStreamed(writerClient, ch.id, { instruction, style, signal })
        : await generateChapterDraft(writerClient, ch.id, instruction, style, signal);
      try {
        runChapterValidation(ch.id, { source: "batch", round: 0 });
      } catch (e) {
        result.warnings.push(`第 ${ch.chapter_no} 章体检失败：${(e as Error).message}`);
      }
      result.generated.push({ ...refOf(ch, volume_no), word_count: r.word_count });
      result.total_words += r.word_count;
    } catch (e) {
      if ((e as Error).name === "AbortError" || signal?.aborted) {
        result.stopped_reason = "cancelled";
        result.warnings.push("已中断（用户取消了批量任务）");
        break;
      }
      result.failed = { ...refOf(ch, volume_no), error: (e as Error).message || "生成失败" };
      result.stopped_reason = "failed";
      break;
    }
  }

  if (!result.failed && !result.stopped_reason && result.generated.length < count) {
    result.stopped_reason = result.generated.length === 0 && result.skipped.length > 0
      ? "all_skipped"
      : "no_more_chapters";
  }
  return result;
}
