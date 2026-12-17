import { storyDir, storyFile, writeJSON, readJSON, listStoryDirs } from "./storage.js";
import { getStory } from "./story.js";
import { getVolumes } from "./outline.js";
import { listStorylines } from "./storylines.js";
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
  profile: string;       // 一句话（是谁 + 当下最想要/最怕什么）
  relations: string;     // 历史自由文本关系（旧数据/向下兼容；新关系走 relations_list）
  relations_list: CharRelation[]; // 结构化关系（新）
  notes: string;         // 人物特点与声线（性格、说话方式、压力下的小动作）
  /** 角色 DNA（可选自由文本：来历、执念、秘密、底线、变化…；不限定字段） */
  dna?: string;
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
  dna?: string;
}

/** 旧版 8 项 DNA 字段：只在读旧卡时迁移成一段自由文本；新卡不再写这些键 */
interface LegacyDnaFields {
  dna_origin?: string;
  dna_desire?: string;
  dna_fear?: string;
  dna_thinking?: string;
  dna_voice?: string;
  dna_stress?: string;
  dna_secret?: string;
  dna_arc?: string;
}
const LEGACY_DNA_KEYS: (keyof LegacyDnaFields)[] = [
  "dna_origin", "dna_desire", "dna_fear", "dna_thinking", "dna_voice", "dna_stress", "dna_secret", "dna_arc"
];

