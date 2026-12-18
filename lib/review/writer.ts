import { getChapterContent, saveAiDraft, countWords } from "../services/content.js";
import { getChapter, getChapters } from "../services/outline.js";
import { getPlotPoints, getChapterBrief, type ChapterBrief } from "../services/detail.js";
import { getStory } from "../services/story.js";
import { readWriterStyleRules, writerStyleHints } from "./styles.js";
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
  act?: number;  // 所属幕（细纲分幕）
  goal?: string;
  obstacle?: string;
  cost?: string;
  intensity?: number;
  hook?: string;
  payoff?: string;
  midpoint?: boolean;
  pov?: string;
}

interface WriterCtx {
  ch: {
    chapter_no?: number; title?: string; summary?: string; story_id: string; word_target?: number;
    attributes?: string[]; beat_role?: string;
  };
  story: { title?: string; genre?: string; story_notes?: string; detail_method?: string };
  points: PointBrief[];
  validIds: Set<string>;
  existing: string;
  prevTail: string;
  rules: string;
  /** 细纲方法论套全文（故事默认套；含 mode 规程时供成章查用） */
  instruction: string;
  /** 本章硬性规格/分幕/专属要求（detail-brief.json；旧细纲无） */
  brief: ChapterBrief | null;
}

/**
 * 上一章的正文尾部（保前后文一致）。
 * 按"卷→章"的全局顺序取前一章（chapter_no 是卷内编号，跨卷会重复，不能直接比大小）；
 * 第一卷第一章没有上一章，返回空。
 */
function previousChapterTail(chapterId: string, maxChars = 400): string {
  const ch = getChapter(chapterId);
  if (!ch) return "";
  const ordered = getChapters(ch.story_id);
  const idx = ordered.findIndex((c) => c.id === ch.id);
  if (idx <= 0) return "";
  const prev = getChapterContent(ordered[idx - 1].id);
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
    mode: typeof p.mode === "string" && p.mode.trim() ? p.mode.trim() : undefined,
    act: typeof p.act === "number" && p.act >= 1 && p.act <= 4 ? p.act : undefined,
    goal: typeof p.goal === "string" && p.goal.trim() ? p.goal.trim() : undefined,
    obstacle: typeof p.obstacle === "string" && p.obstacle.trim() ? p.obstacle.trim() : undefined,
    cost: typeof p.cost === "string" && p.cost.trim() ? p.cost.trim() : undefined,
    intensity: typeof p.intensity === "number" && p.intensity >= 1 && p.intensity <= 5 ? p.intensity : undefined,
    hook: typeof p.hook === "string" && p.hook.trim() ? p.hook.trim() : undefined,
    payoff: typeof p.payoff === "string" && p.payoff.trim() ? p.payoff.trim() : undefined,
    midpoint: p.midpoint === 1,
    pov: typeof p.pov === "string" && p.pov.trim() ? p.pov.trim() : undefined
  }));
  return {
    ch,
    story,
    points,
    validIds: new Set(points.map((p) => p.id)),
    existing: getChapterContent(chapterId)?.user_version ?? "",
    prevTail: previousChapterTail(chapterId),
    // 细纲方法论套全文（story.detail_method 选定的套；内容含 mode 规程声明时成章据此执行）
    instruction,
    brief: getChapterBrief(chapterId),
    rules: readWriterStyleRules(
      style,
      writerStyleHints([...(ch.attributes ?? []), ch.beat_role]).length
        ? writerStyleHints([...(ch.attributes ?? []), ch.beat_role])
        : writerStyleHints(points.map((p) => p.fn))
    ).text
  };
}

/** 场次表：成章的写作单元（地点/走位/入场画面/情绪落点） */
function sceneSpecBlock(brief: ChapterBrief): string[] {
  const scenes = brief.scenes ?? [];
  if (!scenes.length) return [];
  const out: string[] = ["【本章场次表（按场写，不要按事件顺序报幕）】"];
  for (const s of scenes) {
    out.push(`第${s.seq}场《${s.name}》｜${s.mode === "summary" ? "虚写：1–2 段带过，只交代必要信息" : "实写：展开"}`);
    const where = [s.location, s.time].filter(Boolean).join(" · ");
    if (where) out.push(`- 地点/时间：${where}`);
    if (s.cast.length || s.pov) out.push(`- 在场/视角：${s.cast.join("、") || "—"}${s.pov ? `｜跟${s.pov}` : ""}`);
    if (s.spine) out.push(`- 戏眼：${s.spine}`);
    if (s.entrance) out.push(`- 入场画面：${s.entrance}（第一段从这里起）`);
    if (s.anchors.length) out.push(`- 锚点：${s.anchors.map((a, i) => `${["①", "②", "③", "④"][i] ?? "·"}${a}`).join(" ")}`);
    if (s.emotion) out.push(`- 情绪：${s.emotion}`);
    if (s.transition_from_prev) out.push(`- 承接上一场：${s.transition_from_prev}`);
    if (s.exit) out.push(`- 出场画面：${s.exit}`);
  }
  return out;
}

