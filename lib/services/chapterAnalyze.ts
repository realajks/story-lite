import type { ChatMessage } from "../ai/client.js";
import { getChapter, getVolume, getVolumes, type ChapterRow } from "./outline.js";
import { getStory, type StoryInput } from "./story.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { planningCharactersBlock } from "./characters.js";
import { storylineLinesForPrompt, listStorylines } from "./storylines.js";
import { openForeshadowLines } from "./foreshadow.js";
import { readSkill } from "../skills/skills.js";
import { chapterAnalyzePrompt, chapterAnalyzeSystemPrompt, type AnalyzeNeighbor } from "../prompts/chapterAnalyze.js";
import type { AIClient } from "../ai/client.js";

/**
 * 章设定分析：根据作者写下的「本章剧情概要」，让规划 AI 联系卷总纲/前后章/故事线/
 * 伏笔/人物，推算属性标签、读者情绪、情绪强度、情绪走向，以及章级结构字段。
 * 纯建议：不写库；前端填入表单后由作者确认保存。
 */

export interface ChapterAnalyzeSuggestion {
  attributes?: string[];
  reader_emotion?: string;
  emotion_level?: number;
  emotion_arc?: string;
  beat_role?: string;
  intensity?: number;
  value_from?: string;
  value_to?: string;
  turn?: string;
  cost?: string;
  conflict_form?: string;
  hook?: string;
  /** 本章推进的故事线 id（可选；前端默认不自动写，留给作者确认） */
  lines?: string[];
  /** 分析说明（给作者看） */
  reason?: string;
}

function str(v: unknown, max = 80): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}
function intIn(v: unknown, min: number, max: number): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  const r = Math.round(n);
  return r >= min && r <= max ? r : undefined;
}

function toNeighbor(ch: ChapterRow, label: string): AnalyzeNeighbor {
  return {
    label,
    title: ch.title || "未命名",
    summary: ch.summary || "",
    attributes: ch.attributes ?? [],
    reader_emotion: ch.reader_emotion,
    emotion_level: ch.emotion_level,
    emotion_arc: ch.emotion_arc,
    beat_role: ch.beat_role,
    intensity: ch.intensity,
    value_from: ch.value_from,
    value_to: ch.value_to,
    conflict_form: ch.conflict_form,
    hook: ch.hook
  };
}

/** 找上一章/下一章（跨卷：上一卷最后一章 / 下一卷第一章） */
function findSiblings(storyId: string, chapter: ChapterRow): { prev: ChapterRow | null; next: ChapterRow | null } {
  const vols = getVolumes(storyId);
  for (let vi = 0; vi < vols.length; vi++) {
    const v = vols[vi];
    const ci = v.chapters.findIndex((c) => c.id === chapter.id);
    if (ci < 0) continue;
    const prev = ci > 0 ? v.chapters[ci - 1] : (vi > 0 ? (vols[vi - 1].chapters[vols[vi - 1].chapters.length - 1] ?? null) : null);
    const next = ci < v.chapters.length - 1 ? v.chapters[ci + 1] : (vi < vols.length - 1 ? (vols[vi + 1].chapters[0] ?? null) : null);
    return { prev: prev ?? null, next: next ?? null };
  }
  return { prev: null, next: null };
}

