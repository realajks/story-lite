import fs from "node:fs";
import path from "node:path";
import { storyDir, storyFile, writeJSON, readJSON, listStoryDirs, withWriteLock } from "./storage.js";
import { listCharacters } from "./characters.js";
import { getChapter, getVolume, getVolumes } from "./outline.js";
import { uid } from "../db/index.js";

/**
 * 故事线管理（v1）：每故事一个 storylines.json（顶层，与 foreshadows.json 平级）。
 * 用途：作者在故事层声明若干条故事线（主线/支线），规划时：
 *   - 卷层 focus_lines 声明本卷推进哪些线；
 *   - 章层 lines 标注本章推进哪些线（可多条）；
 *   - 细纲剧情点 lines 标注该点推进哪条线（可多条，过渡/铺垫可无线）；
 *   - 事件流（events）记录"每条线每章发生了什么、进度到哪"，来源两类：
 *       outline = 细纲生成时的自动打底（计划视图）；
 *       prose   = 正文成章后由 AI 按正文归纳（实际视图，覆盖同章同线打底）。
 *   清理联动：成章重写(content/clear)、删章、删卷、整书/卷重规划时，
 *   必须调用 removeChapterStorylineEvents 清掉作废章节的事件（防旧稿污染）。
 */

export type StorylineKind = "主线" | "支线";
export type StorylineState = "进行中" | "已收束" | "搁置";
export type StorylineEventSource = "outline" | "prose";

export interface StorylineEvent {
  chapter_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  summary: string;
  source: StorylineEventSource;
  updated_at: number;
}

export interface Storyline {
  id: string;
  story_id: string;
  name: string;
  kind: StorylineKind;
  desc: string;
  characters: string[];
  goal: string;
  state: StorylineState;
  /** 活跃卷范围：贯穿全书 = vol_from 1, vol_to null；卷内短线 = from==to==该卷；多卷线 = from..to */
  vol_from: number;
  vol_to: number | null;
  events: StorylineEvent[];
  created_at: number;
  updated_at: number;
}

/** 主线断档阈值：主线距最近事件超过 N 章未推进即提示（可调） */
export const MAINLINE_GAP_THRESHOLD = 2;

function fileFor(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "storylines") : null;
}

function readAll(storyId: string): Storyline[] {
  const f = fileFor(storyId);
  if (!f) return [];
  const list = readJSON<Storyline[]>(f, []);
  if (!Array.isArray(list)) return [];
  for (const line of list) {
    if (!Number.isInteger(line.vol_from) || (line as { vol_from?: unknown }).vol_from === undefined) line.vol_from = 1;
    if (line.vol_to !== null && !Number.isInteger(line.vol_to)) line.vol_to = null;
  }
  return list;
}

/** 某卷是否在某线的活跃范围内（null=贯穿到最后） */
export function activeInVolume(line: Pick<Storyline, "vol_from" | "vol_to">, volNo: number): boolean {
  const from = Number.isInteger(line.vol_from) ? line.vol_from : 1;
  return from <= volNo && (line.vol_to === null || line.vol_to === undefined || (line.vol_to as number) >= volNo);
}

/** 范围文案（供 UI/注入） */
export function rangeLabel(line: Pick<Storyline, "vol_from" | "vol_to">): string {
  const from = Number.isInteger(line.vol_from) ? line.vol_from : 1;
  if (line.vol_to === null || line.vol_to === undefined) return from <= 1 ? "贯穿全书" : `第${from}卷起`;
  if (from === line.vol_to) return `仅第${from}卷`;
  return `第${from}–${line.vol_to}卷`;
}

function writeAll(storyId: string, list: Storyline[]): void {
  const f = fileFor(storyId);
  if (!f) return;
  writeJSON(f, list);
}

function liveEventTitle(e: StorylineEvent): string {
  const ch = getChapter(e.chapter_id);
  return ch?.title || e.chapter_title;
}

/** 全部故事线（按创建时间排序）；展示时用活章节刷新标题 */
export function listStorylines(storyId: string): Storyline[] {
  const list = readAll(storyId);
  list.sort((a, b) => a.created_at - b.created_at);
  for (const s of list) {
    for (const e of s.events) e.chapter_title = liveEventTitle(e);
  }
  return list;
}

export function getStoryline(storyId: string, id: string): Storyline | null {
  return readAll(storyId).find((s) => s.id === id) ?? null;
}

