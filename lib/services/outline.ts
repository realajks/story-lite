import fs from "node:fs";
import path from "node:path";
import {
  storyDir, writeJSON, readJSON, withWriteLock,
  listVolumeDirs, listChapterDirs, volumeDirById, chapterDirById
} from "./storage.js";
import { isLegacyLayout, migrateStoryLayout } from "./migrate.js";
import { uid } from "../db/index.js";
import { AIClient, type ChatMessage } from "../ai/client.js";
import {
  outlineSystemPrompt, outlineStructurePrompt, storyBrief, ATTRIBUTE_GUIDE, volumeRegenUserPrompt, volumeDraftPrompt
} from "../prompts/outline.js";
import {
  volumeSynopsisPrompt, volumeSynopsisSystemPrompt,
  type SynopsisBeat, type VolumeSynopsisContext
} from "../prompts/volumeSynopsis.js";
import { getStory, setStoryStatus, saveStoryInternal, listStories, type Story } from "./story.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { planningCharactersBlock, removeChapterEvents, createCharacter, listCharacters } from "./characters.js";
import { listVolumeNotes } from "./notes.js";
import {
  storylineLinesForPrompt, mainlineGapLines,
  removeChapterStorylineEventsMany, purgeAllStorylineEvents,
  resetStorylinesOnFullRegen, removeStorylinesOfVolume,
  storylineRoleHintText
} from "./storylines.js";
import { lockedDigestBlock } from "./proseDigest.js";
import { purgePendingForeshadowsOfChapter } from "./foreshadow.js";

// ===== 卷/章 子目录布局（v0.1 存储改造）=====
//   stories/<故事>/卷N/volume.json          = VolumeRow 去掉 chapters
//   stories/<故事>/卷N/第M章/chapter.json   = ChapterRow（含 id，供目录扫描校验）
//   寻址：扫 卷* / 第*章 目录 + 读元数据 id 匹配；卷章 id 不变，外部引用安全。
/** 章纲事件（事件驱动管线）：只写"发生什么/什么变了"，不写台词与走位 */
export interface ChapterPlanEvent {
  /** 谁做了什么、什么改变了（20–35 字） */
  what: string;
  /** 最小地点锚点（可选，≤10 字） */
  where?: string;
  /** 在场者（可选） */
  who?: string[];
  /** 轻重：重点写透 / 推进 / 过渡带过 / 钩子 */
  weight: "重点" | "推进" | "过渡" | "钩子";
  /** 切视角时填（可选） */
  pov?: string;
  /** 重点事件可选的交锋三件套（各 ≤20 字） */
  goal?: string;
  obstacle?: string;
  cost?: string;
  /** 本章中点反转（可选） */
  midpoint?: boolean;
  /** 必须出现/被使用或改变的物件、声音（0–2 个；只给重点事件） */
  props?: string[];
  /** 读者回报（可选，通常只挂重点事件） */
  payoff?: string;
  /** 旧剧情点细纲的功能标签（过渡/冲突/反转…）；仅从剧情点回退生成时带出，供成章识别 */
  function?: string;
  /** 旧剧情点细纲的强度 1–5；仅从剧情点回退生成时带出 */
  intensity?: number;
  /** 旧剧情点细纲的写法模式（方法论套声明）；仅从剧情点回退生成时带出 */
  mode?: string;
  /** 旧剧情点细纲所属幕；仅从剧情点回退生成时带出 */
  act?: number;
}

/** 三层赌注（从策划卡并入）：谁在赌什么 */
export interface ChapterPlanStakes {
  personal?: string;
  relational?: string;
  mainline?: string;
}

/** 章纲（实验）：卷纲 → 章纲 + 事件表，供事件驱动成章使用 */
export interface ChapterPlan {
  /** 120–180 字，只写因果链；0 引号 */
  summary: string;
  /** 局面从什么变成什么（1 句） */
  turn?: string;
  /** 谁付出什么（1 句） */
  cost?: string;
  /** 章末停在哪（1 句） */
  hook?: string;
  /** 信息差：谁不知道什么（可选，1 句） */
  info_gap?: string;
  /** 三层赌注（可选；从策划卡并入） */
  stakes?: ChapterPlanStakes;
  /** 本章必须出现或改变的道具/声音（可选，3–5 个；跨章复用优先） */
  props?: string[];
  /** 本章视角人物 */
  pov?: string;
  /** 本章推进的卷纲关键节点（可选） */
  beat_ref?: string;
  /** 目标字数（可选；缺省用 chapter.word_target） */
  target_words?: number;
  events: ChapterPlanEvent[];
  generated_at?: number;
  edited_at?: number;
  model?: string;
}

export interface ChapterValidationIssue {
  code: "WORD_LOW" | "WORD_HIGH" | "META" | "QUOTE" | "PARA_SINGLE";
  level: "fail" | "warn";
  message: string;
}

/** 章级体量体检结果（落 chapter.json；正文/目标字数改动后由调用方按 content_at 判断过期） */
export interface ChapterValidation {
  checked_at: number;
  /** 体检时正文的 content.json updated_at */
  content_at: number;
  word_count: number;
  target_words: number;
  pass: boolean;
  issues: ChapterValidationIssue[];
  /** 扩写轮次：成章后为 0，每扩写一次 +1 */
  round: number;
  source: "write" | "batch" | "manual" | "expand";
}

export interface ChapterRow {
  id: string;
  story_id: string;
  volume_id: string;
  chapter_no: number;
  title: string;
  attributes: string[];
  summary: string;
  word_target: number;
  status: "draft" | "confirmed";
  created_at: number;
  updated_at?: number; // 最近一次编辑（供"设定已改"提示）
  detail_plan?: { min?: number; max?: number; word?: number }; // 章级细纲规划（剧情点数范围/单点参考字数）
  /** 本章推进的故事线 id 列表（多线规划；可多条，可能为空） */
  lines?: string[];
  /** 章末钩子（设计稿导入/导出用；正文规划不受影响） */
  hook?: string;
  /** 本章价值轴起点（如「信任」）；章与章之间的节奏靠它交替 */
  value_from?: string;
  /** 本章价值轴终点（如「怀疑」）；必须与 value_from 不同 */
  value_to?: string;
  /** 本章局面变化（一句，必须具体到"从什么到什么"） */
  turn?: string;
  /** 本章代价（谁付出什么） */
  cost?: string;
  /** 本章在卷结构中的功能：建置 / 发展 / 转折 / 中点 / 高潮 / 收束 */
  beat_role?: string;
  /** 章级强度 1–5（4–5 = 强峰；同卷不得连续三章 ≥4） */
  intensity?: number;
  /** 读者主情绪（好奇/期待/紧张/不安/愤怒/心疼/爽/震撼/释然/憋屈…） */
  reader_emotion?: string;
  /** 读者情绪强度 1–10（与冲突强度 intensity 分开看） */
  emotion_level?: number;
  /** 读者情绪走向（如 不安→紧张→松一口气，结尾留钩） */
  emotion_arc?: string;
  /** 本章主冲突形式（会议/文件/传话/审讯/交易/对峙/宴席/家事/舆情…）；相邻章不得相同 */
  conflict_form?: string;
  /** 锁定定稿：用户宣告本章正文/内容为定稿；卷章纲重生成时保留不归档，作为后续规划的事实边界 */
  locked?: boolean;
  /** 定稿归纳产出的章剧情摘要（覆盖式更新；无=尚未运行「📋 定稿归纳」） */
  prose_summary?: string;
  /** 最近一次定稿归纳时间 */
  digested_at?: number;
  /** 章纲（实验管线）；旧数据没有该字段，读旧逻辑时忽略 */
  plan?: ChapterPlan;
  /** 体量体检结果（可选；无表示尚未体检或正文已清空） */
  validation?: ChapterValidation;
}

