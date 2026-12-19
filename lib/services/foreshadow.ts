import fs from "node:fs";
import path from "node:path";
import { storyDir, storyFile, writeJSON, readJSON, listStoryDirs } from "./storage.js";
import { getChapter, getVolume } from "./outline.js";
import { uid } from "../db/index.js";

/**
 * 伏笔管理（v0.1）：每故事一个 foreshadows.json（顶层，与 notes.json 同级）。
 * 便签只读原则（UI 层）：条目的诞生/呼应/修改默认经由细纲（AI 生成或手动编辑剧情点）驱动，
 * 本模块只提供存储 + 查询 + 同步原语；仅受控的 AI 助手可通过 updateForeshadowContent 改伏笔文字（不动埋设章与呼应）。
 *
 * 条目：
 *   { id, story_id, volume_id, chapter_id, plot_point_id,
 *     vol_no, chapter_no, chapter_title,   // 埋设位置快照（章改名后读时尝试用活数据刷新）
 *     content, source: "ai" | "manual",
 *     replies: [ { chapter_id, vol_no, chapter_no, chapter_title, text, at } ],  // 呼应记录，可多条
 *     created_at, updated_at }
 * "已收" = replies.length > 0（有呼应记录即收，但可多次呼应多次追加）。
 */

export interface ForeshadowReply {
  chapter_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  text: string;
  at: number;
}

export interface ForeshadowEntry {
  id: string;
  story_id: string;
  volume_id: string;
  chapter_id: string;
  plot_point_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  content: string;
  source: "ai" | "manual";
  replies: ForeshadowReply[];
  shelved?: boolean; // 搁置：不再进"待回收"清单（如所埋章节被删除/剧情废弃），可在伏笔页恢复
  created_at: number;
  updated_at: number;
}

/** 细纲剧情点层面的最小入参（避免与 detail.ts 循环依赖） */
export interface ForeshadowPointSource {
  id: string;
  function?: string;
  summary?: string;
}

function fileFor(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "foreshadows") : null;
}

function readAll(storyId: string): ForeshadowEntry[] {
  const f = fileFor(storyId);
  if (!f) return [];
  const list = readJSON<ForeshadowEntry[]>(f, []);
  return Array.isArray(list) ? list : [];
}

function writeAll(storyId: string, list: ForeshadowEntry[]): void {
  const f = fileFor(storyId);
  if (!f) return;
  writeJSON(f, list);
}

/** 取章节所在卷号（卷不存在/已被重生成归档时回落 0） */
function volNoOf(chapterId: string, volumeId?: string | null): number {
  if (volumeId) {
    const vol = getVolume(volumeId);
    if (vol) return vol.vol_no;
  }
  const ch = getChapter(chapterId);
  const vol = ch?.volume_id ? getVolume(ch.volume_id) : null;
  return vol?.vol_no ?? 0;
}

function chapterTitleLive(chapterId: string, fallback: string): string {
  const ch = getChapter(chapterId);
  return ch?.title || fallback;
}

function snapOfChapter(chapterId: string, fallbackTitle = ""): {
  volume_id: string | null;
  vol_no: number;
  chapter_no: number;
  title: string;
} {
  const ch = getChapter(chapterId);
  if (!ch) return { volume_id: null, vol_no: 0, chapter_no: 0, title: fallbackTitle };
  return {
    volume_id: ch.volume_id ?? null,
    vol_no: volNoOf(chapterId, ch.volume_id),
    chapter_no: ch.chapter_no,
    title: ch.title || fallbackTitle
  };
}

/** 全部伏笔（按卷号/章号/创建时间排序）；展示时用活章节刷新标题 */
export function listForeshadows(storyId: string): ForeshadowEntry[] {
  const list = readAll(storyId);
  list.sort((a, b) => (a.vol_no - b.vol_no) || (a.chapter_no - b.chapter_no) || (a.created_at - b.created_at));
  // 章改名等情况下用实时标题刷新展示（章被重生成归档时回落快照）
  for (const e of list) e.chapter_title = chapterTitleLive(e.chapter_id, e.chapter_title);
  return list;
}

