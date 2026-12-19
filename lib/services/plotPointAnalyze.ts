import type { AIClient, ChatMessage } from "../ai/client.js";
import { getChapter, getVolume } from "./outline.js";
import { getStory, type StoryInput } from "./story.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { getChapterBrief, getPlotPoints, getPlotPoint } from "./detail.js";
import { planningCharactersBlock } from "./characters.js";
import { storylineLinesForPrompt, listStorylines } from "./storylines.js";
import { openForeshadowLines, listForeshadows } from "./foreshadow.js";
import { readSkill } from "../skills/skills.js";
import { plotPointAnalyzePrompt, plotPointAnalyzeSystemPrompt } from "../prompts/plotPointAnalyze.js";

/**
 * 剧情点细纲「AI 分析」：作者改好「情节概述」后，让规划 AI 联系本章设定/策划卡/
 * 卷总纲/前后拍/故事线/待呼应伏笔/人物，推算这一拍的其他细纲字段。
 * 纯建议：不写库；前端填入编辑表单，作者确认后「保存细纲」才落盘。
 */

export interface PlotPointAnalyzeSuggestion {
  function?: string;
  goal?: string;
  obstacle?: string;
  cost?: string;
  intensity?: number;
  pov?: string;
  where?: string;
  props?: string[];
  midpoint?: boolean;
  crosses_chapter?: boolean;
  hook?: string;
  payoff?: string;
  foreshadow?: boolean;
  foreshadow_note?: string;
  resolves_foreshadow?: string[];
  lines?: string[];
  word_estimate?: number;
  reason?: string;
}

