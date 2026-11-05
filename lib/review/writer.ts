import { getChapterContent, saveAiDraft, countWords } from "../services/content.js";
import { getChapter, getChapters } from "../services/outline.js";
import { getPlotPoints } from "../services/detail.js";
import { getStory } from "../services/story.js";
import { methodGuideFor } from "../services/detailMethods.js";
import { readActiveRules } from "./styles.js";
import { getFeatureTemperature, getFeatureMaxTokens } from "../services/settings.js";
import { writerPrompt } from "../prompts/writer.js";
import { stripHtml } from "./stats.js";
import type { AIClient } from "../ai/client.js";
import { sceneCharactersBlock } from "../services/characters.js";

export interface WriterBlock {
  plot_point_id: string;
  html: string;
}

export interface WriterResult {
  ai_draft: string;
  segments: WriterBlock[];
  word_count: number;
  note: string;
}

/** 生成阶段回调：phase = "mapping" 表示正文写完、开始按剧情点整理分段 */
export type WriterPhase = "prose" | "mapping";

interface PointBrief {
  id: string;
  seq: number;
  fn: string;
  summary: string;
  word_estimate?: number;
  mode?: string; // 写法模式（通用透传；值由方法论套声明）
}

interface WriterCtx {
  ch: { title?: string; summary?: string; story_id: string };
  story: { genre?: string; detail_method?: string };
  points: PointBrief[];
  validIds: Set<string>;
  existing: string;
  prevTail: string;
  rules: string;
  /** 细纲方法论套全文（故事默认套；含 mode 规程时供成章查用） */
  methodRules: string;
  instruction: string;
}

/** 上一章的正文尾部（保前后文一致） */
function previousChapterTail(chapterId: string, maxChars = 400): string {
  const ch = getChapter(chapterId);
  if (!ch) return "";
  const chapters = getChapters(ch.story_id)
    .filter((c) => c.chapter_no < ch.chapter_no)
    .sort((a, b) => b.chapter_no - a.chapter_no);
  if (chapters.length === 0) return "";
  const prev = getChapterContent(chapters[0].id);
  const text = prev ? (prev.user_version || prev.ai_draft) : "";
  return stripHtml(text).slice(-maxChars);
}

function loadCtx(chapterId: string, instruction: string, style?: string): WriterCtx {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");
  const points = getPlotPoints(chapterId).map((p) => ({
    id: p.id,
    seq: p.seq,
    fn: p.function ?? "",
    summary: p.summary ?? "",
    word_estimate: typeof p.word_estimate === "number" && p.word_estimate > 0 ? p.word_estimate : 0,
    mode: typeof p.mode === "string" && p.mode.trim() ? p.mode.trim() : undefined
  }));
  return {
    ch,
    story,
    points,
    validIds: new Set(points.map((p) => p.id)),
    existing: getChapterContent(chapterId)?.user_version ?? "",
    prevTail: previousChapterTail(chapterId),
    rules: readActiveRules(ch.story_id, style, 12000),
    // 细纲方法论套全文（story.detail_method 选定的套；内容含 mode 规程声明时成章据此执行）
    methodRules: methodGuideFor((story as { detail_method?: string }).detail_method),
    instruction
  };
}

function buildMessages(ctx: WriterCtx, cast = "（本章未点名出场人物卡）"): { role: "system" | "user"; content: string }[] {
  const pts = ctx.points.length
    ? ctx.points.map((p) => {
        const modeTag = p.mode ? `【写法模式：${p.mode}】` : "";
        const est = p.word_estimate && p.word_estimate > 0 ? `（类型：${p.fn || "推进"}；目标约 ${p.word_estimate} 字）` : `（类型：${p.fn || "推进"}）`;
        return `[${p.seq}] ${p.fn || "推进"} ${modeTag} ${p.summary}${est} id=${p.id}`;
      }).join("\n")
    : "（本章无细纲剧情点，请按章节概要直接连贯写完整章）";
  return [
    { role: "system", content: "你是一位小说作者。" },
    {
      role: "user",
      content: writerPrompt({
        title: ctx.ch.title ?? "",
        genre: ctx.story.genre ?? "",
        summary: ctx.ch.summary ?? "",
        points: pts,
        existing: ctx.existing,
        prevTail: ctx.prevTail,
        rules: ctx.rules,
        methodRules: ctx.methodRules,
        instruction: ctx.instruction,
        cast
      })
    }
  ];
}