/** 某章的伏笔（含埋设于本章/呼应于本章的由 replies 反查展示用） */
export function listByChapter(storyId: string, chapterId: string): ForeshadowEntry[] {
  return readAll(storyId).filter((e) => e.chapter_id === chapterId);
}

export function isClosed(e: ForeshadowEntry): boolean {
  return e.replies.length > 0;
}

export function isShelved(e: ForeshadowEntry): boolean {
  return e.shelved === true;
}

/** 是否处于"待回收"状态（未被收、也未搁置） */
export function isOpen(e: ForeshadowEntry): boolean {
  return !isClosed(e) && !isShelved(e);
}

/** 供细纲 prompt 注入的"待回收伏笔清单"文本（限量、按位置排序；搁置的不给） */
export function openForeshadowLines(storyId: string, limit = 30): string {
  const open = readAll(storyId)
    .filter((e) => isOpen(e))
    .sort((a, b) => (a.vol_no - b.vol_no) || (a.chapter_no - b.chapter_no) || (a.created_at - b.created_at));
  const lines = open.slice(0, limit).map(
    (e) => `- [id=${e.id}] 第${e.vol_no}卷 · 第${e.chapter_no}章《${chapterTitleLive(e.chapter_id, e.chapter_title)}》：${(e.content || "").slice(0, 120)}`
  );
  if (lines.length === 0) return "（暂无）";
  return lines.join("\n");
}

/** 校验 id 是否指向本故事的真实伏笔 */
export function foreshadowExists(storyId: string, id: string): boolean {
  return readAll(storyId).some((e) => e.id === id);
}

/** 全部故事中按伏笔 id 定位（跨故事扫描） */
function locateEntry(id: string): { dir: string; list: ForeshadowEntry[]; idx: number } | null {
  for (const dir of listStoryDirs()) {
    const f = path.join(dir, "foreshadows.json");
    if (!fs.existsSync(f)) continue;
    const list = readJSON<ForeshadowEntry[]>(f, []);
    const idx = list.findIndex((e) => e.id === id);
    if (idx >= 0) return { dir, list, idx };
  }
  return null;
}

/** 伏笔页状态开关：搁置 / 恢复待回收（只改状态元数据，不动内容与呼应） */
export function setShelved(id: string, shelved: boolean): boolean {
  const loc = locateEntry(id);
  if (!loc) return false;
  const entry = loc.list[loc.idx];
  if (shelved && entry.replies.length > 0) return false; // 已有呼应不允许搁置（避免把已收历史藏掉）
  entry.shelved = shelved;
  entry.updated_at = Date.now();
  writeJSON(path.join(loc.dir, "foreshadows.json"), loc.list);
  return true;
}

/** 删除章节联动：该章埋设且无呼应的伏笔 → 标记搁置（有呼应的保持已收历史） */
export function shelveForeshadowsOfChapter(storyId: string, chapterId: string): number {
  const list = readAll(storyId);
  const t = Date.now();
  let n = 0;
  for (const e of list) {
    if (e.chapter_id === chapterId && e.replies.length === 0 && e.shelved !== true) {
      e.shelved = true;
      e.updated_at = t;
      n += 1;
    }
  }
  if (n > 0) writeAll(storyId, list);
  return n;
}

/**
 * 删章级联清理（章节内容删了、相关伏笔也删）：
 * - 删除埋设章 == 被删章的伏笔（无论有没有呼应）；
 * - 删除其他伏笔里 replies[].chapter_id 指向被删章的呼应记录；
 * - 被删除关联后若某伏笔的 replies 变空且它是「已收」，退回未收；若它原本就搁置则保持搁置。
 * 返回计数（供确认框/结果提示）。
 */
export function cascadeDeleteForeshadowsOfChapters(
  storyId: string,
  chapterIds: string[]
): { entriesRemoved: number; repliesRemoved: number } {
  if (!chapterIds.length) return { entriesRemoved: 0, repliesRemoved: 0 };
  const set = new Set(chapterIds);
  const list = readAll(storyId);
  const t = Date.now();
  const kept: ForeshadowEntry[] = [];
  let entriesRemoved = 0;
  let repliesRemoved = 0;
  for (const e of list) {
    // 埋设章被删 → 整条伏笔删除
    if (e.chapter_id && set.has(e.chapter_id)) {
      entriesRemoved += 1;
      continue;
    }
    // 呼应章被删 → 删对应呼应记录
    const before = e.replies.length;
    if (before > 0) {
      const next = e.replies.filter((r) => !set.has(r.chapter_id));
      if (next.length !== before) {
        repliesRemoved += before - next.length;
        e.replies = next;
        e.updated_at = t;
      }
    }
    kept.push(e);
  }
  if (entriesRemoved > 0 || repliesRemoved > 0) writeAll(storyId, kept);
  return { entriesRemoved, repliesRemoved };
}