export interface VolumeRow {
  id: string;
  story_id: string;
  vol_no: number;
  title: string;
  /** 卷内章节范围（每卷从 1 起编号；旧数据可能存全书连续号，读时兼容） */
  chapter_from: number;
  chapter_to: number;
  theme: string;
  summary: string;
  status: "draft" | "confirmed";
  created_at: number;
  updated_at?: number; // 最近一次编辑（供"设定已改"提示）
  chapter_word_target?: number; // 卷级：本卷每章目标字数（AI 展开该卷章节时使用；缺省 3000）
  word_target?: number;         // 卷级：本卷总目标字数（用户设定；展开章纲时按此把握本卷规模）
  chapter_count?: number;       // 卷级：本卷计划章数（用户设定；展开章纲时 AI 优先按此展开）
  /** 卷总纲关键节点（AI 生成/作者确认；供章纲逐条覆盖校验） */
  synopsis_beats?: SynopsisBeat[];
  /** 设计稿里的「本卷功能」原文（导入/导出用） */
  design_function?: string;
  chapters: ChapterRow[];
}

/** volume.json 存 VolumeRow（去掉 chapters 字段） */
type VolumeMeta = Omit<VolumeRow, "chapters">;

// ===== 卷/章 目录读写 =====

function readVolumeRow(volDir: string): VolumeRow | null {
  const meta = readJSON<VolumeMeta>(path.join(volDir, "volume.json"), {} as VolumeMeta);
  if (!meta.id) return null;
  const chapters: ChapterRow[] = [];
  for (const c of listChapterDirs(volDir)) {
    const ch = readJSON<ChapterRow>(path.join(c.dir, "chapter.json"), null as unknown as ChapterRow);
    if (ch && ch.id) chapters.push(ch);
  }
  chapters.sort((a, b) => a.chapter_no - b.chapter_no);
  // 卷内编号归一（兼容旧数据存全书连续号；磁盘 chapter_no 保持，读时视图重排为卷内 1..N）
  chapters.forEach((ch, i) => { ch.chapter_no = i + 1; });
  const row: VolumeRow = { ...meta, chapters };
  if (chapters.length > 0) {
    row.chapter_from = 1;
    row.chapter_to = chapters.length;
  }
  return row;
}

/** 聚合一个故事的全部卷（按卷号排序；卷内章按章号排序） */
export function getVolumes(storyId: string): VolumeRow[] {
  const dir = storyDir(storyId);
  if (!dir) return [];
  // 兜底：outline 服务可能先于 story 读取入口被调用，老布局未迁移则原地迁移
  if (isLegacyLayout(dir)) {
    try {
      migrateStoryLayout(dir, storyId);
    } catch (e) {
      console.error(`[outline] ${storyId} 布局迁移失败:`, (e as Error).message);
    }
  }
  const volumes: VolumeRow[] = [];
  for (const v of listVolumeDirs(dir)) {
    const row = readVolumeRow(v.dir);
    if (row) volumes.push(row);
  }
  volumes.sort((a, b) => a.vol_no - b.vol_no);
  return volumes;
}

function writeVolumeMeta(dir: string, vol: VolumeRow): void {
  const { chapters: _chs, ...meta } = vol;
  writeJSON(path.join(dir, "volume.json"), meta);
}

function writeChapterRow(chDir: string, ch: ChapterRow): void {
  writeJSON(path.join(chDir, "chapter.json"), ch);
}

/** 某故事目录下把现有 卷* 目录整体改名 .legacy-<ts> 留档（正则锚定，留档目录不再被扫描） */
function archiveAllVolumes(dir: string, ts: number): void {
  for (const v of listVolumeDirs(dir)) {
    try {
      fs.renameSync(v.dir, `${v.dir}.legacy-${ts}`);
    } catch (e) {
      console.error(`[outline] 卷目录留档失败 ${v.dir}:`, (e as Error).message);
    }
  }
}

// ===== 查询 =====

export function getVolume(id: string): VolumeRow | null {
  // 需要知道 story：扫描所有项目（卷/章数量少，可接受）
  for (const story of listStories() as Story[]) {
    const v = getVolumes(story.id).find((x) => x.id === id);
    if (v) return v;
  }
  return null;
}

export function getChapters(storyId: string): ChapterRow[] {
  return getVolumes(storyId).flatMap((v) => v.chapters);
}

export function getChapter(id: string): ChapterRow | null {
  for (const story of listStories() as Story[]) {
    const ch = getVolumes(story.id).flatMap((v) => v.chapters).find((x) => x.id === id);
    if (ch) return ch;
  }
  return null;
}

/**
 * 整篇(flow)架构：创建/确保"隐藏"的 卷1·第1章 作为唯一正文文档（不含卷/章概念展示）。
 * 已有卷时返回首个章 id。返回章 id 或 null。
 */
export function ensureFlowFirstChapter(storyId: string): string | null {
  const story = getStory(storyId);
  if (!story) return null;
  const existing = getVolumes(storyId);
  if (existing.length > 0) {
    return existing[0].chapters[0]?.id ?? null;
  }
  const dir = storyDir(storyId);
  if (!dir) return null;
  const t = Date.now();
  const volId = uid("vol");
  const volDir = path.join(dir, "卷1");
  writeVolumeMeta(volDir, {
    id: volId,
    story_id: storyId,
    vol_no: 1,
    title: "",
    chapter_from: 1,
    chapter_to: 1,
    theme: "",
    summary: "",
    status: "confirmed",
    created_at: t,
    updated_at: t,
    chapters: []
  });
  const chId = uid("ch");
  writeChapterRow(path.join(volDir, "第1章"), {
    id: chId,
    story_id: storyId,
    volume_id: volId,
    chapter_no: 1,
    title: story.title || "全文",
    attributes: [],
    summary: "",
    word_target: story.target_words && story.target_words > 0 ? story.target_words : 3000, // flow 兜底（老数据有 target_words 时沿用，否则按默认章规模）
    status: "draft",
    created_at: t,
    updated_at: t
  });
  return chId;
}

export function getChaptersByVolume(volumeId: string): ChapterRow[] {
  const vol = getVolume(volumeId);
  return vol?.chapters ?? [];
}

// ===== 大纲生成（结构 → 各卷详细总纲 → 第一卷章纲）=====
// 为什么分三步：一卷详细总纲约 2000–3500 字，推理模型一次生成多卷会在 token 上限内被截断（实测）；
// 且第一卷章纲应当基于"详细总纲"而非 1–2 句占位展开。

/** 结构调用返回：故事级信息 + 各卷"中纲"（详细总纲由单卷生成器补齐） */
export interface OutlineStructureResult {
  story_title?: string;
  core?: string;
  world?: string;
  structure_note?: string;
  volumes?: {
    vol_no: number;
    title: string;
    theme: string;
    /** 中纲：400–700 字，写清起点/关键事件/高潮/收束方向 */
    summary: string;
    /** 5–8 个关键节点（详细总纲会扩到 8–15 个） */
    beats?: SynopsisBeat[];
    /** 计划章数（写入卷的 chapter_count） */
    chapter_count?: number;
  }[];
  characters_note?: string;
  hooks?: string;
  extra?: Record<string, unknown>;
}

