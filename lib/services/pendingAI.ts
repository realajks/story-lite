import fs from "node:fs";
import path from "node:path";
import { chapterDirById, readJSON, storyDir, writeJSON } from "./storage.js";
import { getChapter } from "./outline.js";

/**
 * 后台 AI 任务产生的“待应用预览结果”持久化（按章存放在章目录）：
 * - polish：润色对照（用户切页/刷新后仍可恢复，应用或放弃后清除）
 * - review_revision：按复核报告修改润色（同上）
 * - deai_revision：按去AI味建议生成的修订对照（同上）
 *
 * 这些结果不直接改正文，写入由作者在页面确认后执行；文件只是恢复弹窗/对照用。
 */
export type PendingChapterKind = "polish" | "review_revision" | "deai_revision";
export type PendingStoryKind = "character_suggest";

const CHAPTER_KINDS: PendingChapterKind[] = ["polish", "review_revision", "deai_revision"];

function chapterPendingFile(chapterId: string, kind: PendingChapterKind): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  if (!cDir) return null;
  return path.join(cDir, `pending-${kind}.json`);
}

export function readPendingAI<T>(chapterId: string, kind: PendingChapterKind): T | null {
  const file = chapterPendingFile(chapterId, kind);
  if (!file) return null;
  return readJSON<T | null>(file, null);
}

export function writePendingAI<T>(chapterId: string, kind: PendingChapterKind, value: T): void {
  const file = chapterPendingFile(chapterId, kind);
  if (!file) return;
  writeJSON(file, value);
}

export function clearPendingAI(chapterId: string, kind: PendingChapterKind): void {
  const file = chapterPendingFile(chapterId, kind);
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* 文件不存在等：忽略 */
  }
}

/** 成章重写/清空正文时，旧正文派生的预览结果一并作废 */
export function clearAllPendingAI(chapterId: string): void {
  for (const kind of CHAPTER_KINDS) clearPendingAI(chapterId, kind);
}

function storyPendingFile(storyId: string, kind: PendingStoryKind): string | null {
  const dir = storyDir(storyId);
  if (!dir) return null;
  return path.join(dir, `pending-${kind}.json`);
}

export function readStoryPendingAI<T>(storyId: string, kind: PendingStoryKind): T | null {
  const file = storyPendingFile(storyId, kind);
  if (!file) return null;
  return readJSON<T | null>(file, null);
}

export function writeStoryPendingAI<T>(storyId: string, kind: PendingStoryKind, value: T): void {
  const file = storyPendingFile(storyId, kind);
  if (!file) return;
  writeJSON(file, value);
}

export function clearStoryPendingAI(storyId: string, kind: PendingStoryKind): void {
  const file = storyPendingFile(storyId, kind);
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* 文件不存在等：忽略 */
  }
}
