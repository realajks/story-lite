import { storyDir, storyFile, writeJSON, readJSON, listStoryDirs } from "./storage.js";
import { getStory } from "./story.js";
import { getFeatureMaxTokens } from "./settings.js";
import { uid, now } from "../db/index.js";

/**
 * 角色管理（吸收 storyforge 角色面板）：每个故事一个 characters.json。
 *   data/stories/<folder>/characters.json
 *   [ { id, story_id, name, role, profile, relations, notes, created_at, updated_at } ]
 */

/** 结构化人物关系：指向故事内另一张角色卡 */
export interface CharRelation {
  id: string;   // 目标角色 id（展示名实时解析，不存快照）
  note: string; // 关系描述（如 死敌 / 青梅竹马）
}

export interface StoryCharacter {
  id: string;
  story_id: string;
  name: string;
  role: string;          // 主角/配角/反派/关键配角…
  profile: string;       // 身份（一句话设定，含动机）
  relations: string;     // 历史自由文本关系（旧数据/向下兼容；新关系走 relations_list）
  relations_list: CharRelation[]; // 结构化关系（新）
  notes: string;         // 人物特点
  story_events?: StoryEvent[]; // 故事经历小传（模块D；读时缺省空）
  created_at: number;
  updated_at: number;
}

export interface CharacterInput {
  name?: string;
  role?: string;
  profile?: string;
  relations?: string;
  relations_list?: CharRelation[];
  notes?: string;
}

/** 读取时归一化：老数据没有 relations_list 时补空数组 */
function normalizeChar<T extends Partial<StoryCharacter>>(c: T): T {
  if (c && !Array.isArray(c.relations_list)) {
    (c as StoryCharacter).relations_list = [];
  }
  return c;
}

/** 校验/清洗关系列表：只保留指向同一故事、非自身的条目，按 id 去重（后者覆盖） */
function validateRelations(storyId: string, selfId: string | null, list: CharRelation[] | undefined): CharRelation[] {
  if (!Array.isArray(list)) return [];
  const all = listCharacters(storyId);
  const ids = new Set(all.map((x) => x.id));
  const out: CharRelation[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    if (!r || typeof r.id !== "string" || !r.id || r.id === selfId || !ids.has(r.id)) continue;
    if (seen.has(r.id)) {
      const prev = out.find((x) => x.id === r.id);
      if (prev) prev.note = typeof r.note === "string" ? r.note : "";
      continue;
    }
    seen.add(r.id);
    out.push({ id: r.id, note: typeof r.note === "string" ? r.note : "" });
  }
  return out;
}

function charsFile(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "characters") : null;
}

export function listCharacters(storyId: string): StoryCharacter[] {
  const file = charsFile(storyId);
  const list = file ? readJSON<StoryCharacter[]>(file, []) : [];
  for (const c of list) normalizeChar(c);
  return list;
}

/** 按 id 查找（扫描各故事目录，id 全局唯一） */
export function findCharacter(id: string): { char: StoryCharacter; storyId: string } | null {
  for (const dir of listStoryDirs()) {
    const list = readJSON<StoryCharacter[]>(storyFile(dir, "characters"), []);
    const c = list.find((x) => x.id === id);
    if (c) return { char: normalizeChar(c)!, storyId: c.story_id };
  }
  return null;
}

export function createCharacter(storyId: string, input: CharacterInput): StoryCharacter {
  if (!getStory(storyId)) throw new Error("故事不存在");
  const file = charsFile(storyId);
  if (!file) throw new Error("故事不存在");
  const t = now();
  const c: StoryCharacter = {
    id: uid("ch"),
    story_id: storyId,
    name: input.name ?? "",
    role: input.role ?? "",
    profile: input.profile ?? "",
    relations: input.relations ?? "",
    relations_list: validateRelations(storyId, null, input.relations_list),
    notes: input.notes ?? "",
    created_at: t,
    updated_at: t
  };
  const list = readJSON<StoryCharacter[]>(file, []);
  for (const x of list) normalizeChar(x);
  list.push(c);
  writeJSON(file, list);
  return c;
}