/** 整书大纲生成的完整结果（含各卷详细总纲执行情况与 warnings） */
export interface OutlineGenerateResult extends OutlineStructureResult {
  synopsis?: { vol_no: number; chars: number; ok: boolean; error?: string }[];
  warnings?: string[];
}

/** 自动细化总纲的卷数上限（其余卷保留中纲，可在卷内手动细化） */
const OUTLINE_SYNOPSIS_VOLUME_LIMIT = 3;
/** 详细总纲并发生成上限（同一模型多请求；过高会触发限流/抢占） */
const OUTLINE_SYNOPSIS_CONCURRENCY = 2;

function normalizeBeats(input: unknown): SynopsisBeat[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: SynopsisBeat[] = [];
  input.slice(0, 24).forEach((raw, i) => {
    if (!raw || typeof raw !== "object") return;
    const b = raw as Record<string, unknown>;
    const event = typeof b.event === "string" ? b.event.trim() : "";
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!event && !title) return;
    const actors = Array.isArray(b.actors) ? b.actors.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 8) : undefined;
    const hint = Number(b.chapter_hint);
    out.push({
      seq: Number.isFinite(Number(b.seq)) ? Number(b.seq) : i + 1,
      title: title || event.slice(0, 10),
      actors,
      event: event || title,
      turn: typeof b.turn === "string" ? b.turn.trim() : undefined,
      cost: typeof b.cost === "string" ? b.cost.trim() : undefined,
      chapter_hint: Number.isFinite(hint) && hint > 0 ? Math.round(hint) : undefined
    });
  });
  return out.length ? out : undefined;
}

/** 简单并发池：按 limit 并发跑 items，单项失败不影响其它项（错误由调用方捕获） */
async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const n = Math.max(1, Math.min(limit, queue.length));
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) {
      const item = queue.shift();
      if (item === undefined) break;
      await worker(item);
    }
  }));
}

