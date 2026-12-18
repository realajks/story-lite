import fs from "node:fs";
import path from "node:path";
import {
  storyDir, writeJSON, readJSON, withWriteLock, chapterDirById
} from "./storage.js";
import { uid } from "../db/index.js";
import { AIClient, type ChatMessage } from "../ai/client.js";
import { detailUserPrompt } from "../prompts/detail.js";
import { chapterCardPrompt, chapterCardSystemPrompt, CARD_ENDING_TYPES, CARD_INFO_MODES, type ChapterCard } from "../prompts/detailCard.js";
import { getChapter, getChapters, getChaptersByVolume, getVolume, getVolumes } from "./outline.js";
import { getStory, listStories } from "./story.js";
import { getFeatureMaxTokens } from "./settings.js";
import { openForeshadowLines, syncFromPlotPoints, purgeForeshadowsOfPlotPoints } from "./foreshadow.js";
import { syncFromDetail, removeChapterOutlineEvents, storylineLinesForPrompt, getStoryline, activeInVolume, storylineRoleHintText } from "./storylines.js";
import { lockedDigestBlock } from "./proseDigest.js";
import { planningCharactersBlock } from "./characters.js";
import { canonicalizePlotTag } from "./plotTags.js";
import { getChapterContent } from "./content.js";
import { stripHtml } from "../review/stats.js";
import { readSkill } from "../skills/skills.js";

export interface PlotPointRow {
  id: string;
  story_id: string;
  chapter_id: string;
  seq: number;
  function: string;
  summary: string;
  word_estimate: number;
  crosses_chapter: number;
  carried_from: number;
  status: "draft" | "confirmed";
  created_at: number;
  /** 写法模式（通用透传）：由细纲方法论套声明的执行阶段（如 撩拨/峰值/余韵…），成章时触发对应写法规程；代码不校验值域 */
  mode?: string;
  /** 本剧情点推进的故事线 id 列表（多线规划；可 1 条或多条，过渡/铺垫可空） */
  lines?: string[];
  /** 所属幕（1/2/3；细纲分幕结构，供成章控制篇幅节奏） */
  act?: number;
  /** 这一拍谁的什么诉求（要拿到/逼出/掩盖/拖住什么） */
  goal?: string;
  /** 谁用什么挡（人的主动施压或制度硬约束；成章据此写对抗） */
  obstacle?: string;
  /** 这一拍结束谁付出了什么（钱/脸/人/退路/时间/把柄） */
  cost?: string;
  /** 强度 1–5（1 过场 / 2 铺垫 / 3 常规交锋 / 4 强峰不可逆 / 5 卷级爆发） */
  intensity?: number;
  /** 章末钩子（仅最后一拍；威胁/损失/承诺之一） */
  hook?: string;
  /** 本点兑现的读者回报（照抄策划卡上那一条） */
  payoff?: string;
  /** 本章中点反转是否落在本点 */
  midpoint?: number;
  /** 这一拍跟随的视角人物（群像多视角用；空=跟随主 POV） */
  pov?: string;
  /** 本拍必须出现/被使用或改变的物件、声音（从场次锚点/策划卡并入） */
  props?: string[];
  /** 本拍最小地点锚点（从场次/事件并入） */
  where?: string;
  /** 设计稿环节名（导入时保留，导出可还原） */
  import_title?: string;
  /** 设计稿「应该写的内容」（导出/成章参考） */
  should_write?: string[];
  /** 设计稿「意义 / 作用」 */
  meaning?: string[];
  /** 设计稿「细节提示」（含禁令） */
  detail_tips?: string[];
}

/** 一场戏：成章的写作单元（地点/走位/入场画面/情绪落点都在这里） */
export interface ChapterBriefScene {
  seq: number;
  /** 场名（4–8 字） */
  name: string;
  /** 地点 */
  location: string;
  /** 时间（承接上一章，如"当天傍晚""接上一场十分钟后"） */
  time: string;
  /** 本场在场人 */
  cast: string[];
  /** 本场视角人物 */
  pov: string;
  /** 戏眼：谁要什么 → 谁用什么挡 → 这场结束时什么变了 */
  spine: string;
  /** 入场画面：空间里的具体东西/声音 + 人物站位（不许从对话开始） */
  entrance: string;
  /** 三个锚点（道具/动作/声音） */
  anchors: string[];
  /** 情绪轨迹：从什么到什么，靠哪个动作/物件完成 */
  emotion: string;
  /** 出场画面/停在哪 */
  exit: string;
  /** 承接上一场：上一场留下的结果/问题/物件/情绪 -> 如何触发进入本场（可选；第一场为空） */
  transition_from_prev?: string;
  /** 实写（dramatize）或虚写带过（summary） */
  mode: "dramatize" | "summary";
  /** 参考字数（不参与成章分配） */
  words?: number;
}

/** 本章硬性规格 + 场次 + 出场人物 + 专属要求（detail-brief.json；旧数据无此文件则视为未生成） */
export interface ChapterBrief {
  /** 一句话本章（可选） */
  logline?: string;
  /** 叙事视角方案（单视角=视角名；群像=主POV/次POV/切换点） */
  pov: string;
  /** 核心基调 */
  tone: string;
  /** 目标字数区间（服务端按章目标字数计算，不取 AI 值） */
  word_range: { min: number; max: number };
  /** 本章情绪任务：读者读完该留下什么感觉 + 最该被扎一下的瞬间 */
  emotional_task?: string;
  /** 叙事切口：从哪一刻进入、第一句给什么 */
  entry?: string;
  /** 场次表（2–4 场；成章按场写，不按事件顺序报幕） */
  scenes?: ChapterBriefScene[];
  /** 分幕结构（旧结构，保留兼容；新数据由场次推导） */
  acts: { name: string; target_words: number; purpose: string; scenes: string }[];
  /** 出场人物与当前状态 */
  cast: { name: string; state: string; want?: string; style?: string }[];
  /** 本章必须写到的具体细节 */
  must_include: string[];
  /** 本章绝对禁止出现的情节 */
  forbidden: string[];
  /** 扩写策略（如何撑足篇幅） */
  expansion: string;
  /** 结尾定格画面/悬念 */
  ending_image?: string;
  /** 本章强度曲线（3–6 个 1–5 的整数，成章据此分配笔墨） */
  intensity_curve?: number[];
  /** 本章策划卡（价值轴/目标/赌注/回报/结尾类型/信息差/中点） */
  card?: ChapterCard;
  generated_at?: number;
  /** 最近一次手动编辑时间 */
  edited_at?: number;
}

// 卷/章子目录布局：细纲落在 卷N/第M章/detail.json，内容是 PlotPointRow[]（单章一份，无聚合 map）。

