import { getChapter, getChapters, type ChapterPlan, type ChapterPlanEvent, type ChapterRow } from "./outline.js";
import { getStory } from "./story.js";
import { getChapterContent } from "./content.js";
import { getChapterBrief, getPlotPoints, type ChapterBrief, type PlotPointRow } from "./detail.js";
import { getStoryboard, type Storyboard } from "./storyboard.js";
import { sceneCharactersBlock } from "./characters.js";
import { readWriterStyleRules, writerStyleHints, type CompactWriterStyleResult } from "../review/styles.js";
import { stripHtml } from "../review/stats.js";

/** 当前章正文写作的可用输入来源（优先级从高到低） */
export type WritingContextSource = "storyboard" | "brief" | "plot_points" | "legacy_plan" | "summary";

export interface WritingContext {
  chapter: ChapterRow;
  story: NonNullable<ReturnType<typeof getStory>>;
  /** 新分镜细纲（若存在，优先作为场景/情绪/事件组织依据） */
  storyboard: Storyboard | null;
  /** 旧版 ChapterBrief（若与新分镜并存，作为兼容/对比信息保留） */
  brief: ChapterBrief | null;
  /** 旧版剧情点（兼容） */
  points: PlotPointRow[];
  /** 兼容旧章纲事件（仅在无剧情点时用） */
  plan: ChapterPlan;
  /** 实际采用的输入来源 */
  source: WritingContextSource;
  /** 本稿上下文相关提示（不代替写前检查） */
  warnings: string[];
  targetWords: number;
  /** 成章使用的当前写作要求（已按章型裁剪） */
  style: CompactWriterStyleResult;
  cast: string;
  prevTail: string;
  existing: string;
  currentWords: number;
  contentUpdatedAt: number;
}

function previousChapterTail(chapterId: string, maxChars = 800): string {
  const ch = getChapter(chapterId);
  if (!ch) return "";
  const ordered = getChapters(ch.story_id);
  const idx = ordered.findIndex((c) => c.id === ch.id);
  if (idx <= 0) return "";
  const prev = getChapterContent(ordered[idx - 1].id);
  const text = prev ? (prev.user_version || prev.ai_draft) : "";
  return stripHtml(text).slice(-maxChars).trim();
}

function weightOf(p: PlotPointRow): ChapterPlanEvent["weight"] {
  if (/冲突|转折|反转|高潮|决战/.test(p.function || "")) return "重点";
  if (/铺垫|过渡|过场|收束/.test(p.function || "")) return "过渡";
  return "推进";
}

/** 把旧剧情点 + 章级表头合成 writer 需要的 plan（不落库，避免第二套事件表） */
export function planFromPoints(ch: ChapterRow, points: PlotPointRow[]): ChapterPlan {
  const events: ChapterPlanEvent[] = points.map((p) => ({
    what: p.summary,
    where: p.where,
    weight: weightOf(p),
    function: p.function,
    intensity: p.intensity,
    mode: p.mode,
    act: p.act,
    pov: p.pov,
    goal: p.goal,
    obstacle: p.obstacle,
    cost: p.cost,
    props: p.props,
    payoff: p.payoff,
    midpoint: p.midpoint === 1
  }));
  const last = points[points.length - 1];
  return {
    summary: ch.summary || "",
    turn: ch.turn || "",
    cost: last?.cost || ch.cost || "",
    hook: last?.hook || ch.hook || "",
    info_gap: "",
    stakes: undefined,
    pov: points.find((p) => p.pov)?.pov,
    target_words: ch.word_target || 3000,
    events
  };
}

/** 新分镜没有旧剧情点/旧章纲时，构造一个骨架 plan；分镜内容由 brief_section 提供 */
function planFromStoryboard(ch: ChapterRow, sb: Storyboard): ChapterPlan {
  const last = sb.shots[sb.shots.length - 1];
  const hookShot = [...sb.shots].reverse().find((s) => s.end_beat.is_chapter_hook) ?? last;
  return {
    summary: ch.summary || sb.shots.map((s) => s.conflict_action).filter(Boolean).join("；"),
    // 有分镜时，旧章级 turn/cost/hook 不再进入成章；章末落点只取新分镜自己的落点。
    turn: "",
    cost: "",
    hook: hookShot?.end_beat.text || "",
    info_gap: "",
    pov: sb.shots.find((s) => s.pov)?.pov,
    target_words: ch.word_target || sb.target_words || 3000,
    events: []
  };
}

/** 没有任何细纲/旧章纲时，只按章概要直写（兼容降级，preflight 会给提示） */
function planFromChapter(ch: ChapterRow): ChapterPlan {
  return {
    summary: ch.summary || "",
    turn: ch.turn || "",
    cost: ch.cost || "",
    hook: ch.hook || "",
    info_gap: "",
    pov: undefined,
    target_words: ch.word_target || 3000,
    events: []
  };
}

