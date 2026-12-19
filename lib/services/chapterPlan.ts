import {
  getVolume, getChapter, getVolumes, updateChapter,
  type ChapterPlan, type ChapterPlanEvent, type ChapterRow
} from "./outline.js";
import { getStory } from "./story.js";
import { chapterPlanPrompt } from "../prompts/chapterPlan.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import type { AIClient, ChatMessage } from "../ai/client.js";
import { getChapterContent } from "./content.js";
import { stripHtml } from "../review/stats.js";
import { listCharacters } from "./characters.js";
import { getChapterBrief } from "./detail.js";
import { readSkill } from "../skills/skills.js";

const WEIGHTS = new Set(["重点", "推进", "过渡", "钩子"]);
const CN = (s: string) => (s.match(/[\u4e00-\u9fa5]/g) || []).length;

function str(v: unknown, max = 200): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function normalizeWeight(v: unknown): ChapterPlanEvent["weight"] {
  const s = str(v, 10);
  if (!s) return "推进";
  if (WEIGHTS.has(s)) return s as ChapterPlanEvent["weight"];
  if (/重点|核心|高潮|强峰|关键/.test(s)) return "重点";
  if (/过渡|铺垫|过场|虚写|带过/.test(s)) return "过渡";
  if (/钩子|悬念|钩/.test(s)) return "钩子";
  return "推进";
}

function normalizeWho(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[、,，/|]/) : [];
  return arr.map((x) => str(x, 12)).filter(Boolean).slice(0, 8);
}

/** 章纲归一：字段缺失能安全落库；事件不足 3 条视为无效 */
export function normalizeChapterPlan(raw: unknown, chapterNo: number, targetWords: number, model = ""): ChapterPlan | null {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!o) return null;
  const eventsRaw = Array.isArray(o.events) ? o.events : [];
  const events: ChapterPlanEvent[] = [];
  for (const e of eventsRaw) {
    const eo = e && typeof e === "object" ? (e as Record<string, unknown>) : null;
    if (!eo) continue;
    const what = str(eo.what, 100);
    if (what.length < 4) continue;
    const ev: ChapterPlanEvent = { what, weight: normalizeWeight(eo.weight) };
    const where = str(eo.where, 20);
    if (where) ev.where = where;
    const who = normalizeWho(eo.who);
    if (who.length) ev.who = who;
    const pov = str(eo.pov, 20);
    if (pov) ev.pov = pov;
    const goal = str(eo.goal, 40);
    const obstacle = str(eo.obstacle, 40);
    const cost = str(eo.cost, 40);
    if (goal) ev.goal = goal;
    if (obstacle) ev.obstacle = obstacle;
    if (cost) ev.cost = cost;
    if (eo.midpoint === true) ev.midpoint = true;
    if (Array.isArray(eo.props)) {
      const props = eo.props.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 30)).slice(0, 2);
      if (props.length) ev.props = props;
    }
    const payoff = str(eo.payoff, 160);
    if (payoff) ev.payoff = payoff;
    events.push(ev);
  }
  if (events.length < 3) return null;
  if (events.length > 10) events.length = 10;
  const summary = str(o.summary, 400);
  if (CN(summary) < 40) return null;
  const plan: ChapterPlan = {
    summary,
    events,
    target_words: Math.max(1000, Math.min(6000, Math.round(Number(o.target_words) || targetWords || 3000))),
    generated_at: Date.now(),
    model: model || undefined
  };
  const turn = str(o.turn, 80);
  const cost = str(o.cost, 80);
  const hook = str(o.hook, 80);
  const info = str(o.info_gap, 80);
  const pov = str(o.pov, 20);
  const beat = str(o.beat_ref, 40);
  if (turn) plan.turn = turn;
  if (cost) plan.cost = cost;
  if (hook) plan.hook = hook;
  if (info) plan.info_gap = info;
  if (pov) plan.pov = pov;
  if (beat) plan.beat_ref = beat;
  if (o.stakes && typeof o.stakes === "object") {
    const so = o.stakes as Record<string, unknown>;
    const stakes = {
      personal: str(so.personal, 200) || undefined,
      relational: str(so.relational, 200) || undefined,
      mainline: str(so.mainline, 200) || undefined
    };
    if (stakes.personal || stakes.relational || stakes.mainline) plan.stakes = stakes;
  }
  if (Array.isArray(o.props)) {
    const props = o.props.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 30)).slice(0, 8);
    if (props.length) plan.props = props;
  }
  void chapterNo;
  return plan;
}