/** 卷章行上 lines 引用的线名映射（未知 id 不出现；供前端徽标/编辑） */
export function storylineNameMap(storyId: string): Record<string, string> {
  const m: Record<string, string> = {};
  for (const s of readAll(storyId)) m[s.id] = s.name;
  return m;
}

export interface StorylineInput {
  name?: string;
  kind?: StorylineKind;
  desc?: string;
  characters?: string[];
  goal?: string;
  state?: StorylineState;
  /** 活跃卷范围（贯穿=vol_to null） */
  vol_from?: number;
  vol_to?: number | null;
}

function normRange(input: { vol_from?: number; vol_to?: number | null }, cur?: { vol_from: number; vol_to: number | null }): { vol_from: number; vol_to: number | null } {
  let from = Number.isInteger(input.vol_from) && (input.vol_from as number) > 0 ? (input.vol_from as number) : (cur?.vol_from ?? 1);
  let to = input.vol_to === undefined ? (cur?.vol_to ?? null) : input.vol_to;
  if (to !== null && !Number.isInteger(to)) to = null;
  if (to !== null && (to as number) < from) to = from; // 结束卷不得小于起始卷
  return { vol_from: from, vol_to: to };
}

/** 新增一条故事线定义 */
export function addStoryline(storyId: string, input: StorylineInput): Storyline {
  const list = readAll(storyId);
  const t = Date.now();
  const rng = normRange(input);
  const line: Storyline = {
    id: uid("sl"),
    story_id: storyId,
    name: (input.name ?? "").trim() || "未命名线",
    kind: input.kind === "支线" ? "支线" : "主线",
    desc: (input.desc ?? "").trim(),
    characters: Array.isArray(input.characters) ? input.characters.map((c) => c.trim()).filter(Boolean) : [],
    goal: (input.goal ?? "").trim(),
    state: input.state === "已收束" || input.state === "搁置" ? input.state : "进行中",
    vol_from: rng.vol_from,
    vol_to: rng.vol_to,
    events: [],
    created_at: t,
    updated_at: t
  };
  list.push(line);
  writeAll(storyId, list);
  return line;
}

/** 更新故事线定义（events 不动；name 为空保留旧值） */
export function updateStoryline(storyId: string, id: string, patch: StorylineInput): Storyline | null {
  const list = readAll(storyId);
  const line = list.find((s) => s.id === id);
  if (!line) return null;
  if (typeof patch.name === "string" && patch.name.trim()) line.name = patch.name.trim();
  if (patch.kind === "主线" || patch.kind === "支线") line.kind = patch.kind;
  if (typeof patch.desc === "string") line.desc = patch.desc.trim();
  if (Array.isArray(patch.characters)) line.characters = patch.characters.map((c) => c.trim()).filter(Boolean);
  if (typeof patch.goal === "string") line.goal = patch.goal.trim();
  if (patch.state === "进行中" || patch.state === "已收束" || patch.state === "搁置") line.state = patch.state;
  line.updated_at = Date.now();
  writeAll(storyId, list);
  return line;
}

/** 删除故事线（仅删定义与事件；卷 focus_lines/章 lines/剧情点 lines 里的引用保留为悬空，读取时按 id 找不到即忽略） */
export function deleteStoryline(storyId: string, id: string): boolean {
  const list = readAll(storyId);
  const n = list.length;
  const kept = list.filter((s) => s.id !== id);
  if (kept.length === n) return false;
  writeAll(storyId, kept);
  return true;
}

/** 某章在某线上已有的事件（无则 null） */
function eventOf(line: Storyline, chapterId: string): StorylineEvent | null {
  return line.events.find((e) => e.chapter_id === chapterId) ?? null;
}

function snapOfChapter(chapterId: string): { vol_no: number; chapter_no: number; title: string } {
  const ch = getChapter(chapterId);
  if (!ch) return { vol_no: 0, chapter_no: 0, title: "" };
  const vol = ch.volume_id ? getVolume(ch.volume_id) : null;
  return { vol_no: vol?.vol_no ?? 0, chapter_no: ch.chapter_no, title: ch.title || "" };
}

/**
 * 写某章在某条线上的进展（细纲打底 source=outline / 正文归纳 source=prose）。
 * 同章同线只保留一条：prose 覆盖 outline（实际为准），同源重复写覆盖旧摘要。
 */