function str(v: unknown, max = 120): string | undefined {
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
function boolOf(v: unknown): boolean | undefined {
  if (v === true || v === 1 || v === "true") return true;
  if (v === false || v === 0 || v === "false") return false;
  return undefined;
}

export async function analyzePlotPointSettings(
  client: AIClient,
  plotPointId: string,
  opts: { signal?: AbortSignal; userIntent?: string } = {}
): Promise<{ suggestion: PlotPointAnalyzeSuggestion; warnings: string[] }> {
  const { signal, userIntent } = opts;
  const point = getPlotPoint(plotPointId);
  if (!point) throw new Error("剧情点不存在");
  const chapter = getChapter(point.chapter_id);
  if (!chapter) throw new Error("章节不存在");
  const story = getStory(chapter.story_id);
  if (!story) throw new Error("故事不存在");
  if (!(point.summary ?? "").trim()) throw new Error("情节概述为空：请先填写「情节概述」，再点 AI 分析。");

  const vol = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  const brief = getChapterBrief(chapter.id);
  const allPoints = getPlotPoints(chapter.id);
  const idx = allPoints.findIndex((p) => p.id === point.id);
  const prevPoint = idx > 0 ? allPoints[idx - 1] : null;
  const nextPoint = idx >= 0 && idx < allPoints.length - 1 ? allPoints[idx + 1] : null;
  const siblings = allPoints.map((p) => ({
    seq: p.seq,
    function: p.function,
    intensity: p.intensity,
    summary: p.summary
  }));
  const chapterForeshadows = listForeshadows(chapter.story_id)
    .filter((f) => f.chapter_id === chapter.id)
    .map((f) => `- ${f.content}${f.chapter_title ? `（第${f.chapter_no}章）` : ""}`)
    .join("\n");

  const base = plotPointAnalyzePrompt({
    story: story as StoryInput,
    chapter: {
      chapterNo: chapter.chapter_no,
      title: chapter.title || "",
      summary: chapter.summary || "",
      attributes: chapter.attributes ?? [],
      wordTarget: Number(chapter.word_target) || 3000,
      readerEmotion: chapter.reader_emotion,
      emotionLevel: chapter.emotion_level,
      emotionArc: chapter.emotion_arc,
      hook: chapter.hook
    },
    volume: vol ? {
      volNo: vol.vol_no,
      title: vol.title || "",
      theme: vol.theme || "",
      summary: vol.summary || "",
      pos: Math.max(1, chapter.chapter_no),
      total: Math.max(1, vol.chapters.length || chapter.chapter_no)
    } : null,
    card: brief?.card ?? null,
    point: {
      seq: point.seq,
      total: Math.max(allPoints.length, point.seq),
      summary: point.summary || "",
      function: point.function,
      goal: point.goal,
      obstacle: point.obstacle,
      cost: point.cost,
      intensity: point.intensity,
      hook: point.hook,
      payoff: point.payoff,
      pov: point.pov,
      props: point.props,
      where: point.where,
      act: point.act,
      mode: point.mode,
      crossed: Boolean(point.crosses_chapter),
      midpoint: Boolean(point.midpoint),
      lines: point.lines
    },
    prevPoint: prevPoint ? {
      seq: prevPoint.seq,
      function: prevPoint.function,
      summary: prevPoint.summary,
      intensity: prevPoint.intensity,
      hook: prevPoint.hook
    } : null,
    nextPoint: nextPoint ? { seq: nextPoint.seq, function: nextPoint.function, summary: nextPoint.summary } : null,
    siblings,
    openForeshadows: openForeshadowLines(chapter.story_id),
    castBlock: planningCharactersBlock(chapter.story_id),
    storylineBlock: storylineLinesForPrompt(chapter.story_id, vol?.vol_no),
    chapterForeshadows
  });
  const userContent = userIntent?.trim()
    ? `${base}\n\n## 作者补充的要求（最高优先级）\n${userIntent.trim()}`
    : base;
  const messages: ChatMessage[] = [
    { role: "system", content: `${readSkill("planner")}\n\n${plotPointAnalyzeSystemPrompt()}` },
    { role: "user", content: userContent }
  ];
  const raw = await client.chatJSON<Record<string, unknown>>(messages, {
    signal,
    temperature: getFeatureTemperature("chapterOutline"),
    maxTokens: getFeatureMaxTokens("chapterOutline")
  });

  const warnings: string[] = [];
  const intensity = intIn(raw.intensity, 1, 5);
  if (raw.intensity !== undefined && intensity === undefined) warnings.push("AI 返回的强度不在 1–5，已忽略该值，请手动确认。");
  const wordEstimate = intIn(raw.word_estimate, 50, 5000);
  if (raw.word_estimate !== undefined && wordEstimate === undefined) warnings.push("AI 返回的预计字数不合理，已忽略该值。");

  // 伏笔 id 只保留本故事真实存在的未收伏笔
  let resolves: string[] | undefined;
  if (Array.isArray(raw.resolves_foreshadow)) {
    const ids = raw.resolves_foreshadow.map((x) => String(x).trim()).filter(Boolean);
    const known = new Set(
      listForeshadows(chapter.story_id).filter((f) => f.replies.length === 0 && !f.shelved).map((f) => f.id)
    );
    const filtered = ids.filter((id) => known.has(id));
    if (ids.length !== filtered.length) warnings.push("AI 给出的部分伏笔 id 不存在或已收/已搁置，已过滤。");
    if (filtered.length) resolves = [...new Set(filtered)];
  }
  // 故事线 id 只保留本故事真实存在的
  let lines: string[] | undefined;
  if (Array.isArray(raw.lines)) {
    const ids = raw.lines.map((x) => String(x).trim()).filter(Boolean);
    const known = new Set(listStorylines(chapter.story_id).map((l) => l.id));
    const filtered = ids.filter((id) => known.has(id));
    if (ids.length !== filtered.length) warnings.push("AI 给出的部分故事线 id 不存在，已过滤。");
    if (filtered.length) lines = [...new Set(filtered)];
  }

  const suggestion: PlotPointAnalyzeSuggestion = {
    ...(str(raw.function, 20) ? { function: str(raw.function, 20) } : {}),
    ...(str(raw.goal, 120) ? { goal: str(raw.goal, 120) } : {}),
    ...(str(raw.obstacle, 120) ? { obstacle: str(raw.obstacle, 120) } : {}),
    ...(str(raw.cost, 120) ? { cost: str(raw.cost, 120) } : {}),
    ...(intensity !== undefined ? { intensity } : {}),
    ...(str(raw.pov, 40) ? { pov: str(raw.pov, 40) } : {}),
    ...(str(raw.where, 20) ? { where: str(raw.where, 20) } : {}),
    ...(Array.isArray(raw.props) ? { props: raw.props.map((x) => String(x).trim()).filter(Boolean).slice(0, 2) } : {}),
    ...(boolOf(raw.midpoint) !== undefined ? { midpoint: boolOf(raw.midpoint) } : {}),
    ...(boolOf(raw.crosses_chapter) !== undefined ? { crosses_chapter: boolOf(raw.crosses_chapter) } : {}),
    ...(str(raw.hook, 200) ? { hook: str(raw.hook, 200) } : {}),
    ...(str(raw.payoff, 200) ? { payoff: str(raw.payoff, 200) } : {}),
    ...(boolOf(raw.foreshadow) !== undefined ? { foreshadow: boolOf(raw.foreshadow) } : {}),
    ...(str(raw.foreshadow_note, 200) ? { foreshadow_note: str(raw.foreshadow_note, 200) } : {}),
    ...(resolves ? { resolves_foreshadow: resolves } : {}),
    ...(lines ? { lines } : {}),
    ...(wordEstimate !== undefined ? { word_estimate: wordEstimate } : {}),
    ...(str(raw.reason, 300) ? { reason: str(raw.reason, 300) } : {})
  };

  // 与相邻拍节奏自检（不阻断）
  if (suggestion.intensity !== undefined && suggestion.intensity >= 4) {
    const near = [prevPoint, nextPoint].filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (near.length === 2 && near.every((p) => (p.intensity ?? 0) >= 4)) warnings.push("连续三拍强度 ≥4，读者可能疲劳");
  }
  if (suggestion.function && (prevPoint?.function === suggestion.function || nextPoint?.function === suggestion.function)) {
    warnings.push(`功能「${suggestion.function}」与相邻拍相同`);
  }

  return { suggestion, warnings };
}
