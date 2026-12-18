import { countWords, saveAiDraft } from "../services/content.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "../services/settings.js";
import { buildWritingContext } from "../services/writingContext.js";
import { runWritingPreflight } from "../services/writingPreflight.js";
import { writerPlanPrompt } from "../prompts/writerPlan.js";
import { proseParagraphs, type WriterBlock, type WriterResult, type WriterPhase } from "./writer.js";
import type { AIClient, ChatMessage } from "../ai/client.js";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function paragraphsToHtml(paras: string[]): string {
  return paras.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

/** 本地分段：按剧情点数量均分（不调 AI）；没有剧情点时整章一块 */
function localBlocks(paras: string[], points: { id: string; seq: number }[]): WriterBlock[] {
  if (!paras.length) return [];
  if (!points.length) return [{ plot_point_id: "", html: paragraphsToHtml(paras) }];
  const per = Math.max(1, Math.ceil(paras.length / points.length));
  const blocks: WriterBlock[] = [];
  for (let i = 0; i < points.length; i++) {
    const slice = paras.slice(i * per, i === points.length - 1 ? paras.length : (i + 1) * per);
    if (slice.length) blocks.push({ plot_point_id: points[i].id, html: paragraphsToHtml(slice) });
  }
  return blocks;
}

export interface WriterPlanResult extends WriterResult {
  warnings: string[];
}

/**
 * 统一成章管线：单章、批量、扩写共用同一份写作上下文。
 * 有 storyboard 时只用新分镜（不再混入旧 ChapterBrief/剧情点/旧章纲/旧章级 turn-cost-hook）；
 * 无 storyboard 时才回退旧版 ChapterBrief > 旧剧情点 > 旧章纲事件 > 仅章节概要。
 * 分段本地完成，无第二次 AI 调用。
 */
export async function generateChapterDraftFromPlanStreamed(
  client: AIClient,
  chapterId: string,
  opts: {
    style?: string;
    instruction?: string;
    onDelta?: (delta: string) => void;
    onPhase?: (phase: WriterPhase) => void;
    onReason?: (reason: string) => void;
    signal?: AbortSignal;
    /** 扩写模式：传入现有稿纯文本；保留事件与章末落点，只展开已有内容并输出完整新稿 */
    expand?: { existing: string };
  } = {}
): Promise<WriterPlanResult> {
  const ctx = buildWritingContext(chapterId, { style: opts.style });
  const ch = ctx.chapter;
  const plan = ctx.plan;
  const points = ctx.points;
  const preflight = runWritingPreflight(chapterId, { context: ctx });
  if (preflight.blocking.length) {
    throw new Error(`写前检查未通过：${preflight.blocking.map((x) => x.message).join("；")}`);
  }

  const target = ctx.targetWords;
  const isExpand = Boolean(opts.expand?.existing?.trim());
  const feature = isExpand ? "expander" : "writer";
  const messages: ChatMessage[] = [
    {
      role: "user",
      content: writerPlanPrompt({
        chapterNo: ch.chapter_no,
        title: ch.title,
        storyTitle: ctx.story.title,
        genre: ctx.story.genre,
        storyNotes: ctx.story.story_notes,
        pov: plan.pov,
        readerEmotion: ch.reader_emotion,
        emotionLevel: ch.emotion_level,
        emotionArc: ch.emotion_arc,
        brief: ctx.brief,
        storyboard: ctx.storyboard,
        targetWords: target,
        plan,
        volumeSlice: "",
        prevTail: ctx.prevTail,
        cast: ctx.cast,
        rules: ctx.style.text,
        tagRules: ctx.style.tagRules,
        instruction: opts.instruction,
        skill: isExpand ? "expander" : "writer",
        existing: isExpand ? opts.expand!.existing : undefined,
        currentWords: isExpand ? countWords(opts.expand!.existing) : undefined
      })
    }
  ];

  let budget = getFeatureMaxTokens(feature);
  let raw = "";
  let paras: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const o = { temperature: getFeatureTemperature(feature), maxTokens: budget, signal: opts.signal };
    raw = opts.onDelta
      ? await client.chatStream(messages, opts.onDelta, o, opts.onReason)
      : await client.chat(messages, o);
    paras = proseParagraphs(raw);
    if (paras.length > 0 || attempt === 1) break;
    budget = Math.min(budget * 2, 65536);
  }
  opts.onPhase?.("mapping");
  if (!paras.length) throw new Error(`AI 未输出有效正文段落（推理模型可能把预算耗尽在思考上），请重试或调大「${isExpand ? "扩写" : "成章"}」输出上限`);

  const blocks = localBlocks(paras, points);
  const fullContent = blocks.map((b) => b.html).join("");
  const view = saveAiDraft(chapterId, fullContent, blocks);
  const wc = view?.word_count ?? countWords(fullContent);
  const warnings: string[] = [
    ...preflight.warnings.map((x) => `${x.field ? `[${x.field}] ` : ""}${x.message}`)
  ];
  const delta = (wc - target) / target;
  if (delta > 0.15) warnings.push(`字数 ${wc}，比目标 ${target} 高 ${Math.round(delta * 100)}%`);
  if (delta < -0.15) warnings.push(`字数 ${wc}，比目标 ${target} 低 ${Math.round(-delta * 100)}%`);
  const meta = fullContent.match(/上一章|本章|前文|读者|作者/g);
  if (meta?.length) warnings.push(`正文出现元叙述：${[...new Set(meta)].join("、")}`);
  return {
    ai_draft: fullContent,
    segments: blocks,
    word_count: wc,
    note: warnings.join("；"),
    warnings
  };
}
