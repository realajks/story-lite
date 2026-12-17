import type { ChapterPlan, ChapterPlanEvent, PlotPoint, Story, StorylineKind } from "./types";

/**
 * 单文本框编辑：把结构化对象序列化成一段完整、可读的文本，保存时再解析回结构。
 * 格式：每个字段以一个独占一行的【字段名】开头，字段内容写到下一个字段之前。
 * 这样作者只面对一整段文字，AI/旧接口仍拿结构化数据。
 */
export type DocFields = Map<string, string>;

export function parseDoc(text: string, allowed?: Set<string>): DocFields {
  const out: DocFields = new Map();
  let cur: string | null = null;
  for (const raw of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const m = raw.match(/^\s*【([^】]{1,24})】\s*(.*)$/);
    if (m && (!allowed || allowed.has(m[1].trim()))) {
      cur = m[1].trim();
      const v = m[2].trim();
      const prev = out.get(cur);
      out.set(cur, prev ? `${prev}\n${v}` : v);
    } else if (cur) {
      const prev = out.get(cur) ?? "";
      out.set(cur, prev ? `${prev}\n${raw}` : raw);
    }
  }
  for (const [k, v] of out) out.set(k, v.replace(/^\s+|\s+$/g, ""));
  return out;
}

export function renderDoc(entries: Array<[string, string | number | undefined | null]>): string {
  return entries
    .map(([k, v]) => {
      const s = v === undefined || v === null ? "" : String(v).trim();
      return s ? `【${k}】\n${s}` : `【${k}】`;
    })
    .join("\n\n");
}

function f(m: DocFields, k: string): string {
  return (m.get(k) ?? "").trim();
}

export function splitList(v: string): string[] {
  return String(v ?? "").split(/[、,，/|]+/).map((x) => x.trim()).filter(Boolean);
}

function intOr(v: string, fallback: number): number {
  const n = parseInt(String(v ?? "").replace(/[^\d-]/g, ""), 10);
  return Number.isFinite(n) ? n : fallback;
}

// ===== 故事 =====

const ARCH_LABEL: Record<string, string> = {
  volumes: "卷/章架构",
  chapters: "单一章节架构",
  flow: "整篇架构"
};
const ARCH_BY_LABEL: Record<string, "volumes" | "chapters" | "flow"> = {
  "卷/章架构": "volumes",
  "卷/章": "volumes",
  "单一章节架构": "chapters",
  "单一章节": "chapters",
  "整篇架构": "flow",
  "整篇": "flow",
  volumes: "volumes",
  chapters: "chapters",
  flow: "flow"
};

export interface StoryDocFields {
  title: string;
  genre: string;
  coreIdea: string;
  storyNotes: string;
  detailMethod: string;
  architecture: "volumes" | "chapters" | "flow" | undefined;
}

export function storyToDoc(s: Pick<Story, "title" | "genre" | "core_idea" | "story_notes" | "detail_method" | "architecture">): string {
  return renderDoc([
    ["书名", s.title],
    ["题材", s.genre],
    ["核心创意", s.core_idea],
    ["设定与红线", s.story_notes],
    ["细纲方法", s.detail_method ?? ""],
    ["结构", ARCH_LABEL[s.architecture ?? "volumes"] ?? "卷/章架构"]
  ]);
}

export function storyFromDoc(text: string): StoryDocFields {
  const m = parseDoc(text);
  return {
    title: f(m, "书名"),
    genre: f(m, "题材"),
    coreIdea: f(m, "核心创意"),
    storyNotes: f(m, "设定与红线"),
    detailMethod: f(m, "细纲方法"),
    architecture: ARCH_BY_LABEL[f(m, "结构")]
  };
}

// ===== 章节（概要/设定）=====

export interface ChapterDocFields {
  title: string;
  attributes: string[];
  summary: string;
  wordTarget: number;
  readerEmotion: string;
  emotionLevel: number;
  emotionArc: string;
}