/** 本章硬性规格块：注入到"章节概要"里（字数/视角/基调/情绪任务/切口/人物/必须写到/禁止） */
function briefSpecBlock(brief?: ChapterBrief | null): string {
  if (!brief) return "";
  const lines: string[] = ["【本章硬性规格（最高优先级，必须执行）】"];
  if (brief.card) {
    const c = brief.card;
    const stakes = [c.stakes.personal, c.stakes.relational, c.stakes.mainline].filter(Boolean).join("；");
    lines.push(
      `【本章策划卡】`,
      `- 功能：${c.role}｜即时目标：${c.goal}`,
      stakes ? `- 赌注：${stakes}` : "",
      `- 价值轴：${c.value.from} → ${c.value.to}（正文必须走完这个翻转，结尾停在 to 上，不能停在 from）`,
      `- 章首钩子：${c.opening_hook.type}｜${c.opening_hook.text}`,
      c.payoff.length ? `- 读者回报：${c.payoff.join("；")}` : "",
      `- 章尾落点：${c.ending.type}｜${c.ending.text}`,
      c.info_mode ? `- 信息差：${c.info_mode}（reader_above=读者先知道、主角不知道；reader_below=主角藏着事）` : "",
      c.midpoint ? `- 中点反转：${c.midpoint}（放在全章约一半处）` : ""
    );
  }
  const r = brief.word_range;
  if (r?.min) lines.push(`- 目标字数：${r.min}–${r.max} 字。写足；严禁大纲体、流水账、总结腔。`);
  if (brief.pov) {
    const multi = /次POV|切换点|第二视角/.test(brief.pov);
    lines.push(`- 叙事视角：${brief.pov}${multi
      ? "（多视角章：只在场的边界切换，切换后的第一段要交代时间、地点、在场人中的至少两样；同一场内不换头）"
      : "（全章保持这一个视角，不越界写别人的内心）"}`);
  }
  if (brief.tone) lines.push(`- 核心基调：${brief.tone}`);
  if (brief.emotional_task) lines.push(`- 情绪任务：${brief.emotional_task}`);
  if (brief.entry) lines.push(`- 叙事切口：${brief.entry}`);
  if (brief.cast?.length) {
    lines.push(`- 出场人物与状态：${brief.cast.map((c) => `${c.name}——${c.state}${c.want ? `；本章想要：${c.want}` : ""}${c.style ? `；${c.style}` : ""}`).join(" / ")}`);
  }
  if (brief.ending_image) lines.push(`- 结尾定格：${brief.ending_image}`);
  lines.push(...sceneSpecBlock(brief));
  if (brief.must_include?.length) lines.push(`【必须写到】\n${brief.must_include.map((x, i) => `${i + 1}. ${x}`).join("\n")}`);
  if (brief.forbidden?.length) lines.push(`【绝对禁止】\n${brief.forbidden.map((x, i) => `${i + 1}. ${x}`).join("\n")}`);
  lines.push(`【叙述纪律】只写本章当下发生的事；不预告后续章节（不写"几天后/他不知道的是"式全知叙述），不用大段回忆或旁白代替当下场景；章末落在最后一场的出场画面上。`);
  return lines.filter(Boolean).join("\n");
}