/** 章目录下的细纲文件路径（章不存在则 null） */
function detailFileForChapter(chapterId: string): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  return cDir ? path.join(cDir, "detail.json") : null;
}

function readChapterRows(chapterId: string): PlotPointRow[] {
  const file = detailFileForChapter(chapterId);
  if (!file) return [];
  return readJSON<PlotPointRow[]>(file, []) ?? [];
}

function writeChapterRows(chapterId: string, rows: PlotPointRow[]): void {
  const file = detailFileForChapter(chapterId);
  if (!file) return;
  writeJSON(file, rows);
}

/** 章目录下的"本章规格"文件（detail-brief.json） */
function briefFileForChapter(chapterId: string): string | null {
  const detailFile = detailFileForChapter(chapterId);
  return detailFile ? path.join(path.dirname(detailFile), "detail-brief.json") : null;
}

/** 旧分幕 → 场次（兼容读取；旧数据的 scenes 文本当作入场画面） */
export function actsToScenes(acts: ChapterBrief["acts"]): ChapterBriefScene[] {
  return (acts ?? []).map((a, i) => ({
    seq: i + 1,
    name: a.name || `第${i + 1}场`,
    location: "",
    time: "",
    cast: [],
    pov: "",
    spine: a.purpose || "",
    entrance: a.scenes || "",
    anchors: [],
    emotion: "",
    exit: "",
    mode: "dramatize" as const,
    words: a.target_words || undefined
  }));
}

export function getChapterBrief(chapterId: string): ChapterBrief | null {
  const file = briefFileForChapter(chapterId);
  if (!file) return null;
  const b = readJSON<ChapterBrief | null>(file, null);
  if (!b || typeof b !== "object") return null;
  const hasActs = Array.isArray(b.acts);
  const hasScenes = Array.isArray(b.scenes) && b.scenes.length > 0;
  if (!hasActs && !hasScenes) return null;
  // 旧 brief 只有 acts：读时补出场次表，保证成章/UI 拿到统一的场次结构
  if (!hasScenes) b.scenes = actsToScenes(b.acts ?? []);
  if (!hasActs) b.acts = [];
  return b;
}

/** 章目标字数 → 严格区间（下界=目标，上界≈目标+17%，取 50 的整） */
export function wordRangeFor(target: number): { min: number; max: number } {
  const t = Math.max(800, Math.round(Number(target) || 3000));
  const max = Math.max(t + 300, Math.round((t * 1.17) / 50) * 50);
  return { min: t, max };
}

function briefStr(v: unknown, max = 300): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function briefStrList(v: unknown, maxItems = 6, maxLen = 200): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === "string" ? x.trim().slice(0, maxLen) : ""))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** 场次归一：最多 4 场；缺场次时用旧 acts 兜底（旧数据也能被新成章流程消费） */
function normalizeScenes(raw: unknown, acts: ChapterBrief["acts"]): ChapterBriefScene[] {
  const list = Array.isArray(raw) ? raw : [];
  const out = list
    .map((s, i) => {
      const o = s && typeof s === "object" ? s as Record<string, unknown> : {};
      const words = Number(o.words);
      return {
        seq: i + 1,
        name: briefStr(o.name, 30) || `第${i + 1}场`,
        location: briefStr(o.location, 60),
        time: briefStr(o.time, 40),
        cast: briefStrList(o.cast, 6, 20),
        pov: briefStr(o.pov, 40),
        spine: briefStr(o.spine, 240),
        entrance: briefStr(o.entrance, 500),
        anchors: briefStrList(o.anchors, 4, 120),
        emotion: briefStr(o.emotion, 200),
        exit: briefStr(o.exit, 300),
        transition_from_prev: briefStr(o.transition_from_prev, 500) || undefined,
        mode: (o.mode === "summary" ? "summary" : "dramatize") as "summary" | "dramatize",
        words: Number.isFinite(words) && words > 0 ? Math.round(words) : undefined
      };
    })
    .filter((s) => s.spine || s.entrance || s.location)
    .slice(0, 4);
  if (out.length) return out;
  return acts.length ? actsToScenes(acts) : [];
}

/** AI brief 归一化；场次与旧分幕互相兜底（保证成章总能拿到可用的写作单元） */
function normalizeBrief(raw: unknown, range: { min: number; max: number }): ChapterBrief {
  const src = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const actsRaw = Array.isArray(src.acts) ? src.acts : [];
  const acts = actsRaw
    .map((a) => {
      const o = a && typeof a === "object" ? a as Record<string, unknown> : {};
      const target = Number(o.target_words);
      return {
        name: briefStr(o.name, 20) || "幕",
        target_words: Number.isFinite(target) && target > 0 ? Math.round(target) : 0,
        purpose: briefStr(o.purpose, 200),
        scenes: briefStr(o.scenes, 600)
      };
    })
    .filter((a) => a.purpose || a.scenes)
    .slice(0, 4);

  const scenes = normalizeScenes(src.scenes, acts);

  // 场次是新结构的主载体；旧 acts 缺失时由场次反推，保证导出/旧 UI 仍可读
  let finalActs = acts;
  if (finalActs.length < 2 && scenes.length) {
    const per = Math.round(((range.min + range.max) / 2) / scenes.length);
    finalActs = scenes.map((s) => ({
      name: s.name,
      target_words: s.words && s.words > 0 ? s.words : per,
      purpose: s.spine,
      scenes: [s.entrance, ...s.anchors].filter(Boolean).join("；")
    }));
  }
  if (finalActs.length < 2) {
    const target = Math.round((range.min + range.max) / 2);
    finalActs = [0, 1, 2].map((i) => {
      const part = i === 1 ? 0.5 : 0.25;
      return {
        name: ["第一幕", "第二幕", "第三幕"][i],
        target_words: Math.round(target * part),
        purpose: "",
        scenes: ""
      };
    });
  } else {
    // 幕目标字数缺失时按比例补
    const sum = finalActs.reduce((s, a) => s + a.target_words, 0);
    if (!sum) {
      const target = Math.round((range.min + range.max) / 2);
      finalActs = finalActs.map((a) => ({ ...a, target_words: Math.round(target / finalActs.length) }));
    }
  }

  const castRaw = Array.isArray(src.cast) ? src.cast : [];
  const cast = castRaw
    .map((c) => {
      const o = c && typeof c === "object" ? c as Record<string, unknown> : {};
      return {
        name: briefStr(o.name, 40),
        state: briefStr(o.state, 200),
        want: briefStr(o.want, 160) || undefined,
        style: briefStr(o.style, 120) || undefined
      };
    })
    .filter((c) => c.name)
    .slice(0, 8);

  return {
    logline: briefStr(src.logline, 160) || undefined,
    pov: briefStr(src.pov, 300),
    tone: briefStr(src.tone, 120),
    word_range: range,
    emotional_task: briefStr(src.emotional_task, 300) || undefined,
    entry: briefStr(src.entry, 200) || undefined,
    scenes: scenes.length ? scenes : undefined,
    acts: finalActs,
    cast,
    must_include: briefStrList(src.must_include, 6, 200),
    forbidden: briefStrList(src.forbidden, 6, 200),
    expansion: briefStr(src.expansion, 500),
    ending_image: briefStr(src.ending_image, 200) || undefined,
    intensity_curve: normalizeIntensityCurve(src.intensity_curve),
    card: normalizeChapterCard(src.card) ?? undefined
  };
}

