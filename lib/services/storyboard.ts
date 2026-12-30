import fs from "node:fs";
import path from "node:path";
import { uid } from "../db/index.js";
import { getChapter, getChapters, getVolume } from "./outline.js";
import { getStory } from "./story.js";
import { chapterDirById, readJSON, storyDir, withWriteLock, writeJSON } from "./storage.js";
import { AIClient, type ChatMessage } from "../ai/client.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import {
  storyboardReanalyzeSystemPrompt,
  storyboardReanalyzeUserPrompt,
  storyboardRepairMessage,
  storyboardSystemPrompt,
  storyboardUserPrompt
} from "../prompts/storyboard.js";
import {
  DEFAULT_STORYBOARD_STRONG_TAGS,
  DEFAULT_STORYBOARD_TAGS,
  DEFAULT_STORYBOARD_METHOD_CONFIG,
  getStoryboardMethod,
  type StoryboardMethodConfig
} from "./detailMethods.js";
import { listCharacters } from "./characters.js";
import { foreshadowExists, isOpen, listForeshadows } from "./foreshadow.js";
import { activeInVolume, getStoryline, listStorylines, storylineRoleHintText } from "./storylines.js";
import { getChapterContent } from "./content.js";
import { stripHtml } from "../review/stats.js";
import type { ChapterRow } from "./outline.js";

export const STORYBOARD_SCHEMA_VERSION = 3;

export const END_BEAT_TYPES = [...DEFAULT_STORYBOARD_TAGS] as const;
export type EndBeatType = string;
export const STRONG_HOOK_TYPES: readonly string[] = [...DEFAULT_STORYBOARD_STRONG_TAGS];

export type StoryboardStatus = "draft" | "confirmed";

/** 重头戏角色：main=主重头戏（每章必须有 1 个），secondary=副重头戏（可选，最多 1 个） */
export type StoryboardHighlightRole = "main" | "secondary" | "";
/** 重头戏选择标准命中项 */
export type StoryboardHighlightCriterion = "irreversible" | "inescapable" | "stakes";

export interface StoryboardReveal {
  fact: string;
  reader_knows: boolean;
  known_by: string[];
  misled_by: string[];
}

export interface StoryboardCast {
  name: string;
  purpose?: string;
}

export interface StoryboardSupplement {
  text: string;
  kind: "plot";
  confirmed: boolean;
}

export interface StoryboardEndBeat {
  type: EndBeatType;
  is_chapter_hook: boolean;
}

export interface StoryboardShot {
  id: string;
  seq: number;
  title: string;
  where: string;
  time: string;
  /** 承接上一镜：上一镜留下的结果/未完成目标/信息如何触发进入本镜（第一镜为空；只写事件层） */
  transition_from_prev?: string;
  cast: StoryboardCast[];
  pov: string;
  /** 事件链：谁（为什么）→ 做了什么 → 谁/局面如何反应；允许链式 */
  conflict_action: string;
  reveals: StoryboardReveal[];
  value: { from: string; to: string };
  end_beat: StoryboardEndBeat;
  /** 本章重头戏角色：独立于 11 个 end_beat 标签 */
  highlight_role: StoryboardHighlightRole;
  /** 选择重头戏的理由 / 本镜必须写透的点 */
  highlight_reason: string;
  /** 实际命中的三条选择标准 */
  highlight_criteria: StoryboardHighlightCriterion[];
  word_budget: number;
  forbidden: string[];
  supplements: StoryboardSupplement[];
  /** 质感目标：只写要什么效果/潜台词，不写具体动作、表情、语气或台词 */
  texture_goal: string;
  lines: string[];
  foreshadow: { setup: string; note: string; resolves: string[] };
  carries_to_next: boolean;
}

export interface StoryboardFrame {
  pov_plan: string;
  storylines_progress: { line_id: string; summary: string }[];
  cross_chapter: { from_prev?: string; to_next?: boolean; note?: string };
}

export interface Storyboard {
  schema_version: 3;
  chapter_id: string;
  target_words: number;
  status: StoryboardStatus;
  frame: StoryboardFrame;
  shots: StoryboardShot[];
  self_check: { passed: boolean; issues: string[] };
  generated_at: number;
  edited_at?: number;
  model?: string;
  /** 生成时使用的分镜方法论名（用于溯源；方法改了不自动重写旧分镜） */
  method?: string;
}

export interface StoryboardGenerateResult {
  storyboard: Storyboard;
  warnings: string[];
}

