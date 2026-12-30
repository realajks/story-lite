import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON, readJSON, chapterDirById } from "./storage.js";
import { getChapter } from "./outline.js";
import { getPlotPoints } from "./detail.js";
import { stripHtml } from "../review/stats.js";

export const CHAPTER_LOCKED_MESSAGE = "正文已锁定，修改请解锁。";

/** 正文锁（chapter.locked）是硬门槛：手动保存、成章、复核/去AI味写回、清空等都不能越过。 */
export function assertChapterUnlocked(chapterId: string): void {
  const ch = getChapter(chapterId);
  if (ch?.locked) throw new Error(CHAPTER_LOCKED_MESSAGE);
}

/**
 * 章节正文存储（M5 升级：双版本 + 剧情点分段；v0.1 存储改造后落单章文件）。
 *   data/stories/<folder>/卷N/第M章/content.json
 *   {
 *     ai_draft:   { content, at } | null   // AI 最后一稿（整章 HTML）
 *     user_version: { content, at } | null // 用户修改稿（整章 HTML）
 *     segments: [ { plot_point_id, seq, ai, user } ]  // 按剧情点切分
 *     updated_at
 *   }
 * 兼容旧单条结构 { content, updated_at }：读取时归一化为 user_version。
 */

export interface ChapterContentBlock {
  content: string;
  at: number;
}

export interface PlotSegment {
  plot_point_id: string;
  seq: number;
  ai: string;   // AI 生成的该剧情点段落
  user: string; // 用户修改后的该剧情点段落
}

export interface ChapterContent {
  ai_draft: ChapterContentBlock | null;
  user_version: ChapterContentBlock | null;
  segments: PlotSegment[];
  updated_at: number;
}

export type LegacyContentEntry = { content: string; updated_at: number };
type RawEntry = Partial<ChapterContent> & Partial<LegacyContentEntry>;

/** 章目录下的正文文件路径（章不存在则 null） */
function contentFileForChapter(chapterId: string): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  return cDir ? path.join(cDir, "content.json") : null;
}

export function countWords(text: string): number {
  // 正文字数口径：只算纯文本（去掉 HTML 标签与空白），与实际阅读字数一致
  return stripHtml(text).replace(/\s+/g, "").length;
}

/** 旧结构归一化（{content,updated_at} → user_version） */
function normalize(raw: RawEntry): ChapterContent {
  if (raw.ai_draft || raw.user_version || raw.segments) {
    return {
      ai_draft: raw.ai_draft ?? null,
      user_version: raw.user_version ?? null,
      segments: raw.segments ?? [],
      updated_at: raw.updated_at ?? 0
    };
  }
  // 旧结构
  const legacy = raw as LegacyContentEntry;
  return {
    ai_draft: null,
    user_version: legacy.content ? { content: legacy.content, at: legacy.updated_at } : null,
    segments: [],
    updated_at: legacy.updated_at ?? 0
  };
}

function emptyEntry(): ChapterContent {
  return { ai_draft: null, user_version: null, segments: [], updated_at: 0 };
}

function readEntry(chapterId: string): { file: string; entry: ChapterContent } | null {
  const file = contentFileForChapter(chapterId);
  if (!file) return null;
  const raw = readJSON<RawEntry>(file, {});
  return { file, entry: raw && Object.keys(raw).length ? normalize(raw) : emptyEntry() };
}

function persist(file: string, entry: ChapterContent): void {
  writeJSON(file, entry);
}

export interface ChapterContentView {
  ai_draft: string;
  ai_draft_at: number;
  user_version: string;
  user_version_at: number;
  segments: PlotSegment[];
  word_count: number;
  updated_at: number;
}

export function getChapterContent(chapterId: string): ChapterContentView | null {
  const found = readEntry(chapterId);
  if (!found) return null;
  const e = found.entry;
  const current = e.user_version ?? e.ai_draft;
  return {
    ai_draft: e.ai_draft?.content ?? "",
    ai_draft_at: e.ai_draft?.at ?? 0,
    user_version: e.user_version?.content ?? "",
    user_version_at: e.user_version?.at ?? 0,
    segments: e.segments,
    word_count: current ? countWords(current.content) : 0,
    updated_at: e.updated_at
  };
}

/** 整章保存（编辑器主路径）：更新 user_version，保留 ai_draft 与 segments */
export function saveChapterContent(
  chapterId: string,
  content: string
): { content: string; updated_at: number; word_count: number } | null {
  assertChapterUnlocked(chapterId);
  const found = readEntry(chapterId);
  if (!found) return null;
  const e = found.entry;
  // 内容完全一致时不做落盘、不刷新 updated_at：
  // 编辑器/复核在动作前会先保存当前稿；若正文未改，不应让正文版本号变化，
  // 否则会把按内容版本判定的复核报告、修订对照等误判为过期。
  if (e.user_version && e.user_version.content === content) {
    return { content, updated_at: e.updated_at, word_count: countWords(content) };
  }
  const now = Date.now();
  e.user_version = { content, at: now };
  e.updated_at = now;
  persist(found.file, e);
  return { content, updated_at: now, word_count: countWords(content) };
}