/** 按剧情点 id 找到所属章（story_id + chapter_id 都记在行上） */
function locateRow(id: string): { row: PlotPointRow; chapterId: string } | null {
  for (const story of listStories() as { id: string }[]) {
    for (const ch of getChapters(story.id)) {
      const rows = readChapterRows(ch.id);
      const row = rows.find((x) => x.id === id);
      if (row) return { row, chapterId: ch.id };
    }
  }
  return null;
}

/** 写 brief 文件（archiveOld=true 时把旧文件改名 .legacy 留档） */
function persistChapterBrief(chapterId: string, brief: ChapterBrief, archiveOld: boolean): void {
  const file = briefFileForChapter(chapterId);
  if (!file) return;
  const t = Date.now();
  if (archiveOld && fs.existsSync(file)) {
    try {
      fs.renameSync(file, `${file}.legacy-${t}`);
    } catch (e) {
      console.error(`[detail] 本章规格留档失败 ${file}:`, (e as Error).message);
    }
  }
  writeJSON(file, { ...brief, generated_at: brief.generated_at ?? t });
}

// ===== 查询 =====

export function getPlotPoints(chapterId: string): PlotPointRow[] {
  return readChapterRows(chapterId);
}

export function getPlotPoint(id: string): PlotPointRow | null {
  return locateRow(id)?.row ?? null;
}

export interface DetailAIResult {
  /** 本章硬性规格/分幕/出场人物/专属要求（新提示词要求；旧模型可能缺省） */
  brief?: {
    logline?: string;
    pov?: string;
    tone?: string;
    emotional_task?: string;
    entry?: string;
    scenes?: {
      name?: string;
      location?: string;
      time?: string;
      cast?: string[];
      pov?: string;
      spine?: string;
      entrance?: string;
      anchors?: string[];
      emotion?: string;
      exit?: string;
      mode?: string;
      words?: number;
    }[];
    acts?: { name?: string; target_words?: number; purpose?: string; scenes?: string }[];
    cast?: { name?: string; state?: string; want?: string; style?: string }[];
    must_include?: string[];
    forbidden?: string[];
    expansion?: string;
    ending_image?: string;
    intensity_curve?: number[];
  };
  plot_points?: {
    seq?: number;
    function?: string;
    summary?: string;
    word_estimate?: number;
    crosses_chapter?: boolean;
    foreshadow?: boolean;          // 新埋设伏笔
    foreshadow_note?: string;      // 伏笔说明（缺省用 summary）
    resolves_foreshadow?: string[]; // 回收的已有伏笔 id 列表
    mode?: string;                 // 写法模式（通用透传，值域由细纲方法论套声明；代码不校验）
    lines?: string[];              // 本剧情点推进的故事线 id（1 条或多条；过渡/铺垫可空）
    act?: number;                  // 所属幕（1/2/3）
    goal?: string;                 // 这一拍谁的什么诉求
    obstacle?: string;             // 谁用什么挡（人的主动施压/制度硬约束）
    cost?: string;                 // 这一拍谁付出了什么
    intensity?: number;            // 强度 1–5
    hook?: string;                 // 章末钩子（仅最后一拍）
    payoff?: string;               // 本点兑现的读者回报（照抄策划卡）
    midpoint?: boolean;            // 本章中点反转是否落在本点
    pov?: string;                  // 这一拍跟随的视角人物（群像多视角用）
  }[];
  cross_chapter_note?: string;
  /** 各线在本章的进展（每线一条一句话），用于故事线进度打底 */
  storylines_progress?: { line_id?: string; summary?: string }[];
  /** 强度校验未通过时的说明（已照常落库，作者可据此重生成或手改） */
  audit_warnings?: string[];
  /** 策划卡校验未通过项（卡已照常落库） */
  card_warnings?: string[];
}

function cardCorrection(errs: string[]): string {
  return `上一版策划卡未通过校验：
${errs.map((e) => `- ${e}`).join("\n")}

请重新输出完整 JSON（不要解释）：把每一项都写成具体的人、事、代价；价值轴必须是一对真正对立的价值；回报必须写「类型：具体内容」；结尾类型要与章节属性一致。`;
}