export function setChapterProgress(
  storyId: string,
  chapterId: string,
  lineId: string,
  summary: string,
  source: StorylineEventSource
): boolean {
  const list = readAll(storyId);
  const line = list.find((s) => s.id === lineId);
  if (!line) return false;
  const snap = snapOfChapter(chapterId);
  const t = Date.now();
  const existing = eventOf(line, chapterId);
  const text = (summary ?? "").trim();
  if (existing) {
    // prose 覆盖 outline；同源更新摘要；outline 不覆盖已存在的 prose
    if (existing.source === "prose" && source === "outline") return true;
    existing.summary = text || existing.summary;
    existing.source = source === "prose" ? "prose" : existing.source;
    existing.vol_no = snap.vol_no || existing.vol_no;
    existing.chapter_no = snap.chapter_no || existing.chapter_no;
    existing.chapter_title = snap.title || existing.chapter_title;
    existing.updated_at = t;
  } else {
    line.events.push({
      chapter_id: chapterId,
      vol_no: snap.vol_no,
      chapter_no: snap.chapter_no,
      chapter_title: snap.title,
      summary: text,
      source,
      updated_at: t
    });
  }
  line.updated_at = t;
  writeAll(storyId, list);
  return true;
}

/** 细纲自动打底：按剧情点 lines + 逐线摘要写 events（章节无剧情点归属的线不写） */
export function syncFromDetail(
  storyId: string,
  chapterId: string,
  progresses: { line_id?: string; summary?: string }[]
): number {
  let n = 0;
  for (const p of progresses ?? []) {
    if (!p?.line_id) continue;
    if (setChapterProgress(storyId, chapterId, p.line_id, p.summary ?? "", "outline")) n += 1;
  }
  return n;
}

/** 正文归纳：prose 覆盖打底 */
export function setChapterProseProgress(
  storyId: string,
  chapterId: string,
  progresses: { line_id?: string; summary?: string }[]
): number {
  let n = 0;
  for (const p of progresses ?? []) {
    if (!p?.line_id) continue;
    if (setChapterProgress(storyId, chapterId, p.line_id, p.summary ?? "", "prose")) n += 1;
  }
  return n;
}

/** 清理某章的事件（成章重写 content/clear、删章、删卷、整书/卷重规划时调用） */
export function removeChapterStorylineEvents(storyId: string, chapterId: string): number {
  const list = readAll(storyId);
  let n = 0;
  for (const s of list) {
    const kept = s.events.filter((e) => e.chapter_id !== chapterId);
    if (kept.length !== s.events.length) {
      s.events = kept;
      s.updated_at = Date.now();
      n += 1;
    }
  }
  if (n > 0) writeAll(storyId, list);
  return n;
}

/**
 * 删章级联清理（章节内容删了、相关故事线也清）：
 * - 删除该章在每条线上的推进节点；
 * - 某条线的 events 全部清空、且它的事件本来就只来自被删章（events 变空且 created 后无其他事件）时，
 *   语义上保留线定义（故事级资产），只提示需要人工决定是否删线；如需彻底删线，用 deleteStorylineById。
 * 返回：被删节点数、被删事件后变空的线 id（供 UI 提示「这些线已无事件，可手动删」）。
 */
export function cascadeDeleteStorylinesOfChapters(
  storyId: string,
  chapterIds: string[]
): { eventsRemoved: number; linesNowEmpty: string[] } {
  if (!chapterIds.length) return { eventsRemoved: 0, linesNowEmpty: [] };
  const set = new Set(chapterIds);
  const list = readAll(storyId);
  let eventsRemoved = 0;
  const linesNowEmpty: string[] = [];
  for (const s of list) {
    const before = s.events.length;
    const kept = s.events.filter((e) => !set.has(e.chapter_id));
    if (kept.length !== before) {
      eventsRemoved += before - kept.length;
      s.events = kept;
      s.updated_at = Date.now();
    }
    if (before > 0 && kept.length === 0) linesNowEmpty.push(s.id);
  }
  if (eventsRemoved > 0) writeAll(storyId, list);
  return { eventsRemoved, linesNowEmpty };
}

/** 删除一组故事线（id 列表），返回删除数量（删章后用于删「由该章首次推进」的线，目前由调用方决定） */
export function deleteStorylinesByIds(storyId: string, ids: string[]): number {
  if (!ids.length) return 0;
  const set = new Set(ids);
  const list = readAll(storyId);
  const kept = list.filter((s) => !set.has(s.id));
  const n = list.length - kept.length;
  if (n > 0) writeAll(storyId, kept);
  return n;
}