export function chapterToDoc(c: {
  title?: string;
  attributes?: string[];
  summary?: string;
  word_target?: number;
  reader_emotion?: string;
  emotion_level?: number;
  emotion_arc?: string;
}): string {
  return renderDoc([
    ["章名", c.title ?? ""],
    ["属性", (c.attributes ?? []).join("、")],
    ["本章概要", c.summary ?? ""],
    ["目标字数", c.word_target || 3000],
    ["读者情绪", c.reader_emotion ?? ""],
    ["情绪强度", c.emotion_level || ""],
    ["情绪走向", c.emotion_arc ?? ""]
  ]);
}

export function chapterFromDoc(text: string): ChapterDocFields {
  const m = parseDoc(text);
  return {
    title: f(m, "章名"),
    attributes: splitList(f(m, "属性")),
    summary: f(m, "本章概要"),
    wordTarget: intOr(f(m, "目标字数"), 0),
    readerEmotion: f(m, "读者情绪"),
    emotionLevel: Math.max(0, Math.min(10, intOr(f(m, "情绪强度"), 0))),
    emotionArc: f(m, "情绪走向")
  };
}

// ===== 卷 =====

export interface VolumeDocFields {
  title: string;
  theme: string;
  summary: string;
  chapterWord: string;
  volumeWord: string;
  chapterCount: string;
}

export function volumeToDoc(
  v: {
    title?: string;
    theme?: string;
    summary?: string;
    chapter_word_target?: number;
    word_target?: number;
    chapter_count?: number;
  },
  includeRange: boolean
): string {
  const entries: Array<[string, string | number | undefined]> = [
    ["卷名", v.title ?? ""],
    ["卷主题", v.theme ?? ""],
    ["本卷总纲", v.summary ?? ""],
    ["每章默认字数", v.chapter_word_target || 3000]
  ];
  if (includeRange) {
    entries.push(["本卷总目标字数", v.word_target ?? ""], ["本卷计划章数", v.chapter_count ?? ""]);
  }
  return renderDoc(entries);
}

export function volumeFromDoc(text: string): VolumeDocFields {
  const m = parseDoc(text);
  return {
    title: f(m, "卷名"),
    theme: f(m, "卷主题"),
    summary: f(m, "本卷总纲"),
    chapterWord: f(m, "每章默认字数"),
    volumeWord: f(m, "本卷总目标字数"),
    chapterCount: f(m, "本卷计划章数")
  };
}

export function volumeFieldsToDoc(f: VolumeDocFields, includeRange: boolean): string {
  const entries: Array<[string, string]> = [
    ["卷名", f.title],
    ["卷主题", f.theme],
    ["本卷总纲", f.summary],
    ["每章默认字数", f.chapterWord || "3000"]
  ];
  if (includeRange) {
    entries.push(["本卷总目标字数", f.volumeWord], ["本卷计划章数", f.chapterCount]);
  }
  return renderDoc(entries);
}

// ===== 章纲 / 事件 =====

export function planToDoc(plan: ChapterPlan): string {
  const events = plan.events.map((e, i) => {
    const lines = [`${i + 1}. [${e.weight}] ${e.what}`];
    if (e.where) lines.push(`   地点：${e.where}`);
    if (e.who?.length) lines.push(`   在场：${e.who.join("、")}`);
    if (e.pov) lines.push(`   视角：${e.pov}`);
    if (e.goal) lines.push(`   目标：${e.goal}`);
    if (e.obstacle) lines.push(`   阻挡：${e.obstacle}`);
    if (e.cost) lines.push(`   代价：${e.cost}`);
    if (e.payoff) lines.push(`   回报：${e.payoff}`);
    if (e.props?.length) lines.push(`   物件：${e.props.join("、")}`);
    if (e.midpoint) lines.push(`   中点：是`);
    return lines.join("\n");
  }).join("\n\n");
  return renderDoc([
    ["章纲", plan.summary],
    ["视角", plan.pov ?? ""],
    ["目标字数", plan.target_words ?? ""],
    ["局面变化", plan.turn ?? ""],
    ["代价", plan.cost ?? ""],
    ["章末落点", plan.hook ?? ""],
    ["信息差", plan.info_gap ?? ""],
    ["卷纲节点", plan.beat_ref ?? ""],
    ["个人赌注", plan.stakes?.personal ?? ""],
    ["关系赌注", plan.stakes?.relational ?? ""],
    ["主线赌注", plan.stakes?.mainline ?? ""],
    ["道具", (plan.props ?? []).join("、")],
    ["事件", events]
  ]);
}