function str(v: unknown, max = 200): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function strList(v: unknown, maxItems = 8, maxLen = 80): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(v)) arr = v;
  else if (typeof v === "string") arr = v.split(/[\n、,，;；|]+/);
  const out: string[] = [];
  for (const x of arr) {
    const s = str(x, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(v: unknown): boolean {
  return v === true || v === "true" || v === 1 || v === "1";
}

const HIGHLIGHT_CRITERION_ALIASES: Record<string, StoryboardHighlightCriterion> = {
  irreversible: "irreversible",
  "不可逆变化": "irreversible",
  "不可逆": "irreversible",
  inescapable: "inescapable",
  "逃不掉的现场": "inescapable",
  "现场": "inescapable",
  stakes: "stakes",
  "筹码代价": "stakes",
  "筹码/代价": "stakes",
  "筹码和代价": "stakes"
};

function normalizeHighlightRole(v: unknown): StoryboardHighlightRole {
  const raw = str(v, 20).toLowerCase();
  return raw === "main" || raw === "secondary" ? raw : "";
}

function normalizeHighlightCriteria(v: unknown): StoryboardHighlightCriterion[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[、,，;；|\s]+/) : [];
  const out: StoryboardHighlightCriterion[] = [];
  for (const x of arr) {
    const raw = str(x, 30);
    const key = HIGHLIGHT_CRITERION_ALIASES[raw.toLowerCase()] || HIGHLIGHT_CRITERION_ALIASES[raw];
    if (key && !out.includes(key)) out.push(key);
    if (out.length >= 3) break;
  }
  return out;
}

function storyboardFileForChapter(chapterId: string): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, ch.id);
  return cDir ? path.join(cDir, "storyboard.json") : null;
}

function normalizeEndType(v: unknown, fallback: EndBeatType): EndBeatType {
  const raw = str(v, 20);
  // 保留作者/旧数据里已有的标签；是否属于当前方法标签表由 audit 提示，避免读旧分镜时被悄悄改写
  return raw || fallback;
}

function normalizeCast(v: unknown): StoryboardCast[] {
  const arr = Array.isArray(v) ? v : [];
  const out: StoryboardCast[] = [];
  for (const x of arr) {
    let name = "";
    let purpose = "";
    if (typeof x === "string") {
      name = str(x, 40);
    } else if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      name = str(o.name, 40);
      purpose = str(o.purpose, 120);
    }
    if (!name || out.some((c) => c.name === name)) continue;
    out.push(purpose ? { name, purpose } : { name });
    if (out.length >= 8) break;
  }
  return out;
}

function normalizeReveals(v: unknown): StoryboardReveal[] {
  const arr = Array.isArray(v) ? v : [];
  const out: StoryboardReveal[] = [];
  for (const x of arr) {
    const o: Record<string, unknown> = x && typeof x === "object" ? x as Record<string, unknown> : { fact: x };
    const fact = str(o.fact, 260);
    if (!fact) continue;
    out.push({
      fact,
      reader_knows: bool(o.reader_knows),
      known_by: strList(o.known_by, 8, 40),
      misled_by: strList(o.misled_by, 8, 40)
    });
    if (out.length >= 4) break;
  }
  return out;
}

function normalizeSupplements(v: unknown): StoryboardSupplement[] {
  const arr = Array.isArray(v) ? v : [];
  const out: StoryboardSupplement[] = [];
  for (const x of arr) {
    const o: Record<string, unknown> = x && typeof x === "object" ? x as Record<string, unknown> : { text: x };
    const text = str(o.text, 260);
    if (!text) continue;
    // 新结构只保留剧情补丁；旧数据里的质感补丁（具体表演）不再进入成章。
    if (o.kind !== "plot") continue;
    out.push({
      text,
      kind: "plot",
      confirmed: bool(o.confirmed)
    });
    if (out.length >= 6) break;
  }
  return out;
}

function unwrapStoryboard(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (Array.isArray(o.shots)) return o;
  if (o.storyboard && typeof o.storyboard === "object") return o.storyboard as Record<string, unknown>;
  return o;
}