/** 批量清理（卷重规划/整树重建用；与 purgeForeshadowsOfChapters 配套） */
export function removeChapterStorylineEventsMany(storyId: string, chapterIds: string[]): number {
  if (!chapterIds.length) return 0;
  const set = new Set(chapterIds);
  const list = readAll(storyId);
  let n = 0;
  for (const s of list) {
    const kept = s.events.filter((e) => !set.has(e.chapter_id));
    if (kept.length !== s.events.length) {
      s.events = kept;
      s.updated_at = Date.now();
      n += 1;
    }
  }
  if (n > 0) writeAll(storyId, list);
  return n;
}

/** 只清某章 source=outline（细纲打底）的事件：细纲重生成 = 该章规划作废重来；prose（正文归纳）保留 */
export function removeChapterOutlineEvents(storyId: string, chapterId: string): number {
  const list = readAll(storyId);
  let n = 0;
  for (const s of list) {
    const kept = s.events.filter((e) => !(e.chapter_id === chapterId && e.source === "outline"));
    if (kept.length !== s.events.length) {
      s.events = kept;
      s.updated_at = Date.now();
      n += 1;
    }
  }
  if (n > 0) writeAll(storyId, list);
  return n;
}

/** 全书事件清空（整树重建/整书大纲重生成时：定义保留，全部推进记录作废重来） */
export function purgeAllStorylineEvents(storyId: string): number {
  const list = readAll(storyId);
  let n = 0;
  for (const s of list) {
    if (s.events.length) {
      s.events = [];
      s.updated_at = Date.now();
      n += 1;
    }
  }
  if (n > 0) writeAll(storyId, list);
  return n;
}

// ===== 供 prompt 注入的文本 =====

/** 全书当前最新章位置（卷号优先比较） */
function latestPos(storyId: string): { vol: number; ch: number } {
  let best = { vol: 0, ch: 0 };
  for (const v of getVolumes(storyId)) {
    for (const c of v.chapters) {
      if (v.vol_no > best.vol || (v.vol_no === best.vol && c.chapter_no > best.ch)) {
        best = { vol: v.vol_no, ch: c.chapter_no };
      }
    }
  }
  return best;
}

/** 某线最新事件的卷/章（无事件返回 null） */
function lastEventOf(line: Storyline): { vol_no: number; chapter_no: number } | null {
  if (!line.events.length) return null;
  let best: { vol_no: number; chapter_no: number } | null = null;
  for (const e of line.events) {
    if (!best || e.vol_no > best.vol_no || (e.vol_no === best.vol_no && e.chapter_no > best.chapter_no)) {
      best = { vol_no: e.vol_no, chapter_no: e.chapter_no };
    }
  }
  return best;
}

/** 主线断档提示：主线距最近推进超过阈值（同卷按章数、跨卷即提示）的线文本，供卷章纲生成前注入与面板提示 */
export function mainlineGapLines(storyId: string, threshold = MAINLINE_GAP_THRESHOLD, volumeNo?: number): string {
  const lines = readAll(storyId).filter((s) => s.kind === "主线" && s.state === "进行中" && (volumeNo === undefined ? true : activeInVolume(s, volumeNo)));
  if (!lines.length) return "（无进行中主线）";
  const latest = latestPos(storyId);
  const out: string[] = [];
  for (const s of lines) {
    const last = lastEventOf(s);
    if (!last) {
      out.push(`【主线断档提示】主线「${s.name}」尚无任何已规划的推进章节（事件流为空）——生成后续章纲时请尽快安排其推进。`);
      continue;
    }
    if (last.vol_no < latest.vol) {
      out.push(`【主线断档提示】主线「${s.name}」自第${last.vol_no}卷·第${last.chapter_no}章后未再推进，已进入第${latest.vol}卷——请在本卷章纲中尽早安排其推进。`);
      continue;
    }
    if (last.chapter_no >= latest.ch) continue; // 最新章即主线事件，无断档
    if (latest.ch - last.chapter_no > threshold) {
      out.push(`【主线断档提示】主线「${s.name}」已连续 ${latest.ch - last.chapter_no} 章未推进（最近：第${last.vol_no}卷·第${last.chapter_no}章）——请在本卷章纲中安排其继续推进。`);
    }
  }
  return out.length ? out.join("\n") : "（主线推进正常）";
}

/**
 * 供卷章纲/细纲生成注入的"故事线 + 状态"文本。
 * volumeNo 给出时只注入活跃于该卷的线（范围覆盖本卷），否则注入全部。
 */