function storyboardHay(sb: Storyboard): string {
  return [
    sb.frame?.pov_plan || "",
    sb.frame?.notes || "",
    sb.frame?.cross_chapter?.from_prev || "",
    sb.frame?.cross_chapter?.note || "",
    ...sb.shots.flatMap((s) => [
      s.title, s.where, s.time, s.pov, s.conflict_action, s.end_beat.text,
      ...s.cast.map((c) => c.name), ...s.props, ...s.forbidden,
      ...s.reveals.map((r) => r.fact), ...s.supplements.map((x) => x.text)
    ])
  ].filter(Boolean).join(" ");
}

function briefHay(brief: ChapterBrief | null): string {
  if (!brief) return "";
  return [
    brief.card?.goal, brief.card?.value?.from, brief.card?.value?.to,
    brief.card?.opening_hook?.text, brief.card?.ending?.text, ...(brief.card?.payoff ?? []),
    brief.emotional_task, brief.entry, brief.ending_image,
    ...(brief.must_include ?? []), ...brief.forbidden,
    ...(brief.cast ?? []).flatMap((c) => [c.name, c.state, c.want, c.style]),
    ...(brief.scenes ?? []).flatMap((s) => [s.name, s.location, s.time, s.pov, s.spine, s.entrance, s.exit, s.emotion, ...s.cast])
  ].filter(Boolean).join(" ");
}

/**
 * 统一装配单章写作上下文：单章、批量、扩写、写前检查、叙述复核都从这里取同一批数据。
 * 有 storyboard.json 时只用新分镜（不再混入旧 ChapterBrief/剧情点/旧章纲）；
 * 无 storyboard 时才回退旧 ChapterBrief > 旧剧情点事件表 > 旧章纲事件 > 仅章节概要。
 * 不调用 AI、不写文件、不读取密钥配置。
 */
export function buildWritingContext(
  chapterId: string,
  opts: { style?: string } = {}
): WritingContext {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");

  const storyboard = getStoryboard(chapterId);
  // 新分镜是可替代旧方案的完整规划时，不再混入旧版剧情点/ChapterBrief/旧章纲事件；
  // 旧方案只在没有新分镜的章节里作兼容回退。
  const points = storyboard ? [] : getPlotPoints(chapterId);
  const brief = storyboard ? null : getChapterBrief(chapterId);
  const legacyPlan = !storyboard && ch.plan && ch.plan.events?.length ? ch.plan : null;

  let plan: ChapterPlan;
  if (points.length) plan = planFromPoints(ch, points);
  else if (legacyPlan) plan = legacyPlan;
  else if (storyboard) plan = planFromStoryboard(ch, storyboard);
  else plan = planFromChapter(ch);

  const targetWords = Math.max(500, Math.round(
    Number(plan.target_words) || Number(ch.word_target) || Number(storyboard?.target_words) || 3000
  ));
  plan.target_words = targetWords;

  const source: WritingContextSource = storyboard
    ? "storyboard"
    : brief
      ? "brief"
      : points.length
        ? "plot_points"
        : legacyPlan
          ? "legacy_plan"
          : "summary";

  const warnings: string[] = [];
  if (storyboard && storyboard.status === "draft") warnings.push("本章分镜细纲尚为草稿；正文将按当前分镜内容执行。");
  if (!storyboard && brief) warnings.push("本章没有新分镜细纲，使用旧版规格/场次。");
  if (!storyboard && !brief && points.length) warnings.push("本章没有新分镜细纲，使用旧版剧情点细纲。");
  if (!storyboard && !brief && !points.length && legacyPlan) warnings.push("本章没有新细纲，使用旧章纲事件表。");

  const chapterStyleHints = writerStyleHints([...(ch.attributes ?? []), ch.beat_role]);
  const eventFunctions = [
    ...points.map((p) => p.function),
    ...(plan.events ?? []).map((e) => e.function)
  ];
  const style = readWriterStyleRules(
    opts.style,
    chapterStyleHints.length ? chapterStyleHints : writerStyleHints(eventFunctions)
  );

  const hay = [
    plan.summary, plan.turn, plan.cost, plan.hook, plan.info_gap, plan.pov, ch.summary,
    ...(plan.events ?? []).flatMap((e) => [
      e.what, e.where, e.pov, e.goal, e.obstacle, e.cost, e.payoff,
      ...(e.who ?? []), ...(e.props ?? [])
    ]),
    storyboard ? storyboardHay(storyboard) : "",
    briefHay(brief)
  ].filter(Boolean).join(" ");

  const content = getChapterContent(chapterId);
  const existing = content ? (content.user_version || content.ai_draft) : "";
  const cast = sceneCharactersBlock(ch.story_id, hay, 3000, false) || "（本章未点名出场人物卡）";

  return {
    chapter: ch,
    story,
    storyboard,
    brief,
    points,
    plan,
    source,
    warnings,
    targetWords,
    style,
    cast,
    prevTail: previousChapterTail(chapterId, 800),
    existing,
    currentWords: content?.word_count ?? 0,
    contentUpdatedAt: content?.updated_at ?? 0
  };
}