/** 归一化并补齐 id/seq/is_chapter_hook；绝不信任 AI 的序号或章末标记 */
export function normalizeStoryboard(
  raw: unknown,
  chapter: ChapterRow,
  config: StoryboardMethodConfig = DEFAULT_STORYBOARD_METHOD_CONFIG
): Storyboard | null {
  const o = unwrapStoryboard(raw);
  if (!o) return null;
  const rawShots = Array.isArray(o.shots) ? o.shots.slice(0, 12) : [];
  const shots: StoryboardShot[] = [];
  const usedIds = new Set<string>();
  const legacyHighlights: number[] = [];
  for (let i = 0; i < rawShots.length; i += 1) {
    const item = rawShots[i];
    if (!item || typeof item !== "object") continue;
    const so = item as Record<string, unknown>;
    const rawId = str(so.id, 80);
    const id = rawId && !usedIds.has(rawId) ? rawId : uid("sh");
    usedIds.add(id);

    const endObj = so.end_beat && typeof so.end_beat === "object" ? so.end_beat as Record<string, unknown> : {};
    const valueObj = so.value && typeof so.value === "object" ? so.value as Record<string, unknown> : {};
    const fsObj = so.foreshadow && typeof so.foreshadow === "object" ? so.foreshadow as Record<string, unknown> : {};
    const hasRoleField = Boolean(str(so.highlight_role, 20));
    const highlight_role = hasRoleField ? normalizeHighlightRole(so.highlight_role) : "";
    const legacyHighlight = !hasRoleField && bool(so.highlight ?? so.is_highlight);
    if (legacyHighlight) legacyHighlights.push(i);
    const highlighted = Boolean(highlight_role) || legacyHighlight;

    shots.push({
      id,
      seq: i + 1,
      title: str(so.title, 60) || `分镜 ${i + 1}`,
      where: str(so.where, 120),
      time: str(so.time, 120),
      transition_from_prev: str(so.transition_from_prev, 500) || undefined,
      cast: normalizeCast(so.cast),
      pov: str(so.pov, 40),
      conflict_action: str(so.conflict_action ?? so.summary, 700),
      reveals: normalizeReveals(so.reveals),
      value: { from: str(valueObj.from, 80), to: str(valueObj.to, 80) },
      end_beat: {
        type: normalizeEndType(
          endObj.type,
          i === rawShots.length - 1
            ? (config.strong_tags[0] || config.tags[0] || "悬念")
            : (config.tags.find((t) => !config.strong_tags.includes(t)) || config.tags[0] || "转场")
        ),
        is_chapter_hook: false
      },
      highlight_role,
      highlight_reason: highlighted ? str(so.highlight_reason ?? so.highlightReason, 200) : "",
      highlight_criteria: highlighted ? normalizeHighlightCriteria(so.highlight_criteria) : [],
      word_budget: Math.max(0, Math.min(2000, Math.round(num(so.word_budget ?? so.words, 0)))),
      forbidden: strList(so.forbidden, 4, 100),
      supplements: normalizeSupplements(so.supplements),
      texture_goal: str(so.texture_goal, 300),
      lines: strList(so.lines, 8, 80),
      foreshadow: {
        setup: str(fsObj.setup, 300),
        note: str(fsObj.note, 300),
        resolves: strList(fsObj.resolves, 10, 80)
      },
      carries_to_next: bool(so.carries_to_next)
    });
  }
  // 旧版只有 highlight 布尔值、没有角色：按预算高的优先补成 1 主（不足 2 个时）＋ 1 副。
  if (legacyHighlights.length) {
    const order = [...legacyHighlights].sort(
      (a, b) => (shots[b].word_budget - shots[a].word_budget) || (a - b)
    );
    for (const idx of order) {
      const shot = shots[idx];
      if (shots.some((s) => s.highlight_role === "main")) {
        if (!shots.some((s) => s.highlight_role === "secondary")) {
          shot.highlight_role = "secondary";
        } else {
          shot.highlight_role = "";
          shot.highlight_reason = "";
          shot.highlight_criteria = [];
        }
      } else {
        shot.highlight_role = "main";
      }
    }
  }
  if (!shots.length) return null;
  shots.forEach((s, i) => {
    s.seq = i + 1;
    s.end_beat.is_chapter_hook = i === shots.length - 1;
  });

  const f = o.frame && typeof o.frame === "object" ? o.frame as Record<string, unknown> : {};
  const cross = f.cross_chapter && typeof f.cross_chapter === "object" ? f.cross_chapter as Record<string, unknown> : {};
  const progressRaw = Array.isArray(f.storylines_progress) ? f.storylines_progress : [];
  const storylines_progress = progressRaw
    .map((x) => {
      const po = x && typeof x === "object" ? x as Record<string, unknown> : {};
      return { line_id: str(po.line_id, 80), summary: str(po.summary, 200) };
    })
    .filter((x) => x.line_id && x.summary)
    .slice(0, 20);

  const sc = o.self_check && typeof o.self_check === "object" ? o.self_check as Record<string, unknown> : null;
  const self_check = {
    passed: sc ? bool(sc.passed) : false,
    issues: sc ? strList(sc.issues, 20, 300) : ["未返回自检清单"]
  };

  const targetWords = Math.max(500, Math.round(num(chapter.word_target, 3000)));
  return {
    schema_version: STORYBOARD_SCHEMA_VERSION,
    chapter_id: chapter.id,
    target_words: targetWords,
    status: o.status === "confirmed" ? "confirmed" : "draft",
    frame: {
      pov_plan: str(f.pov_plan, 1200),
      storylines_progress,
      cross_chapter: {
        ...(str(cross.from_prev, 300) ? { from_prev: str(cross.from_prev, 300) } : {}),
        to_next: bool(cross.to_next),
        ...(str(cross.note, 500) ? { note: str(cross.note, 500) } : {})
      }
    },
    shots,
    self_check,
    generated_at: num(o.generated_at, Date.now()),
    ...(num(o.edited_at, 0) > 0 ? { edited_at: num(o.edited_at, 0) } : {}),
    ...(str(o.model, 80) ? { model: str(o.model, 80) } : {}),
    ...(str(o.method, 80) ? { method: str(o.method, 80) } : {})
  };
}