/**
 * 作废清理：无条件删除挂在指定章节（被重生成作废的旧章）上的伏笔。
 * 与 shelveForeshadowsOfChapter 不同：重规划语义 = 旧剧情作废，伏笔不留（含已搁置/已收的），彻底清除防孤儿。
 */
export function purgeForeshadowsOfChapters(storyId: string, chapterIds: string[]): number {
  if (!chapterIds.length) return 0;
  const set = new Set(chapterIds);
  const list = readAll(storyId);
  const kept = list.filter((e) => !(e.chapter_id && set.has(e.chapter_id)));
  const n = list.length - kept.length;
  if (n > 0) writeAll(storyId, kept);
  return n;
}

/** 作废清理：无条件删除某章内挂在指定剧情点（旧细纲剧情点）上的伏笔（chapter_id 不变但 plot_point_id 作废） */
export function purgeForeshadowsOfPlotPoints(storyId: string, chapterId: string, plotPointIds: string[]): number {
  if (!plotPointIds.length) return 0;
  const set = new Set(plotPointIds);
  const list = readAll(storyId);
  const kept = list.filter((e) => !(e.chapter_id === chapterId && e.plot_point_id && set.has(e.plot_point_id)));
  const n = list.length - kept.length;
  if (n > 0) writeAll(storyId, kept);
  return n;
}

/** 作废清理：无条件删除某故事全部伏笔（整书大纲重生成时用） */
export function purgeAllForeshadows(storyId: string): number {
  const list = readAll(storyId);
  const n = list.length;
  if (n > 0) writeAll(storyId, []);
  return n;
}

/**
 * 细纲剧情点批量同步（AI 生成结果保存后 / 手动编辑剧情点保存后调用）：
 * - foreshadow=true → 按 chapter_id+plot_point_id 幂等建档/更新；
 * - resolves 里的伏笔 id → 向对应便签追加一条呼应记录（同一剧情点重复保存不重复追加）。
 */
export function syncFromPlotPoints(
  storyId: string,
  chapterId: string,
  points: {
    point: ForeshadowPointSource;
    foreshadow?: boolean;
    note?: string;
    resolves?: string[];
    source: "ai" | "manual";
  }[]
): void {
  const list = readAll(storyId);
  const t = Date.now();
  const snap = snapOfChapter(chapterId);
  const changed = new Set<number>();

  for (const item of points) {
    const { point, source } = item;
    if (item.foreshadow) {
      const existingIdx = list.findIndex((e) => e.chapter_id === chapterId && e.plot_point_id === point.id);
      const content = (item.note && item.note.trim()) || point.summary?.trim() || "（未描述）";
      if (existingIdx >= 0) {
        const e = list[existingIdx];
        e.content = content;
        e.source = source;
        e.vol_no = snap.vol_no || e.vol_no;
        e.chapter_no = snap.chapter_no || e.chapter_no;
        e.chapter_title = snap.title || e.chapter_title;
        e.volume_id = snap.volume_id ?? e.volume_id;
        e.updated_at = t;
        changed.add(existingIdx);
      } else {
        const entry: ForeshadowEntry = {
          id: uid("fs"),
          story_id: storyId,
          volume_id: snap.volume_id ?? "",
          chapter_id: chapterId,
          plot_point_id: point.id,
          vol_no: snap.vol_no,
          chapter_no: snap.chapter_no,
          chapter_title: snap.title,
          content,
          source,
          replies: [],
          created_at: t,
          updated_at: t
        };
        list.push(entry);
        changed.add(list.length - 1);
      }
    } else {
      // 取消伏笔：无呼应记录的直接移除（有历史呼应则保留为已收历史）
      const idx = list.findIndex((e) => e.chapter_id === chapterId && e.plot_point_id === point.id);
      if (idx >= 0 && list[idx].replies.length === 0) {
        list.splice(idx, 1);
        changed.add(idx);
      }
    }

    // 呼应已有伏笔
    for (const fid of item.resolves ?? []) {
      const targetIdx = list.findIndex((e) => e.id === fid);
      if (targetIdx < 0) continue;
      const replyText = `【${point.function || "推进"}】${point.summary?.trim() || ""}`;
      const dup = list[targetIdx].replies.some(
        (r) => r.chapter_id === chapterId && r.text === replyText && r.at === t
      );
      if (dup) continue;
      list[targetIdx].replies.push({
        chapter_id: chapterId,
        vol_no: snap.vol_no,
        chapter_no: snap.chapter_no,
        chapter_title: snap.title,
        text: replyText,
        at: t
      });
      list[targetIdx].updated_at = t;
      changed.add(targetIdx);
    }
  }
  if (changed.size > 0) writeAll(storyId, list);
}