/** 第一段调用：生成本章策划卡并落库（brief.card）。失败时抛错，由调用方回落到无卡生成 */
export async function generateChapterCard(
  client: AIClient,
  storyId: string,
  chapterId: string,
  opts?: { signal?: AbortSignal; userIntent?: string }
): Promise<{ card: ChapterCard; warnings: string[] }> {
  const { signal, userIntent } = opts ?? {};
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  const volume = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  const prevChapter = findPrevChapter(storyId, chapter);
  const prevCard = prevChapter ? getChapterBrief(prevChapter.id)?.card ?? null : null;

  const base = chapterCardPrompt({
    story,
    chapter: {
      chapterNo: chapter.chapter_no,
      title: chapter.title,
      attributes: chapter.attributes ?? [],
      summary: chapter.summary ?? "",
      wordTarget: Number(chapter.word_target) || 3000,
      valueFrom: chapter.value_from,
      valueTo: chapter.value_to,
      turn: chapter.turn,
      cost: chapter.cost,
      hook: chapter.hook,
      beatRole: chapter.beat_role,
      conflictForm: chapter.conflict_form
    },
    volumeTheme: volume?.theme ?? "",
    volumeSummary: volume?.summary ?? "",
    volumePos: volume ? { index: chapter.chapter_no, total: Math.max(volume.chapters.length, chapter.chapter_no) } : null,
    prevChapter: prevChapter
      ? { chapterNo: prevChapter.chapter_no, title: prevChapter.title, summary: prevChapter.summary ?? "", card: prevCard }
      : null,
    openForeshadows: openForeshadowLines(storyId),
    castBlock: planningCharactersBlock(storyId)
  });
  const userContent = userIntent?.trim()
    ? `${base}\n\n## 用户的想法（最高优先级，必须优先采纳）\n${userIntent.trim()}`
    : base;
  const messages: ChatMessage[] = [
    { role: "system", content: `${readSkill("planner")}\n\n${chapterCardSystemPrompt()}` },
    { role: "user", content: userContent }
  ];

  // 第一次调用：解析失败（模型输出被截断/夹带解释）时，用更严格的指令再试一次
  let card: ChapterCard | null = null;
  for (let attempt = 0; attempt < 2 && !card; attempt += 1) {
    const retrySuffix = attempt === 0
      ? ""
      : "\n\n上一次输出无法解析。请只输出一个合法 JSON 对象：不要代码块、不要解释、不要前后缀文字，字符串内不要出现换行。";
    try {
      card = normalizeChapterCard(await client.chatJSON<Record<string, unknown>>(
        [...messages, ...(retrySuffix ? [{ role: "user" as const, content: retrySuffix }] : [])],
        { signal, maxTokens: getFeatureMaxTokens("planner") }
      ));
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn(`[detail] 策划卡第 ${attempt + 1} 次解析失败：${(e as Error).message}`);
    }
  }
  if (!card) throw new Error("AI 未返回可用的章节策划卡");
  let warnings = auditCard(card, chapter.attributes ?? []);
  if (warnings.length) {
    try {
      const retried = normalizeChapterCard(await client.chatJSON<Record<string, unknown>>(
        [...messages, { role: "user", content: cardCorrection(warnings) }],
        { signal, maxTokens: getFeatureMaxTokens("planner") }
      ));
      if (retried) {
        warnings = auditCard(retried, chapter.attributes ?? []);
        card = retried;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn(`[detail] 策划卡重试失败，保留第一版：${(e as Error).message}`);
    }
  }
  card = { ...card, generated_at: Date.now() };
  saveChapterBrief(chapterId, { card });
  return { card, warnings };
}

/** 生成单章细纲。自动检测上一章是否有跨章剧情点需要承接。detailMethod 可临时覆盖故事默认的细纲方法论套 */
export async function generateChapterDetail(
  client: AIClient,
  storyId: string,
  chapterId: string,
  opts?: { signal?: AbortSignal; userIntent?: string; detailMethod?: string; regenerateCard?: boolean }
): Promise<DetailAIResult> {
  const { signal, userIntent, detailMethod } = opts ?? {};
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  // 单章临时覆盖细纲方法论（不落库，仅本次生效）
  const effStory = detailMethod && detailMethod !== story.detail_method
    ? { ...story, detail_method: detailMethod }
    : story;

  const prevChapter = findPrevChapter(storyId, chapter);
  const carried = prevChapter ? getCarriedPlotPoint(prevChapter.id) : null;

  const volume = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  // 上下文现算（修法B）：不再读大纲生成时的快照；伏笔清单实时取
  const openForeshadows = openForeshadowLines(storyId);
  // 本章硬性规格：字数区间 + 三幕目标字数（25% / 50% / 25%）
  const wordRange = wordRangeFor(Number(chapter.word_target) || 3000);
  const act1 = Math.round(wordRange.min * 0.25);
  const act2 = Math.round(wordRange.min * 0.5);
  const actTargets = [act1, act2, Math.max(0, wordRange.min - act1 - act2)];
  // 上一章的视角/基调：保证全书叙事视角与基调连续
  const prevBrief = prevChapter ? getChapterBrief(prevChapter.id) : null;
  // 上一章正文结尾：接势能（不只是接事件）；没有正文时为空
  const prevTail = prevChapter ? previousChapterTailText(prevChapter.id, 800) : "";

  // 第一段：策划卡（没有卡或要求重出时先出卡；卡失败不阻断细纲，只不过回到无卡模式）
  let card = getChapterBrief(chapterId)?.card ?? null;
  let cardWarnings: string[] = [];
  if (!card || opts?.regenerateCard) {
    try {
      const made = await generateChapterCard(client, storyId, chapterId, { signal, userIntent });
      card = made.card;
      cardWarnings = made.warnings;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn(`[detail] 策划卡生成失败，按无卡模式继续：${(e as Error).message}`);
      cardWarnings = [`策划卡未生成（${(e as Error).message}），本次细纲按无卡模式生成；可稍后点「重出策划卡」`];
    }
  }

  // 故事线块（多线规划）：本章推进线（章纲 lines 标注）+ 活跃于本卷的故事线
  let storylineBlock = "";
  const slText = storylineLinesForPrompt(storyId, volume?.vol_no);
  if (slText) {
    // 章纲标注的线也按"活跃于本章所在卷"复核：线被更早卷收束后，旧章纲残留的 lines 不再要求推进
    const chVolNo = volume?.vol_no ?? 1;
    const chLineIds = (chapter.lines ?? []).filter((id) => {
      const sl = getStoryline(storyId, id);
      return !!sl && activeInVolume(sl, chVolNo);
    });
    const chLineTxt = chLineIds.length
      ? chLineIds.map((id) => getStoryline(storyId, id)!.name).join("、")
      : "（本章章纲未标注推进线；如本章确有某线剧情请从全集挑选并标注，纯过渡/衔接章可不推进任何线）";
    storylineBlock = `## 故事线（多线规划，围绕它们推演本章）\n${slText}\n\n- 本章应推进的故事线（章纲标注，必须逐条落实）：${chLineTxt}\n每条被推进的线：至少一个剧情点 lines 含其 id（可多点推进同线，可单点交汇多线），并在顶层 storylines_progress 给一句话进展。`;
    const roleHint = storylineRoleHintText(storyId, chVolNo);
    if (roleHint) storylineBlock += roleHint;
  }

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `${readSkill("planner")}\n\n你是一位资深小说细纲规划师。你只负责章节细纲（章内剧情点），绝不写正文。`
    },
    {
      role: "user",
      content: detailUserPrompt({
        story: effStory,
        brief: "",
        chapter: {
          chapterNo: chapter.chapter_no,
          title: chapter.title,
          attributes: chapter.attributes,
          summary: chapter.summary,
          wordTarget: chapter.word_target,
          lines: chapter.lines,
          readerEmotion: chapter.reader_emotion,
          emotionLevel: chapter.emotion_level,
          emotionArc: chapter.emotion_arc
        },
        prevChapter: prevChapter
          ? {
              chapterNo: prevChapter.chapter_no,
              title: prevChapter.title,
              attributes: prevChapter.attributes,
              summary: prevChapter.summary,
              wordTarget: prevChapter.word_target,
              lines: prevChapter.lines
            }
          : null,
        carriedPlotPoint: carried,
        volumeTheme: volume?.theme ?? "",
        volumeSummary: volume?.summary ?? "",
        volumePos: volume
          ? { index: chapter.chapter_no, total: Math.max(volume.chapters.length, chapter.chapter_no) }
          : null,
        wordRange,
        actTargets,
        prevTail,
        prevBrief: prevBrief ? { pov: prevBrief.pov, tone: prevBrief.tone } : null,
        openForeshadows,
        plan: planOf(chapter),
        storylineBlock,
        card
      }, userIntent)
    }
  ];

  const castBlock = planningCharactersBlock(storyId);
  if (castBlock && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，设计剧情点须贴合人物设定）\n${castBlock}` };
  }
  // 已锁定定稿章账本：本章若位于已写定稿之后，承接它们（不得重写已写内容）
  const lockedBlockCh = lockedDigestBlock(storyId, volume?.vol_no, 3000);
  if (lockedBlockCh && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n${lockedBlockCh}` };
  }
  const result = await client.chatJSON<DetailAIResult>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });
  if (!Array.isArray(result.plot_points) || result.plot_points.length === 0) {
    throw new Error("AI 未返回剧情点");
  }
  for (const p of result.plot_points) {
    if (p && typeof p.function === "string") p.function = canonicalizePlotTag(p.function);
  }
  // 强度 + 卡落点校验：不通过则带着问题清单重试一次；仍不通过也照常落库，只回传警告（不阻断作者）
  const warnings = auditDetail(result, chapter.attributes, card);
  let finalResult: DetailAIResult = result;
  if (warnings.length) {
    console.warn(`[detail] 章节 ${chapter.chapter_no} 细纲校验未通过，重试一次：`, warnings);
    try {
      const retried = await client.chatJSON<DetailAIResult>(
        [...messages, { role: "user", content: detailAuditCorrection(warnings) }],
        { signal, maxTokens: getFeatureMaxTokens("planner") }
      );
      if (Array.isArray(retried.plot_points) && retried.plot_points.length > 0) {
        for (const p of retried.plot_points) {
          if (p && typeof p.function === "string") p.function = canonicalizePlotTag(p.function);
        }
        const still = auditDetail(retried, chapter.attributes, card);
        finalResult = still.length ? { ...retried, audit_warnings: still } : retried;
      } else {
        finalResult = { ...result, audit_warnings: warnings };
      }
    } catch (e) {
      // 重试失败（超时/取消/解析失败）不影响第一版落库
      if (signal?.aborted) throw e;
      console.warn(`[detail] 校验重试失败，保留第一版：${(e as Error).message}`);
      finalResult = { ...result, audit_warnings: warnings };
    }
  }
  if (cardWarnings.length) finalResult = { ...finalResult, card_warnings: cardWarnings };
  await persistPlotPoints(storyId, chapterId, finalResult, carried ? true : false, wordRange);
  return finalResult;
}