function normalizeFactKey(s: string): string {
  return s.toLowerCase().replace(/[\s，。、“”"‘’'：:；;！!？?（）()【】\[\]《》<>—\-·,.]/g, "");
}

/** 服务端确定性审计：只做结构/预算/标签/引用等可机检项；创作规则由方法论与自检负责。 */
export function auditStoryboard(
  sb: Storyboard,
  chapter: ChapterRow,
  config: StoryboardMethodConfig = DEFAULT_STORYBOARD_METHOD_CONFIG
): string[] {
  const w: string[] = [];
  const n = sb.shots.length;
  if (n < config.shots_min || n > config.shots_max) {
    w.push(`分镜数为 ${n}（方法要求 ${config.shots_min}–${config.shots_max}）`);
  }
  const target = Math.max(0, Number(chapter.word_target) || sb.target_words || 0);
  const budgetSum = sb.shots.reduce((a, s) => a + (Number(s.word_budget) || 0), 0);
  if (target > 0) {
    const delta = (budgetSum - target) / target;
    if (Math.abs(delta) > config.budget_tolerance) {
      w.push(`分镜字数预算合计 ${budgetSum}，与目标 ${target} 偏差 ${Math.round(delta * 100)}%（方法容差 ±${Math.round(config.budget_tolerance * 100)}%）`);
    }
  }
  if (!sb.frame.pov_plan.trim()) w.push("缺少章级 POV 方案 frame.pov_plan");

  const seenFacts = new Map<string, number>();
  const shotLines = new Set<string>();
  let plotSupplements = 0;
  let unknownLines = 0;
  let unknownForeshadows = 0;
  sb.shots.forEach((s, i) => {
    const label = `分镜 ${i + 1}`;
    if (!s.where.trim()) w.push(`${label} 缺场景地点 where`);
    if (!s.time.trim()) w.push(`${label} 缺时间 time`);
    if (!s.cast.length) w.push(`${label} 缺出场人物 cast`);
    if (!s.pov.trim()) w.push(`${label} 缺视角 pov`);
    if (!s.conflict_action.trim()) w.push(`${label} 缺事件链 conflict_action`);
    if (!s.value.from.trim() || !s.value.to.trim()) w.push(`${label} 缺价值变化 value.from/to`);
    if (!(s.word_budget > 0)) w.push(`${label} 字数预算无效`);
    if (!config.tags.includes(s.end_beat.type)) {
      w.push(`${label} 落点标签「${s.end_beat.type}」不在方法标签表（${config.tags.join("、")}）`);
    }
    if (s.end_beat.is_chapter_hook && i !== sb.shots.length - 1) w.push(`${label} 不是最后一镜却标记了章末钩子`);
    for (const r of s.reveals) {
      const key = normalizeFactKey(r.fact);
      if (!key) continue;
      if (seenFacts.has(key)) w.push(`${label} 重复揭露分镜 ${seenFacts.get(key)} 的信息：${r.fact.slice(0, 30)}`);
      else seenFacts.set(key, i + 1);
    }
    for (const id of s.lines) {
      shotLines.add(id);
      if (!getStoryline(chapter.story_id, id)) unknownLines += 1;
    }
    for (const id of s.foreshadow.resolves) {
      if (!foreshadowExists(chapter.story_id, id)) unknownForeshadows += 1;
    }
    for (const sup of s.supplements) {
      if (!sup.confirmed) plotSupplements += 1;
    }
  });
  if (unknownLines) w.push(`有 ${unknownLines} 个故事线 id 不存在`);
  if (unknownForeshadows) w.push(`有 ${unknownForeshadows} 个回收伏笔 id 不存在`);
  if (plotSupplements) w.push(`有 ${plotSupplements} 条 plot 类【补】尚未确认`);

  const last = sb.shots[sb.shots.length - 1];
  if (last && config.strong_tags.length && !config.strong_tags.includes(last.end_beat.type)) {
    w.push(`最后一镜落点类型「${last.end_beat.type}」不在方法强标签（${config.strong_tags.join("、")}）`);
  }

  const mainShots = sb.shots.filter((s) => s.highlight_role === "main");
  const secondaryShots = sb.shots.filter((s) => s.highlight_role === "secondary");
  if (mainShots.length !== 1) {
    w.push(`本章主重头戏为 ${mainShots.length} 个（必须且只能有 1 个）`);
  }
  if (secondaryShots.length > 1) {
    w.push(`本章副重头戏为 ${secondaryShots.length} 个（最多 1 个）`);
  }
  for (const s of [...mainShots, ...secondaryShots]) {
    const roleLabel = s.highlight_role === "main" ? "主重头戏" : "副重头戏";
    if (!s.highlight_reason.trim()) w.push(`分镜 ${s.seq} 是${roleLabel}但缺少选择理由 highlight_reason`);
    if (!s.highlight_criteria.length) w.push(`分镜 ${s.seq} 是${roleLabel}但没有列出命中的标准 highlight_criteria`);
  }
  if (target > 0) {
    const main = mainShots[0];
    if (main && main.word_budget < Math.ceil(target * 0.4)) {
      w.push(`主重头戏（分镜 ${main.seq}）预算 ${main.word_budget}，低于目标字数的 40%（${Math.ceil(target * 0.4)}）`);
    }
    for (const s of secondaryShots) {
      if (s.word_budget < Math.ceil(target * 0.25)) {
        w.push(`副重头戏（分镜 ${s.seq}）预算 ${s.word_budget}，低于目标字数的 25%（${Math.ceil(target * 0.25)}）`);
      }
    }
    const highlightBudget = [...mainShots, ...secondaryShots].reduce((a, s) => a + (Number(s.word_budget) || 0), 0);
    if (highlightBudget > Math.floor(target * 0.7)) {
      w.push(`主/副重头戏预算合计 ${highlightBudget}，超过目标字数的 70%（${Math.floor(target * 0.7)}）`);
    }
    for (const s of sb.shots.filter((x) => x.highlight_role === "")) {
      if (s.word_budget < 350) {
        w.push(`普通分镜 ${s.seq} 预算 ${s.word_budget}，低于 350 字`);
      }
    }
  }
  sb.shots.forEach((s, i) => {
    if (s.end_beat.type === "重头戏") {
      w.push(`分镜 ${i + 1} 把“重头戏”写进了落点标签；重头戏是独立标记，应使用 highlight_role，并保留 11 个标签之一`);
    }
  });

  for (const lineId of chapter.lines ?? []) {
    const sl = getStoryline(chapter.story_id, lineId);
    if (sl && !shotLines.has(lineId)) {
      w.push(`章纲要求推进的故事线「${sl.name}」没有落到任何分镜`);
    }
  }
  return w;
}

export function getStoryboard(chapterId: string): Storyboard | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const file = storyboardFileForChapter(chapterId);
  if (!file || !fs.existsSync(file)) return null;
  const raw = readJSON<unknown>(file, null);
  const sb = normalizeStoryboard(raw, ch, storyboardMethodForChapter(chapterId).config);
  return sb;
}

/** 当前章所属故事的分镜方法论（回落默认）。 */
export function storyboardMethodForChapter(chapterId: string): ReturnType<typeof getStoryboardMethod> {
  const ch = getChapter(chapterId);
  const story = ch ? getStory(ch.story_id) : null;
  return getStoryboardMethod(story?.storyboard_method);
}

/** 作者保存：保留生成时间/模型；可选覆盖 status；内容变更后默认回到草稿 */
export async function saveStoryboard(
  chapterId: string,
  raw: unknown,
  opts?: { status?: StoryboardStatus }
): Promise<Storyboard> {
  return withWriteLock(() => {
    const ch = getChapter(chapterId);
    if (!ch) throw new Error("章节不存在");
    const file = storyboardFileForChapter(chapterId);
    if (!file) throw new Error("找不到章节目录");
    const before = readJSON<Partial<Storyboard> | null>(file, null);
    const method = storyboardMethodForChapter(chapterId);
    const sb = normalizeStoryboard(raw, ch, method.config);
    if (!sb) throw new Error("分镜细纲无效（至少需要一个分镜）");
    if (raw && typeof raw === "object") {
      const ro = raw as Record<string, unknown>;
      if (!ro.generated_at && before?.generated_at) sb.generated_at = before.generated_at;
    }
    if (!sb.model && before?.model) sb.model = before.model;
    if (!sb.method && before?.method) sb.method = before.method;
    sb.target_words = Math.max(500, Math.round(Number(ch.word_target) || 3000));
    sb.status = opts?.status ?? (sb.status === "confirmed" ? "confirmed" : "draft");
    sb.edited_at = Date.now();
    writeJSON(file, sb);
    return sb;
  });
}

async function persistGeneratedStoryboard(
  chapterId: string,
  raw: unknown,
  chapter: ChapterRow,
  model: string,
  method: ReturnType<typeof getStoryboardMethod>
): Promise<Storyboard> {
  return withWriteLock(() => {
    const file = storyboardFileForChapter(chapterId);
    if (!file) throw new Error("找不到章节目录");
    const sb = normalizeStoryboard(raw, chapter, method.config);
    if (!sb) throw new Error("AI 未返回有效分镜（至少需要一个分镜）");
    const t = Date.now();
    if (fs.existsSync(file)) {
      try {
        fs.renameSync(file, `${file}.legacy-${t}`);
      } catch (e) {
        console.warn("[storyboard] 旧分镜留档失败：", (e as Error).message);
      }
    }
    sb.generated_at = t;
    sb.edited_at = undefined;
    sb.model = model || undefined;
    sb.method = method.name;
    sb.status = "draft";
    sb.target_words = Math.max(500, Math.round(Number(chapter.word_target) || 3000));
    writeJSON(file, sb);
    return sb;
  });
}

function previousChapterTail(chapterId: string, maxChars = 800): string {
  const c = getChapterContent(chapterId);
  const text = c ? (c.user_version || c.ai_draft || "") : "";
  return stripHtml(text).replace(/\s+\n/g, "\n").trim().slice(-maxChars).trim();
}

function previousFrameOf(prev: ChapterRow): string {
  const sb = getStoryboard(prev.id);
  if (!sb) return "";
  const last = sb.shots[sb.shots.length - 1];
  return [
    sb.frame.pov_plan ? `POV 方案：${sb.frame.pov_plan}` : "",
    sb.frame.cross_chapter?.note ? `上一章跨章说明：${sb.frame.cross_chapter.note}` : "",
    last ? `上一章末镜事件链：${last.conflict_action}（${last.end_beat.type}）` : "",
    last?.carries_to_next ? "上一章末镜标记 carries_to_next=true" : ""
  ].filter(Boolean).join("\n");
}

/** 只给当前章之前已经出现的人物经历，避免未来章节事件污染本章分镜 */
function storyboardCharactersBlock(
  storyId: string,
  currentIdx: number,
  order: Map<string, number>,
  budget = 3200
): string {
  const list = listCharacters(storyId);
  if (!list.length) return "";
  const nameOf = new Map(list.map((c) => [c.id, c.name || ""]));
  const out: string[] = [];
  let used = 0;
  for (const c of list) {
    const rels = (c.relations_list ?? [])
      .map((r) => `${nameOf.get(r.id) || "?"}：${str(r.note, 60)}`)
      .join("、");
    const dna = [
      c.profile ? `一句话 ${str(c.profile, 160)}` : "",
      c.notes ? `人物特点与声线 ${str(c.notes, 240)}` : "",
      c.dna ? `角色 DNA ${str(c.dna, 800)}` : ""
    ].filter(Boolean).join("；") || "（卡上未写人物 DNA）";
    const evs = [...(c.story_events ?? [])]
      .filter((e) => {
        const idx = order.get(e.chapter_id);
        return idx !== undefined && idx < currentIdx;
      })
      .sort((a, b) => (order.get(a.chapter_id) ?? 0) - (order.get(b.chapter_id) ?? 0) || a.updated_at - b.updated_at)
      .slice(-8);
    const evText = evs.length
      ? `；近期经历 ${evs.map((e) => `第${e.chapter_no}章${e.summary ? str(e.summary, 70) : ""}`).join("；")}`
      : "";
    const line =
      `- ${c.name || "?"}（${c.role || "未定"}）：${dna}` +
      (rels ? `；关系 ${rels}` : "") +
      (c.relations ? `；旧备注 ${str(c.relations, 80)}` : "") +
      evText;
    if (used + line.length > budget && out.length) break;
    out.push(line);
    used += line.length;
  }
  return out.join("\n").slice(0, budget);
}

/** 只给当前章之前已经推进过的故事线简介（故事线目标可保留，进展只到上一章） */
function storyboardStorylinesBlock(
  storyId: string,
  volumeNo: number | undefined,
  currentIdx: number,
  order: Map<string, number>
): string {
  const all = listStorylines(storyId);
  const lines = all
    .filter((s) => (volumeNo === undefined ? true : activeInVolume(s, volumeNo)))
    .sort((a, b) => (a.kind === "主线" ? 0 : 1) - (b.kind === "主线" ? 0 : 1) || a.created_at - b.created_at);
  if (!lines.length) return "";
  const rows = lines.slice(0, 16).map((s) => {
    const evs = s.events
      .filter((e) => {
        const idx = order.get(e.chapter_id);
        return idx !== undefined && idx < currentIdx;
      })
      .sort((a, b) => (order.get(a.chapter_id) ?? 0) - (order.get(b.chapter_id) ?? 0) || a.updated_at - b.updated_at);
    const last = evs[evs.length - 1];
    const lastTxt = last ? `最近推进：第${last.vol_no}卷·第${last.chapter_no}章` : "本章之前尚未推进";
    return `- [id=${s.id}]【${s.kind}${s.state === "进行中" ? "" : `（${s.state}）`}】${s.name}：${s.desc || "（未描述）"}${
      s.characters.length ? `　参与角色：${s.characters.join("、")}` : ""
    }${s.goal ? `　线目标：${s.goal}` : ""}　${lastTxt}`;
  });
  return rows.join("\n");
}

/** 只列本章之前已埋下且仍未回收的伏笔 */
function openForeshadowsBefore(storyId: string, currentIdx: number, order: Map<string, number>): string {
  const list = listForeshadows(storyId)
    .filter((f) => isOpen(f) && (order.get(f.chapter_id) ?? Infinity) < currentIdx)
    .sort((a, b) => (a.vol_no - b.vol_no) || (a.chapter_no - b.chapter_no) || (a.created_at - b.created_at))
    .slice(0, 30);
  if (!list.length) return "（暂无）";
  return list.map(
    (f) => `- [id=${f.id}] 第${f.vol_no}卷 · 第${f.chapter_no}章《${f.chapter_title}》：${str(f.content, 120)}`
  ).join("\n");
}

/** 当前章之前已锁定为定稿的章节事实；不含本章之后的锁定章，避免未来事件串入 */
function lockedBeforeBlock(chapters: ChapterRow[], currentIdx: number, maxChars = 3000): string {
  const prior = chapters.slice(0, currentIdx).filter((c) => c.locked && (c.prose_summary || c.summary));
  if (!prior.length) return "";
  const head = `本章之前已有 ${prior.length} 章被作者锁定为定稿（以下为既有事实边界；新分镜只能承接，不得重写或冲突）：`;
  const rows: string[] = [];
  let used = head.length;
  for (const c of prior) {
    const row = `- 【锁定定稿】第${c.chapter_no}章《${c.title}》：${str(c.prose_summary || c.summary, 400)}`;
    if (used + row.length > maxChars && rows.length) break;
    rows.push(row);
    used += row.length;
  }
  return `${head}\n${rows.join("\n")}`;
}

function buildMessages(chapter: ChapterRow, userIntent: string | undefined, method: ReturnType<typeof getStoryboardMethod>): ChatMessage[] {
  const story = getStory(chapter.story_id);
  if (!story) throw new Error("故事不存在");
  const volume = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  const allChapters = getChapters(story.id);
  const currentIdx = allChapters.findIndex((c) => c.id === chapter.id);
  const order = new Map(allChapters.map((c, i) => [c.id, i]));
  const prev = currentIdx > 0 ? allChapters[currentIdx - 1] : null;
  const volumeNo = volume?.vol_no;
  const slText = storyboardStorylinesBlock(story.id, volumeNo, Math.max(0, currentIdx), order);
  const roleHint = storylineRoleHintText(story.id, volumeNo);
  let prevChapter: { chapterNo: number; title: string; summary: string; attributes: string[] } | null = null;
  let prevTail = "";
  let prevFrame = "";
  if (prev) {
    prevChapter = {
      chapterNo: prev.chapter_no,
      title: prev.title,
      summary: prev.summary || "",
      attributes: prev.attributes || []
    };
    prevTail = previousChapterTail(prev.id, 800);
    prevFrame = previousFrameOf(prev);
  }

  const validChapterLines = (chapter.lines ?? []).filter((id) => Boolean(getStoryline(story.id, id)));
  const user = storyboardUserPrompt({
    storyTitle: story.title || "",
    genre: story.genre || "",
    storyNotes: story.story_notes || "",
    chapter: {
      chapterNo: chapter.chapter_no,
      title: chapter.title,
      summary: chapter.summary || "",
      attributes: chapter.attributes || [],
      readerEmotion: chapter.reader_emotion,
      emotionLevel: chapter.emotion_level,
      emotionArc: chapter.emotion_arc,
      turn: chapter.turn,
      cost: chapter.cost,
      hook: chapter.hook,
      targetWords: Math.max(500, Math.round(Number(chapter.word_target) || 3000)),
      lines: validChapterLines
    },
    volume: volume
      ? {
          no: volume.vol_no,
          title: volume.title || "",
          theme: volume.theme || "",
          index: chapter.chapter_no,
          total: Math.max(volume.chapters?.length ?? 0, chapter.chapter_no),
          storylineText: slText,
          storylineRoleHint: roleHint
        }
      : null,
    prevChapter,
    prevTail,
    prevFrame,
    castBlock: storyboardCharactersBlock(story.id, Math.max(0, currentIdx), order, 3200),
    foreshadowBlock: openForeshadowsBefore(story.id, Math.max(0, currentIdx), order),
    lockedBlock: lockedBeforeBlock(allChapters, Math.max(0, currentIdx), 3000),
    userIntent
  });

  return [
    { role: "system", content: storyboardSystemPrompt({ name: method.name, config: method.config, body: method.body }) },
    { role: "user", content: user }
  ];
}

function issueCount(sb: Storyboard, chapter: ChapterRow, config: StoryboardMethodConfig): number {
  const audit = auditStoryboard(sb, chapter, config);
  const self = sb.self_check.passed ? [] : sb.self_check.issues;
  return new Set([...audit, ...self]).size;
}

/**
 * 全章校准结果对齐：
 * - 必须保留原镜头数量；优先按原 id 对齐，id 缺失时按顺序回退并提示；
 * - 锁定作者选定的主/副重头戏，不采信 AI 对 highlight_role 的改写；
 * - 普通镜头不保留 highlight_reason/highlight_criteria。
 */
function alignReanalysis(
  current: Storyboard,
  ai: Storyboard
): { storyboard: Storyboard; issues: string[] } | null {
  if (ai.shots.length !== current.shots.length) {
    return null;
  }
  const byId = new Map(ai.shots.map((s) => [s.id, s]));
  const allIdsMatch = current.shots.every((s) => byId.has(s.id));
  const issues: string[] = [];
  let ordered: StoryboardShot[];
  if (allIdsMatch) {
    ordered = current.shots.map((s) => byId.get(s.id)!);
  } else {
    ordered = ai.shots;
    issues.push("AI 未按原 id 逐镜回写；已按顺序对应。请检查是否保持了原分镜顺序。");
  }

  const shots = ordered.map((s, i) => {
    const cur = current.shots[i];
    const role = cur.highlight_role;
    return {
      ...s,
      id: cur.id,
      seq: i + 1,
      highlight_role: role,
      highlight_reason: role ? s.highlight_reason : "",
      highlight_criteria: role ? s.highlight_criteria : []
    };
  });

  return {
    storyboard: {
      ...ai,
      shots
    },
    issues
  };
}

function prepareReanalysis(
  raw: unknown,
  current: Storyboard,
  chapter: ChapterRow,
  method: ReturnType<typeof getStoryboardMethod>
): { storyboard: Storyboard | null; issues: string[] } {
  const sb = normalizeStoryboard(raw, chapter, method.config);
  if (!sb) return { storyboard: null, issues: ["AI 未返回有效分镜（缺少 shots）"] };
  const aligned = alignReanalysis(current, sb);
  if (!aligned) {
    return {
      storyboard: null,
      issues: [`全章校准必须保持 ${current.shots.length} 个分镜和原顺序/原 id；当前返回 ${sb.shots.length} 个。`]
    };
  }
  const audit = auditStoryboard(aligned.storyboard, chapter, method.config);
  const self = aligned.storyboard.self_check.passed ? [] : aligned.storyboard.self_check.issues;
  return {
    storyboard: aligned.storyboard,
    issues: [...new Set([...aligned.issues, ...audit, ...self])]
  };
}

/**
 * 重头戏位置调整后的全章校准：
 * 保留作者已经选定的主/副重头戏与当前镜头结构，重新分析并改写全部分镜元素。
 */
export async function reanalyzeStoryboard(
  client: AIClient,
  chapterId: string,
  opts?: { signal?: AbortSignal }
): Promise<StoryboardGenerateResult> {
  const { signal } = opts ?? {};
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const current = getStoryboard(chapterId);
  if (!current) throw new Error("本章还没有分镜细纲，无法全章校准");
  const mainShots = current.shots.filter((s) => s.highlight_role === "main");
  const secondaryShots = current.shots.filter((s) => s.highlight_role === "secondary");
  if (mainShots.length !== 1) {
    throw new Error(`全章校准需要恰好 1 个主重头戏，当前为 ${mainShots.length} 个`);
  }
  if (secondaryShots.length > 1) {
    throw new Error(`全章校准最多 1 个副重头戏，当前为 ${secondaryShots.length} 个`);
  }

  const story = getStory(ch.story_id);
  const method = storyboardMethodForChapter(chapterId);
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: storyboardReanalyzeSystemPrompt({ name: method.name, config: method.config, body: method.body })
    },
    {
      role: "user",
      content: storyboardReanalyzeUserPrompt({
        storyTitle: story?.title || "",
        genre: story?.genre || "",
        storyNotes: story?.story_notes || "",
        chapterNo: ch.chapter_no,
        chapterTitle: ch.title || "",
        chapterSummary: ch.summary || "",
        targetWords: Math.max(500, Math.round(Number(ch.word_target) || 3000)),
        storyboard: current
      })
    }
  ];

  const firstRaw = await client.chatJSON<unknown>(messages, {
    signal,
    temperature: getFeatureTemperature("chapterOutline"),
    maxTokens: getFeatureMaxTokens("chapterOutline")
  });
  const first = prepareReanalysis(firstRaw, current, ch, method);
  let final = first.storyboard;
  let finalIssues = first.issues;

  if ((!final || finalIssues.length > 0) && !signal?.aborted) {
    const repairMessages: ChatMessage[] = [
      ...messages,
      {
        role: "user",
        content: storyboardRepairMessage([
          `全章校准必须保持 ${current.shots.length} 个分镜、原顺序和每镜原 id；主/副重头戏保持为当前锁定角色。`,
          ...finalIssues
        ])
      }
    ];
    try {
      const secondRaw = await client.chatJSON<unknown>(repairMessages, {
        signal,
        temperature: getFeatureTemperature("chapterOutline"),
        maxTokens: getFeatureMaxTokens("chapterOutline")
      });
      const second = prepareReanalysis(secondRaw, current, ch, method);
      const better = second.storyboard && (
        !final || second.issues.length < finalIssues.length
      );
      if (better) {
        final = second.storyboard;
        finalIssues = second.issues;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn("[storyboard] 全章校准修复重试失败，保留第一版：", (e as Error).message);
    }
  }

  if (!final) {
    throw new Error(`全章校准失败：${finalIssues[0] || "AI 未返回有效分镜"}`);
  }

  const saved = await persistGeneratedStoryboard(chapterId, final, ch, client.model, method);
  return { storyboard: saved, warnings: [...new Set(finalIssues)] };
}