/** 修改单条伏笔的内容（只改文字，不动埋设位置与呼应记录；由作者或受控助手调用） */
export function updateForeshadowContent(id: string, content: string): { ok: boolean; reason?: string } {
  const loc = locateEntry(id);
  if (!loc) return { ok: false, reason: "伏笔不存在" };
  const text = (content ?? "").trim();
  if (!text) return { ok: false, reason: "伏笔内容不能为空" };
  const entry = loc.list[loc.idx];
  entry.content = text.slice(0, 1000);
  entry.updated_at = Date.now();
  writeJSON(path.join(loc.dir, "foreshadows.json"), loc.list);
  return { ok: true };
}

/** 永久删除单条搁置伏笔（含其记录；未搁置/已有呼应的不允许，防误删历史） */
export function deleteEntry(id: string): { ok: boolean; reason?: string } {
  const loc = locateEntry(id);
  if (!loc) return { ok: false, reason: "伏笔不存在" };
  const entry = loc.list[loc.idx];
  if (entry.shelved !== true) return { ok: false, reason: "只有「搁置」状态的伏笔可以在这里永久删除；未收的可先标记搁置" };
  if (entry.replies.length > 0) return { ok: false, reason: "该伏笔已有呼应记录，不能直接删除" };
  loc.list.splice(loc.idx, 1);
  writeJSON(path.join(loc.dir, "foreshadows.json"), loc.list);
  return { ok: true };
}

/** 批量永久清理某故事的全部搁置伏笔 */
export function purgeShelved(storyId: string): number {
  const list = readAll(storyId);
  const kept = list.filter((e) => !(e.shelved === true && e.replies.length === 0));
  const n = list.length - kept.length;
  if (n > 0) writeAll(storyId, kept);
  return n;
}

/** B4 落库：按导入分析结果直接建立伏笔条目（未收或已收并附呼应） */
export function addImportedForeshadow(
  storyId: string,
  opts: { chapterId: string; content: string; resolvedChapterId?: string | null }
): boolean {
  const list = readAll(storyId);
  const t = Date.now();
  const ch = getChapter(opts.chapterId);
  if (!ch) return false;
  const vol = ch.volume_id ? getVolume(ch.volume_id) : null;
  const entry: ForeshadowEntry = {
    id: uid("fs"),
    story_id: storyId,
    volume_id: ch.volume_id ?? "",
    chapter_id: ch.id,
    plot_point_id: "",
    vol_no: vol?.vol_no ?? 0,
    chapter_no: ch.chapter_no,
    chapter_title: ch.title || "",
    content: opts.content,
    source: "manual",
    replies: [],
    created_at: t,
    updated_at: t
  };
  if (opts.resolvedChapterId) {
    const rch = getChapter(opts.resolvedChapterId);
    if (rch) {
      const rvol = rch.volume_id ? getVolume(rch.volume_id) : null;
      entry.replies.push({
        chapter_id: rch.id,
        vol_no: rvol?.vol_no ?? 0,
        chapter_no: rch.chapter_no,
        chapter_title: rch.title || "",
        text: "（资料导入标注：于本章呼应）",
        at: t
      });
    }
  }
  list.push(entry);
  writeAll(storyId, list);
  return true;
}