function writerOpts() {
  return { temperature: getFeatureTemperature("writer"), maxTokens: getFeatureMaxTokens("writer") };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 纯文本正文 → 段落数组（优先空行分段；无空行时按单行兜底） */
export function proseParagraphs(text: string): string[] {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return [];
  const byBlank = trimmed
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]*\r?\n[ \t]*/g, "").trim())
    .filter(Boolean);
  if (byBlank.length > 1) return byBlank;
  // 模型未用空行分段时的兜底：一行一段
  return trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function paragraphsToHtml(paras: string[]): string {
  return paras.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

/**
 * 段落 → 剧情点映射（轻量 AI 调用）：把「按顺序编号的正文段落」连续切给剧情点。
 * 失败或结果不合法时回退为按剧情点数量均分。
 */
async function mapParagraphs(
  client: AIClient,
  ctx: WriterCtx,
  paras: string[]
): Promise<WriterBlock[]> {
  const n = paras.length;
  if (ctx.points.length === 0 || n === 0) {
    return [{ plot_point_id: "", html: paragraphsToHtml(paras) }];
  }
  const pointLines = ctx.points
    .map((p) => `[${p.seq}] ${p.fn} ${p.summary}（id=${p.id}）`.slice(0, 200))
    .join("\n");
  const paraLines = paras.map((p, i) => `[${i}] ${p.slice(0, 30)}`).join("\n");
  const instruction = `请把下面按顺序编号的 ${n} 个正文段落，按剧情顺序连续切分给上面的剧情点：
输出 JSON：{"assign":[{"plot_point_id":"剧情点id","from":起始段落下标,"to":结束段落下标}]}
要求：from/to 是段落下标闭区间；各区间按 from 升序、互不重叠、尽量连续；覆盖全部段落（第一个区间尽量从 0 开始，未覆盖的段落并入就近区间）。`;

  let assign: { plot_point_id?: string; from?: number; to?: number }[] = [];
  try {
    const r = await client.chatJSON<{ assign?: { plot_point_id?: string; from?: number; to?: number }[] }>(
      [
        { role: "system", content: "你是小说编辑助手，只做章节分段归类。" },
        {
          role: "user",
          content: `剧情点（按顺序）：\n${pointLines}\n\n正文段落（按出现顺序，开头预览）：\n${paraLines}\n\n${instruction}`
        }
      ],
      { temperature: 0.1, maxTokens: 4096 }
    );
    assign = Array.isArray(r?.assign) ? r.assign : [];
  } catch {
    assign = [];
  }

  // 归一化：只保留合法 id、整数区间
  const ranges = assign
    .filter((a) => typeof a.from === "number" && typeof a.to === "number" && ctx.validIds.has(a.plot_point_id ?? ""))
    .map((a) => ({
      id: a.plot_point_id as string,
      from: Math.max(0, Math.min(n - 1, Math.floor(a.from as number))),
      to: Math.max(0, Math.min(n - 1, Math.floor(a.to as number)))
    }))
    .filter((a) => a.from <= a.to)
    .sort((a, b) => a.from - b.from);

  // 段落下标 → 所属剧情点 id（无有效区间时走均分回退）
  const owner: string[] = new Array(n).fill("");
  if (ranges.length === 0) {
    // 均分回退：按顺序把段落切给各剧情点
    const per = Math.max(1, Math.round(n / ctx.points.length));
    ctx.points.forEach((p, i) => {
      const s = i * per;
      const e = i === ctx.points.length - 1 ? n : Math.min(n, s + per);
      for (let j = s; j < e; j++) owner[j] = p.id;
    });
  } else {
    let cur = 0;
    for (const r of ranges) {
      const start = Math.max(cur, r.from);
      if (start > cur) {
        for (let j = cur; j < start; j++) owner[j] = r.id; // 本区间之前的空隙并入本区间
      }
      for (let j = start; j <= r.to; j++) owner[j] = r.id;
      cur = Math.max(cur, r.to + 1);
    }
    const lastId = ranges[ranges.length - 1].id; // 最后一个区间之后的尾部并入末区间
    for (let j = cur; j < n; j++) owner[j] = lastId;
  }
  // 兜底：仍为空的段落并入前一段落所属剧情点
  let lastOwner = "";
  for (let i = 0; i < n; i++) {
    if (owner[i]) lastOwner = owner[i];
    else if (lastOwner) owner[i] = lastOwner;
  }

  // 聚合成 blocks（保持段落原顺序）
  const byPoint = new Map<string, string[]>();
  owner.forEach((id, i) => {
    const arr = byPoint.get(id) ?? [];
    arr.push(paras[i]);
    byPoint.set(id, arr);
  });
  const blocks: WriterBlock[] = [];
  for (const id of byPoint.keys()) {
    const arr = byPoint.get(id) ?? [];
    if (arr.length === 0) continue;
    blocks.push({ plot_point_id: id, html: paragraphsToHtml(arr) });
  }
  blocks.sort((a, b) => {
    if (a.plot_point_id === "") return 1;
    if (b.plot_point_id === "") return -1;
    return pointSeqOf(ctx.points, a.plot_point_id) - pointSeqOf(ctx.points, b.plot_point_id);
  });
  return blocks;
}

/**
 * AI 成文（方案 A：纯文本正文流式/一次性 + 收尾自动按剧情点整理分段）：
 * onDelta 存在时用流式（供 SSE 逐字下发），否则一次性整取。
 * onPhase("mapping") 在正文写完后、开始分段整理前回调（供前端提示）。
 */
export async function generateChapterDraftStreamed(
  client: AIClient,
  chapterId: string,
  instruction: string,
  style?: string,
  onDelta?: (delta: string) => void,
  onPhase?: (phase: WriterPhase) => void,
  onReason?: (reasonDelta: string) => void
): Promise<WriterResult> {
  const ctx = loadCtx(chapterId, instruction, style);
  const hay = [ctx.ch.summary ?? "", ...ctx.points.map((p) => p.summary ?? "")].join(" ");
  const castBlock = sceneCharactersBlock(ctx.ch.story_id, hay);
  const messages = buildMessages(ctx, castBlock || "（本章未点名出场人物卡）");
  // 推理型模型（GLM-5.3-flash / deepseek 等）会先大量思考再出正文：
  // 思维 token 也占 max_tokens，预算不足时正文为空 → 自动翻倍预算重试一次（封顶 65536）
  const baseBudget = getFeatureMaxTokens("writer");
  let budget = baseBudget;
  let raw = "";
  let paras: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const o = { temperature: getFeatureTemperature("writer"), maxTokens: budget };
    if (onDelta) {
      raw = await client.chatStream(messages, onDelta, o, onReason);
    } else {
      raw = await client.chat(messages, o);
    }
    paras = proseParagraphs(raw);
    if (paras.length > 0 || attempt === 1) break;
    budget = Math.min(budget * 2, 65536);
  }
  onPhase?.("mapping");
  if (paras.length === 0) {
    throw new Error("AI 未输出有效正文段落（推理模型可能在输出上限内只完成了思考），已自动重试一次仍为空。请重试，或在 AI 设置②把「成章」输出上限调大（如 32000）");
  }
  const blocks = await mapParagraphs(client, ctx, paras);
  const fullContent = blocks.map((b) => b.html).join("");
  const view = saveAiDraft(chapterId, fullContent, blocks);
  return {
    ai_draft: fullContent,
    segments: blocks,
    word_count: view?.word_count ?? countWords(fullContent),
    note: ""
  };
}

/** 非流式入口（旧接口 /api/writer/chapters/[id] 继续可用，行为同流式版但一次返回） */
export async function generateChapterDraft(
  client: AIClient,
  chapterId: string,
  instruction: string,
  style?: string
): Promise<WriterResult> {
  return generateChapterDraftStreamed(client, chapterId, instruction, style, undefined, undefined);
}

function pointSeqOf(points: { id: string; seq: number }[], id: string): number {
  return points.find((p) => p.id === id)?.seq ?? 0;
}