export function updateCharacter(id: string, patch: CharacterInput): StoryCharacter | null {
  const found = findCharacter(id);
  if (!found) return null;
  const file = charsFile(found.storyId);
  if (!file) return null;
  const list = readJSON<StoryCharacter[]>(file, []);
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  for (const x of list) normalizeChar(x);
  list[idx] = {
    ...list[idx],
    name: patch.name ?? list[idx].name,
    role: patch.role ?? list[idx].role,
    profile: patch.profile ?? list[idx].profile,
    relations: patch.relations ?? list[idx].relations,
    relations_list: patch.relations_list !== undefined
      ? validateRelations(found.storyId, id, patch.relations_list)
      : list[idx].relations_list,
    notes: patch.notes ?? list[idx].notes,
    updated_at: now()
  };
  writeJSON(file, list);
  return list[idx];
}

export function deleteCharacter(id: string): boolean {
  const found = findCharacter(id);
  if (!found) return false;
  const file = charsFile(found.storyId);
  if (!file) return false;
  const list = readJSON<StoryCharacter[]>(file, []);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  // 删除他人卡上指向该角色的结构化关系
  for (const c of next) {
    if (c.relations_list && c.relations_list.some((r) => r.id === id)) {
      c.relations_list = c.relations_list.filter((r) => r.id !== id);
    }
  }
  writeJSON(file, next);
  return true;
}

/** AI 角色建议（copilot）：基于故事信息生成角色构想；同批角色间的关系用名字引用，创建后解析为卡 id */
export async function suggestCharacters(
  client: import("../ai/client.js").AIClient,
  storyId: string,
  count: number
): Promise<StoryCharacter[]> {
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const messages = [
    { role: "system" as const, content: "你是一位小说人物设定师。" },
    {
      role: "user" as const,
      content: `为下面的故事设计 ${count} 个角色（含主角/配角/反派），每个角色给出：name（姓名）、role（定位，主角/配角/反派等）、profile（身份：一句话设定，含动机）、relations_list（与同批其他角色的关系数组，每项：name=对方的姓名（必须与同批其它角色完全同名）、note=关系描述，如 死敌/青梅竹马；对方不在本批就不写）。
故事标题：${story.title ?? ""}
题材：${story.genre ?? ""}
核心创意：${story.core_idea ?? ""}
结尾设定：${story.ending ?? ""}
只输出 JSON：{"characters":[{"name":"","role":"","profile":"","relations_list":[{"name":"","note":""}]}]}`
    }
  ];
  const result = await client.chatJSON<{
    characters?: {
      name?: string; role?: string; profile?: string;
      relations_list?: { name?: string; note?: string }[];
    }[];
  }>(messages, { temperature: 0.8, maxTokens: getFeatureMaxTokens("characters") });
  const t = now();
  const raw = result.characters ?? [];
  const created = raw.map((c) => {
    const ch: StoryCharacter = {
      id: uid("ch"),
      story_id: storyId,
      name: c.name ?? "",
      role: c.role ?? "",
      profile: c.profile ?? "",
      relations: "",
      relations_list: [],
      notes: "",
      created_at: t,
      updated_at: t
    };
    return ch;
  });
  // 同批名字 → id（宽松匹配：忽略首尾空白；重名取第一个）
  const nameToId = new Map<string, string>();
  for (const c of created) {
    const n = (c.name || "").trim();
    if (n && !nameToId.has(n)) nameToId.set(n, c.id);
  }
  const ids = new Set(created.map((c) => c.id));
  raw.forEach((src, i) => {
    const me = created[i];
    const list: CharRelation[] = [];
    for (const r of src.relations_list ?? []) {
      const targetId = nameToId.get((r.name || "").trim());
      if (!targetId || targetId === me.id || !ids.has(targetId)) continue;
      if (list.some((x) => x.id === targetId)) continue;
      list.push({ id: targetId, note: (r.note ?? "").trim() });
    }
    me.relations_list = list;
  });
  return created;
}

// ===== 故事经历小传（模块 D）=====

export interface StoryEvent {
  id: string;
  chapter_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  summary: string;
  updated_at: number;
}

export type CharWithEvents = StoryCharacter & { story_events?: StoryEvent[] };

function ensureEvents(c: CharWithEvents): StoryEvent[] {
  return Array.isArray(c.story_events) ? c.story_events : [];
}