/**
 * 生成整章分镜细纲（一次规划调用 + 可选一次修复重试）。
 * 不读写旧 detail.json / card，不触发 writer。
 */
export async function generateStoryboard(
  client: AIClient,
  chapterId: string,
  opts?: { signal?: AbortSignal; userIntent?: string; method?: string }
): Promise<StoryboardGenerateResult> {
  const { signal, userIntent, method: requestedMethod } = opts ?? {};
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  if (!(ch.summary || "").trim()) throw new Error("本章剧情概要为空，请先在章设定里填写「本章剧情概要」");
  const story = getStory(ch.story_id);
  const method = getStoryboardMethod(requestedMethod?.trim() || story?.storyboard_method);
  if (method.errors.length) {
    console.warn("[storyboard] 方法论配置有误，按默认结构执行：", method.errors.slice(0, 2).join("；"));
  }
  const messages = buildMessages(ch, userIntent, method);

  const firstRaw = await client.chatJSON<unknown>(messages, {
    signal,
    temperature: getFeatureTemperature("chapterOutline"),
    maxTokens: getFeatureMaxTokens("chapterOutline")
  });
  const first = normalizeStoryboard(firstRaw, ch, method.config);
  if (!first) throw new Error("AI 未返回有效分镜（缺少 shots）");

  const firstIssues = [...auditStoryboard(first, ch, method.config), ...(first.self_check.passed ? [] : first.self_check.issues)];
  let final = first;
  let warnings = auditStoryboard(first, ch, method.config);
  let selfIssues = first.self_check.passed ? [] : first.self_check.issues;

  if (firstIssues.length > 0 && !signal?.aborted) {
    const repairMessages: ChatMessage[] = [
      ...messages,
      { role: "user", content: storyboardRepairMessage(firstIssues) }
    ];
    try {
      const secondRaw = await client.chatJSON<unknown>(repairMessages, {
        signal,
        temperature: getFeatureTemperature("chapterOutline"),
        maxTokens: getFeatureMaxTokens("chapterOutline")
      });
      const second = normalizeStoryboard(secondRaw, ch, method.config);
      if (second && issueCount(second, ch, method.config) < issueCount(first, ch, method.config)) {
        final = second;
        warnings = auditStoryboard(second, ch, method.config);
        selfIssues = second.self_check.passed ? [] : second.self_check.issues;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn("[storyboard] 修复重试失败，保留第一版：", (e as Error).message);
    }
  }

  const saved = await persistGeneratedStoryboard(chapterId, final, ch, client.model, method);
  // self_check 来自模型；这里把服务端审计结果并入返回（不覆盖 self_check）
  return { storyboard: saved, warnings: [...new Set([...warnings, ...selfIssues])] };
}