// ===== 设计稿导入：直接写入细纲 + 规格（保留环节原文，便于导出） =====

export interface ImportedDetailPoint {
  /** 设计稿环节名 */
  title: string;
  function: string;
  summary: string;
  word_estimate: number;
  /** 所属幕（由分幕字数配比推算） */
  act?: number;
  should_write: string[];
  meaning: string[];
  detail_tips: string[];
}

/** 用设计稿导入的剧情点整章覆盖写入（旧 detail.json / detail-brief.json 留档） */
export function saveImportedChapterDetail(
  storyId: string,
  chapterId: string,
  points: ImportedDetailPoint[],
  brief: ChapterBrief | null
): void {
  const rows: PlotPointRow[] = points.map((p, i) => ({
    id: uid("pp"),
    story_id: storyId,
    chapter_id: chapterId,
    seq: i + 1,
    function: p.function,
    summary: p.summary,
    word_estimate: p.word_estimate,
    crosses_chapter: 0,
    carried_from: 0,
    status: "draft",
    created_at: Date.now(),
    act: p.act,
    import_title: p.title || undefined,
    should_write: p.should_write.length ? p.should_write : undefined,
    meaning: p.meaning.length ? p.meaning : undefined,
    detail_tips: p.detail_tips.length ? p.detail_tips : undefined
  }));
  const file = detailFileForChapter(chapterId);
  const t = Date.now();
  if (file && fs.existsSync(file)) {
    try { fs.renameSync(file, `${file}.legacy-${t}`); } catch (e) { console.error("[detail] 旧细纲留档失败:", (e as Error).message); }
  }
  writeChapterRows(chapterId, rows);
  if (brief) persistChapterBrief(chapterId, brief, true);
}

/** 手动保存/编辑本章规格（不触发 AI；不改剧情点） */
export function saveChapterBrief(chapterId: string, input: Partial<ChapterBrief>): ChapterBrief | null {
  const chapter = getChapter(chapterId);
  if (!chapter) return null;
  const cur = getChapterBrief(chapterId);
  const fallback = wordRangeFor(Number(chapter.word_target) || 3000);
  const rawRange = input.word_range;
  let range = cur?.word_range ?? fallback;
  if (rawRange && Number(rawRange.min) > 0 && Number(rawRange.max) > Number(rawRange.min)) {
    const min = Math.max(200, Math.round(Number(rawRange.min)));
    const max = Math.min(20000, Math.max(min + 100, Math.round(Number(rawRange.max))));
    range = { min, max };
  }
  const merged = { ...(cur ?? {}), ...input } as Record<string, unknown>;
  const brief = normalizeBrief(merged, range);
  brief.word_range = range;
  brief.generated_at = cur?.generated_at ?? Date.now();
  brief.edited_at = Date.now();
  const file = briefFileForChapter(chapterId);
  if (!file) return null;
  writeJSON(file, brief);
  return brief;
}

/** 上一章正文结尾（纯文本，最多 maxChars 字）；没有正文时返回空串 */
function previousChapterTailText(chapterId: string, maxChars = 800): string {
  const c = getChapterContent(chapterId);
  const text = c ? (c.user_version || c.ai_draft || "") : "";
  return stripHtml(text).replace(/\s+\n/g, "\n").trim().slice(-maxChars).trim();
}

/** 强峰功能词：与细纲提示词里的稳定词表一致 */
const PEAK_FUNCTIONS = new Set(["冲突", "转折", "反转", "高潮", "决战"]);

/** 强度值归一：只接受 1–5 的整数，其余返回 undefined（旧数据/AI 乱填时不污染统计） */
function clampIntensity(value: unknown): number | undefined {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : undefined;
}

