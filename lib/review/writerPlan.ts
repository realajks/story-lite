import { getChapter, getChapters, type ChapterPlan, type ChapterPlanEvent, type ChapterRow } from "../services/outline.js";
import { getStory } from "../services/story.js";
import { getChapterContent, countWords, saveAiDraft } from "../services/content.js";
import { getPlotPoints, type PlotPointRow } from "../services/detail.js";
import { readWriterStyleRules, writerStyleHints } from "./styles.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "../services/settings.js";
import { sceneCharactersBlock } from "../services/characters.js";
import { writerPlanPrompt } from "../prompts/writerPlan.js";
import { stripHtml } from "./stats.js";
import { proseParagraphs, type WriterBlock, type WriterResult, type WriterPhase } from "./writer.js";
import type { AIClient, ChatMessage } from "../ai/client.js";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function paragraphsToHtml(paras: string[]): string {
  return paras.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

/** 上一章的正文尾部（跨卷按全局顺序；400→800 字，供衔接） */
function previousChapterTail(chapterId: string, maxChars = 800): string {
  const ch = getChapter(chapterId);
  if (!ch) return "";
  const ordered = getChapters(ch.story_id);
  const idx = ordered.findIndex((c) => c.id === ch.id);
  if (idx <= 0) return "";
  const prev = getChapterContent(ordered[idx - 1].id);
  const text = prev ? (prev.user_version || prev.ai_draft) : "";
  return stripHtml(text).slice(-maxChars).trim();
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
 * 事件驱动成章（极简管线）：章纲 + 事件表 + 设定红线 + 前情 + 人物 + 文风核心，
 * 不注入策划卡/场次表/强度曲线/段落合同；分段本地完成，无第二次 AI 调用。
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
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const points = getPlotPoints(chapterId);
  // 细纲剧情点是主数据；只有完全没有剧情点时，才回退到旧版章纲/事件（兼容）
  const plan = points.length
    ? planFromPoints(ch, points)
    : ch.plan && ch.plan.events?.length
      ? ch.plan
      : planFromPoints(ch, points);
  if (!plan.events.length) throw new Error("本章还没有细纲剧情点（先生成章节细纲）");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");

  const hay = [
    plan.summary, plan.turn, plan.cost, plan.hook, plan.info_gap, plan.pov,
    ...plan.events.flatMap((e) => [
      e.what, e.where, e.pov, e.goal, e.obstacle, e.cost, e.payoff,
      ...(e.who ?? []), ...(e.props ?? [])
    ])
  ].filter(Boolean).join(" ");
  // 极简成章模式：人物只带设定，不带近期经历；卷纲不再进入成章。
  const cast = sceneCharactersBlock(ch.story_id, hay, 3000, false) || "（本章未点名出场人物卡）";
  const target = plan.target_words || ch.word_target || 3000;
  const chapterStyleHints = writerStyleHints([...(ch.attributes ?? []), ch.beat_role]);
  const style = readWriterStyleRules(
    opts.style,
    chapterStyleHints.length
      ? chapterStyleHints
      : writerStyleHints([
          ...points.map((p) => p.function),
          ...(ch.plan?.events ?? []).map((e) => e.function)
        ])
  );

  const isExpand = Boolean(opts.expand?.existing?.trim());
  const feature = isExpand ? "expander" : "writer";
  const messages: ChatMessage[] = [
    {
      role: "user",
      content: writerPlanPrompt({
        chapterNo: ch.chapter_no,
        title: ch.title,
        storyNotes: story.story_notes,
        pov: plan.pov,
        readerEmotion: ch.reader_emotion,
        emotionLevel: ch.emotion_level,
        emotionArc: ch.emotion_arc,
        targetWords: target,
        plan,
        volumeSlice: "",
        prevTail: previousChapterTail(chapterId),
        cast,
        rules: style.text,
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
  const warnings: string[] = [];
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

/** 把剧情点 + 章级表头合成 writer 需要的 plan（不落库，避免第二套事件表） */
function planFromPoints(ch: ChapterRow, points: PlotPointRow[]): ChapterPlan {
  const weightOf = (p: PlotPointRow): ChapterPlanEvent["weight"] => {
    if (/冲突|转折|反转|高潮|决战/.test(p.function || "")) return "重点";
    if (/铺垫|过渡|过场|收束/.test(p.function || "")) return "过渡";
    return "推进";
  };
  const events: ChapterPlanEvent[] = points.map((p) => ({
    what: p.summary,
    where: p.where,
    weight: weightOf(p),
    function: p.function,
    intensity: p.intensity,
    mode: p.mode,
    act: p.act,
    pov: p.pov,
    goal: p.goal,
    obstacle: p.obstacle,
    cost: p.cost,
    props: p.props,
    payoff: p.payoff,
    midpoint: p.midpoint === 1
  }));
  const last = points[points.length - 1];
  return {
    summary: ch.summary || "",
    turn: ch.turn || "",
    cost: last?.cost || ch.cost || "",
    hook: last?.hook || ch.hook || "",
    info_gap: "",
    stakes: undefined,
    pov: points.find((p) => p.pov)?.pov,
    target_words: ch.word_target || 3000,
    events
  };
}