/**
 * 成章保存：AI 一次性生成的整章 + 按剧情点切分的 blocks。
 * 设置 ai_draft、segments（user 初始 = ai），user_version 初始 = 整章。
 */
export function saveAiDraft(
  chapterId: string,
  fullContent: string,
  blocks: { plot_point_id: string; html: string }[]
): ChapterContentView | null {
  assertChapterUnlocked(chapterId);
  const found = readEntry(chapterId);
  if (!found) return null;
  const e = found.entry;
  const now = Date.now();
  e.ai_draft = { content: fullContent, at: now };
  const pointSeq = new Map(getPlotPoints(chapterId).map((p) => [p.id, p.seq]));
  e.segments = blocks
    .filter((b) => pointSeq.has(b.plot_point_id))
    .map((b) => ({ plot_point_id: b.plot_point_id, seq: pointSeq.get(b.plot_point_id)!, ai: b.html, user: b.html }))
    .sort((a, b) => a.seq - b.seq);
  e.user_version = { content: fullContent, at: now };
  e.updated_at = now;
  persist(found.file, e);
  return getChapterContent(chapterId);
}

/** 单剧情点保存（逐点修改路径）：更新 segments.user，并按 seq 重拼 user_version */
export function saveSegment(
  chapterId: string,
  plotPointId: string,
  content: string
): ChapterContentView | null {
  assertChapterUnlocked(chapterId);
  const found = readEntry(chapterId);
  if (!found) return null;
  const e = found.entry;
  const seg = e.segments.find((s) => s.plot_point_id === plotPointId);
  if (!seg) return null;
  seg.user = content;
  seg.ai = seg.ai || content;
  const now = Date.now();
  e.user_version = {
    content: e.segments.sort((a, b) => a.seq - b.seq).map((s) => s.user).join(""),
    at: now
  };
  e.updated_at = now;
  persist(found.file, e);
  return getChapterContent(chapterId);
}

/**
 * 成章前清空正文（重写语义）：旧稿（user_version / ai_draft / segments）整体改名
 * .legacy-<ts> 留档后可回滚，然后落空条目。返回是否实际清除了内容。
 */
export function clearChapterContent(chapterId: string): { cleared: boolean } {
  assertChapterUnlocked(chapterId);
  const found = readEntry(chapterId);
  if (!found) return { cleared: false };
  const e = found.entry;
  const hasAny = Boolean(e.user_version?.content || e.ai_draft?.content || e.segments.length);
  if (!hasAny) return { cleared: false };
  try {
    fsRename(found.file, `${found.file}.legacy-${Date.now()}`);
  } catch (err) {
    console.error("[content] 旧稿留档失败，仍继续清空:", (err as Error).message);
  }
  persist(found.file, { ...emptyEntry(), updated_at: Date.now() });
  return { cleared: true };
}

/** 取某剧情点的分段（无则 null） */
export function getSegment(chapterId: string, plotPointId: string): PlotSegment | null {
  const found = readEntry(chapterId);
  if (!found) return null;
  return found.entry.segments.find((s) => s.plot_point_id === plotPointId) ?? null;
}

/** 落库直写前备份：把章下已有正文文件改名 .legacy-<ts>（旧稿留档，可回滚） */
function fsExists(p: string): boolean { try { return fs.existsSync(p); } catch { return false; } }
function fsRename(a: string, b: string): void { fs.renameSync(a, b); }

export function backupContentFile(chapterId: string): boolean {
  const file = contentFileForChapter(chapterId);
  if (!file || !fsExists(file)) return false;
  try {
    fsRename(file, `${file}.legacy-${Date.now()}`);
    return true;
  } catch (e) {
    console.error("[content] 正文留档失败:", (e as Error).message);
    return false;
  }
}

/** 纯文本 → 段落 HTML（编辑器正文格式）：每非空行一个 <p>；已是 HTML 则原样返回 */
export function htmlFromPlain(text: string): string {
  const t = (text || "").trim();
  if (!t) return "";
  if (/<[a-zA-Z][^>]*>/.test(t)) return t; // 已含标签，视为 HTML
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 优先以空行分段：一段内的折行合并为一个 <p>（中文直接拼接，不加空格）
  if (/\n\s*\n/.test(t)) {
    return t
      .split(/\n\s*\n/)
      .map((block) => block.split(/\n+/).map((l) => l.trim()).filter(Boolean).join(""))
      .filter(Boolean)
      .map((para) => `<p>${esc(para)}</p>`)
      .join("");
  }
  // 无空行（每自然段即一行）：每行一个 <p>
  return t
    .split(/\n+/)
    .map((ln) => ln.trim())
    .filter(Boolean)
    .map((ln) => `<p>${esc(ln)}</p>`)
    .join("");
}
