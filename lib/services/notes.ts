import { storyDir, storyFile, writeJSON, readJSON, listStoryDirs } from "./storage.js";
import { getFeatureMaxTokens } from "./settings.js";
import { uid } from "../db/index.js";
import { getChapter, getVolume } from "./outline.js";
import { AIClient, type ChatMessage } from "../ai/client.js";

/**
 * 便签服务：三级归属（故事/卷/章）。
 * - 每个项目一个 notes.json（项目间隔离）
 * - scope: story（整体想法，故事总览）/ volume（卷级存货，卷总纲页）/ chapter（章级灵感，细纲页添加、写作页呈现）
 * - 旧数据（无 scope/target_id）读时归一化为 story 级，向后兼容
 */

export type NoteScope = "story" | "volume" | "chapter";

export interface Note {
  id: string;
  story_id: string;
  scope: NoteScope;
  target_id: string | null; // volume/chapter 的 id；story 级为 null
  title: string;
  content: string;
  archived?: boolean; // 归档：不显示（故事级便签管理可取消归档）
  created_at: number;
  updated_at: number;
}

export interface NoteInput {
  content?: string;
  title?: string;
  scope?: NoteScope;
  targetId?: string | null;
  archived?: boolean;
}

function notesFile(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "notes") : null;
}

function normalizeNote(n: Partial<Note>, fallbackStory: string): Note {
  return {
    id: n.id as string,
    story_id: (n.story_id as string) ?? fallbackStory,
    scope: (n.scope as NoteScope) ?? "story",
    target_id: (n.target_id as string | null) ?? null,
    title: n.title ?? "",
    content: n.content ?? "",
    archived: n.archived === true,
    created_at: n.created_at ?? 0,
    updated_at: n.updated_at ?? 0
  };
}

function readNotes(storyId: string): Note[] {
  const file = notesFile(storyId);
  const raw = file ? readJSON<Partial<Note>[]>(file, []) : [];
  return raw.filter((n) => n && n.id).map((n) => normalizeNote(n, storyId));
}

function writeNotes(storyId: string, notes: Note[]): boolean {
  const file = notesFile(storyId);
  if (!file) return false;
  writeJSON(file, notes);
  return true;
}

function resolveStoryOfTarget(scope: NoteScope, targetId: string | null): string | null {
  if (scope === "volume" && targetId) return getVolume(targetId)?.story_id ?? null;
  if (scope === "chapter" && targetId) return getChapter(targetId)?.story_id ?? null;
  return null;
}

/** 某故事的便签（默认不含归档，最新在前） */
export function listNotes(storyId: string): Note[] {
  return readNotes(storyId)
    .filter((n) => n.archived !== true)
    .sort((a, b) => b.updated_at - a.updated_at);
}

/** 已归档的便签（故事级管理可查看/取消归档） */
export function listArchivedNotes(storyId: string): Note[] {
  return readNotes(storyId)
    .filter((n) => n.archived === true)
    .sort((a, b) => b.updated_at - a.updated_at);
}

/** 按归属筛选（不含归档） */
export function listNotesByScope(storyId: string, scope: NoteScope, targetId: string | null = null): Note[] {
  return listNotes(storyId).filter((n) => n.scope === scope && (targetId === null || n.target_id === targetId));
}

/** 某卷的便签 */
export function listVolumeNotes(storyId: string, volumeId: string): Note[] {
  return listNotesByScope(storyId, "volume", volumeId);
}

/** 某章的便签 */
export function listChapterNotes(storyId: string, chapterId: string): Note[] {
  return listNotesByScope(storyId, "chapter", chapterId);
}

export function getNote(storyId: string, noteId: string): Note | null {
  return readNotes(storyId).find((n) => n.id === noteId) ?? null;
}

/** 按 id 跨故事查找（id 全局唯一） */
export function findNote(noteId: string): { note: Note; storyId: string } | null {
  for (const dir of listStoryDirs()) {
    const raw = readJSON<Partial<Note>[]>(storyFile(dir, "notes"), []);
    const n = raw.find((x) => x && x.id === noteId);
    if (n) {
      const storyId = (n.story_id as string) || "";
      return { note: normalizeNote(n, storyId), storyId };
    }
  }
  return null;
}

/**
 * 创建便签。storyId 是便签所属故事；若 scope=volume/chapter 且给了 targetId，
 * 自动用目标所属故事（跨故事防呆）。
 */