function cardStr(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 策划卡归一：字段缺失也能安全落库；完全没有目标/价值轴时视为没卡 */
export function normalizeChapterCard(raw: unknown): ChapterCard | null {
  const o = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
  if (!o) return null;
  const stakes = (o.stakes && typeof o.stakes === "object" ? o.stakes : {}) as Record<string, unknown>;
  const value = (o.value && typeof o.value === "object" ? o.value : {}) as Record<string, unknown>;
  const hook = (o.opening_hook && typeof o.opening_hook === "object" ? o.opening_hook : {}) as Record<string, unknown>;
  const ending = (o.ending && typeof o.ending === "object" ? o.ending : {}) as Record<string, unknown>;
  const card: ChapterCard = {
    role: cardStr(o.role, 60),
    goal: cardStr(o.goal, 200),
    stakes: {
      personal: cardStr(stakes.personal, 160) || undefined,
      relational: cardStr(stakes.relational, 160) || undefined,
      mainline: cardStr(stakes.mainline, 160) || undefined
    },
    value: { from: cardStr(value.from, 40), to: cardStr(value.to, 40) },
    opening_hook: { type: cardStr(hook.type, 20), text: cardStr(hook.text, 200) },
    payoff: Array.isArray(o.payoff)
      ? o.payoff.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 160)).slice(0, 3)
      : [],
    ending: { type: cardStr(ending.type, 20), text: cardStr(ending.text, 200) },
    opposition: Array.isArray(o.opposition)
      ? o.opposition.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 20)).slice(0, 4)
      : [],
    info_mode: cardStr(o.info_mode, 20),
    midpoint: cardStr(o.midpoint, 200),
    generated_at: typeof o.generated_at === "number" ? o.generated_at : undefined,
    edited_at: typeof o.edited_at === "number" ? o.edited_at : undefined
  };
  return card.goal || card.value.from ? card : null;
}

/** 策划卡校验：目标/价值轴/回报/结尾类型/信息差/中点，任意一项空泛就重出 */
function auditCard(card: ChapterCard, attributes: readonly string[] = []): string[] {
  const errs: string[] = [];
  if (!card.role) errs.push("role 未填（推进主线 / 人物弧光 / 过渡关系）");
  if (!card.goal) errs.push("goal（即时目标）未填");
  if (!card.value.from || !card.value.to) errs.push("价值轴 from/to 未填");
  else if (card.value.from === card.value.to) errs.push("价值轴 from 与 to 相同（等于没变化）");
  if (!card.payoff.length) errs.push("payoff（读者回报）至少一项");
  const vague = card.payoff.filter((p) => p.length < 8 || !/[：:]/.test(p));
  if (vague.length) errs.push(`回报太笼统或没写类型：${vague.join("；")}`);
  if (!(CARD_ENDING_TYPES as readonly string[]).includes(card.ending.type)) errs.push(`ending.type 必须是 ${CARD_ENDING_TYPES.join(" / ")}`);
  if (!card.ending.text) errs.push("ending.text 未填");
  const soft = attributes.some((a) => a === "情怀" || a === "群像" || a === "收尾");
  if (soft && card.ending.type !== "平稳收束") errs.push("情怀/群像/收尾章建议用「平稳收束」，不要硬安悬崖");
  if (!card.opposition.length) errs.push("opposition（对抗力量）至少一项");
  if (!(CARD_INFO_MODES as readonly string[]).includes(card.info_mode)) errs.push(`info_mode 必须是 ${CARD_INFO_MODES.join(" / ")}`);
  if (!card.midpoint) errs.push("midpoint（中点反转）未填");
  return errs;
}

/** 强度曲线归一：3–8 个 1–5 的整数；不足 3 个视为没给 */
function normalizeIntensityCurve(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const curve = value.map((v) => clampIntensity(v)).filter((v): v is number => v !== undefined).slice(0, 8);
  return curve.length >= 3 ? curve : undefined;
}

/**
 * 强度校验（不拦生成，只决定是否重试一次）：强峰、钩子、交锋三件套、连续同功能、均值。
 * 过渡/铺垫章放宽强峰与均值，但仍要求一个 3 级以上的"暗流"。
 */
function auditDetail(result: DetailAIResult, attributes: readonly string[] = [], card?: ChapterCard | null): string[] {
  const pts = result.plot_points ?? [];
  const soft = attributes.some((a) => a === "过渡" || a === "铺垫");
  const errs: string[] = [];
  const intensities = pts.map((p) => Number(p.intensity) || 0);
  const peak = pts.some((p, i) => intensities[i] >= 4 && PEAK_FUNCTIONS.has(p.function ?? ""));
  const maxIntensity = intensities.reduce((m, v) => Math.max(m, v), 0);
  // 卡上写的是「平稳收束」时，不强制强峰（静章硬安强峰反而假）
  const settle = card?.ending.type === "平稳收束";
  if (!peak && !settle) {
    if (soft) {
      if (maxIntensity < 3) errs.push("过渡/铺垫章也要有一拍 intensity ≥ 3 的暗流（期限/威胁/把柄/损失悬在头顶）");
    } else {
      errs.push("没有任何一拍同时满足 intensity ≥ 4 且 function 属于 冲突/转折/反转/高潮/决战（本章缺少不可逆的强峰）");
    }
  }
  const last = pts[pts.length - 1];
  if (!last || !String(last.hook ?? "").trim()) {
    errs.push(settle
      ? "最后一拍没有收束句（平稳收束章也要一句余韵，不能空着断掉）"
      : "最后一拍没有 hook（章末钩子要写成威胁/损失/承诺之一）；\"信息刷新/回执来了\"不算钩子");
  }
  const incomplete = pts.filter((p) => {
    const lv = Number(p.intensity) || 3;
    if (lv < 3) return false;
    return !String(p.goal ?? "").trim() || !String(p.obstacle ?? "").trim() || !String(p.cost ?? "").trim();
  }).length;
  if (incomplete > 0) errs.push(`${incomplete} 个 intensity ≥ 3 的剧情点缺 goal/obstacle/cost（交锋三件套不完整）`);
  let run = 1;
  for (let i = 1; i < pts.length; i++) {
    run = pts[i].function && pts[i].function === pts[i - 1].function ? run + 1 : 1;
    if (run >= 3) { errs.push("出现连续三拍同一 function（节奏单薄）"); break; }
  }
  const avg = intensities.reduce((s, v) => s + v, 0) / Math.max(1, pts.length);
  if (!soft && !settle && avg < 2.5) errs.push(`全章 intensity 均值 ${avg.toFixed(1)} 偏低（应 ≥ 3）`);
  // 策划卡落点：回报兑现 + 中点位置
  if (card) {
    if (!pts.some((p) => String(p.payoff ?? "").trim())) errs.push("没有任何一拍兑现策划卡上的读者回报（payoff 全空）");
    if (card.midpoint) {
      const idx = pts.findIndex((p) => p.midpoint === true);
      if (idx < 0) errs.push("策划卡有中点反转，但没有一拍标 midpoint: true");
      else {
        const pos = (idx + 1) / Math.max(1, pts.length);
        if (pos < 0.35 || pos > 0.65) errs.push(`中点反转落在第 ${idx + 1}/${pts.length} 拍（${Math.round(pos * 100)}%），应在 40–60% 附近`);
      }
    }
  }
  return errs;
}

