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
  outlineSystemPrompt, outlineUserPrompt, storyBrief, ATTRIBUTE_GUIDE, volumeRegenUserPrompt, volumeDraftPrompt
} from "../prompts/outline.js";
import { getStory, setStoryStatus, saveStoryInternal, listStories, type Story } from "./story.js";
import { getFeatureMaxTokens } from "./settings.js";
import { planningCharactersBlock } from "./characters.js";
import { removeChapterEvents } from "./characters.js";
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
  /** 锁定定稿：用户宣告本章正文/内容为定稿；卷章纲重生成时保留不归档，作为后续规划的事实边界 */
  locked?: boolean;
  /** 定稿归纳产出的章剧情摘要（覆盖式更新；无=尚未运行「📋 定稿归纳」） */
  prose_summary?: string;
  /** 最近一次定稿归纳时间 */
  digested_at?: number;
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
  /** 本卷聚焦推进的故事线 id 列表（多线规划；缺省=推进全部进行中的线） */
  focus_lines?: string[];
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

// ===== 大纲生成 =====

export interface OutlineAIResult {
  story_title?: string;
  core?: string;
  world?: string;
  structure_note?: string;
  volumes?: {
    vol_no: number;
    title: string;
    chapter_from?: number;
    chapter_to?: number;
    theme: string;
    summary: string;
    chapters?: {
      chapter_no: number;
      title: string;
      attributes: string[];
      summary: string;
      word_target?: number;
      /** 本章推进的故事线 id（多线规划；可多条，可能为空） */
      lines?: string[];
    }[];
  }[];
  characters_note?: string;
  hooks?: string;
  extra?: Record<string, unknown>;
}

export async function generateOutline(client: AIClient, storyId: string, opts?: { signal?: AbortSignal; userIntent?: string }): Promise<OutlineAIResult> {
  const { signal, userIntent } = opts ?? {};
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  if (story.architecture === "flow") throw new Error("整篇架构（不分章）无需生成卷章大纲：请直接创作全文，或先在故事信息里改为「卷/章」或「单一章节」架构。");
  if (story.status === "outlining") throw new Error("大纲正在生成中，请勿重复操作");

  setStoryStatus(storyId, "outlining");

  try {
    const messages: ChatMessage[] = [
      { role: "system", content: outlineSystemPrompt() },
      { role: "user", content: outlineUserPrompt({ story, brief: storyBrief(story) }, userIntent) }
    ];
    const castBlock = planningCharactersBlock(storyId);
    if (castBlock && messages[1]) {
      messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，据此设计卷章结构）\n${castBlock}` };
    }
    // 多线注入：作者已配置故事线时，第一卷章纲须按线推演（每章 lines 标注）
    const slText = storylineLinesForPrompt(storyId, 1); // 整书大纲先展开第一卷：只注入覆盖第 1 卷的线
    if (slText && messages[1]) {
      messages[1] = {
        ...messages[1],
        content: messages[1].content + `\n\n${slText}\n\n多线规划要求：每条线标注了活跃卷范围，第一卷章纲须推进范围覆盖第一卷的线（尤其是贯穿全书的主线）。每章用 lines 字段标注本章推进哪些线（主线每章至少推进一次；支线隔 2–3 章冒头一次；两线交汇处优先做成章节高潮/爆点；章末钩子常挂未收的线）。`
      };
    }
    const roleHint = storylineRoleHintText(storyId, 1);
    if (roleHint && messages[1]) {
      messages[1] = { ...messages[1], content: messages[1].content + roleHint };
    }
    const result = await client.chatJSON<OutlineAIResult>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });

    if (!Array.isArray(result.volumes) || result.volumes.length === 0) {
      throw new Error("AI 未返回卷/章结构");
    }
    await persistOutline(storyId, result);

    setStoryStatus(storyId, "outline_draft");
    return result;
  } catch (e) {
    setStoryStatus(storyId, storyReadyStatus(story));
    throw e;
  }
}

function storyReadyStatus(story: Story): "collecting" | "ready" {
  const need = [story.genre, story.core_idea];
  return need.every(Boolean) ? "ready" : "collecting";
}

/**
 * 持久化整份大纲到卷/章子目录。视为整树重建：
 * 旧 卷* 目录整体改名 .legacy-<ts> 留档（正文/细纲/审查都在里面，可回滚），再按新卷章落盘。
 */
export async function persistOutline(storyId: string, result: OutlineAIResult): Promise<void> {
  await withWriteLock(() => {
    const t = Date.now();
    const story = getStory(storyId);
    if (!story) throw new Error("故事不存在");

    // 更新故事标题与 extra（写 story.json）
    const extra = {
      ...(story.extra ?? {}),
      outline_core: result.core ?? "",
      outline_world: result.world ?? "",
      outline_structure: result.structure_note ?? "",
      outline_characters_note: result.characters_note ?? "",
      outline_hooks: result.hooks ?? "",
      outline_assumptions: result.extra?.assumptions ?? [],
      outline_generated_at: t // 本次大纲生成时间（过时提示用）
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
    // 整树重建：故事级线定义保留、事件作废重来、收束重置为贯穿；卷内新建的故事线随卷规划作废删除
    try { purgeAllStorylineEvents(storyId); } catch (e) { console.error("[outline] 清空故事线事件失败:", (e as Error).message); }
    try { resetStorylinesOnFullRegen(storyId); } catch (e) { console.error("[outline] 重建故事线状态失败:", (e as Error).message); }

    for (const vol of result.volumes ?? []) {
      const volId = uid("vol");
      const chapters = vol.chapters ?? [];
      // 卷内编号：每卷章节数 = 本卷 chapters 长度（或 AI 给的卷内 chapter_to）；不从全书累加
      const chapterCount = chapters.length;
      // 兼容：AI 可能给卷内 chapter_from/to；未给则 1..chapterCount；章节为空卷则 1..0（占位）
      const chapterFrom = chapterCount ? 1 : (vol.chapter_from ?? 1);
      const chapterTo = chapterCount ? chapterCount : (vol.chapter_to ?? chapterFrom);
      const volRow: VolumeRow = {
        id: volId,
        story_id: storyId,
        vol_no: vol.vol_no,
        title: vol.title,
        chapter_from: chapterFrom,
        chapter_to: chapterTo,
        theme: vol.theme,
        summary: vol.summary,
        status: "draft",
        created_at: t,
        updated_at: t,
        chapters: chapters.map((ch) => ({
          id: uid("ch"),
          story_id: storyId,
          volume_id: volId,
          chapter_no: ch.chapter_no,
          title: ch.title,
          attributes: ch.attributes ?? [],
          summary: ch.summary,
          word_target: ch.word_target ?? 3000,
          lines: Array.isArray(ch.lines) ? ch.lines.filter((x) => typeof x === "string" && x.trim()) : undefined,
          status: "draft",
          created_at: t,
          updated_at: t
        }))
      };

      const volDir = path.join(dir, `卷${volRow.vol_no}`);
      writeVolumeMeta(volDir, volRow); // writeJSON 内部 ensureDir 递归建目录
      for (const ch of volRow.chapters) {
        writeChapterRow(path.join(volDir, `第${ch.chapter_no}章`), ch);
      }
    }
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
  input: { volumeId?: string; title: string; attributes?: string[]; summary?: string; word_target?: number; before_chapter_no?: number }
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
          : null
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
  }[] }>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });

  const chapters = result.chapters ?? [];
  if (chapters.length === 0) throw new Error("AI 未返回章节");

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
  return { vol_no: vol.vol_no, chapters_count: chapters.length };
}

export { ATTRIBUTE_GUIDE };