function truncText(s: string, n: number): string {
  const t = (s ?? "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function persistChars(storyId: string, list: StoryCharacter[]): void {
  const file = charsFile(storyId);
  if (!file) return;
  for (const c of list) normalizeChar(c);
  writeJSON(file, list);
}

/** 删除某章在全部人物卡上的经历记录（成章重写 / 删除章节时调用） */
export function removeChapterEvents(storyId: string, chapterId: string): number {
  const list = listCharacters(storyId);
  if (!list.length) return 0;
  let removed = 0;
  for (const c of list) {
    const evs = ensureEvents(c as CharWithEvents);
    const kept = evs.filter((e) => e.chapter_id !== chapterId);
    if (kept.length !== evs.length) {
      (c as CharWithEvents).story_events = kept;
      removed += evs.length - kept.length;
    }
  }
  if (removed > 0) persistChars(storyId, list);
  return removed;
}

export interface ChapterEventEntry {
  name: string;
  summaries: string[];
}

export interface ChapterEventResult {
  updated: { name: string; count: number }[];
  unknown: string[];
}

/** 把本章经历写入人物卡：命中卡则覆盖该章旧记录；未命中返回名字提示补卡 */
export function setChapterEvents(
  storyId: string,
  chapterId: string,
  info: { vol_no: number; chapter_no: number; chapter_title: string },
  entries: ChapterEventEntry[]
): ChapterEventResult {
  const list = listCharacters(storyId);
  const byName = new Map<string, CharWithEvents>();
  for (const c of list) {
    const n = (c.name || "").trim();
    if (n && !byName.has(n)) byName.set(n, c as CharWithEvents);
  }
  const updated: { name: string; count: number }[] = [];
  const unknown: string[] = [];
  const t = now();
  for (const e of entries) {
    const key = (e.name || "").trim();
    const card = byName.get(key);
    const sums = (e.summaries ?? []).map((s) => truncText(s, 200)).filter(Boolean);
    if (!card) {
      if (key) unknown.push(key);
      continue;
    }
    const evs = ensureEvents(card).filter((ev) => ev.chapter_id !== chapterId);
    for (const s of sums) {
      evs.push({
        id: uid("ev"),
        chapter_id: chapterId,
        vol_no: info.vol_no,
        chapter_no: info.chapter_no,
        chapter_title: info.chapter_title,
        summary: s,
        updated_at: t
      });
    }
    card.story_events = evs;
    if (sums.length) updated.push({ name: card.name, count: sums.length });
  }
  if (updated.length || unknown.length) persistChars(storyId, list);
  return { updated, unknown };
}

/** 单条经历：改摘要 */
export function updateStoryEvent(characterId: string, eventId: string, summary: string): CharWithEvents | null {
  const found = findCharacter(characterId);
  if (!found) return null;
  const file = charsFile(found.storyId);
  if (!file) return null;
  const list = readJSON<StoryCharacter[]>(file, []);
  const idx = list.findIndex((x) => x.id === characterId);
  if (idx < 0) return null;
  const c = list[idx] as CharWithEvents;
  const evs = ensureEvents(c);
  const ei = evs.findIndex((e) => e.id === eventId);
  if (ei < 0) return null;
  evs[ei].summary = truncText(summary, 500);
  evs[ei].updated_at = now();
  c.story_events = evs;
  writeJSON(file, list);
  return c;
}

/** 单条经历：删除 */
export function deleteStoryEvent(characterId: string, eventId: string): CharWithEvents | null {
  const found = findCharacter(characterId);
  if (!found) return null;
  const file = charsFile(found.storyId);
  if (!file) return null;
  const list = readJSON<StoryCharacter[]>(file, []);
  const idx = list.findIndex((x) => x.id === characterId);
  if (idx < 0) return null;
  const c = list[idx] as CharWithEvents;
  const kept = ensureEvents(c).filter((e) => e.id !== eventId);
  if (kept.length === ensureEvents(c).length) return null;
  c.story_events = kept;
  writeJSON(file, list);
  return c;
}

/** 规划层（卷纲/章纲/细纲）：全员档案 = 姓名/定位/身份/关系 + 近期经历（最近 8 条） */
export function planningCharactersBlock(storyId: string, budget = 3000): string {
  const list = listCharacters(storyId);
  if (!list.length) return "";
  const nameOf = new Map(list.map((c) => [c.id, (c.name || "").trim()]));
  const out: string[] = [];
  let used = 0;
  for (const c of list) {
    const rels = (c.relations_list ?? [])
      .map((r) => `${nameOf.get(r.id) || "?"}：${truncText(r.note, 60)}`)
      .join("、");
    const hist = truncText(c.relations, 80);
    const line =
      `- ${c.name || "?"}（${c.role || "未定"}）：身份 ${truncText(c.profile, 120)}` +
      (rels ? `；关系 ${rels}` : "") +
      (hist ? `；旧备注 ${hist}` : "");
    const evs = [...ensureEvents(c as CharWithEvents)]
      .sort((a, b) => a.chapter_no - b.chapter_no || a.updated_at - b.updated_at)
      .slice(-8);
    const evText = evs.length
      ? `；近期经历 ${evs.map((e) => `第${e.chapter_no}章${e.summary ? truncText(e.summary, 70) : ""}`).join("；")}`
      : "";
    const full = line + evText;
    if (used + full.length > budget && out.length) break;
    out.push(full);
    used += full.length;
  }
  let joined = out.join("\n");
  if (joined.length > budget) joined = `${joined.slice(0, budget)}…`;
  return joined;
}

/** 成章层：按出场匹配（细纲剧情点+章节概要文本）返回 姓名/定位/习惯 + 近 3 章经历 */
export function sceneCharactersBlock(storyId: string, haystack: string, budget = 2500): string {
  const list = listCharacters(storyId);
  if (!list.length || !haystack) return "";
  const hit = list.filter((c) => {
    const n = (c.name || "").trim();
    return n.length >= 2 && haystack.includes(n);
  });
  if (!hit.length) return "";
  const out: string[] = [];
  let used = 0;
  for (const c of hit) {
    const recent = [...ensureEvents(c as CharWithEvents)]
      .sort((a, b) => a.chapter_no - b.chapter_no || a.updated_at - b.updated_at)
      .slice(-3)
      .map((e) => `第${e.chapter_no}章：${truncText(e.summary, 70)}`)
      .join("；");
    const line =
      `- ${c.name || "?"}（${c.role || "未定"}）：${truncText(c.notes || "（卡上未写人物特点）", 400)}` +
      (recent ? `；近期经历 ${recent}` : "");
    out.push(line);
    used += line.length;
  }
  let joined = out.join("\n");
  if (joined.length > budget) joined = `${joined.slice(0, budget)}…`;
  return joined;
}

/** 按给定 id 顺序重排人物卡（拖拽排序落库；未出现在 order 里的卡保持原相对顺序排尾） */
export function reorderCharacters(storyId: string, order: string[]): StoryCharacter[] {
  const file = charsFile(storyId);
  if (!file) return [];
  const list = readJSON<StoryCharacter[]>(file, []);
  for (const c of list) normalizeChar(c);
  const pos = new Map<string, number>();
  order.forEach((id, i) => { if (!pos.has(id)) pos.set(id, i); });
  const sorted = list.slice().sort((a, b) => {
    const pa = pos.get(a.id);
    const pb = pos.get(b.id);
    if (pa === undefined && pb === undefined) return 0;
    if (pa === undefined) return 1;
    if (pb === undefined) return -1;
    return pa - pb;
  });
  const same = sorted.every((c, i) => c.id === list[i].id);
  if (same) return list;
  writeJSON(file, sorted);
  return sorted;
}

// ===== AI 建议角色 v2：从最近正文解析新人物建档 =====

export interface TextCandidate {
  name: string;
  role: string;
  profile: string;
  notes: string;
  relations_list: { name: string; note: string }[]; // 名称引用（建卡时解析为 id）
}

export interface SuggestFromTextResult {
  candidates: TextCandidate[];
  suspects: { name: string; maybe_same_as: string }[];
  skipped: string[]; // 正文中出现但名单里已有、被防御性跳过的名字
  window: number;    // 实际参考的章节数
}

const SUGGEST_MAX = 8;
const CHAPTER_TEXT_CAP = 6000;
const TOTAL_TEXT_CAP = 20000;

function stripHtmlToText(html: string): string {
  return (html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 解析最近 N 章正文，找出角色库尚未建档的新人物，生成候选卡。
 * 纯解析、不落库；关系与疑似同人供用户确认。
 */
export async function suggestCharactersFromText(
  client: import("../ai/client.js").AIClient,
  storyId: string,
  chapters: { chapter_no: number; title: string; text: string }[]
): Promise<SuggestFromTextResult> {
  const roster = listCharacters(storyId).map((c) => (c.name || "").trim()).filter(Boolean);
  const window = chapters.length;

  // 拼正文（单章截断 + 总量截断）
  let total = 0;
  const parts: string[] = [];
  for (const ch of chapters) {
    const txt = stripHtmlToText(ch.text).slice(0, CHAPTER_TEXT_CAP);
    if (!txt) continue;
    parts.push(`## 第${ch.chapter_no}章${ch.title ? `《${ch.title}》` : ""}\n${txt}`);
    total += txt.length;
    if (total >= TOTAL_TEXT_CAP) break;
  }
  if (!parts.length) return { candidates: [], suspects: [], skipped: [], window: 0 };

  const messages = [
    { role: "system" as const, content: "你是小说人物档案员。只做人物识别与建档建议，不评论剧情、不剧透式分析。" },
    {
      role: "user" as const,
      content: `以下是某小说最近 ${window} 章已写正文。角色库现有名单（这些**不要**再建议，视为已建档）：\n${roster.length ? roster.join("、") : "（无）"}\n\n请从正文中找出**角色库还没有的新人物**并建档建议。规则：
1. 只收录"像会持续出场的人"：有名字/有固定称谓、有多处对话或动作、或承担一定戏份。只出现一次的纯路人（如"一个店员""戴口罩的男人"）不建，除非对话有特色或明显重要。
2. 每人生成：name（卡名，用正文里最正式的名字/称谓）、role（主角/配角/反派/关键配角，按该人物在文本中的功能判断）、profile（身份一句话，注明从哪些细节推断）、notes（人物特点：口头禅、习惯性动作、说话方式等，尽量引用原文的对话或动作）、relations_list（仅在能确认与名单内角色或本批其他新人的关系时填，name 必须用对方的确切姓名/称谓，note 简短）。
3. suspects：若你怀疑正文某称谓与角色库某位是同一人（如"老钱"≈已建档"钱师傅"），放进 suspects。
4. 最多 ${SUGGEST_MAX} 人，宁缺毋滥。
\n${parts.join("\n\n")}\n\n只输出 JSON：{"characters":[{"name":"","role":"","profile":"","notes":"","relations_list":[{"name":"","note":""}]}],"suspects":[{"name":"正文称谓","maybe_same_as":"已建档卡名"}]}`
    }
  ];
  const r = await client.chatJSON<{
    characters?: TextCandidate[];
    suspects?: { name?: string; maybe_same_as?: string }[];
  }>(messages, { temperature: 0.3, maxTokens: getFeatureMaxTokens("planner") });

  const rosterSet = new Set(roster);
  const skipped: string[] = [];
  const seen = new Set<string>();
  const candidates: TextCandidate[] = [];
  for (const raw of r?.characters ?? []) {
    const name = (raw?.name ?? "").trim();
    if (!name || name.length > 20) continue;
    if (rosterSet.has(name)) {
      if (!skipped.includes(name)) skipped.push(name);
      continue;
    }
    if (seen.has(name)) continue;
    seen.add(name);
    candidates.push({
      name,
      role: (raw?.role ?? "").trim(),
      profile: (raw?.profile ?? "").trim(),
      notes: (raw?.notes ?? "").trim(),
      relations_list: (raw?.relations_list ?? [])
        .map((x) => ({ name: (x?.name ?? "").trim(), note: (x?.note ?? "").trim() }))
        .filter((x) => x.name && x.note)
        .slice(0, 8)
    });
    if (candidates.length >= SUGGEST_MAX) break;
  }
  const suspects = (r?.suspects ?? [])
    .map((s) => ({ name: (s?.name ?? "").trim(), maybe_same_as: (s?.maybe_same_as ?? "").trim() }))
    .filter((s) => s.name && s.maybe_same_as && rosterSet.has(s.maybe_same_as) && s.name !== s.maybe_same_as)
    .slice(0, 8);
  return { candidates, suspects, skipped, window };
}