/** 事件清单：按场归组，只保证"发生"，不分配字数、不标强度（成章按场写） */
function plotEventBlock(ctx: WriterCtx): string {
  if (!ctx.points.length) return "（本章无事件清单：按场次表与章节概要写完整章）";
  const head = "【本章必须发生的事（按场归组；只保证发生，不必一条一拍地报幕，先后可微调）】";
  const byScene = new Map<number, typeof ctx.points>();
  for (const p of ctx.points) {
    const k = p.act && p.act >= 1 ? p.act : 0;
    const arr = byScene.get(k) ?? [];
    arr.push(p);
    byScene.set(k, arr);
  }
  const keys = [...byScene.keys()].sort((a, b) => a - b);
  const blocks: string[] = [head];
  for (const k of keys) {
    if (k > 0) blocks.push(`第${k}场：`);
    for (const p of byScene.get(k) ?? []) {
      const clash = [p.goal ? `目标：${p.goal}` : "", p.obstacle ? `阻挡：${p.obstacle}` : "", p.cost ? `代价：${p.cost}` : ""].filter(Boolean).join("｜");
      const pov = p.pov ? `跟${p.pov}` : "";
      const hook = p.hook ? `｜章末钩子：${p.hook}` : "";
      blocks.push(`· ${p.summary}${[pov, clash].filter(Boolean).length ? `（${[pov, clash].filter(Boolean).join("；")}）` : ""}${hook}`);
    }
  }
  return blocks.join("\n");
}

/** 段落合同：跟作者额外指令同一个槽位注入（实测放在 user 消息末尾比写进 skill 文件有效） */
const PARAGRAPH_CONTRACT = `【段落合同（硬性，违反即不合格）】
1. 全章写成 2–4 个连续场景（与场次表对应），不要把事件一条一段地摊开。
2. 每段 100–260 字；禁止一句一段（全章单句成段最多 3 处，只用于强调）。
3. 每段至少一处人物的判断、回忆或心理（贴着人物写），不要整段只有动作和台词。
4. 每段里对话不超过一半篇幅，其余用叙述承接：动作、物象、反应、环境。
这是小说，不是分镜脚本：先把一段写成完整的"在场"，再写下一段。`;

/** 镜头与情绪：管"怎么写"，与段落合同一起放在额外指令槽位 */
const SCENE_RULES = `【镜头与情绪（硬性）】
1. 每场第一段先给空间里的一个具体东西或声音（灯、雨、杯子、车、走廊尽头），再让人物进来；不要从对话开场。
2. 每 300 字至少一个反应镜头：手、眼、呼吸、物件状态；不写"他很震惊/她很紧张"。
3. 对话每 3–4 句插一个动作或环境；对话里不解释动机。
4. 每场选一件道具，让它的状态发生变化（被推回、凉了、收进包里、扣在桌上）。
5. 章末定格在一个画面或动作上，不总结、不抒情。
6. 情绪不命名：写生理反应与动作；每场至少一个"不可逆的小动作"。`;

function buildMessages(ctx: WriterCtx, cast = "（本章未点名出场人物卡）"): { role: "system" | "user"; content: string }[] {
  return [
    {
      role: "user",
      content: writerPrompt({
        chapterNo: ctx.ch.chapter_no,
        title: ctx.ch.title ?? "",
        targetWords: Number(ctx.ch.word_target) || 3000,
        storyNotes: ctx.story.story_notes ?? "",
        summary: [ctx.ch.summary ?? "", briefSpecBlock(ctx.brief)].filter(Boolean).join("\n\n"),
        points: plotEventBlock(ctx),
        existing: ctx.existing,
        prevTail: ctx.prevTail,
        rules: ctx.rules,
        instruction: [ctx.instruction, SCENE_RULES, PARAGRAPH_CONTRACT].filter(Boolean).join("\n\n"),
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
  onReason?: (reasonDelta: string) => void,
  signal?: AbortSignal
): Promise<WriterResult> {
  const ctx = loadCtx(chapterId, instruction, style);
  const hay = [
    ctx.ch.summary ?? "",
    ...ctx.points.flatMap((p) => [p.summary, p.goal, p.obstacle, p.cost, p.hook, p.payoff, p.pov])
  ].filter(Boolean).join(" ");
  const castBlock = sceneCharactersBlock(ctx.ch.story_id, hay, 3000, false);
  const messages = buildMessages(ctx, castBlock || "（本章未点名出场人物卡）");
  // 推理型模型（GLM-5.3-flash / deepseek 等）会先大量思考再出正文：
  // 思维 token 也占 max_tokens，预算不足时正文为空 → 自动翻倍预算重试一次（封顶 65536）
  const baseBudget = getFeatureMaxTokens("writer");
  let budget = baseBudget;
  let raw = "";
  let paras: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const o = { temperature: getFeatureTemperature("writer"), maxTokens: budget, signal };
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
  style?: string,
  signal?: AbortSignal
): Promise<WriterResult> {
  return generateChapterDraftStreamed(client, chapterId, instruction, style, undefined, undefined, undefined, signal);
}

function pointSeqOf(points: { id: string; seq: number }[], id: string): number {
  return points.find((p) => p.id === id)?.seq ?? 0;
}