function normalizeWeight(v: string): ChapterPlanEvent["weight"] {
  const s = String(v ?? "").trim();
  if (s === "重点" || s === "推进" || s === "过渡" || s === "钩子") return s;
  if (/重点|核心|高潮|强峰|关键/.test(s)) return "重点";
  if (/过渡|铺垫|过场|虚写|带过/.test(s)) return "过渡";
  if (/钩子|悬念|钩/.test(s)) return "钩子";
  return "推进";
}

export function planFromDoc(text: string, base: ChapterPlan): { plan: ChapterPlan; errors: string[] } {
  const m = parseDoc(text);
  const errors: string[] = [];
  const summary = f(m, "章纲");
  if (!summary) errors.push("章纲不能为空（请保留【章纲】标题并在下面写内容）");

  const events: ChapterPlanEvent[] = [];
  const metaRe = /^(地点|在场|视角|目标|阻挡|代价|回报|物件|中点)\s*[:：]\s*(.*)$/;
  let cur: ChapterPlanEvent | null = null;
  const push = () => {
    if (cur && cur.what.trim()) events.push(cur);
    cur = null;
  };
  for (const raw of (m.get("事件") ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const head = line.match(/^(\d+)\s*[.、)）]\s*(?:\[([^\]]+)\])?\s*(.*)$/);
    if (head) {
      push();
      cur = { what: head[3].trim(), weight: normalizeWeight(head[2] ?? "") };
      continue;
    }
    if (!cur) continue;
    const mm = line.match(metaRe);
    if (!mm) {
      // 没写字段名的续行，视为事件内容的延续
      cur.what = `${cur.what} ${line}`.trim();
      continue;
    }
    const [, key, val] = mm;
    const v = val.trim();
    if (key === "地点") cur.where = v || undefined;
    else if (key === "在场") cur.who = splitList(v);
    else if (key === "视角") cur.pov = v || undefined;
    else if (key === "目标") cur.goal = v || undefined;
    else if (key === "阻挡") cur.obstacle = v || undefined;
    else if (key === "代价") cur.cost = v || undefined;
    else if (key === "回报") cur.payoff = v || undefined;
    else if (key === "物件") cur.props = splitList(v);
    else if (key === "中点") cur.midpoint = /^(是|true|1|yes|y)$/i.test(v) || undefined;
  }
  push();
  if (events.length < 3) errors.push("事件少于 3 条（请保留【事件】标题，用 1. [重点] 事项 的格式）");

  const plan: ChapterPlan = {
    summary,
    events,
    target_words: intOr(f(m, "目标字数"), base.target_words || 3000),
    generated_at: base.generated_at,
    edited_at: base.edited_at,
    model: base.model
  };
  const turn = f(m, "局面变化");
  const cost = f(m, "代价");
  const hook = f(m, "章末落点");
  const info = f(m, "信息差");
  const pov = f(m, "视角");
  const beat = f(m, "卷纲节点");
  if (turn) plan.turn = turn;
  if (cost) plan.cost = cost;
  if (hook) plan.hook = hook;
  if (info) plan.info_gap = info;
  if (pov) plan.pov = pov;
  if (beat) plan.beat_ref = beat;
  const stakes = {
    personal: f(m, "个人赌注") || undefined,
    relational: f(m, "关系赌注") || undefined,
    mainline: f(m, "主线赌注") || undefined
  };
  if (stakes.personal || stakes.relational || stakes.mainline) plan.stakes = stakes;
  const props = splitList(f(m, "道具"));
  if (props.length) plan.props = props;
  return { plan, errors };
}

// ===== 人物卡 =====

export interface CharacterDocFields {
  name: string;
  role: string;
  profile: string;
  notes: string;
  dna: string;
  relations: { id: string; note: string }[];
}