export function storylineLinesForPrompt(storyId: string, volumeNo?: number, limit = 16): string {
  const all = readAll(storyId);
  const lines = all
    .filter((s) => (volumeNo === undefined ? true : activeInVolume(s, volumeNo)))
    // 主线优先、再按创建序——保证注入上限内主线/先建的线不被后建支线挤出
    .sort((a, b) => ((a.kind === "主线" ? 0 : 1) - (b.kind === "主线" ? 0 : 1)) || (a.created_at - b.created_at));
  if (!lines.length) return "";
  const rows = lines.slice(0, limit).map((s) => {
    const last = lastEventOf(s);
    const lastTxt = last ? `最近推进：第${last.vol_no}卷·第${last.chapter_no}章` : "尚未开始推进";
    const stateTxt = s.state === "进行中" ? "" : `（${s.state}）`;
    const rngTxt = s.vol_to === null && (s.vol_from ?? 1) <= 1 ? "" : `　范围：${rangeLabel(s)}`;
    return `- [id=${s.id}]【${s.kind}${stateTxt}】${s.name}：${s.desc || "（未描述）"}${s.characters.length ? `　参与角色：${s.characters.join("、")}` : ""}${s.goal ? `　线目标：${s.goal}` : ""}${rngTxt}　${lastTxt}`;
  });
  return `## 作者设定的故事线（多线规划必须围绕它们推演；id 必须原样使用）\n${rows.join("\n")}`;
}

// ===== 跨故事定位（面板按 id 操作时用，参照 foreshadow.locateEntry） =====

function locateLine(id: string): { dir: string; list: Storyline[]; idx: number } | null {
  for (const dir of listStoryDirs()) {
    const f = path.join(dir, "storylines.json");
    if (!fs.existsSync(f)) continue;
    const list = readJSON<Storyline[]>(f, []);
    const idx = list.findIndex((s) => s.id === id);
    if (idx >= 0) return { dir, list, idx };
  }
  return null;
}

/** 面板直接改状态（进行中/已收束/搁置），不动内容 */
export function setState(id: string, state: StorylineState): boolean {
  const loc = locateLine(id);
  if (!loc) return false;
  loc.list[loc.idx].state = state;
  loc.list[loc.idx].updated_at = Date.now();
  writeJSON(path.join(loc.dir, "storylines.json"), loc.list);
  return true;
}

export interface StorylinePatch {
  name?: string;
  kind?: StorylineKind;
  desc?: string;
  characters?: string[];
  goal?: string;
  state?: StorylineState;
  vol_from?: number;
  vol_to?: number | null;
}

/** 按全局 id 更新定义/状态（id 全局唯一；面板编辑用，免先查 story） */
export function updateStorylineById(id: string, patch: StorylinePatch): Storyline | null {
  const loc = locateLine(id);
  if (!loc) return null;
  const line = loc.list[loc.idx];
  if (typeof patch.name === "string" && patch.name.trim()) line.name = patch.name.trim();
  if (patch.kind === "主线" || patch.kind === "支线") line.kind = patch.kind;
  if (typeof patch.desc === "string") line.desc = patch.desc.trim();
  if (Array.isArray(patch.characters)) line.characters = patch.characters.map((c) => c.trim()).filter(Boolean);
  if (typeof patch.goal === "string") line.goal = patch.goal.trim();
  if (patch.state === "进行中" || patch.state === "已收束" || patch.state === "搁置") line.state = patch.state;
  if (patch.vol_from !== undefined || patch.vol_to !== undefined) {
    const rng = normRange(patch, { vol_from: line.vol_from, vol_to: line.vol_to });
    line.vol_from = rng.vol_from;
    line.vol_to = rng.vol_to;
  }
  line.updated_at = Date.now();
  writeJSON(path.join(loc.dir, "storylines.json"), loc.list);
  return line;
}

/** 按全局 id 删除（引用处的 lines 悬空即忽略） */
export function deleteStorylineById(id: string): boolean {
  const loc = locateLine(id);
  if (!loc) return false;
  loc.list.splice(loc.idx, 1);
  writeJSON(path.join(loc.dir, "storylines.json"), loc.list);
  return true;
}