/** 章纲质量审计：只提示、不阻断（落库后由 UI 显示） */
export function auditChapterPlan(plan: ChapterPlan): string[] {
  const warn: string[] = [];
  if (!plan.pov) warn.push("缺视角人物（pov）");
  const len = CN(plan.summary);
  if (len < 100) warn.push(`章纲偏短（${len} 字，建议 120–180）`);
  if (len > 220) warn.push(`章纲偏长（${len} 字，建议 120–180）`);
  if (/[“”"]/.test(plan.summary)) warn.push("章纲里出现引号/台词（应交给成章）");
  if (/上一章|本章|前一章|读者|作者/.test(plan.summary)) warn.push("章纲出现元叙述");
  if (plan.events.length < 5) warn.push(`事件偏少（${plan.events.length} 条，建议 5–8）`);
  if (plan.events.length > 8) warn.push(`事件偏多（${plan.events.length} 条，建议 5–8）`);
  const heavy = plan.events.filter((e) => e.weight === "重点").length;
  if (heavy < 1) warn.push("没有重点事件（全章会平均用力）");
  if (heavy > 2) warn.push(`重点事件过多（${heavy} 条，建议 1–2）`);
  const hooks = plan.events.map((e, i) => (e.weight === "钩子" ? i : -1)).filter((i) => i >= 0);
  if (hooks.some((i) => i !== plan.events.length - 1)) warn.push("钩子事件只能放最后一条");
  return warn;
}

/** 上一卷最后一个有正文的章结尾（供章纲/成章衔接） */
export function prevVolumeTail(storyId: string, volNo: number, maxChars = 500): string {
  const prev = getVolumes(storyId).find((v) => v.vol_no === volNo - 1);
  if (!prev) return "";
  for (const ch of [...prev.chapters].reverse()) {
    const c = getChapterContent(ch.id);
    const text = stripHtml(c?.user_version || c?.ai_draft || "").trim();
    if (text) return text.slice(-maxChars);
  }
  return "";
}

function volumeInput(storyId: string, vol: ReturnType<typeof getVolume>) {
  if (!vol) throw new Error("卷不存在");
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const characters = listCharacters(storyId).slice(0, 24).map((c) => ({
    name: c.name,
    role: c.role,
    profile: (c.profile || "").slice(0, 60)
  }));
  return {
    storyTitle: story.title || "未命名",
    genre: story.genre || "",
    storyNotes: story.story_notes || "",
    volNo: vol.vol_no,
    volTitle: vol.title,
    volTheme: vol.theme,
    volSummary: vol.summary || "",
    beats: (vol.synopsis_beats ?? []).map((b) =>
      `${b.chapter_hint ? `第${b.chapter_hint}章附近｜` : ""}${b.title}：${b.event}${b.turn ? `（${b.turn}）` : ""}`),
    characters,
    prevTail: vol.vol_no > 1 ? prevVolumeTail(storyId, vol.vol_no) : ""
  };
}

async function callPlans(client: AIClient, messages: ChatMessage[], signal?: AbortSignal) {
  return client.chatJSON<{ chapters?: unknown[] }>(messages, {
    signal,
    temperature: getFeatureTemperature("chapterOutline"),
    maxTokens: Math.min(getFeatureMaxTokens("chapterOutline"), 32000)
  });
}

function planMessages(prompt: string): ChatMessage[] {
  return [
    { role: "system", content: readSkill("planner") },
    { role: "system", content: "你是资深长篇小说策划，擅长把作者手写的卷纲与各章概要拆成可执行的章纲与事件表。" },
    { role: "user", content: prompt }
  ];
}

function chaptersByNo(chapters: ChapterRow[]): Map<number, ChapterRow> {
  const m = new Map<number, ChapterRow>();
  for (const c of chapters) m.set(c.chapter_no, c);
  return m;
}

/** 从旧细纲的 pov 文本里取主视角人名（"主POV：卫子夫（…）｜次POV：…" → 卫子夫） */
function mainPovHint(chapterId: string): string | undefined {
  const pov = getChapterBrief(chapterId)?.pov ?? "";
  const main = pov.match(/主\s*POV\s*[：:]\s*([^（(｜|，,。;\s]+)/)?.[1]?.trim();
  const second = pov.match(/次\s*POV\s*[：:]\s*([^（(｜|，,。;\s]+)/)?.[1]?.trim();
  if (main) return second ? `${main}（可切：${second}）` : main;
  const first = pov.split(/[｜|；;]/)[0]?.replace(/^[^：:]*[：:]/, "").split(/[（(，,。\s]/)[0]?.trim();
  return first || undefined;
}

export interface VolumePlanResult {
  saved: { chapter_no: number; events: number; summary: string }[];
  missing: number[];
  warnings: string[];
}

/** 按卷批量推演章纲 + 事件表（一次 AI 调用写全卷；缺章/不合格会重试一次） */
export async function generateVolumePlans(
  client: AIClient,
  volumeId: string,
  opts: { userIntent?: string; signal?: AbortSignal } = {}
): Promise<VolumePlanResult> {
  const vol = getVolume(volumeId);
  if (!vol) throw new Error("卷不存在");
  const base = volumeInput(vol.story_id, vol);
  const chapters = vol.chapters;
  if (!chapters.length) throw new Error("本卷还没有章节");

  const prompt = chapterPlanPrompt({
    ...base,
    chapters: chapters.map((c) => ({
      chapter_no: c.chapter_no,
      title: c.title,
      summary: c.summary,
      word_target: c.word_target,
      attributes: c.attributes,
      pov_hint: mainPovHint(c.id)
    })),
    userIntent: opts.userIntent
  });
  const messages: ChatMessage[] = planMessages(prompt);

  const byNo = chaptersByNo(chapters);
  const pick = (raw: unknown[]): Map<number, { plan: ChapterPlan; issues: string[] }> => {
    const out = new Map<number, { plan: ChapterPlan; issues: string[] }>();
    for (const item of raw) {
      const io = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
      if (!io) continue;
      const no = Math.round(Number(io.chapter_no));
      const ch = byNo.get(no);
      if (!ch) continue;
      const plan = normalizeChapterPlan(io, no, ch.word_target || 3000, client.model);
      if (!plan) continue;
      out.set(no, { plan, issues: auditChapterPlan(plan) });
    }
    return out;
  };

  let best = pick((await callPlans(client, messages, opts.signal))?.chapters ?? []);
  const bad = chapters.filter((c) => !best.has(c.chapter_no) || (best.get(c.chapter_no)?.issues.length ?? 0) > 1);
  if (bad.length) {
    const feedback = [
      ...messages,
      {
        role: "user" as const,
        content: `上一版这些问题，请修正后重新输出**完整** JSON（所有章节都要有，章号原样）：\n${chapters
          .map((c) => {
            const got = best.get(c.chapter_no);
            if (!got) return `第${c.chapter_no}章：缺失`;
            return got.issues.length ? `第${c.chapter_no}章：${got.issues.join("；")}` : "";
          })
          .filter(Boolean)
          .join("\n")}`
      }
    ];
    const second = pick((await callPlans(client, feedback, opts.signal))?.chapters ?? []);
    // 逐章择优：事件更齐全/问题更少的一版胜出
    for (const [no, v] of second) {
      const cur = best.get(no);
      if (!cur || v.issues.length < cur.issues.length) best.set(no, v);
    }
  }

  const saved: VolumePlanResult["saved"] = [];
  const warnings: string[] = [];
  const missing: number[] = [];
  for (const ch of chapters) {
    const got = best.get(ch.chapter_no);
    if (!got) {
      missing.push(ch.chapter_no);
      continue;
    }
    const plan: ChapterPlan = { ...got.plan, target_words: got.plan.target_words || ch.word_target || 3000 };
    updateChapter(ch.id, { plan });
    saved.push({ chapter_no: ch.chapter_no, events: plan.events.length, summary: plan.summary });
    for (const w of got.issues) warnings.push(`第${ch.chapter_no}章：${w}`);
  }
  return { saved, missing, warnings };
}

/** 单章重推（作者改过卷纲/前后章后，只重跑这一章） */
export async function generateChapterPlan(
  client: AIClient,
  chapterId: string,
  opts: { userIntent?: string; signal?: AbortSignal } = {}
): Promise<{ plan: ChapterPlan; warnings: string[] }> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const vol = getVolume(ch.volume_id);
  if (!vol) throw new Error("卷不存在");
  const base = volumeInput(ch.story_id, vol);
  const neighbors = vol.chapters.filter((c) => Math.abs(c.chapter_no - ch.chapter_no) <= 1 && c.chapter_no !== ch.chapter_no);
  const neighborLines = neighbors
    .map((c) => `第${c.chapter_no}章《${c.title}》${c.plan?.summary ? `：${c.plan.summary}` : c.summary ? `：${c.summary.slice(0, 160)}` : ""}`)
    .join("\n");
  const prompt = chapterPlanPrompt({
    ...base,
    chapters: [{ chapter_no: ch.chapter_no, title: ch.title, summary: ch.summary, word_target: ch.word_target, attributes: ch.attributes, pov_hint: mainPovHint(ch.id) }],
    focusNo: ch.chapter_no,
    userIntent: [opts.userIntent, neighborLines ? `相邻章（仅供衔接，不要重复其事件）：\n${neighborLines}` : ""].filter(Boolean).join("\n\n")
  });
  const messages: ChatMessage[] = planMessages(prompt);
  const raw = await callPlans(client, messages, opts.signal);
  const first = (raw?.chapters ?? []).find((x) => Math.round(Number((x as Record<string, unknown>)?.chapter_no)) === ch.chapter_no)
    ?? (raw?.chapters ?? [])[0];
  let plan = normalizeChapterPlan(first, ch.chapter_no, ch.word_target || 3000, client.model);
  let warnings = plan ? auditChapterPlan(plan) : ["AI 没有返回可用的章纲"];
  if (!plan || warnings.length > 2) {
    const second = await callPlans(client, [
      ...messages,
      { role: "user", content: `上一版不合格：${warnings.join("；") || "缺章纲"}。请重写这一章，直接输出 JSON。` }
    ], opts.signal);
    const raw2 = (second?.chapters ?? []).find((x) => Math.round(Number((x as Record<string, unknown>)?.chapter_no)) === ch.chapter_no)
      ?? (second?.chapters ?? [])[0];
    const p2 = normalizeChapterPlan(raw2, ch.chapter_no, ch.word_target || 3000, client.model);
    if (p2) {
      plan = p2;
      warnings = auditChapterPlan(p2);
    }
  }
  if (!plan) throw new Error("章纲生成失败：AI 未返回有效事件（请重试或换规划模型）");
  updateChapter(ch.id, { plan });
  return { plan, warnings };
}