export function characterToDoc(
  c: {
    name?: string;
    role?: string;
    profile?: string;
    notes?: string;
    dna?: string;
    relations_list?: { id?: string; note?: string }[];
  },
  nameOf: Map<string, string>
): string {
  const rels = (c.relations_list ?? [])
    .map((r) => ({ name: r.id ? (nameOf.get(r.id) ?? "") : "", note: r.note ?? "" }))
    .filter((r) => r.name)
    .map((r) => `${r.name}：${r.note}`)
    .join("\n");
  return renderDoc([
    ["姓名", c.name ?? ""],
    ["定位", c.role ?? ""],
    ["一句话", c.profile ?? ""],
    ["人物特点与声线", c.notes ?? ""],
    ["关系", rels],
    ["角色 DNA", c.dna ?? ""]
  ]);
}

export function characterFromDoc(
  text: string,
  chars: { id: string; name?: string }[],
  selfId?: string
): { data: CharacterDocFields; errors: string[] } {
  // 已知字段白名单：角色 DNA 是自由文本，里面的【】小标题不会被当成新字段拆走。
  const m = parseDoc(text, new Set([
    "姓名", "定位", "一句话", "身份", "人物特点与声线", "人物特点", "关系", "角色 DNA", "角色DNA"
  ]));
  const errors: string[] = [];
  const name = f(m, "姓名");
  if (!name) errors.push("姓名不能为空");
  const byName = new Map<string, string>();
  for (const c of chars) if (c.name) byName.set(c.name.trim(), c.id);
  const relations: { id: string; note: string }[] = [];
  const seen = new Set<string>();
  for (const raw of (m.get("关系") ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const idx = line.search(/[：:]/);
    const targetName = (idx >= 0 ? line.slice(0, idx) : line).trim();
    const note = (idx >= 0 ? line.slice(idx + 1) : "").trim();
    if (!targetName) continue;
    const id = byName.get(targetName);
    if (!id) { errors.push(`关系对象不存在：「${targetName}」（请先建对应角色卡）`); continue; }
    if (selfId && id === selfId) { errors.push(`不能把自己「${targetName}」写成关系对象`); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    relations.push({ id, note });
  }
  return {
    data: {
      name,
      role: f(m, "定位"),
      profile: f(m, "一句话") || f(m, "身份"),
      notes: f(m, "人物特点与声线") || f(m, "人物特点"),
      dna: (m.get("角色 DNA") ?? m.get("角色DNA") ?? "").trim(),
      relations
    },
    errors
  };
}

// ===== 故事线 =====

export interface StorylineDocFields {
  name: string;
  kind: StorylineKind;
  desc: string;
  characters: string[];
  goal: string;
  volFrom: number;
  volTo: number | null;
}

export function storylineToDoc(
  s: {
    name?: string;
    kind?: StorylineKind;
    desc?: string;
    characters?: string[];
    goal?: string;
    vol_from?: number;
    vol_to?: number | null;
  },
  defaults?: { volFrom?: number; volTo?: number | null }
): string {
  const from = s.vol_from ?? defaults?.volFrom ?? 1;
  const to = s.vol_to === undefined ? defaults?.volTo : s.vol_to;
  return renderDoc([
    ["线名", s.name ?? ""],
    ["类型", s.kind ?? "主线"],
    ["一句话定位", s.desc ?? ""],
    ["参与角色", (s.characters ?? []).join("、")],
    ["线目标", s.goal ?? ""],
    ["起始卷", from],
    ["结束卷", to ?? ""]
  ]);
}

export function storylineFromDoc(
  text: string,
  defaults?: { volFrom?: number; volTo?: number | null }
): { data: StorylineDocFields; errors: string[] } {
  const m = parseDoc(text);
  const errors: string[] = [];
  const name = f(m, "线名");
  if (!name) errors.push("线名不能为空");
  const kindRaw = f(m, "类型");
  const kind: StorylineKind = /支线/.test(kindRaw) ? "支线" : "主线";
  const from = intOr(f(m, "起始卷"), defaults?.volFrom ?? 1);
  const endRaw = f(m, "结束卷");
  let volTo: number | null;
  if (!endRaw || /^(延伸到最后|贯穿全书|到最后|无|无限)$/.test(endRaw)) volTo = null;
  else if (/^第?\s*\d+\s*卷?$/.test(endRaw)) volTo = intOr(endRaw, from);
  else volTo = defaults?.volTo ?? null;
  return {
    data: {
      name,
      kind,
      desc: f(m, "一句话定位"),
      characters: splitList(f(m, "参与角色")),
      goal: f(m, "线目标"),
      volFrom: Math.max(1, from),
      volTo
    },
    errors
  };
}

// ===== 章节细纲 · 单个剧情点 =====
// 一个剧情点就是一个细纲单元：功能属性 + 情节概述 + 交锋三件套 + 强度/视角/物件等。
// 旧版细纲数据结构（detail.json 的 plot_points）不变，保存仍走原 PATCH 接口。

/** 与 lib/services/plotTags 的稳定词表保持一致（客户端编辑提示用）。 */
export const PLOT_TAG_LIST = ["开端", "铺垫", "推进", "过渡", "冲突", "转折", "高潮", "反转", "决战", "收尾"] as const;

export interface PlotPointDocFields {
  function: string;
  summary: string;
  goal: string;
  obstacle: string;
  cost: string;
  intensity?: number;
  pov: string;
  wordEstimate: number;
  act?: number;
  mode: string;
  crossesChapter: boolean;
  hook: string;
  payoff: string;
  props: string[];
  where: string;
  midpoint: boolean;
}

export function plotPointToDoc(p: Partial<PlotPoint>): string {
  return renderDoc([
    ["功能", p.function ?? "推进"],
    ["情节概述", p.summary ?? ""],
    ["目标", p.goal ?? ""],
    ["阻挡", p.obstacle ?? ""],
    ["代价", p.cost ?? ""],
    ["强度", p.intensity ?? ""],
    ["视角", p.pov ?? ""],
    ["预计字数", p.word_estimate || 300],
    ["所属幕", p.act ?? ""],
    ["写法模式", p.mode ?? ""],
    ["跨章", p.crosses_chapter ? "是" : "否"],
    ["章末钩子", p.hook ?? ""],
    ["读者回报", p.payoff ?? ""],
    ["物件", (p.props ?? []).join("、")],
    ["地点", p.where ?? ""],
    ["中点", p.midpoint ? "是" : "否"]
  ]);
}

function yesNo(v: string): boolean {
  return /^(是|有|true|1|yes)$/i.test(String(v ?? "").trim());
}

export function plotPointFromDoc(text: string): { data: PlotPointDocFields; errors: string[] } {
  const m = parseDoc(text);
  const errors: string[] = [];
  const fn = f(m, "功能");
  if (!fn) {
    errors.push("功能不能为空（过渡/冲突/反转等属性标签）");
  } else if (!(PLOT_TAG_LIST as readonly string[]).includes(fn)) {
    errors.push(`功能标签「${fn}」不在稳定词表中：${PLOT_TAG_LIST.join("、")}`);
  }
  const summary = f(m, "情节概述");
  if (!summary) errors.push("情节概述不能为空");

  const intensityRaw = f(m, "强度");
  let intensity: number | undefined;
  if (intensityRaw) {
    const n = intOr(intensityRaw, -1);
    if (n < 1 || n > 5) errors.push("强度必须是 1–5 的整数");
    else intensity = n;
  }
  const actRaw = f(m, "所属幕");
  let act: number | undefined;
  if (actRaw) {
    const n = intOr(actRaw, -1);
    if (n < 1 || n > 4) errors.push("所属幕必须是 1–4 的整数");
    else act = n;
  }
  const wordEstimate = Math.max(0, intOr(f(m, "预计字数"), 300)) || 300;

  return {
    data: {
      function: fn || "推进",
      summary,
      goal: f(m, "目标"),
      obstacle: f(m, "阻挡"),
      cost: f(m, "代价"),
      intensity,
      pov: f(m, "视角"),
      wordEstimate,
      act,
      mode: f(m, "写法模式"),
      crossesChapter: yesNo(f(m, "跨章")),
      hook: f(m, "章末钩子"),
      payoff: f(m, "读者回报"),
      props: String(f(m, "物件") ?? "").split(/[、,，]+/).map((x) => x.trim()).filter(Boolean),
      where: f(m, "地点"),
      midpoint: yesNo(f(m, "中点"))
    },
    errors
  };
}