function detailAuditCorrection(errs: string[]): string {
  return `上一版细纲未通过强度校验：
${errs.map((e) => `- ${e}`).join("\n")}

请重新输出完整 JSON（不要只输出改动部分，不要解释）：修正上述问题，保留已经成立的人物、伏笔、故事线与场次安排；强峰拍要写出"谁被逼到必须做选择 + 当场兑现的代价"，钩子要写成威胁/损失/承诺。`;
}

/** 查找上一章：同卷前一章；没有则上一卷最后一章；都没有返回 null */
function findPrevChapter(storyId: string, chapter: ReturnType<typeof getChapter>): ReturnType<typeof getChapter> {
  if (!chapter) return null;
  if (chapter.volume_id) {
    const siblings = getChaptersByVolume(chapter.volume_id);
    const idx = siblings.findIndex((c) => c.id === chapter.id);
    if (idx > 0) return siblings[idx - 1];
  }
  // 跨卷（卷内第 1 章）：找前一卷的最后一章（卷内编号后不能按章号大小全书比较）
  const vols = getVolumes(storyId);
  const volIdx = vols.findIndex((v) => v.id === chapter.volume_id);
  if (volIdx > 0) {
    const prevVolChapters = vols[volIdx - 1]?.chapters ?? [];
    if (prevVolChapters.length) return prevVolChapters[prevVolChapters.length - 1];
  }
  return null;
}

/** 上一章最后一个标记为跨章的剧情点描述 */
function getCarriedPlotPoint(prevChapterId: string): string | null {
  const rows = getPlotPoints(prevChapterId);
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  if (!last.crosses_chapter) return null;
  return `【${last.function}】${last.summary}`;
}

async function persistPlotPoints(
  storyId: string,
  chapterId: string,
  result: DetailAIResult,
  hasCarried: boolean,
  wordRange: { min: number; max: number }
): Promise<void> {
  await withWriteLock(() => {
    const t = Date.now();
    const list: PlotPointRow[] = [];
    let seq = 0;
    for (const pp of result.plot_points ?? []) {
      seq += 1;
      list.push({
        id: uid("pp"),
        story_id: storyId,
        chapter_id: chapterId,
        seq,
        function: pp.function ?? "",
        summary: pp.summary ?? "",
        word_estimate: pp.word_estimate ?? 300,
        crosses_chapter: pp.crosses_chapter ? 1 : 0,
        carried_from: seq === 1 && hasCarried ? 1 : 0,
        mode: typeof pp.mode === "string" && pp.mode.trim() ? pp.mode.trim() : undefined,
        lines: Array.isArray(pp.lines) ? pp.lines.filter((x) => typeof x === "string" && x.trim()) : undefined,
        act: Number.isFinite(Number(pp.act)) && Number(pp.act) >= 1 && Number(pp.act) <= 4 ? Math.round(Number(pp.act)) : undefined,
        goal: typeof pp.goal === "string" && pp.goal.trim() ? pp.goal.trim().slice(0, 200) : undefined,
        obstacle: typeof pp.obstacle === "string" && pp.obstacle.trim() ? pp.obstacle.trim().slice(0, 240) : undefined,
        cost: typeof pp.cost === "string" && pp.cost.trim() ? pp.cost.trim().slice(0, 200) : undefined,
        intensity: clampIntensity(pp.intensity),
        hook: typeof pp.hook === "string" && pp.hook.trim() ? pp.hook.trim().slice(0, 200) : undefined,
        payoff: typeof pp.payoff === "string" && pp.payoff.trim() ? pp.payoff.trim().slice(0, 200) : undefined,
        pov: typeof pp.pov === "string" && pp.pov.trim() ? pp.pov.trim().slice(0, 40) : undefined,
        midpoint: pp.midpoint === true ? 1 : undefined,
        status: "draft",
        created_at: t
      });
    }
    // 建议1：AI 重生成前旧细纲留档（与卷/章一致，可回滚）
    // 作废清理：本章旧细纲的剧情点全部作废，挂在旧剧情点上的伏笔删除（避免指向失效剧情点的孤儿）
    const oldRows = readChapterRows(chapterId);
    if (oldRows.length > 0) {
      purgeForeshadowsOfPlotPoints(storyId, chapterId, oldRows.map((r) => r.id));
    }
    // 旧细纲的故事线打底（source=outline）作废重来；正文归纳（source=prose）保留
    if (oldRows.length > 0) removeChapterOutlineEvents(storyId, chapterId);
    const file = detailFileForChapter(chapterId);
    if (file && fs.existsSync(file)) {
      try {
        fs.renameSync(file, `${file}.legacy-${t}`);
      } catch (e) {
        console.error(`[detail] 细纲留档失败 ${file}:`, (e as Error).message);
      }
    }
    writeChapterRows(chapterId, list);

    // 本章规格/分幕：旧文件留档后写入新简报（成章按它控制字数/视角/禁令）
    const briefFile = briefFileForChapter(chapterId);
    // 策划卡是独立一段调用产出的，要在旧文件被改名之前先读出来，否则会被第二段 brief 冲掉
    const keptCard = briefFile ? getChapterBrief(chapterId)?.card : undefined;
    if (briefFile) {
      if (fs.existsSync(briefFile)) {
        try {
          fs.renameSync(briefFile, `${briefFile}.legacy-${t}`);
        } catch (e) {
          console.error(`[detail] 本章规格留档失败 ${briefFile}:`, (e as Error).message);
        }
      }
      const brief = normalizeBrief(result.brief, wordRange);
      if (keptCard) brief.card = keptCard;
      try {
        writeJSON(briefFile, { ...brief, generated_at: t });
      } catch (e) {
        console.error(`[detail] 本章规格写入失败 ${briefFile}:`, (e as Error).message);
      }
    }

    // 伏笔联动（③）：AI 标注的新伏笔建档；resolves_foreshadow 命中 → 追加呼应记录
    const srcs = result.plot_points ?? [];
    syncFromPlotPoints(
      storyId,
      chapterId,
      list.map((row, i) => {
        const src = srcs[i] ?? {};
        return {
          point: { id: row.id, function: row.function, summary: row.summary },
          source: "ai",
          foreshadow: src.foreshadow === true,
          note: src.foreshadow_note,
          resolves: Array.isArray(src.resolves_foreshadow) ? src.resolves_foreshadow : undefined
        };
      })
    );
    // 故事线打底（④）：AI 按本章推进的线输出 storylines_progress → 写入各线事件流
    syncFromDetail(storyId, chapterId, result.storylines_progress ?? []);
  });
}

/** 细纲规划默认值（剧情点数范围 / 单点参考字数） */
export const DEFAULT_DETAIL_PLAN = { min: 6, max: 8, word: 300 } as const;