// ===== 正文识别伏笔的"待确认候选"（pending_foreshadows.json，故事级） =====
// 定稿归纳（正文蒸馏）识别出的疑似伏笔 → 先落这里待用户确认；
// 确认 → addImportedForeshadow 建档（正式伏笔，随伏笔系统跟踪回收）；忽略 → 移除。

export interface PendingForeshadow {
  id: string;
  story_id: string;
  chapter_id: string;
  chapter_title: string;
  hint: string;                 // AI 识别的一句话（埋了什么、大概何时收）
  status: "pending" | "confirmed" | "ignored";
  created_at: number;
}

function pendingFileFor(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "pending_foreshadows") : null;
}

export function listPendingForeshadows(storyId: string, chapterId?: string): PendingForeshadow[] {
  const f = pendingFileFor(storyId);
  if (!f) return [];
  const list = readJSON<PendingForeshadow[]>(f, []);
  if (!Array.isArray(list)) return [];
  const open = list.filter((x) => x.status === "pending");
  return chapterId ? open.filter((x) => x.chapter_id === chapterId) : open;
}

/** 覆盖式写入某章候选：先清该章 pending，再插新（避免重跑/正文修改后残留旧候选） */
export function replaceChapterPendingForeshadows(
  storyId: string,
  chapterId: string,
  hints: string[]
): PendingForeshadow[] {
  const f = pendingFileFor(storyId);
  if (!f) return [];
  const list = readJSON<PendingForeshadow[]>(f, []);
  const kept = (Array.isArray(list) ? list : []).filter((x) => !(x.chapter_id === chapterId && x.status === "pending"));
  const t = Date.now();
  const ch = getChapter(chapterId);
  const created: PendingForeshadow[] = [];
  for (const hint of hints) {
    const text = (hint ?? "").trim();
    if (!text) continue;
    const item: PendingForeshadow = {
      id: uid("pf"),
      story_id: storyId,
      chapter_id: chapterId,
      chapter_title: ch?.title ?? "",
      hint: text.slice(0, 200),
      status: "pending",
      created_at: t
    };
    kept.push(item);
    created.push(item);
  }
  writeJSON(f, kept);
  return created;
}

/** 确认：候选 → 正式伏笔建档（source=manual，无 plot_point，复用导入式建档） */
export function confirmPendingForeshadow(storyId: string, pendingId: string): { ok: boolean; reason?: string } {
  const f = pendingFileFor(storyId);
  if (!f) return { ok: false, reason: "无候选文件" };
  const list = readJSON<PendingForeshadow[]>(f, []);
  const idx = list.findIndex((x) => x.id === pendingId && x.status === "pending");
  if (idx < 0) return { ok: false, reason: "候选不存在或已处理" };
  const item = list[idx];
  const ok = addImportedForeshadow(storyId, { chapterId: item.chapter_id, content: item.hint });
  if (!ok) return { ok: false, reason: "章节不存在" };
  item.status = "confirmed";
  item.chapter_title = chapterTitleLive(item.chapter_id, item.chapter_title);
  writeJSON(f, list);
  return { ok: true };
}

/** 忽略：标记 ignored（保留历史，不反复出现） */
export function ignorePendingForeshadow(storyId: string, pendingId: string): boolean {
  const f = pendingFileFor(storyId);
  if (!f) return false;
  const list = readJSON<PendingForeshadow[]>(f, []);
  const idx = list.findIndex((x) => x.id === pendingId && x.status === "pending");
  if (idx < 0) return false;
  list[idx].status = "ignored";
  writeJSON(f, list);
  return true;
}

/** 清理联动：章删除/成章重写时，清该章全部候选（含已忽略，防孤儿） */
export function purgePendingForeshadowsOfChapter(storyId: string, chapterId: string): number {
  const f = pendingFileFor(storyId);
  if (!f) return 0;
  const list = readJSON<PendingForeshadow[]>(f, []);
  const kept = (Array.isArray(list) ? list : []).filter((x) => x.chapter_id !== chapterId);
  const n = (Array.isArray(list) ? list : []).length - kept.length;
  if (n > 0) writeJSON(f, kept);
  return n;
}