/**
 * 整树重建/全书重规划（卷号可能全部重排）：
 * - 卷内新建的故事线（vol_from>1）随卷规划作废 → 删除；
 * - 故事级故事线（vol_from<=1，含已被某卷「本卷收束」的）→ 保留定义，收束重置为贯穿（vol_to=null），
 *   避免收束信息指向重建后错位的卷号；事件由调用方 purgeAllStorylineEvents 统一清空。
 */
export function resetStorylinesOnFullRegen(storyId: string): { removed: number; reset: number } {
  const list = readAll(storyId);
  const t = Date.now();
  const kept: Storyline[] = [];
  let removed = 0;
  let reset = 0;
  for (const s of list) {
    const from = Number.isInteger(s.vol_from) ? s.vol_from : 1;
    if (from > 1) { removed += 1; continue; }
    if (s.vol_to !== null && s.vol_to !== undefined) {
      s.vol_to = null;
      s.updated_at = t;
      reset += 1;
    }
    kept.push(s);
  }
  if (kept.length !== list.length || reset > 0) writeAll(storyId, kept);
  return { removed, reset };
}

/** 删卷：删除从该卷新建的故事线（vol_from==volNo，含「仅本卷」「本卷起延伸」「本卷起至第X卷」）；贯穿/其他卷的线保留 */
export function removeStorylinesOfVolume(storyId: string, volNo: number): number {
  const list = readAll(storyId);
  const kept = list.filter((s) => (s.vol_from ?? 1) !== volNo);
  const n = list.length - kept.length;
  if (n > 0) writeAll(storyId, kept);
  return n;
}

/** P2-3：正文归纳替换（写锁内：先清本章全部事件，再写入 prose 结果；避免并发读写丢更新） */
export async function replaceChapterStorylinesProgress(
  storyId: string,
  chapterId: string,
  entries: { line_id?: string; summary?: string }[]
): Promise<number> {
  return withWriteLock(() => {
    const list = readAll(storyId);
    const snap = snapOfChapter(chapterId);
    const t = Date.now();
    let changed = false;
    for (const s of list) {
      const before = s.events.length;
      s.events = s.events.filter((e) => e.chapter_id !== chapterId);
      if (s.events.length !== before) changed = true;
    }
    let written = 0;
    for (const e of entries) {
      const line = list.find((x) => x.id === e.line_id);
      if (!line) continue;
      const text = (e.summary ?? "").trim();
      line.events.push({
        chapter_id: chapterId,
        vol_no: snap.vol_no,
        chapter_no: snap.chapter_no,
        chapter_title: snap.title,
        summary: text,
        source: "prose",
        updated_at: t
      });
      line.updated_at = t;
      changed = true;
      written += 1;
    }
    if (changed) writeAll(storyId, list);
    return written;
  });
}


// ===== 方案A：线参与角色 vs 角色卡（只提示不强制；先建线后建卡是常态） =====

/** 活跃线（volumeNo 给出时只查该卷活跃线）的参与角色中，尚未在角色卡建档的名字 */
export function storylineRolesWithoutCards(
  storyId: string,
  volumeNo?: number
): { line: string; roles: string[] }[] {
  const cards = new Set(listCharacters(storyId).map((c) => (c.name || "").trim()).filter(Boolean));
  const out: { line: string; roles: string[] }[] = [];
  for (const s of readAll(storyId)) {
    if (volumeNo !== undefined && !activeInVolume(s, volumeNo)) continue;
    if (!Array.isArray(s.characters) || !s.characters.length) continue;
    const missing = s.characters.map((n) => (n || "").trim()).filter(Boolean).filter((n) => !cards.has(n));
    if (missing.length) out.push({ line: s.name, roles: [...new Set(missing)] });
  }
  return out;
}

/**
 * 供规划生成注入的提示文本（非空才追加）：告诉 AI 这些"参与角色"还没建角色卡，
 * 名字之外的身份应保守推定、不得当作作者设定喧宾夺主——作者补卡后重生成会校正。
 */
export function storylineRoleHintText(storyId: string, volumeNo?: number): string {
  const missing = storylineRolesWithoutCards(storyId, volumeNo);
  if (!missing.length) return "";
  const rows = missing.map((m) => `线「${m.line}」：${m.roles.join("、")}`).join("；");
  return `\n\n⚠️ 角色建档提示（仅提示，不阻塞）：以下故事线的参与角色尚未建立角色卡——${rows}。对这些人物：只按名字与题材/剧情梗概做**保守推定**（身份/性格别写得过满），不要当作作者已定设定；作者稍后会在角色管理补卡或修正。`;
}