function planOf(chapter: { detail_plan?: { min?: number; max?: number; word?: number } }): { min: number; max: number; word: number } {
  const p = chapter.detail_plan;
  return {
    min: Number.isFinite(p?.min) && (p?.min ?? 0) > 0 ? p!.min! : DEFAULT_DETAIL_PLAN.min,
    max: Number.isFinite(p?.max) && (p?.max ?? 0) > 0 ? p!.max! : DEFAULT_DETAIL_PLAN.max,
    word: Number.isFinite(p?.word) && (p?.word ?? 0) > 0 ? p!.word! : DEFAULT_DETAIL_PLAN.word
  };
}

// ===== 草稿确认 / 修改 =====

export function confirmChapterDetail(chapterId: string): void {
  const rows = readChapterRows(chapterId);
  if (!rows.length) return;
  for (const pp of rows) pp.status = "confirmed";
  writeChapterRows(chapterId, rows);
}

export interface PlotPointEditExtra {
  foreshadow?: boolean;       // 手动标注：该剧情点是伏笔
  foreshadow_note?: string;   // 伏笔说明（缺省用 summary）
  resolves_foreshadow?: string[]; // 手动标注：回收的已有伏笔 id
}

export function updatePlotPoint(id: string, patch: Partial<PlotPointRow>, extra?: PlotPointEditExtra): PlotPointRow | null {
  const found = locateRow(id);
  if (!found) return null;
  const { row, chapterId } = found;
  Object.assign(row, patch);
  const rows = readChapterRows(chapterId);
  const idx = rows.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  rows[idx] = row;
  writeChapterRows(chapterId, rows);

  // 手动细纲编辑的伏笔联动（建档/取消/呼应）
  if (extra) {
    syncFromPlotPoints(
      row.story_id,
      chapterId,
      [{
        point: { id: row.id, function: row.function, summary: row.summary },
        source: "manual",
        foreshadow: extra.foreshadow === true,
        note: extra.foreshadow_note,
        resolves: Array.isArray(extra.resolves_foreshadow) ? extra.resolves_foreshadow : undefined
      }]
    );
  }
  return { ...row };
}

/** 重排 seq = 数组下标 + 1（插入/移动/删除后保持连续） */
function renumber(rows: PlotPointRow[]): void {
  rows.forEach((r, i) => { r.seq = i + 1; });
}

/**
 * 手动加剧情点：缺省追加到末尾；传 beforePlotPointId 时插入到该剧情点之前。
 * 插入/追加后统一重排 seq（1..N 连续）。
 */
export async function addPlotPoint(chapterId: string, beforePlotPointId?: string): Promise<PlotPointRow> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  return withWriteLock(() => {
    const t = Date.now();
    const pp: PlotPointRow = {
      id: uid("pp"),
      story_id: ch.story_id,
      chapter_id: chapterId,
      seq: 0,
      function: "推进",
      summary: "",
      word_estimate: 300,
      crosses_chapter: 0,
      carried_from: 0,
      status: "draft",
      created_at: t
    };
    const rows = readChapterRows(chapterId);
    let bi = -1;
    if (beforePlotPointId) bi = rows.findIndex((x) => x.id === beforePlotPointId);
    if (bi < 0) rows.push(pp); else rows.splice(bi, 0, pp);
    renumber(rows);
    writeChapterRows(chapterId, rows);
    return pp;
  });
}

/** 上移/下移剧情点（dir=-1 向前移一位；+1 向后移一位）；已在边界时为 noop。返回移动后的行 */
export async function movePlotPoint(id: string, dir: 1 | -1): Promise<PlotPointRow | null> {
  return withWriteLock(() => {
    const found = locateRow(id);
    if (!found) return null;
    const { chapterId } = found;
    const rows = readChapterRows(chapterId);
    const idx = rows.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const to = idx + dir;
    if (to < 0 || to >= rows.length) return rows[idx];
    const [moved] = rows.splice(idx, 1);
    rows.splice(to, 0, moved);
    renumber(rows);
    writeChapterRows(chapterId, rows);
    return rows[to];
  });
}

export function deletePlotPoint(id: string): void {
  const found = locateRow(id);
  if (!found) return;
  const { chapterId } = found;
  const rows = readChapterRows(chapterId).filter((x) => x.id !== id);
  renumber(rows);
  writeChapterRows(chapterId, rows);
}

/** 章节详情视图：章信息 + 剧情点列表 */
export function chapterDetail(chapterId: string): {
  chapter: ReturnType<typeof getChapter>;
  plot_points: PlotPointRow[];
  brief: ChapterBrief | null;
} {
  return {
    chapter: getChapter(chapterId),
    plot_points: getPlotPoints(chapterId),
    brief: getChapterBrief(chapterId)
  };
}

/**
 * 删除一批章节的细纲/审查文件（供外部清理调用）。
 * 卷重生成已改为整章目录留档，一般不再需要；保留导出以备清理语义。
 */
export function deleteChapterDetails(storyId: string, chapterIds: string[]): void {
  const dir = storyDir(storyId);
  if (!dir) return;
  for (const cid of chapterIds) {
    const cDir = chapterDirById(dir, cid);
    if (!cDir) continue;
    for (const f of ["detail.json", "detail-brief.json", "review.json"]) {
      const p = path.join(cDir, f);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          /* 忽略：留档目录里的文件删除失败不影响 */
        }
      }
    }
  }
}

/** 本章细纲最近生成时间（detail.json mtime；无细纲返回 null）——供"设定已改"提示 */
export function detailGeneratedAt(chapterId: string): number | null {
  const files = [detailFileForChapter(chapterId), briefFileForChapter(chapterId)].filter(Boolean) as string[];
  let latest: number | null = null;
  for (const f of files) {
    try {
      if (!fs.existsSync(f)) continue;
      const t = fs.statSync(f).mtimeMs;
      if (latest === null || t > latest) latest = t;
    } catch { /* ignore */ }
  }
  return latest;
}

/** B4 落库：整篇(flow)架构导入剧情点链（按序建行，状态 draft） */
export function setDetailRowsFromImport(
  storyId: string,
  chapterId: string,
  points: { function?: string; summary?: string; word_estimate?: number }[]
): number {
  const ch = getChapter(chapterId);
  if (!ch) return 0;
  const t = Date.now();
  const rows: PlotPointRow[] = points.map((p, i) => ({
    id: uid("pp"),
    story_id: storyId,
    chapter_id: chapterId,
    seq: i + 1,
    function: p.function ?? "推进",
    summary: p.summary ?? "",
    word_estimate: p.word_estimate ?? 300,
    crosses_chapter: 0,
    carried_from: i === 0 ? 0 : 0,
    status: "draft",
    created_at: t
  }));
  writeChapterRows(chapterId, rows);
  return rows.length;
}