export function createNote(storyId: string, content: string, input: NoteInput = {}): Note {
  const scope = input.scope ?? "story";
  let targetId = input.targetId ?? null;
  if (scope !== "story") {
    const own = resolveStoryOfTarget(scope, targetId);
    if (own) storyId = own; // 目标卷/章属于哪个故事，便签就进哪个故事的库
  }
  const t = Date.now();
  const note: Note = {
    id: uid("nt"),
    story_id: storyId,
    scope,
    target_id: scope === "story" ? null : targetId,
    title: input.title ?? "",
    content,
    created_at: t,
    updated_at: t
  };
  const notes = readNotes(storyId);
  notes.push(note);
  if (!writeNotes(storyId, notes)) throw new Error("项目不存在");
  return note;
}

export function updateNote(storyId: string, noteId: string, patch: NoteInput): Note | null {
  const notes = readNotes(storyId);
  const idx = notes.findIndex((n) => n.id === noteId);
  if (idx < 0) return null;
  const cur = notes[idx];
  const next: Note = {
    ...cur,
    content: patch.content !== undefined ? patch.content : cur.content,
    title: patch.title !== undefined ? patch.title : cur.title,
    updated_at: Date.now()
  };
  if (patch.archived !== undefined) next.archived = patch.archived;
  if (patch.scope !== undefined) {
    next.scope = patch.scope;
    next.target_id = patch.scope === "story" ? null : (patch.targetId ?? cur.target_id);
  } else if (patch.targetId !== undefined) {
    next.target_id = patch.targetId;
  }
  // 挪到其他故事（目标卷/章属于别的故事）
  if (next.scope !== "story" && next.target_id) {
    const own = resolveStoryOfTarget(next.scope, next.target_id);
    if (own && own !== storyId) {
      notes.splice(idx, 1);
      writeNotes(storyId, notes);
      next.story_id = own;
      const targetNotes = readNotes(own);
      targetNotes.push(next);
      writeNotes(own, targetNotes);
      return next;
    }
  }
  notes[idx] = next;
  writeNotes(storyId, notes);
  return next;
}

export function deleteNote(storyId: string, noteId: string): boolean {
  const notes = readNotes(storyId);
  const next = notes.filter((n) => n.id !== noteId);
  if (next.length === notes.length) return false;
  return writeNotes(storyId, next);
}

/** 删除整卷时调用：卷级便签 + 卷内各章便签 → 全部提升为故事级 */
export function promoteVolumeNotesToStory(storyId: string, volumeId: string, chapterIds: string[]): number {
  const notes = readNotes(storyId);
  const chSet = new Set(chapterIds);
  const t = Date.now();
  let moved = 0;
  for (const n of notes) {
    const hit = (n.scope === "volume" && n.target_id === volumeId) || (n.scope === "chapter" && n.target_id !== null && chSet.has(n.target_id));
    if (hit) {
      n.scope = "story";
      n.target_id = null;
      n.updated_at = t;
      moved += 1;
    }
  }
  if (moved > 0) writeNotes(storyId, notes);
  return moved;
}

/** 删除章节时调用：把挂在被删章下的便签提升为故事级，避免丢失/悬空 */
export function promoteChapterNotesToStory(storyId: string, chapterId: string): number {
  const notes = readNotes(storyId);
  const t = Date.now();
  let moved = 0;
  for (const n of notes) {
    if (n.scope === "chapter" && n.target_id === chapterId) {
      n.scope = "story";
      n.target_id = null;
      n.updated_at = t;
      moved += 1;
    }
  }
  if (moved > 0) writeNotes(storyId, notes);
  return moved;
}

/** AI 给便签内容生成简短标题 */
export async function summarizeNoteTitle(client: AIClient, content: string): Promise<string> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "你是一个便签标题生成器。用户会给你一段碎片化的笔记内容（可能是小说灵感、生活想法等），请给它拟一个简短、能概括核心意思的标题（8–20 字，中文）。只输出标题本身，不要引号、不要解释、不要换行。"
    },
    { role: "user", content: content.slice(0, 6000) }
  ];
  const raw = await client.chat(messages, { maxTokens: getFeatureMaxTokens("summarize"), temperature: 0.3 });
  const title = raw.trim().replace(/^["'「『]|["'」』]$/g, "").split("\n")[0].trim();
  return title || "未命名便签";
}

/** 摘要：取前 N 字（用于便签纸卡片显示） */
export function noteSummary(content: string, max = 80): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}