function legacyDnaToText(c: LegacyDnaFields): string {
  const pairs: [string, string | undefined][] = [
    ["童年与成因", c.dna_origin],
    ["核心欲望", c.dna_desire],
    ["核心恐惧", c.dna_fear],
    ["思维模式", c.dna_thinking],
    ["语言指纹", c.dna_voice],
    ["压力反应", c.dna_stress],
    ["秘密与自我欺骗", c.dna_secret],
    ["底线与弧光", c.dna_arc]
  ];
  return pairs
    .map(([label, v]) => {
      const s = (v ?? "").trim();
      return s ? `${label}：${s}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

/** 读取时归一化：老数据没有 relations_list 时补空数组；旧 8 项 DNA 合并成自由文本 */
function normalizeChar<T extends Partial<StoryCharacter>>(c: T): T {
  if (c && !Array.isArray(c.relations_list)) {
    (c as StoryCharacter).relations_list = [];
  }
  if (c) {
    const legacy = c as T & LegacyDnaFields;
    if (!c.dna) {
      const migrated = legacyDnaToText(legacy);
      if (migrated) c.dna = migrated;
    }
    for (const k of LEGACY_DNA_KEYS) delete (legacy as Record<string, unknown>)[k];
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
    dna: input.dna ?? "",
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
    dna: patch.dna ?? list[idx].dna,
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

/**
 * AI 角色建议（规划层）：从「剧情概述 + 卷纲」层面设计角色。
 * 输入：故事剧情概述/story_brief、设定与红线、各卷卷名/卷主题/卷总纲/关键节点、
 *      故事线（判断需要哪些角色）、已建档角色名单（避免重复、补空缺）。
 * 输出：候选角色卡（不落库，前端点卡片才创建）；关系按名字引用（含已建档角色名），
 *      入卡时再解析为卡 id。同批角色之间互引、指向已有角色的关系由前端按名字解析。
 */
export interface SuggestResult {
  characters: StoryCharacter[];
  suspects: { name: string; maybe_same_as: string }[];
}

export async function suggestCharacters(
  client: import("../ai/client.js").AIClient,
  storyId: string,
  count: number,
  opts: { signal?: AbortSignal } = {}
): Promise<SuggestResult> {
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");

  // 已建档角色名单（避免重复、补空缺）
  const existing = listCharacters(storyId);
  const rosterNames = existing.map((c) => (c.name || "").trim()).filter(Boolean);

  // 卷纲：卷名/主题/卷总纲/关键节点（规划层面的角色依据）
  const vols = getVolumes(storyId).filter((v) => v.chapters.length > 0 || v.summary || v.theme || v.title);
  const volumeBlock = vols.length
    ? vols.map((v) => {
        const beats = (v.synopsis_beats ?? []).slice(0, 10).map((b) => `  · ${b.seq}. ${b.title}${b.event ? `：${b.event}` : ""}${b.turn ? `（${b.turn}）` : ""}`).join("\n");
        return [
          `- 第 ${v.vol_no} 卷《${v.title || "未命名"}》`,
          v.theme ? `  主题：${v.theme}` : "",
          v.summary ? `  卷总纲：${v.summary.slice(0, 1200)}` : "",
          beats ? `  关键节点：\n${beats}` : ""
        ].filter(Boolean).join("\n");
      }).join("\n")
    : "（还没有卷纲）";

  // 故事线：哪些角色在推什么线
  const lines = listStorylines(storyId);
  const lineBlock = lines.length
    ? lines.map((l) => `- [${l.kind}] ${l.name}：${l.desc || "（无描述）"}${l.characters.length ? `　参与角色：${l.characters.join("、")}` : ""}${l.goal ? `　线目标：${l.goal}` : ""}`).join("\n")
    : "（无故事线）";

  const messages = [
    { role: "system" as const, content: "你是一位小说人物设定师，按故事剧情与卷纲规划角色。" },
    {
      role: "user" as const,
      content: `请为下面的故事设计 ${count} 个角色（主角/配角/反派/功能角色），要贴合剧情概述与卷纲的走向。每个角色给出：
- name（姓名）
- role（定位，如 主角/常驻/反派/功能角色/背景）
- profile（一句话：是谁 + 当下最想要或最怕什么）
- notes（人物特点与声线：性格、说话方式、压力下的小动作）
- dna（可选：一段角色 DNA/小传，写来历、执念、秘密、底线、会怎么变；只给重要角色写，没有可留空，自由写不限固定字段）
- relations_list（与其他角色的关系数组，每项：name=对方姓名，note=关系描述，如 死敌/青梅竹马；可以指向已建档角色或本批其他角色，名字必须用确切姓名）

要求：
1. 以「剧情概述」和「卷纲」为主要依据设计角色：要让卷总纲里的事件有具体的人去推动、去承受代价。不要凭空堆设定。
2. 已建档角色不要重复建议（名单在下面）；可以补充他们缺失的关系或功能位。
3. 同批角色间的关系用名字互相引用，尽量给出；指向已建档角色的关系也用名字引用。
4. 围绕卷纲的关键节点：谁推动、谁受冲击、谁在故事线里承担目标，优先给这些角色。
5. 不要编造与剧情/卷纲无关的空洞角色。

## 故事信息
故事标题：${story.title ?? ""}
题材：${story.genre ?? ""}
风格基调：${story.style ?? ""}
核心创意：${story.core_idea ?? ""}
结局设定：${story.ending ?? ""}
剧情概述（作者构想的剧情走向）：
${(story.story_brief ?? "").trim() || "（未填剧情概述，可按核心创意与卷纲设计）"}
设定与红线：
${(story.story_notes ?? "").trim() || "（无）"}
分卷想法：
${(story.volume_idea ?? "").trim() || "（无）"}

## 已建档角色（不要重复建议；名字可被 relations_list 引用）
${rosterNames.length ? rosterNames.join("、") : "（无）"}

## 卷纲（卷名/主题/卷总纲/关键节点）
${volumeBlock}

## 故事线
${lineBlock}

只输出 JSON：{"characters":[{"name":"","role":"","profile":"","notes":"","dna":"","relations_list":[{"name":"","note":""}]}]}`
    }
  ];
  const result = await client.chatJSON<{
    characters?: {
      name?: string; role?: string; profile?: string; notes?: string; dna?: string;
      relations_list?: { name?: string; note?: string }[];
    }[];
  }>(messages, { temperature: 0.8, maxTokens: getFeatureMaxTokens("characters"), signal: opts.signal });
  const t = now();
  const raw = (result.characters ?? []).slice(0, Math.max(1, Math.min(10, count)));
  const created = raw.map((c) => {
    const ch: StoryCharacter = {
      id: uid("ch"),
      story_id: storyId,
      name: c.name ?? "",
      role: c.role ?? "",
      profile: c.profile ?? "",
      relations: "",
      relations_list: [],
      notes: c.notes ?? "",
      dna: c.dna ?? "",
      created_at: t,
      updated_at: t
    };
    return ch;
  });
  // 疑似同人提示：新建议的角色名与已建档角色名重复或互相包含（不自动合并，交由作者判断）
  const existingNames = listCharacters(storyId).map((c) => (c.name || "").trim()).filter(Boolean);
  const suspects: { name: string; maybe_same_as: string }[] = [];
  for (const c of created) {
    const n = (c.name || "").trim();
    if (!n) continue;
    for (const en of existingNames) {
      if (!en || en === n) continue;
      if (en.includes(n) || n.includes(en)) {
        suspects.push({ name: n, maybe_same_as: en });
        break;
      }
    }
  }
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
  return { characters: created, suspects };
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

/** 规划层（卷纲/章纲/细纲）：全员档案 = 姓名/定位/一句话/特点与声线/角色 DNA/关系 + 近期经历（最近 8 条） */
/** 角色 DNA 的稳定写法：规划与成章共用同一份（一句话 + 特点与声线 + 可选自由 DNA） */
function characterDnaText(c: StoryCharacter, maxLen = 1000): string {
  const parts: [string, string | undefined, number][] = [
    ["一句话", c.profile, 160],
    ["人物特点与声线", c.notes, 240],
    ["角色 DNA", c.dna, 800]
  ];
  const text = parts
    .map(([label, v, limit]) => {
      const s = truncText(v ?? "", limit);
      return s ? `${label} ${s}` : "";
    })
    .filter(Boolean)
    .join("；");
  return text.slice(0, maxLen);
}

export function planningCharactersBlock(storyId: string, budget = 3200): string {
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
    const dna = characterDnaText(c, 1000) || "（卡上未写人物 DNA）";
    const line =
      `- ${c.name || "?"}（${c.role || "未定"}）：${dna}` +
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
export function sceneCharactersBlock(
  storyId: string,
  haystack: string,
  budget = 3000,
  includeRecentEvents = true
): string {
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
    const recent = includeRecentEvents
      ? [...ensureEvents(c as CharWithEvents)]
          .sort((a, b) => a.chapter_no - b.chapter_no || a.updated_at - b.updated_at)
          .slice(-3)
          .map((e) => `第${e.chapter_no}章：${truncText(e.summary, 70)}`)
          .join("；")
      : "";
    const dna = characterDnaText(c, 1000) || "（卡上未写人物 DNA）";
    const line =
      `- ${c.name || "?"}（${c.role || "未定"}）：${dna}` +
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
  dna?: string;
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
2. 每人生成：name（卡名，用正文里最正式的名字/称谓）、role（定位，如 主角/常驻/反派/功能角色/背景，按该人物在文本中的功能判断）、profile（一句话：是谁 + 当下最想要或最怕什么，注明从哪些细节推断）、notes（人物特点与声线：性格、口头禅、习惯性动作、说话方式等，尽量引用原文的对话或动作）、dna（可选：只写正文有依据的来历/执念/秘密/底线/变化，写成一段自由小传；不能推断就留空，禁止编造）、relations_list（仅在能确认与名单内角色或本批其他新人的关系时填，name 必须用对方的确切姓名/称谓，note 简短）。
3. suspects：若你怀疑正文某称谓与角色库某位是同一人（如"老钱"≈已建档"钱师傅"），放进 suspects。
4. 最多 ${SUGGEST_MAX} 人，宁缺毋滥。
\n${parts.join("\n\n")}\n\n只输出 JSON：{"characters":[{"name":"","role":"","profile":"","notes":"","dna":"","relations_list":[{"name":"","note":""}]}],"suspects":[{"name":"正文称谓","maybe_same_as":"已建档卡名"}]}`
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
      dna: (raw?.dna ?? "").trim(),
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
