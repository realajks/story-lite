import { buildWritingContext, type WritingContext, type WritingContextSource } from "./writingContext.js";
import { auditStoryboard, type Storyboard } from "./storyboard.js";
import { getStoryboardMethod } from "./detailMethods.js";
import type { ChapterBrief } from "./detail.js";
import type { ChapterPlan } from "./outline.js";

export type PreflightSeverity = "block" | "warn" | "info";

export interface WritingPreflightIssue {
  code: string;
  severity: PreflightSeverity;
  /** 便于 UI 定位的字段路径，如 chapter.summary / shot.2.transition_from_prev / brief.pov */
  field: string;
  /** 场次/分镜序号（1-based，如能判断） */
  scene?: number;
  message: string;
  hint?: string;
}

export interface WritingPreflightResult {
  chapter_id: string;
  source: WritingContextSource;
  blocked: boolean;
  blocking: WritingPreflightIssue[];
  warnings: WritingPreflightIssue[];
  info: WritingPreflightIssue[];
  generated_at: number;
}

function issue(
  code: string,
  severity: PreflightSeverity,
  field: string,
  message: string,
  extra: { scene?: number; hint?: string } = {}
): WritingPreflightIssue {
  return { code, severity, field, message, ...extra };
}

function norm(s: string | undefined | null): string {
  return String(s ?? "").toLowerCase().replace(/[\s，。、“”"‘’'：:；;！!？?（）()【】\[\]《》<>—\-·,.]/g, "");
}

function hasOverlap(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x.includes(y) || y.includes(x);
}

function sceneNoFromAuditMessage(msg: string): number | undefined {
  const m = msg.match(/分镜\s*(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/**
 * 规则式写前检查（不调用 AI、不改分镜、不改正文）。
 * 只把“没有任何可用正文依据”等少量情况列为阻断；其余为提醒。
 */
export function runWritingPreflight(
  chapterId: string,
  opts: { context?: WritingContext } = {}
): WritingPreflightResult {
  const ctx = opts.context ?? buildWritingContext(chapterId);
  const chapter = ctx.chapter;
  const sb = ctx.storyboard;
  const brief = ctx.brief;
  const points = ctx.points;
  const legacyPlan = ctx.source === "legacy_plan" ? ctx.plan : null;
  const hasSummary = Boolean((chapter.summary || "").trim());
  const hasBasis = Boolean(sb || brief || points.length || legacyPlan || hasSummary);

  const blocking: WritingPreflightIssue[] = [];
  const warnings: WritingPreflightIssue[] = [];
  const info: WritingPreflightIssue[] = [];

  // 输入来源 / 降级提示
  for (const w of ctx.warnings) {
    warnings.push(issue("CONTEXT", "warn", "context", w));
  }

  if (!hasBasis) {
    blocking.push(issue(
      "NO_WRITING_BASIS",
      "block",
      "chapter.summary",
      "缺少所有正文依据：没有本章概要，也没有分镜、旧版规格或事件表。",
      { hint: "先在章设定填写「本章剧情概要」，再生成分镜细纲或旧版细纲。" }
    ));
  } else if (!sb && !brief && !points.length && !legacyPlan && hasSummary) {
    warnings.push(issue(
      "SUMMARY_ONLY",
      "warn",
      "chapter.summary",
      "只有章节概要，没有分镜、场次或事件表；正文将按概要降级写作。",
      { hint: "建议先生成本章分镜细纲，写前检查可发现场景目标、POV 与转场问题。" }
    ));
  }

  if (!hasSummary && (sb || brief || points.length || legacyPlan)) {
    warnings.push(issue(
      "NO_CHAPTER_SUMMARY",
      "warn",
      "chapter.summary",
      "章节概要为空；正文将主要依据已有分镜/事件写作。",
      { hint: "建议补上本章剧情概要，作为事实边界的总纲。" }
    ));
  }

  // 分镜结构审计（复用已有规则，不重复实现）
  if (sb) {
    const method = getStoryboardMethod(ctx.story.storyboard_method);
    for (const msg of auditStoryboard(sb, chapter, method.config)) {
      warnings.push(issue("STORYBOARD_AUDIT", "warn", "storyboard", msg, { scene: sceneNoFromAuditMessage(msg) }));
    }
    if (!sb.self_check.passed) {
      for (const msg of sb.self_check.issues) {
        warnings.push(issue("STORYBOARD_SELF_CHECK", "warn", "storyboard.self_check", msg));
      }
    }

    // POV 与全章 POV 方案的一致性
    if (sb.frame.pov_plan?.trim()) {
      const povs = [...new Set(sb.shots.map((s) => s.pov.trim()).filter(Boolean))];
      for (const pov of povs) {
        if (!sb.frame.pov_plan.includes(pov)) {
          warnings.push(issue(
            "POV_PLAN_MISMATCH",
            "warn",
            "frame.pov_plan",
            `分镜视角人物「${pov}」没有出现在全章 POV 方案中，可能存在 POV 冲突。`,
            { hint: "请确认多视角切换点，或修正 frame.pov_plan。" }
          ));
        }
      }
    }

    // 镜间承接：仅当相邻镜地点或时间发生明显变化且未填写说明时提醒
    for (let i = 1; i < sb.shots.length; i += 1) {
      const prev = sb.shots[i - 1];
      const cur = sb.shots[i];
      const changed = (prev.where !== cur.where && (prev.where || cur.where)) ||
        (prev.time !== cur.time && (prev.time || cur.time));
      if (changed && !cur.transition_from_prev?.trim()) {
        warnings.push(issue(
          "MISSING_TRANSITION",
          "warn",
          `shot.${i + 1}.transition_from_prev`,
          `分镜 ${i + 1} 与上一镜的地点/时间发生跳转，但没有填写「承接上一镜」说明，读者可能感觉硬切。`,
          { scene: i + 1, hint: "可填写上一镜留下的结果/问题/物件状态/情绪余波如何触发进入本镜；有意突变可注明“有意突变：原因”。" }
        ));
      }
    }
  }

  // 旧版规格/场次检查
  if (!sb && brief) {
    inspectLegacyBrief(brief, chapter, legacyPlan, warnings);
  }

  // 旧版仅在无新分镜时作为兼容回退；有分镜时不做新旧交叉混合检查
  if (!sb && brief && points.length) crossCheckBriefAndPoints(brief, points, chapter, warnings);

  // 目标字数 vs 场景/事件数量
  const sceneCount = sb?.shots.length || brief?.scenes?.length || points.length || legacyPlan?.events?.length || 0;
  if (sceneCount > 0) {
    const avg = ctx.targetWords / sceneCount;
    if (avg < 250) {
      warnings.push(issue(
        "TARGET_TOO_SHORT_FOR_SCENES",
        "warn",
        "chapter.word_target",
        `目标约 ${ctx.targetWords} 字，但有 ${sceneCount} 个场景/事件（平均不足 250 字），可能难以写开。`,
        { hint: "可增加目标字数，或合并/删减分镜、事件。" }
      ));
    } else if (avg > 2200) {
      warnings.push(issue(
        "TARGET_TOO_LONG_FOR_SCENES",
        "warn",
        "chapter.word_target",
        `目标约 ${ctx.targetWords} 字，但只有 ${sceneCount} 个场景/事件（平均超过 2200 字），场景可能过载。`,
        { hint: "可减少目标字数，或拆分场景/增加分镜。" }
      ));
    }
  }

  // 旧规格要求与新分镜/事件表冲突（仅提醒）
  if (brief) {
    for (const must of brief.must_include ?? []) {
      for (const ban of brief.forbidden ?? []) {
        if (hasOverlap(must, ban)) {
          warnings.push(issue(
            "MUST_FORBIDDEN_CONFLICT",
            "warn",
            "brief.forbidden",
            `必须写到「${must}」与禁止项「${ban}」可能直接冲突。`,
            { hint: "请保留一处，或把禁令改为只禁止某种写法。" }
          ));
        }
      }
    }
  }

  // 情绪设计提示（不评判 AI 自评）
  if (!chapter.reader_emotion && !chapter.emotion_level && !chapter.emotion_arc && !sb) {
    info.push(issue(
      "NO_READER_EMOTION",
      "info",
      "chapter.reader_emotion",
      "本章没有填写读者情绪目标/强度/走向；正文情绪起伏可能缺少设计。",
      { hint: "可以在章设定里补上读者情绪目标，或直接依赖分镜落点。" }
    ));
  }

  const allWarnings = dedupeIssues(warnings);
  return {
    chapter_id: chapterId,
    source: ctx.source,
    blocked: blocking.length > 0,
    blocking,
    warnings: allWarnings,
    info: dedupeIssues(info),
    generated_at: Date.now()
  };
}

function dedupeIssues(list: WritingPreflightIssue[]): WritingPreflightIssue[] {
  const seen = new Set<string>();
  const out: WritingPreflightIssue[] = [];
  for (const x of list) {
    const key = `${x.code}|${x.field}|${x.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(x);
  }
  return out;
}

function inspectLegacyBrief(
  brief: ChapterBrief,
  chapter: WritingContext["chapter"],
  legacyPlan: ChapterPlan | null,
  warnings: WritingPreflightIssue[]
): void {
  if (!brief.pov?.trim()) {
    warnings.push(issue("BRIEF_POV_MISSING", "warn", "brief.pov", "旧版规格未填写视角方案。"));
  }
  for (let i = 0; i < (brief.scenes ?? []).length; i += 1) {
    const s = brief.scenes![i];
    if (i > 0 && !s.transition_from_prev?.trim()) {
      const prev = brief.scenes![i - 1];
      if ((prev.location !== s.location && (prev.location || s.location)) ||
          (prev.time !== s.time && (prev.time || s.time))) {
        warnings.push(issue(
          "MISSING_TRANSITION",
          "warn",
          `brief.scenes.${i}.transition_from_prev`,
          `场次 ${i + 1} 与上一场的地点/时间发生跳转，但没有填写「承接上一场」说明。`,
          { scene: i + 1, hint: "请补充场景承接逻辑；有意突变可注明。" }
        ));
      }
    }
    if (!s.spine?.trim()) {
      warnings.push(issue(
        "SCENE_SPINE_MISSING",
        "warn",
        `brief.scenes.${i}.spine`,
        `旧版场次 ${i + 1} 未写戏眼（谁要什么 → 什么挡住 → 什么变了）。`,
        { scene: i + 1 }
      ));
    }
    if (!s.entrance?.trim()) {
      warnings.push(issue("SCENE_ENTRANCE_MISSING", "warn", `brief.scenes.${i}.entrance`, `旧版场次 ${i + 1} 未写入场画面。`, { scene: i + 1 }));
    }
    if (!s.exit?.trim()) {
      warnings.push(issue("SCENE_EXIT_MISSING", "warn", `brief.scenes.${i}.exit`, `旧版场次 ${i + 1} 未写出场画面/停点。`, { scene: i + 1 }));
    }
    if (s.emotion?.trim()) {
      // 有情绪描述即可；不强制它必须用固定符号
    } else if (brief.scenes!.length > 1) {
      warnings.push(issue("SCENE_EMOTION_MISSING", "warn", `brief.scenes.${i}.emotion`, `旧版场次 ${i + 1} 未写情绪轨迹。`, { scene: i + 1 }));
    }
    if (s.pov?.trim() && brief.pov?.trim() && !brief.pov.includes(s.pov.trim())) {
      warnings.push(issue(
        "POV_CONFLICT",
        "warn",
        `brief.scenes.${i}.pov`,
        `场次 ${i + 1} 的视角「${s.pov}」与旧版规格的视角方案「${brief.pov}」不一致。`,
        { scene: i + 1 }
      ));
    }
  }
  if (legacyPlan && brief.word_range?.min && legacyPlan.target_words && Math.abs(legacyPlan.target_words - brief.word_range.min) > 300) {
    warnings.push(issue(
      "TARGET_MISMATCH",
      "warn",
      "brief.word_range",
      `旧版规格目标 ${brief.word_range.min} 字与章纲目标 ${legacyPlan.target_words} 字差异较大。`
    ));
  }
  if (brief.card?.ending?.text && legacyPlan?.hook && !hasOverlap(brief.card.ending.text, legacyPlan.hook)) {
    warnings.push(issue(
      "ENDING_MISMATCH",
      "warn",
      "brief.card.ending",
      "旧版策划卡结尾落点与章纲事件表章末钩子可能不一致。",
      { hint: "请确认正文最终采用哪一个结尾落点。" }
    ));
  }
  void chapter;
}

function crossCheckStoryboardAndBrief(
  sb: Storyboard,
  brief: ChapterBrief,
  chapter: WritingContext["chapter"],
  warnings: WritingPreflightIssue[]
): void {
  if (brief.card?.ending?.text) {
    const last = sb.shots[sb.shots.length - 1];
    if (last?.end_beat?.text && !hasOverlap(last.end_beat.text, brief.card.ending.text)) {
      warnings.push(issue(
        "ENDING_MISMATCH",
        "warn",
        `shot.${last.seq}.end_beat.text`,
        "新分镜末镜落点与旧版策划卡结尾落点不一致；正文将优先采用分镜末镜。",
        { scene: last.seq, hint: "如旧版结尾仍要保留，请同步修改末镜或旧版规格。" }
      ));
    }
  }
  if (brief.forbidden?.length) {
    for (let i = 0; i < sb.shots.length; i += 1) {
      const s = sb.shots[i];
      const actionText = [s.conflict_action, s.end_beat.text, ...s.reveals.map((r) => r.fact), ...s.supplements.map((x) => x.text)].join(" ");
      for (const ban of brief.forbidden) {
        if (hasOverlap(actionText, ban)) {
          warnings.push(issue(
            "MUST_FORBIDDEN_CONFLICT",
            "warn",
            `shot.${i + 1}.forbidden`,
            `旧版规格禁止「${ban}」，但分镜 ${i + 1} 的动作/落点/信息可能触及该禁令。`,
            { scene: i + 1 }
          ));
          break;
        }
      }
    }
  }
  if (brief.pov?.trim() && sb.frame.pov_plan?.trim() && !hasOverlap(brief.pov, sb.frame.pov_plan)) {
    warnings.push(issue(
      "POV_CONFLICT",
      "warn",
      "frame.pov_plan",
      "新分镜的全章 POV 方案与旧版规格的视角方案不一致；正文将优先采用分镜 POV。"
    ));
  }
  void chapter;
}

function crossCheckStoryboardAndPoints(
  sb: Storyboard,
  points: WritingContext["points"],
  warnings: WritingPreflightIssue[]
): void {
  const unassigned: string[] = [];
  for (const p of points) {
    if (!p.where?.trim()) continue;
    const assigned = sb.shots.some((s) => s.where?.trim() && hasOverlap(s.where, p.where!));
    if (!assigned) unassigned.push(`剧情点「${(p.summary || p.function || p.id).slice(0, 40)}」(${p.where})`);
  }
  for (const x of unassigned.slice(0, 8)) {
    warnings.push(issue(
      "POINT_SCENE_UNASSIGNED",
      "warn",
      "storyboard.shots.where",
      `${x} 没有找到地点对应的分镜；请确认该事件应有哪个分镜承载。`
    ));
  }
  if (unassigned.length > 8) {
    warnings.push(issue("POINT_SCENE_UNASSIGNED_MORE", "warn", "storyboard.shots.where", `另有 ${unassigned.length - 8} 个剧情点也缺少地点对应的分镜。`));
  }
  for (const p of points) {
    if (p.pov?.trim() && p.pov.trim() !== "按章纲" && sb.frame.pov_plan?.trim() && !sb.frame.pov_plan.includes(p.pov.trim())) {
      warnings.push(issue(
        "POV_CONFLICT",
        "warn",
        "storyboard.frame.pov_plan",
        `剧情点视角「${p.pov}」没有出现在分镜的 POV 方案中，请确认视角是否一致。`
      ));
    }
  }
}

function crossCheckBriefAndPoints(
  brief: ChapterBrief,
  points: WritingContext["points"],
  chapter: WritingContext["chapter"],
  warnings: WritingPreflightIssue[]
): void {
  const scenes = brief.scenes ?? [];
  if (scenes.length) {
    for (const p of points) {
      if (p.act && p.act > scenes.length) {
        warnings.push(issue(
          "POINT_SCENE_OUT_OF_RANGE",
          "warn",
          "points.act",
          `剧情点「${(p.summary || p.function || p.id).slice(0, 40)}」标记为第 ${p.act} 场，但场次表只有 ${scenes.length} 场。`
        ));
      }
    }
  }
  if (brief.card?.ending?.text && points.length) {
    const lastHook = points[points.length - 1]?.hook || chapter.hook;
    if (lastHook && !hasOverlap(lastHook, brief.card.ending.text)) {
      warnings.push(issue(
        "ENDING_MISMATCH",
        "warn",
        "brief.card.ending",
        "旧版策划卡结尾落点与事件表最后一个钩子可能不一致。"
      ));
    }
  }
  if (brief.card?.payoff?.length) {
    const hay = [
      ...points.map((p) => [p.summary, p.payoff, p.goal, p.cost].filter(Boolean).join(" ")),
      chapter.summary || ""
    ].join(" ");
    if (!brief.card.payoff.some((x) => hasOverlap(hay, x))) {
      warnings.push(issue(
        "PAYOFF_MAY_BE_MISSING",
        "warn",
        "brief.card.payoff",
        "旧版策划卡的读者回报在剧情点/章节概要中未找到明显对应内容，请确认是否遗漏。",
        { hint: "留意 payout 是否被写到事件表的 payoff 字段或章节概要中。" }
      ));
    }
  }
}