export async function generateOutline(client: AIClient, storyId: string, opts?: { signal?: AbortSignal; userIntent?: string }): Promise<OutlineGenerateResult> {
  const { signal, userIntent } = opts ?? {};
  let story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  if (story.architecture === "flow") throw new Error("整篇架构（不分章）无需生成卷章大纲：请直接创作全文，或先在故事信息里改为「卷/章」或「单一章节」架构。");
  if (story.status === "outlining") throw new Error("大纲正在生成中，请勿重复操作");

  setStoryStatus(storyId, "outlining");

  // ===== ① 结构：故事级信息 + 各卷中纲（不展开章节）=====
  let result: OutlineStructureResult;
  try {
    const messages: ChatMessage[] = [
      { role: "system", content: outlineSystemPrompt() },
      { role: "user", content: outlineStructurePrompt({ story, brief: storyBrief(story) }, userIntent) }
    ];
    const castBlock = planningCharactersBlock(storyId);
    if (castBlock && messages[1]) {
      messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，据此设计卷结构与各卷走向）\n${castBlock}` };
    }
    // 多线注入：结构层注入全部故事线，各卷中纲要为每条线标出活跃范围/本卷推进点
    const slText = storylineLinesForPrompt(storyId);
    if (slText && messages[1]) {
      messages[1] = {
        ...messages[1],
        content: messages[1].content + `\n\n${slText}\n\n多线规划要求：每卷中纲要说明每条线在本卷从什么状态走到什么状态；贯穿全书的主线每卷都要推进，支线按其活跃卷范围安排冒头。`
      };
    }
    const roleHint = storylineRoleHintText(storyId);
    if (roleHint && messages[1]) {
      messages[1] = { ...messages[1], content: messages[1].content + roleHint };
    }
    result = await client.chatJSON<OutlineStructureResult>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });

    if (!Array.isArray(result.volumes) || result.volumes.length === 0) {
      throw new Error("AI 未返回卷/章结构");
    }
    await persistStructure(storyId, result);
  } catch (e) {
    setStoryStatus(storyId, storyReadyStatus(story));
    throw e;
  }

  // 结构已落库：以下步骤失败只记录 warnings，不回滚已生成的卷与总纲
  const warnings: string[] = [];
  const synopsis: { vol_no: number; chars: number; ok: boolean; error?: string }[] = [];

  // ===== ② 各卷详细总纲（前 N 卷并发；其余保留中纲，可手动细化）=====
  const volumes = getVolumes(storyId);
  const targets = volumes.slice(0, OUTLINE_SYNOPSIS_VOLUME_LIMIT);
  if (volumes.length > targets.length) {
    warnings.push(`本次已细化前 ${targets.length} 卷总纲；第 ${targets.length + 1}–${volumes.length} 卷保留中纲，可在卷内点「AI 生成卷总纲」单独细化。`);
  }
  await runWithConcurrency(targets, OUTLINE_SYNOPSIS_CONCURRENCY, async (v) => {
    try {
      const r = await generateVolumeSynopsis(client, v.id, { signal });
      applyVolumeSynopsis(v.id, r);
      synopsis.push({ vol_no: v.vol_no, chars: r.chars, ok: true });
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`[outline] 第 ${v.vol_no} 卷详细总纲生成失败:`, msg);
      warnings.push(`第 ${v.vol_no} 卷总纲生成失败：${msg}（已保留中纲，可进卷点「AI 生成卷总纲」重试）`);
      synopsis.push({ vol_no: v.vol_no, chars: (v.summary ?? "").length, ok: false, error: msg });
    }
  });

  // ===== ③ 第一卷章纲：此时第一卷总纲已是详细版 =====
  const fresh = getVolumes(storyId);
  const first = fresh[0];
  if (first) {
    try {
      await regenerateVolumeChapters(client, first.id, { signal });
    } catch (e) {
      const msg = (e as Error).message;
      console.error("[outline] 第一卷章纲展开失败:", msg);
      warnings.push(`第一卷章纲展开失败：${msg}（卷结构与总纲已保留，请在卷内点「生成章纲」重试）`);
    }
  }

  setStoryStatus(storyId, "outline_draft");
  return { ...result, synopsis, warnings: warnings.length ? warnings : undefined };
}

/** 详细卷总纲生成：单卷单次调用，只返回草稿（不落库；作者确认后再保存） */
export async function generateVolumeSynopsis(
  client: AIClient,
  volumeId: string,
  opts?: { signal?: AbortSignal; userIntent?: string; detailLevel?: "standard" | "detailed"; workflow?: "planner" | "material" }
): Promise<{ theme: string; synopsis: string; beats: SynopsisBeat[]; chars: number }> {
  const { signal, userIntent, detailLevel, workflow = "planner" } = opts ?? {};
  const vol = getVolume(volumeId);
  if (!vol) throw new Error("卷不存在");
  const story = getStory(vol.story_id);
  if (!story) throw new Error("故事不存在");
  const allVols = getVolumes(vol.story_id);
  const idx = allVols.findIndex((v) => v.id === vol.id);
  const prev = idx > 0 ? allVols[idx - 1] : null;
  const next = idx >= 0 && idx < allVols.length - 1 ? allVols[idx + 1] : null;

  const notes = listVolumeNotes(vol.story_id, vol.id).map((n) => (n.content ?? "").trim()).filter(Boolean);
  const prevWritten = prev ? lockedDigestBlock(vol.story_id, prev.vol_no, 2500) : "";

  // 多线注入：活跃于本卷的线（含贯穿全书）
  let storylineBlock = storylineLinesForPrompt(vol.story_id, vol.vol_no);
  const roleHint = storylineRoleHintText(vol.story_id, vol.vol_no);
  if (roleHint) storylineBlock = (storylineBlock ? storylineBlock + "\n" : "") + roleHint;

  const ctx: VolumeSynopsisContext = {
    story,
    volume: {
      vol_no: vol.vol_no,
      title: vol.title,
      theme: vol.theme,
      summary: vol.summary,
      chapter_from: vol.chapter_from,
      chapter_to: vol.chapter_to,
      plannedChapters: typeof vol.chapter_count === "number" && vol.chapter_count > 0 ? vol.chapter_count : undefined,
      chapterWordTarget: vol.chapter_word_target,
      volumeWordTarget: typeof vol.word_target === "number" && vol.word_target > 0 ? vol.word_target : undefined,
      isFirst: idx === 0,
      isLast: idx === allVols.length - 1
    },
    allVolumes: allVols.map((v) => ({ vol_no: v.vol_no, title: v.title, theme: v.theme, summary: v.summary })),
    prevVolume: prev ? { vol_no: prev.vol_no, title: prev.title, theme: prev.theme, summary: prev.summary } : null,
    nextVolume: next ? { vol_no: next.vol_no, title: next.title, theme: next.theme, summary: next.summary } : null,
    prevWritten,
    existingChapters: vol.chapters.length
      ? vol.chapters.map((c) => ({ chapter_no: c.chapter_no, title: c.title, summary: c.summary, attributes: c.attributes }))
      : undefined,
    lockedBlock: lockedDigestBlock(vol.story_id, vol.vol_no, 2500),
    volumeNotes: notes.length ? notes.map((t) => `- ${t}`).join("\n") : undefined,
    castBlock: planningCharactersBlock(vol.story_id) || undefined,
    storylineBlock: storylineBlock || undefined,
    userIntent,
    detailLevel
  };

  // 创作型任务：规划维持原温度；设计稿导入走资料分析时使用该工作流温度。
  const temperature = workflow === "material" ? getFeatureTemperature("material") : 0.7;
  const result = await client.chatJSON<{ theme?: string; synopsis?: string; beats?: unknown }>(
    [
      { role: "system", content: volumeSynopsisSystemPrompt() },
      { role: "user", content: volumeSynopsisPrompt(ctx) }
    ],
    { signal, maxTokens: getFeatureMaxTokens(workflow), temperature }
  );

  const synopsis = String(result.synopsis ?? "").trim();
  const minChars = detailLevel === "standard" ? 600 : 900;
  if (synopsis.length < minChars) {
    throw new Error(`AI 返回的卷总纲过短（${synopsis.length} 字，至少 ${minChars} 字），已放弃本次结果；请重试，或在 AI 设置里调大「${workflow === "material" ? "资料分析" : "规划"}」输出上限`);
  }
  return {
    theme: String(result.theme ?? vol.theme ?? "").trim(),
    synopsis,
    beats: normalizeBeats(result.beats) ?? [],
    chars: synopsis.length
  };
}

/** 把卷总纲草稿写入卷元数据（只动 theme/summary/beats，不动章节/正文） */
export function applyVolumeSynopsis(
  volumeId: string,
  r: { theme?: string; synopsis: string; beats?: SynopsisBeat[] }
): VolumeRow | null {
  const patch: Partial<VolumeRow> = { summary: r.synopsis };
  if (r.theme && r.theme.trim()) patch.theme = r.theme.trim();
  if (r.beats && r.beats.length) patch.synopsis_beats = r.beats;
  return updateVolume(volumeId, patch);
}

function storyReadyStatus(story: Story): "collecting" | "ready" {
  const need = [story.genre, story.core_idea];
  return need.every(Boolean) ? "ready" : "collecting";
}

/** 从大纲的「主要人物一句话定位」里解析出人物卡草稿（兼容“姓名（定位）：简介”/“姓名：简介”） */
function parseCharacterNote(note: string): { name: string; role: string; profile: string }[] {
  const out: { name: string; role: string; profile: string }[] = [];
  const seen = new Set<string>();
  for (const raw of String(note ?? "").split(/\r?\n|[；;]/)) {
    const line = raw.trim().replace(/^[-*•·\d.、)）\s]+/, "");
    if (!line) continue;
    let name = "";
    let role = "";
    let profile = "";
    const withRole = line.match(/^([^（(：:|｜]{1,16})[（(]([^）)]{0,20})[）)]\s*[：:]\s*(.+)$/);
    if (withRole) {
      name = withRole[1].trim();
      role = withRole[2].trim();
      profile = withRole[3].trim();
    } else {
      const plain = line.match(/^([^（(：:|｜]{1,16})\s*[：:]\s*(.+)$/);
      if (!plain) continue;
      name = plain[1].trim();
      profile = plain[2].trim();
    }
    name = name.replace(/^[\d.\s、]+/, "").trim();
    if (!name || name.length > 16 || seen.has(name) || /^(主角|配角|反派|主要人物|人物|角色)$/.test(name)) continue;
    const card = {
      name,
      role: role || "主要人物",
      profile: profile.replace(/\s+/g, " ").slice(0, 200)
    };
    out.push(card);
    seen.add(name);
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * 新故事只有核心概念时，大纲里通常没有结构化人物卡。
 * 若当前没有任何人物卡，则用旧人物表或大纲的「主要人物一句话定位」补一份草稿；
 * 已有卡片时不覆盖，避免把作者手改的人设冲掉。
 */
function seedCharactersFromOutline(
  storyId: string,
  note: string,
  legacy: { name?: string; role?: string; note?: string }[]
): void {
  try {
    if (listCharacters(storyId).length > 0) return;
    let rows = (legacy ?? [])
      .map((c) => ({ name: (c.name ?? "").trim(), role: (c.role ?? "").trim() || "主要人物", profile: (c.note ?? "").trim() }))
      .filter((c) => !!c.name);
    if (!rows.length) rows = parseCharacterNote(note);
    for (const r of rows.slice(0, 12)) createCharacter(storyId, r);
  } catch (e) {
    console.error(`[outline] 自动补人物卡失败:`, (e as Error).message);
  }
}

/**
 * 持久化"结构 + 中纲"到卷目录。视为整树重建：
 * 旧 卷* 目录整体改名 .legacy-<ts> 留档（正文/细纲/审查都在里面，可回滚），再按新卷落盘。
 * 章节不在这里写：第一卷章纲在详细总纲生成后由 regenerateVolumeChapters 展开。
 */
export async function persistStructure(storyId: string, result: OutlineStructureResult): Promise<void> {
  await withWriteLock(() => {
    const t = Date.now();
    const story = getStory(storyId);
    if (!story) throw new Error("故事不存在");

    const extra = {
      ...(story.extra ?? {}),
      outline_core: result.core ?? "",
      outline_world: result.world ?? "",
      outline_structure: result.structure_note ?? "",
      outline_characters_note: result.characters_note ?? "",
      outline_assumptions: result.extra?.assumptions ?? [],
      outline_generated_at: t
    };
    saveStoryInternal({
      ...story,
      title: result.story_title && !story.title ? result.story_title : story.title,
      extra,
      updated_at: t
    });

    const dir = storyDir(storyId);
    if (!dir) throw new Error("故事不存在");
    if (isLegacyLayout(dir)) migrateStoryLayout(dir, storyId);
    archiveAllVolumes(dir, t);
    try { purgeAllStorylineEvents(storyId); } catch (e) { console.error("[outline] 清空故事线事件失败:", (e as Error).message); }
    try { resetStorylinesOnFullRegen(storyId); } catch (e) { console.error("[outline] 重建故事线状态失败:", (e as Error).message); }

    for (const vol of result.volumes ?? []) {
      const volId = uid("vol");
      const planned = Math.max(1, Math.min(80, Math.round(Number(vol.chapter_count) || 10)));
      const volRow: VolumeRow = {
        id: volId,
        story_id: storyId,
        vol_no: vol.vol_no,
        title: vol.title,
        chapter_from: 1,
        chapter_to: planned,
        theme: vol.theme,
        summary: vol.summary,
        status: "draft",
        created_at: t,
        updated_at: t,
        chapter_count: planned,
        synopsis_beats: normalizeBeats(vol.beats),
        chapters: []
      };
      writeVolumeMeta(path.join(dir, `卷${volRow.vol_no}`), volRow);
    }
    seedCharactersFromOutline(storyId, result.characters_note ?? "", story.characters ?? []);
  });
}

// ===== 草稿确认 / 手动修改 =====

export function confirmOutline(storyId: string): void {
  const dir = storyDir(storyId);
  if (!dir) throw new Error("故事不存在");
  const volumes = getVolumes(storyId);
  for (const v of volumes) {
    v.status = "confirmed";
    const vDir = volumeDirById(dir, v.id);
    if (!vDir) continue;
    writeVolumeMeta(vDir, v);
    for (const ch of v.chapters) {
      ch.status = "confirmed";
      const cDir = chapterDirById(dir, ch.id);
      if (cDir) writeChapterRow(cDir, ch);
    }
  }
  setStoryStatus(storyId, "outline_confirmed");
}

/**
 * 手动新建卷（筹划结构用）：vol_no 取当前最大+1；卷内暂空（chapter_from=1, chapter_to=0，无章）。
 * 生成后进卷总纲页填卷主题/总纲/字数/章数约束，再点「生成章纲」展开。
 * 仅 volumes/chapters 架构可用；flow（整篇）不允许。
 */
export function addManualVolume(storyId: string, input?: { title?: string }): VolumeRow | null {
  const story = getStory(storyId);
  if (!story) return null;
  if (story.architecture === "flow") throw new Error("整篇架构（不分章）不支持手动新建卷");
  const dir = storyDir(storyId);
  if (!dir) return null;
  const t = Date.now();
  const vols = getVolumes(storyId);
  const nextNo = vols.reduce((m, v) => Math.max(m, v.vol_no), 0) + 1;
  const row: VolumeRow = {
    id: uid("vol"),
    story_id: storyId,
    vol_no: nextNo,
    title: (input?.title ?? "").trim(),
    chapter_from: 1,
    chapter_to: 0,
    theme: "",
    summary: "",
    status: "draft",
    created_at: t,
    updated_at: t,
    chapters: []
  };
  writeVolumeMeta(path.join(dir, `卷${nextNo}`), row);
  return getVolume(row.id);
}

/**
 * 手动新建章节：目标卷缺省用第一卷/自动建卷1。
 * 默认章号 = 卷内最大+1（末尾）；传 before_chapter_no（卷内视图章号 1..N）时插入到该章前：
 * 从该章起的现有章目录整体后移一位（倒序改名，避免目录冲突），新章落位其原号。
 * 章目录改名不影响章 id（正文/细纲/审查随目录走），卷/章展示顺序由读时按目录扫描排序归一。
 * 整篇(flow)架构不允许建章。
 */
export async function addManualChapter(
  storyId: string,
  input: {
    volumeId?: string; title: string; attributes?: string[]; summary?: string; word_target?: number;
    reader_emotion?: string; emotion_level?: number; emotion_arc?: string;
    beat_role?: string; intensity?: number; value_from?: string; value_to?: string;
    turn?: string; cost?: string; conflict_form?: string; hook?: string;
    before_chapter_no?: number;
  }
): Promise<ChapterRow | null> {
  const story = getStory(storyId);
  if (!story) return null;
  if (story.architecture === "flow") throw new Error("整篇架构（不分章）不支持手动新建章节");
  const dir = storyDir(storyId);
  if (!dir) return null;
  const t = Date.now();
  return withWriteLock(() => {
    const vols = getVolumes(storyId);
    let vol = input.volumeId ? vols.find((v) => v.id === input.volumeId) : vols[0];
    let volDir: string;
    if (!vol) {
      const nid = uid("vol");
      volDir = path.join(dir, "卷1");
      writeVolumeMeta(volDir, {
        id: nid, story_id: storyId, vol_no: 1, title: "", chapter_from: 1, chapter_to: 0,
        theme: "", summary: "", status: "draft", created_at: t, updated_at: t, chapters: []
      });
      vol = { id: nid, story_id: storyId, vol_no: 1, title: "", chapter_from: 1, chapter_to: 0, theme: "", summary: "", status: "draft", created_at: t, updated_at: t, chapters: [] };
    } else {
      volDir = path.join(dir, `卷${vol.vol_no}`);
    }

    // 磁盘现有章目录（按目录号排序 = 展示顺序；号可能不连续——删除留档造成，读时按扫描序归一）
    const dirs = listChapterDirs(volDir);
    // before_chapter_no 是"视图章号"（1..N 连续）：映射到磁盘目录序
    const beforeNo = Number.isInteger(input.before_chapter_no) && (input.before_chapter_no as number) > 0 ? (input.before_chapter_no as number) : 0;
    const insertAt = beforeNo > 0 && beforeNo <= dirs.length ? beforeNo - 1 : dirs.length; // 0-index 插入位

    // 插入中间：从插入位起的所有章目录整体后移一位（倒序改名防撞名）
    if (insertAt < dirs.length) {
      for (let i = dirs.length - 1; i >= insertAt; i--) {
        const src = dirs[i];
        const newNo = (src.chapter_no || 0) + 1;
        const dst = path.join(volDir, `第${newNo}章`);
        if (fs.existsSync(dst)) {
          throw new Error(`章目录顺延失败：${dst} 已存在（请刷新后重试）`);
        }
        try {
          fs.renameSync(src.dir, dst);
        } catch (e) {
          console.error(`[outline] 插入章节·目录顺延失败 ${src.dir}:`, (e as Error).message);
          throw new Error(`插入章节时目录顺延失败：${(e as Error).message}`);
        }
      }
    }
    // 新章目录号 = 插入位对应的磁盘目录号（插到 dirs[insertAt] 前时沿用其原号）；末尾 = 最大号+1
    const dirNo = insertAt < dirs.length ? (dirs[insertAt].chapter_no || 0) : ((dirs.length ? dirs[dirs.length - 1].chapter_no : 0) + 1);
    const chNo = insertAt + 1; // 视图章号（展示用；读时按目录扫描序归一）
    const cid = uid("ch");
    const row: ChapterRow = {
      id: cid,
      story_id: storyId,
      volume_id: vol.id,
      chapter_no: chNo,
      title: (input.title || "").trim() || `第${chNo}章`,
      attributes: input.attributes ?? [],
      summary: input.summary ?? "",
      word_target: input.word_target ?? vol.chapter_word_target ?? 3000,
      reader_emotion: input.reader_emotion?.trim() || undefined,
      emotion_level: Number.isFinite(Number(input.emotion_level)) && Number(input.emotion_level) >= 1 && Number(input.emotion_level) <= 10 ? Math.round(Number(input.emotion_level)) : undefined,
      emotion_arc: input.emotion_arc?.trim() || undefined,
      beat_role: input.beat_role?.trim() || undefined,
      intensity: Number.isFinite(Number(input.intensity)) && Number(input.intensity) >= 1 && Number(input.intensity) <= 5 ? Math.round(Number(input.intensity)) : undefined,
      value_from: input.value_from?.trim() || undefined,
      value_to: input.value_to?.trim() || undefined,
      turn: input.turn?.trim() || undefined,
      cost: input.cost?.trim() || undefined,
      conflict_form: input.conflict_form?.trim() || undefined,
      hook: input.hook?.trim() || undefined,
      status: "draft",
      created_at: t,
      updated_at: t
    };
    writeChapterRow(path.join(volDir, `第${dirNo}章`), row);
    const meta = readJSON<VolumeMeta>(path.join(volDir, "volume.json"), {} as VolumeMeta);
    meta.chapter_to = Math.max(meta.chapter_to ?? 0, dirNo);
    meta.updated_at = t;
    writeJSON(path.join(volDir, "volume.json"), meta);
    return row;
  });
}

export function updateChapter(id: string, patch: Partial<ChapterRow>): ChapterRow | null {
  const ch = getChapter(id);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, id);
  if (!cDir) return null;

  const oldNo = ch.chapter_no;
  const merged: ChapterRow = { ...ch, ...patch, attributes: patch.attributes ?? ch.attributes, updated_at: Date.now() };

  // 章号变了 → 章目录改名（章内 detail/content/review 随目录保留）
  let targetDir = cDir;
  if (merged.chapter_no !== oldNo) {
    const newDir = path.join(path.dirname(cDir), `第${merged.chapter_no}章`);
    if (newDir !== cDir && !fs.existsSync(newDir)) {
      fs.renameSync(cDir, newDir);
      targetDir = newDir;
    } else {
      merged.chapter_no = oldNo; // 目标目录已存在：拒绝改号，其余字段照常保存
    }
  }
  writeChapterRow(targetDir, merged);
  return { ...merged };
}

/**
 * 删除章节：该章目录整体改名 .legacy-<ts> 留档（正文/细纲/审查都在内，可回滚），
 * 卷元数据 chapter_to 按剩余章节回写。返回所属故事 id；章节不存在返回 null。
 */
export function deleteChapter(id: string): string | null {
  const ch = getChapter(id);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, id);
  if (!cDir) return null;
  const t = Date.now();
  try {
    fs.renameSync(cDir, `${cDir}.legacy-${t}`);
  } catch (e) {
    console.error(`[outline] 章目录留档失败 ${cDir}:`, (e as Error).message);
    return null;
  }
  // 卷元数据回写（章号上限按剩余章修正）
  const volDir = path.dirname(cDir);
  const meta = readJSON<VolumeMeta>(path.join(volDir, "volume.json"), {} as VolumeMeta);
  if (meta.id) {
    const remaining = listChapterDirs(volDir);
    const maxNo = remaining.length ? Math.max(...remaining.map((x) => x.chapter_no)) : (meta.chapter_from ?? 0);
    meta.chapter_to = maxNo;
    meta.updated_at = t;
    writeJSON(path.join(volDir, "volume.json"), meta);
  }
  // 该章人物经历一并清除（模块D）
  try { removeChapterEvents(ch.story_id, id); } catch { /* 尽力而为 */ }
  // 该章故事线推进记录一并清除（多线）
  try { removeChapterStorylineEventsMany(ch.story_id, [id]); } catch { /* 尽力而为 */ }
  // 该章待确认伏笔候选清除
  try { purgePendingForeshadowsOfChapter(ch.story_id, id); } catch { /* 尽力而为 */ }
  return ch.story_id;
}

/**
 * 删除整卷：卷目录整体改名 .legacy-<ts> 留档（含全部章节正文/细纲/审查，可回滚）。
 * 返回卷内章 id（供便签提升/伏笔搁置联动）；若这是最后一卷，故事状态重置为可生成大纲。
 */
export function deleteVolume(id: string): { storyId: string; volNo: number; chapterIds: string[] } | null {
  const vol = getVolume(id);
  if (!vol) return null;
  const dir = storyDir(vol.story_id);
  if (!dir) return null;
  const vDir = volumeDirById(dir, id);
  if (!vDir) return null;
  const chapterIds = vol.chapters.map((c) => c.id);
  for (const cid of chapterIds) {
    try { removeChapterEvents(vol.story_id, cid); } catch { /* 尽力而为 */ }
  }
  // 故事线推进记录一并清除；从该卷新建的故事线一并作废
  try { removeChapterStorylineEventsMany(vol.story_id, chapterIds); } catch { /* 尽力而为 */ }
  try { removeStorylinesOfVolume(vol.story_id, vol.vol_no); } catch { /* 尽力而为 */ }
  const t = Date.now();
  try {
    fs.renameSync(vDir, `${vDir}.legacy-${t}`);
  } catch (e) {
    console.error(`[outline] 卷目录留档失败 ${vDir}:`, (e as Error).message);
    return null;
  }
  if (listVolumeDirs(dir).length === 0) {
    setStoryStatus(vol.story_id, "ready");
  }
  return { storyId: vol.story_id, volNo: vol.vol_no, chapterIds };
}

export function updateVolume(id: string, patch: Partial<VolumeRow>): VolumeRow | null {
  const vol = getVolume(id);
  if (!vol) return null;
  const dir = storyDir(vol.story_id);
  if (!dir) return null;
  const vDir = volumeDirById(dir, id);
  if (!vDir) return null;

  const oldNo = vol.vol_no;
  const merged: VolumeRow = { ...vol, ...patch, chapters: vol.chapters, updated_at: Date.now() };

  // 卷号变了 → 整卷目录改名（章目录随卷目录移动，数据保留）
  let targetDir = vDir;
  if (merged.vol_no !== oldNo) {
    const newDir = path.join(dir, `卷${merged.vol_no}`);
    if (newDir !== vDir && !fs.existsSync(newDir)) {
      fs.renameSync(vDir, newDir);
      targetDir = newDir;
    } else {
      merged.vol_no = oldNo; // 目标卷目录已存在：拒绝改号
    }
  }
  writeVolumeMeta(targetDir, merged);
  return getVolume(id);
}

/** 大纲视图：卷 + 章 的树形数据 */
export function outlineTree(storyId: string): { volumes: VolumeRow[] } {
  return { volumes: getVolumes(storyId) };
}

// ===== 卷级重生成：基于修改后的卷总纲重生成该卷章节大纲 =====

export interface VolumeRegenResult {
  vol_no: number;
  chapters_count: number;
  /** 节奏审计未通过项（已照常落库，供作者参考） */
  audit_warnings?: string[];
}

/** 前序章节奏表：功能 / 强度 / 价值去向 / 主冲突形式，供章纲生成时错开 */
function chapterRhythmLines(chapters: ChapterRow[], limit = 5): string {
  const rows = chapters.filter((c) => c && typeof c.chapter_no === "number").slice(-limit);
  if (!rows.length) return "";
  return rows
    .map((c) => `- 第${c.chapter_no}章《${c.title || "未命名"}》｜功能：${c.beat_role || "—"}｜冲突强度：${c.intensity ?? "—"}｜读者情绪：${c.reader_emotion || "—"}${c.emotion_level ? `(${c.emotion_level}/10)` : ""}｜价值：${c.value_from || "?"}→${c.value_to || "?"}｜冲突形式：${c.conflict_form || "—"}`)
    .join("\n");
}

/** 章纲节奏审计：相邻章主冲突形式重复、连续三章高强度、价值轴缺失/不变 */
function auditChapterRhythm(
  chapters: { chapter_no?: number; conflict_form?: string; intensity?: number; value_from?: string; value_to?: string }[],
  prior: { chapter_no?: number; conflict_form?: string; intensity?: number }[] = [],
): string[] {
  const warns: string[] = [];
  const all = [...prior.slice(-2), ...chapters];
  for (let i = 1; i < all.length; i++) {
    const prev = all[i - 1];
    const cur = all[i];
    if (prev?.conflict_form && cur?.conflict_form && prev.conflict_form === cur.conflict_form) {
      warns.push(`第${cur.chapter_no ?? i + 1}章与上一章主冲突形式相同（${cur.conflict_form}）`);
    }
  }
  for (let i = 2; i < all.length; i++) {
    if ([all[i - 2], all[i - 1], all[i]].every((c) => (Number(c?.intensity) || 0) >= 4)) {
      warns.push("连续三章强度 ≥4，读者会疲劳");
      break;
    }
  }
  for (const c of chapters) {
    if (!c.value_from || !c.value_to || c.value_from === c.value_to) warns.push(`第${c.chapter_no ?? "?"}章价值轴缺失或未变化`);
  }
  return [...new Set(warns)].slice(0, 6);
}

/** 生成卷级草案（基于卷总纲和上下文，给用户一个可调整的草案） */
export async function generateVolumeDraft(
  client: AIClient,
  volumeId: string,
  opts?: { signal?: AbortSignal; userIntent?: string }
): Promise<{
  core_conflict_draft: string;
  start_end_suggestion: string;
  climax_speculation: string;
  subplot_suggestion: string;
  hooks_suggestion: string;
}> {
  const { signal, userIntent } = opts ?? {};
  const vol = getVolume(volumeId);
  if (!vol) throw new Error("卷不存在");

  const story = getStory(vol.story_id);
  if (!story) throw new Error("故事不存在");

  const allVols = getVolumes(vol.story_id);
  const idx = allVols.findIndex((v) => v.id === vol.id);
  const prevVolume = idx > 0 ? allVols[idx - 1] : null;
  const nextVolume = idx < allVols.length - 1 ? allVols[idx + 1] : null;

  const messages: ChatMessage[] = [
    { role: "system", content: outlineSystemPrompt() },
    {
      role: "user",
      content: volumeDraftPrompt({
        story,
        brief: storyBrief(story),
        volume: {
          vol_no: vol.vol_no,
          title: vol.title,
          theme: vol.theme,
          summary: vol.summary,
          chapter_from: vol.chapter_from,
          chapter_to: vol.chapter_to
        },
        prevVolume: prevVolume
          ? { vol_no: prevVolume.vol_no, title: prevVolume.title, theme: prevVolume.theme, summary: prevVolume.summary }
          : null,
        nextVolume: nextVolume
          ? { vol_no: nextVolume.vol_no, title: nextVolume.title, theme: nextVolume.theme, summary: nextVolume.summary }
          : null
      }, userIntent)
    }
  ];
  const castBlockVol = planningCharactersBlock(vol.story_id);
  if (castBlockVol && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，据此设计本卷草案）\n${castBlockVol}` };
  }
  // 多线注入：活跃于本卷的故事线（范围覆盖本卷；贯穿主线含在内）
  const slText = storylineLinesForPrompt(vol.story_id, vol.vol_no);
  if (slText && messages[1]) {
    const focusTxt = "\n- 以上是活跃于本卷的故事线（含贯穿全书的线）。草案应围绕它们规划本卷：说明每条线在本卷从什么状态走到什么状态（弧线）；主线本卷必须推进。";
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n${slText}${focusTxt}` };
  }
  const roleHintVol = storylineRoleHintText(vol.story_id, vol.vol_no);
  if (roleHintVol && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + roleHintVol };
  }

  const result = await client.chatJSON<{
    core_conflict_draft: string;
    start_end_suggestion: string;
    climax_speculation: string;
    subplot_suggestion: string;
    hooks_suggestion: string;
  }>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });

  if (!result.core_conflict_draft) throw new Error("AI 未返回草案");
  return result;
}

export async function regenerateVolumeChapters(
  client: AIClient,
  volumeId: string,
  opts?: { signal?: AbortSignal; userIntent?: string; draft?: {
    core_conflict_confirmed: string;
    start_end_confirmed: string;
    climax_confirmed: string;
    subplot_confirmed: string;
    hooks_confirmed: string;
  } }
): Promise<VolumeRegenResult> {
  const { signal, userIntent, draft } = opts ?? {};
  const vol = getVolume(volumeId);
  if (!vol) throw new Error("卷不存在");

  const story = getStory(vol.story_id);
  if (!story) throw new Error("故事不存在");

  const allVols = getVolumes(vol.story_id);
  const idx = allVols.findIndex((v) => v.id === vol.id);
  const prevVolume = idx > 0 ? allVols[idx - 1] : null;
  const nextVolume = idx < allVols.length - 1 ? allVols[idx + 1] : null;

  const messages: ChatMessage[] = [
    { role: "system", content: outlineSystemPrompt() },
    {
      role: "user",
      content: volumeRegenUserPrompt({
        story,
        brief: storyBrief(story),
        volume: {
          vol_no: vol.vol_no,
          title: vol.title,
          theme: vol.theme,
          summary: vol.summary,
          chapter_from: vol.chapter_from,
          chapter_to: vol.chapter_to,
          hadChapters: vol.chapters.length > 0,
          wordTarget: vol.chapter_word_target ?? 3000,
          volumeWordTarget: typeof vol.word_target === "number" && vol.word_target > 0 ? vol.word_target : undefined,
          plannedChapters: typeof vol.chapter_count === "number" && vol.chapter_count > 0 ? vol.chapter_count : undefined,
          beats: vol.synopsis_beats,
          draft: draft ? {
            core_conflict_confirmed: draft.core_conflict_confirmed,
            start_end_confirmed: draft.start_end_confirmed,
            climax_confirmed: draft.climax_confirmed,
            subplot_confirmed: draft.subplot_confirmed,
            hooks_confirmed: draft.hooks_confirmed
          } : undefined
        },
        prevVolume: prevVolume
          ? { vol_no: prevVolume.vol_no, title: prevVolume.title, theme: prevVolume.theme, summary: prevVolume.summary }
          : null,
        nextVolume: nextVolume
          ? { vol_no: nextVolume.vol_no, title: nextVolume.title, theme: nextVolume.theme, summary: nextVolume.summary }
          : null,
        rhythm: (() => {
          const prior = [
            ...(prevVolume ? (prevVolume.chapters ?? []).slice(-3) : []),
            ...vol.chapters.filter((c) => c.locked)
          ];
          return chapterRhythmLines(prior, 5);
        })()
      }, userIntent)
    }
  ];
  const castBlockVol = planningCharactersBlock(vol.story_id);
  if (castBlockVol && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，据此设计本卷章节）\n${castBlockVol}` };
  }
  // 多线注入：活跃于本卷的故事线 + 主线断档提示（生成前必查，提示不拦截）
  const slText = storylineLinesForPrompt(vol.story_id, vol.vol_no);
  if (slText && messages[1]) {
    const focusTxt = "\n- 以上是活跃于本卷的故事线（范围覆盖本卷；贯穿主线含在内）。每章按序推进：主线每章至少推进一次，支线隔 2–3 章冒头，两线交汇处优先做高潮/爆点；章末钩子常挂未收的线。";
    const gapTxt = `\n${mainlineGapLines(vol.story_id, 2, vol.vol_no)}`;
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n${slText}${focusTxt}\n\n${gapTxt}` };
  }
  const roleHintVol = storylineRoleHintText(vol.story_id, vol.vol_no);
  if (roleHintVol && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + roleHintVol };
  }
  // 已锁定定稿章账本：本卷锁定章保留且作为续编事实（只在存在锁定章时注入）
  const lockedBlock = lockedDigestBlock(vol.story_id, vol.vol_no);
  if (lockedBlock && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n${lockedBlock}` };
  }

  const result = await client.chatJSON<{ chapters?: {
    chapter_no: number;
    title: string;
    attributes: string[];
    summary: string;
    word_target?: number;
    lines?: string[];
    beat_role?: string;
    value?: { from?: string; to?: string };
    turn?: string;
    cost?: string;
    intensity?: number;
    reader_emotion?: string;
    emotion_level?: number;
    emotion_arc?: string;
    conflict_form?: string;
    hook?: string;
  }[] }>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });

  const chapters = result.chapters ?? [];
  if (chapters.length === 0) throw new Error("AI 未返回章节");

  const rhythmPrior = [
    ...(prevVolume ? (prevVolume.chapters ?? []).slice(-2) : []),
    ...vol.chapters.filter((c) => c.locked).slice(-2)
  ];
  const chapterAudit = auditChapterRhythm(
    chapters.map((ch) => ({
      chapter_no: ch.chapter_no,
      conflict_form: ch.conflict_form,
      intensity: Number(ch.intensity) || undefined,
      value_from: ch.value?.from,
      value_to: ch.value?.to
    })),
    rhythmPrior.map((c) => ({ chapter_no: c.chapter_no, conflict_form: c.conflict_form, intensity: c.intensity }))
  );
  if (chapterAudit.length) console.warn("[outline] 章纲节奏审计：", chapterAudit);

  await withWriteLock(() => {
    const t = Date.now();
    const dir = storyDir(vol.story_id);
    if (!dir) throw new Error("故事不存在");
    const vDir = volumeDirById(dir, vol.id);
    if (!vDir) throw new Error("卷不存在");

    // 锁定章保留（不归档）：只有未锁定的旧章作废（目录整体改名 .legacy-<ts> 留档）
    const preservedIds = new Set(vol.chapters.filter((c) => c.locked).map((c) => c.id));
    const preservedDirNos: number[] = [];
    const archivedIds: string[] = [];
    for (const c of listChapterDirs(vDir)) {
      const meta = readJSON<{ id?: string }>(path.join(c.dir, "chapter.json"), {});
      if (meta.id && preservedIds.has(meta.id)) { preservedDirNos.push(c.chapter_no); continue; }
      if (meta.id) archivedIds.push(meta.id);
      try {
        fs.renameSync(c.dir, `${c.dir}.legacy-${t}`);
      } catch (e) {
        console.error(`[outline] 章目录留档失败 ${c.dir}:`, (e as Error).message);
      }
    }
    // 被归档旧章的故事线推进记录清理（锁定章的不动）
    if (archivedIds.length > 0) {
      try { removeChapterStorylineEventsMany(vol.story_id, archivedIds); } catch (e) { console.error("[outline] 清理故事线事件失败:", (e as Error).message); }
    }

    // 新章续编：目录号接在保留章最大目录号之后；视图章号 = 保留章数 + 序号（读时按目录序归一）
    const preservedCount = preservedIds.size;
    const dirStart = preservedDirNos.length ? Math.max(...preservedDirNos) + 1 : 1;
    const newChapters: ChapterRow[] = chapters.map((ch, i) => ({
      id: uid("ch"),
      story_id: vol.story_id,
      volume_id: vol.id,
      chapter_no: preservedCount + i + 1,
      title: ch.title,
      attributes: ch.attributes ?? [],
      summary: ch.summary,
      word_target: ch.word_target ?? (vol.chapter_word_target ?? 3000),
      lines: Array.isArray(ch.lines) ? ch.lines.filter((x) => typeof x === "string" && x.trim()) : undefined,
      beat_role: typeof ch.beat_role === "string" && ch.beat_role.trim() ? ch.beat_role.trim().slice(0, 20) : undefined,
      value_from: typeof ch.value?.from === "string" && ch.value.from.trim() ? ch.value.from.trim().slice(0, 40) : undefined,
      value_to: typeof ch.value?.to === "string" && ch.value.to.trim() ? ch.value.to.trim().slice(0, 40) : undefined,
      turn: typeof ch.turn === "string" && ch.turn.trim() ? ch.turn.trim().slice(0, 300) : undefined,
      cost: typeof ch.cost === "string" && ch.cost.trim() ? ch.cost.trim().slice(0, 300) : undefined,
      intensity: Number.isFinite(Number(ch.intensity)) && Number(ch.intensity) >= 1 && Number(ch.intensity) <= 5 ? Math.round(Number(ch.intensity)) : undefined,
      reader_emotion: typeof ch.reader_emotion === "string" && ch.reader_emotion.trim() ? ch.reader_emotion.trim().slice(0, 20) : undefined,
      emotion_level: Number.isFinite(Number(ch.emotion_level)) && Number(ch.emotion_level) >= 1 && Number(ch.emotion_level) <= 10 ? Math.round(Number(ch.emotion_level)) : undefined,
      emotion_arc: typeof ch.emotion_arc === "string" && ch.emotion_arc.trim() ? ch.emotion_arc.trim().slice(0, 120) : undefined,
      conflict_form: typeof ch.conflict_form === "string" && ch.conflict_form.trim() ? ch.conflict_form.trim().slice(0, 20) : undefined,
      hook: typeof ch.hook === "string" && ch.hook.trim() ? ch.hook.trim().slice(0, 200) : undefined,
      status: "draft",
      created_at: t,
      updated_at: t
    }));
    for (let i = 0; i < newChapters.length; i++) {
      writeChapterRow(path.join(vDir, `第${dirStart + i}章`), newChapters[i]);
    }

    // 卷元数据（卷内范围/状态）回写
    const meta = readJSON<VolumeMeta>(path.join(vDir, "volume.json"), {} as VolumeMeta);
    meta.chapter_from = 1;
    meta.chapter_to = preservedCount + newChapters.length;
    meta.status = "draft";
    meta.updated_at = t;
    writeJSON(path.join(vDir, "volume.json"), meta);
  });

  setStoryStatus(vol.story_id, "outline_draft");
  return { vol_no: vol.vol_no, chapters_count: chapters.length, ...(chapterAudit.length ? { audit_warnings: chapterAudit } : {}) };
}

export { ATTRIBUTE_GUIDE };