export async function analyzeChapterSettings(
  client: AIClient,
  chapterId: string,
  opts: { signal?: AbortSignal; userIntent?: string } = {}
): Promise<{ suggestion: ChapterAnalyzeSuggestion; warnings: string[] }> {
  const { signal, userIntent } = opts;
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  if (chapter.settings_locked) throw new Error("本章章设定已锁定：请在章设定里先解除锁定，再做 AI 分析（手动修改不受影响）。");
  const storyId = chapter.story_id;
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  if (!(chapter.summary ?? "").trim()) throw new Error("本章剧情概要为空：请先填写「本章剧情概要」，再点 AI 分析。");

  const vols = getVolumes(storyId);
  const vol = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  const volNoOf = (ch: ChapterRow): number => vols.find((v) => v.id === ch.volume_id)?.vol_no ?? 0;
  const volume = vol ? {
    volNo: vol.vol_no,
    title: vol.title || "",
    theme: vol.theme || "",
    summary: vol.summary || "",
    pos: Math.max(1, chapter.chapter_no),
    total: Math.max(1, vol.chapters.length || chapter.chapter_no),
    beats: (vol.synopsis_beats ?? []).slice(0, 12).map((b) => ({ seq: b.seq, title: b.title, event: b.event, turn: b.turn }))
  } : null;
  const { prev, next } = findSiblings(storyId, chapter);
  const siblings = vol
    ? vol.chapters.map((c) => ({
        chapter_no: c.chapter_no,
        title: c.title,
        beat_role: c.beat_role,
        intensity: c.intensity,
        conflict_form: c.conflict_form,
        reader_emotion: c.reader_emotion
      }))
    : [];

  const base = chapterAnalyzePrompt({
    story: story as StoryInput,
    chapter: {
      chapterNo: chapter.chapter_no,
      title: chapter.title || "",
      summary: chapter.summary || "",
      attributes: chapter.attributes ?? [],
      wordTarget: Number(chapter.word_target) || 3000,
      reader_emotion: chapter.reader_emotion,
      emotion_level: chapter.emotion_level,
      emotion_arc: chapter.emotion_arc,
      beat_role: chapter.beat_role,
      intensity: chapter.intensity,
      value_from: chapter.value_from,
      value_to: chapter.value_to,
      conflict_form: chapter.conflict_form,
      hook: chapter.hook
    },
    volume,
    prev: prev ? toNeighbor(prev, `${volNoOf(prev)}·${prev.chapter_no}`) : null,
    next: next ? toNeighbor(next, `${volNoOf(next)}·${next.chapter_no}`) : null,
    siblings,
    storylines: storylineLinesForPrompt(storyId, vol?.vol_no),
    openForeshadows: openForeshadowLines(storyId),
    castBlock: planningCharactersBlock(storyId)
  });
  const userContent = userIntent?.trim()
    ? `${base}\n\n## 作者补充的要求（最高优先级）\n${userIntent.trim()}`
    : base;
  const messages: ChatMessage[] = [
    { role: "system", content: `${readSkill("planner")}\n\n${chapterAnalyzeSystemPrompt()}` },
    { role: "user", content: userContent }
  ];
  const raw = await client.chatJSON<Record<string, unknown>>(messages, {
    signal,
    temperature: getFeatureTemperature("chapterOutline"),
    maxTokens: getFeatureMaxTokens("chapterOutline")
  });

  // 归一化 + 校验
  const warnings: string[] = [];
  const attrs = Array.isArray(raw.attributes)
    ? raw.attributes.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
    : undefined;
  const level = intIn(raw.emotion_level, 1, 10);
  if (raw.emotion_level !== undefined && level === undefined) warnings.push("AI 返回的情绪强度不在 1–10，已忽略该值，请手动确认。");
  const intensity = intIn(raw.intensity, 1, 5);
  if (raw.intensity !== undefined && intensity === undefined) warnings.push("AI 返回的冲突强度不在 1–5，已忽略该值，请手动确认。");

  // 故事线 id 只保留本故事真实存在的
  let validLines: string[] | undefined;
  if (Array.isArray(raw.lines)) {
    const ids = raw.lines.map((x) => String(x).trim()).filter(Boolean);
    const known = new Set(listStorylines(storyId).map((l) => l.id));
    const filtered = ids.filter((id) => known.has(id));
    if (ids.length !== filtered.length) warnings.push("AI 给出的部分故事线 id 不存在，已过滤。");
    if (filtered.length) validLines = [...new Set(filtered)];
  }
  const reason = str(raw.reason, 300);
  const suggestion: ChapterAnalyzeSuggestion = {
    ...(attrs && attrs.length ? { attributes: attrs } : {}),
    ...(str(raw.reader_emotion, 20) ? { reader_emotion: str(raw.reader_emotion, 20) } : {}),
    ...(level !== undefined ? { emotion_level: level } : {}),
    ...(str(raw.emotion_arc, 120) ? { emotion_arc: str(raw.emotion_arc, 120) } : {}),
    ...(str(raw.beat_role, 20) ? { beat_role: str(raw.beat_role, 20) } : {}),
    ...(intensity !== undefined ? { intensity } : {}),
    ...(str(raw.value_from, 40) ? { value_from: str(raw.value_from, 40) } : {}),
    ...(str(raw.value_to, 40) ? { value_to: str(raw.value_to, 40) } : {}),
    ...(str(raw.turn, 300) ? { turn: str(raw.turn, 300) } : {}),
    ...(str(raw.cost, 300) ? { cost: str(raw.cost, 300) } : {}),
    ...(str(raw.conflict_form, 20) ? { conflict_form: str(raw.conflict_form, 20) } : {}),
    ...(str(raw.hook, 200) ? { hook: str(raw.hook, 200) } : {}),
    ...(validLines ? { lines: validLines } : {}),
    ...(reason ? { reason } : {})
  };

  // 与相邻章节奏冲突自检（不阻断）
  if (suggestion.conflict_form && prev?.conflict_form === suggestion.conflict_form) warnings.push(`冲突形式「${suggestion.conflict_form}」与上一章相同`);
  if (suggestion.conflict_form && next?.conflict_form === suggestion.conflict_form) warnings.push(`冲突形式「${suggestion.conflict_form}」与下一章相同`);
  if (suggestion.intensity !== undefined && suggestion.intensity >= 4 && (prev?.intensity ?? 0) >= 4 && (next?.intensity ?? 0) >= 4) {
    warnings.push("连续三章冲突强度 ≥4，读者可能疲劳");
  }
  if (suggestion.value_from && suggestion.value_to && suggestion.value_from === suggestion.value_to) warnings.push("价值轴 from 与 to 相同");

  return { suggestion, warnings };
}
