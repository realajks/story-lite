import { createHash } from "node:crypto";
import { z } from "zod";
import type { WritingContext } from "../services/writingContext.js";

export const STORY_REVIEW_CATEGORIES = [
  "event_coverage",
  "causality",
  "motivation",
  "pov",
  "emotion_arc",
  "scene_transition",
  "scene_pacing",
  "ending",
  "ex_post_emotion",
  "weak_hook",
  "ai_flavor",
  "other"
] as const;

export const STORY_REVIEW_SEVERITIES = ["critical", "major", "minor", "suggestion"] as const;
export type StoryReviewSeverity = (typeof STORY_REVIEW_SEVERITIES)[number];
/**
 * 系统最多采纳的问题条数。模型偶尔会超过提示词里的 20 条上限；
 * 这里留出余量并由代码按严重度/置信度截取，避免一次复核因多报几条就整单作废。
 */
export const STORY_REVIEW_MAX_ISSUES = 60;
export const STORY_REVIEW_FAILURE_STAGES = [
  "schema",
  "parse",
  "location",
  "request",
  "no_content",
  "disabled",
  "model_unavailable",
  "other"
] as const;
export type StoryReviewFailureStage = (typeof STORY_REVIEW_FAILURE_STAGES)[number];

const issueFields = {
  category: z.enum(STORY_REVIEW_CATEGORIES),
  severity: z.enum(STORY_REVIEW_SEVERITIES),
  paragraph_index: z.number().int().positive().optional(),
  quote: z.string().trim().min(4).max(180).optional(),
  shot_id: z.string().trim().min(1).max(80).optional(),
  scene_index: z.number().int().positive().optional(),
  // 模型偶尔漏写来源字段；缺失/为空时由 runStoryReview 归一化为“未注明”，不再整单作废
  source_field: z.string().trim().max(180).optional(),
  reason: z.string().trim().min(1).max(300),
  suggestion: z.string().trim().min(1).max(300),
  confidence: z.number().min(0).max(1)
};

function requireEvidence(
  issue: { paragraph_index?: number; quote?: string },
  ctx: z.RefinementCtx
): void {
  if (!issue.paragraph_index && !issue.quote) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "每条复核问题必须有正文段落索引或短引用"
    });
  }
}

/** AI 输出只允许报告问题，不接受“通过”分数或正文改写内容。 */
export const storyReviewResultSchema = z.object({
  // 不在解析阶段限制条数：条数超出由 runStoryReview 截取，防止模型多报几条就整份报告校验失败
  issues: z.array(z.object(issueFields).strict().superRefine(requireEvidence))
}).strict();

export const storyReviewScoreSchema = z.object({
  total: z.number().int().min(0),
  existing: z.object({
    max: z.number().int().positive(),
    score: z.number().int().min(0),
    deduction: z.number().int().min(0),
    issue_count: z.number().int().nonnegative()
  }).strict(),
  toxic: z.object({
    max: z.number().int().nonnegative(),
    score: z.number().int().min(0),
    ex_post_emotion: z.object({
      max: z.number().int().nonnegative(),
      score: z.number().int().min(0),
      deduction: z.number().int().min(0),
      issue_count: z.number().int().nonnegative()
    }).strict(),
    mechanical_connectors: z.object({
      max: z.number().int().nonnegative(),
      score: z.number().int().min(0),
      deduction: z.number().int().min(0),
      total_hits: z.number().int().nonnegative(),
      hits_per_1000: z.number().nonnegative(),
      allowed_hits: z.number().int().nonnegative(),
      ai_flavor_issue_count: z.number().int().nonnegative().optional(),
      ai_flavor_deduction: z.number().int().min(0).optional(),
      scan_deduction: z.number().int().min(0).optional()
    }).strict(),
    weak_hook: z.object({
      max: z.number().int().nonnegative(),
      score: z.number().int().min(0),
      deduction: z.number().int().min(0),
      weak: z.boolean()
    }).strict()
  }).strict()
}).strict();

/** 本次复核实际使用的评分标准快照；旧报告没有该字段时页面回落当前默认值。 */
export const storyReviewScoringSnapshotSchema = z.object({
  severity: z.object({
    critical: z.number().int().nonnegative(),
    major: z.number().int().nonnegative(),
    minor: z.number().int().nonnegative(),
    suggestion: z.number().int().nonnegative()
  }).strict(),
  existing_max: z.number().int().positive(),
  ex_post_max: z.number().int().nonnegative(),
  ai_flavor_max: z.number().int().nonnegative(),
  weak_hook_max: z.number().int().nonnegative(),
  scan_allowed_per_1000: z.number().nonnegative(),
  scan_penalty_per_excess: z.number().int().nonnegative()
}).strict();

export const storyReviewToxicScanSchema = z.object({
  sentence_count: z.number().int().nonnegative(),
  char_count: z.number().int().nonnegative(),
  total_connector_hits: z.number().int().nonnegative(),
  hits_per_1000: z.number().nonnegative(),
  words: z.array(z.object({
    word: z.string().min(1).max(40),
    count: z.number().int().positive()
  }).strict()).max(80),
  examples: z.array(z.object({
    paragraph_index: z.number().int().positive(),
    sentence_index: z.number().int().positive(),
    text: z.string().max(200),
    words: z.array(z.string().min(1).max(40)).max(20)
  }).strict()).max(20)
}).strict();

export const storyReviewReportSchema = z.object({
  schema_version: z.literal(1),
  status: z.enum(["completed", "incomplete"]),
  reviewed_at: z.number().int().nonnegative(),
  content_updated_at: z.number().int().nonnegative(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  planning_hash: z.string().regex(/^[a-f0-9]{64}$/),
  issues: z.array(z.object({
    id: z.string().min(1).max(80),
    ...issueFields,
    source_field: z.string().trim().min(1).max(180)
  }).strict().superRefine(requireEvidence)).max(STORY_REVIEW_MAX_ISSUES),
  score: storyReviewScoreSchema.optional(),
  scoring: storyReviewScoringSnapshotSchema.optional(),
  toxic_scan: storyReviewToxicScanSchema.optional(),
  failure_reason: z.string().trim().min(1).max(1200).optional(),
  failure_stage: z.enum(STORY_REVIEW_FAILURE_STAGES).optional(),
  validation_errors: z.array(z.string().trim().min(1).max(800)).max(20).optional(),
  raw_output: z.string().max(20000).optional(),
  raw_output_truncated: z.boolean().optional()
}).strict();

export type StoryReviewModelIssue = z.infer<typeof storyReviewResultSchema>["issues"][number];
export type StoryReviewIssue = z.infer<typeof storyReviewReportSchema>["issues"][number];
export type StoryReviewReport = z.infer<typeof storyReviewReportSchema>;
export type StoryReviewScore = z.infer<typeof storyReviewScoreSchema>;
export type StoryReviewScoringSnapshot = z.infer<typeof storyReviewScoringSnapshotSchema>;
export type StoryReviewToxicScan = z.infer<typeof storyReviewToxicScanSchema>;

export interface StoryReviewSourceStamp {
  content_updated_at: number;
  content_hash: string;
  planning_hash: string;
}

/** 有分镜时复核只看到成章实际使用的章节字段；旧章级策划/结局字段仅在无分镜回退时出现。 */
function chapterProjection(ctx: WritingContext): Record<string, unknown> {
  const chapter = ctx.chapter;
  const base: Record<string, unknown> = {
    chapter_no: chapter.chapter_no,
    title: chapter.title,
    summary: chapter.summary,
    attributes: chapter.attributes,
    target_words: ctx.targetWords,
    status: chapter.status,
    beat_role: chapter.beat_role,
    reader_emotion: chapter.reader_emotion,
    emotion_level: chapter.emotion_level,
    emotion_arc: chapter.emotion_arc,
    locked: chapter.locked
  };
  if (ctx.storyboard) return base;
  return {
    ...base,
    detail_plan: chapter.detail_plan,
    lines: chapter.lines,
    value_from: chapter.value_from,
    value_to: chapter.value_to,
    turn: chapter.turn,
    cost: chapter.cost,
    hook: chapter.hook,
    intensity: chapter.intensity,
    conflict_form: chapter.conflict_form
  };
}

/** Only facts actually supplied to the review prompt belong in this fingerprint. */
export function storyReviewPlanningProjection(ctx: WritingContext): Record<string, unknown> {
  return {
    source: ctx.source,
    story: {
      title: ctx.story.title,
      genre: ctx.story.genre,
      story_notes: ctx.story.story_notes
    },
    chapter: chapterProjection(ctx),
    plan: ctx.plan,
    storyboard: ctx.storyboard,
    // 新分镜存在时，上下文已不再装载旧版 brief / 剧情点；复核只看到实际写作输入
    brief: ctx.brief,
    plot_points: ctx.points,
    cast: ctx.cast,
    previous_chapter_tail: ctx.prevTail,
    writer_style: ctx.style,
    context_warnings: ctx.warnings
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`).join(",")}}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Hashes the selected manuscript, writing-plan context, active polish rules and review skill. */
export function storyReviewSourceStamp(
  ctx: WritingContext,
  polishRules?: string,
  reviewSkill?: string
): StoryReviewSourceStamp {
  const projection = {
    ...storyReviewPlanningProjection(ctx),
    default_polish_rules: polishRules ?? "",
    review_skill: reviewSkill ?? ""
  };
  return {
    content_updated_at: Math.max(0, Math.round(Number(ctx.contentUpdatedAt) || 0)),
    content_hash: sha256(ctx.existing || ""),
    planning_hash: sha256(canonicalJson(projection))
  };
}

export function storyReviewSourceIsStale(
  report: Pick<StoryReviewReport, "content_updated_at" | "content_hash" | "planning_hash">,
  current: StoryReviewSourceStamp
): boolean {
  // 只按内容哈希与规划输入哈希判断是否过期：
  // 内容完全相同的重复保存会刷新 updated_at，但报告依据的正文并未变化；
  // 若把 updated_at 也算作变化，点「按复核报告修改润色」前的一次无改动保存
  // 就会把刚生成的报告误判为过期（历史 bug）。正文若真有改动，content_hash 必然不同。
  return report.content_hash !== current.content_hash ||
    report.planning_hash !== current.planning_hash;
}

const STORY_REVIEW_CATEGORY_HINTS =
  "event_coverage（事件覆盖）/ causality（因果衔接）/ motivation（人物动机）/ pov（视角连续）/ emotion_arc（情绪弧线）/ scene_transition（场景转场）/ scene_pacing（场景与节奏）/ ending（结尾是否完成本章承诺、是否落在规划结尾；不用于判断追读牵引）/ ex_post_emotion（事后旁白总结情绪）/ ai_flavor（其他 AI 味/套路化表达）/ weak_hook（章尾钩子软弱、牵引偏软、读者不想点下一章）/ other（其他）";

export function storyReviewOutputContract(): string {
  return `输出契约（必须严格遵守，否则整份报告会被判为格式无效）：
1. 只输出一个 JSON 对象：{"issues":[...]}。不要 Markdown 代码块、解释、前后缀，也不要输出顶层额外字段（不要 summary、score、pass、overall、rewrite 等）；评分、词频由系统计算。
2. 每条 issue 只能包含以下字段，严禁额外字段（不要 id、evidence、paragraph、severity_label 等）：
   - category：只能是 ${STORY_REVIEW_CATEGORY_HINTS} 之一，使用英文枚举值原样输出。
   - severity：只能是 critical（严重）/ major（重要）/ minor（一般）/ suggestion（建议）之一，使用英文枚举值原样输出。
   - paragraph_index：从 1 开始的整数，可选；不得超过正文实际段落数。
   - quote：正文中的短原文，4–180 字，可选；必须是某一段正文的逐字连续片段，不要改标点、不要加省略号、不要改写。
   - paragraph_index 与 quote 至少提供一个；有 paragraph_index 时优先用索引，quote 作为证据摘录。
   - shot_id：可选；只能逐字使用输入 storyboard.shots[].id 里的值。
   - scene_index：可选；从 1 开始，不得超过本章场景/分镜数。
   - source_field：对应规划来源路径，例如 chapter.summary、storyboard.shots[1].transition_from_prev、chapter.emotion_arc 等；确实无法对应时填“未注明”，不要省略该字段。
   - reason：具体问题及影响，尽量 60 字内，硬上限 240 字。
   - suggestion：可执行的修订建议，尽量 60 字内，硬上限 240 字；不要给出整章重写稿。
   - confidence：0 到 1 之间的数字，例如 0.82；不要用百分比或“高/中/低”。
3. 数量与取舍（发现阶段宁杀错、勿放过）：最多输出 20 条 issues（现有叙事问题 + ex_post_emotion + ai_flavor + weak_hook 合计）；其中 ex_post_emotion 最多 6 条、ai_flavor 最多 10 条、weak_hook 最多 1 条。请按严重度从高到低排序；系统最多接收 60 条、超出会按严重度截取（多报不会导致整份报告作废）。有疑点就报，不确定的降低 confidence 并在 reason 中注明“疑似”，不要因为怕误报而省略；同一问题合并为一条，不逐句罗列；优先报告有证据、可定位的问题。
4. 无问题时输出 {"issues":[]}；不要输出 pass、总分、词频、全文或其他字段。
5. 如果信息不足，降低 confidence 并说明疑似，不要编造未提供的分镜、人物或情节；但对正文中确实存在的疑点，不要因为信息不足而漏报。
6. 动作空间/物理逻辑、事实冲突、事件覆盖等不属于 ai_flavor 专项，按现有叙事类别报告；只有语言/套路/结构层面的 AI 味才用 ai_flavor。`;
}

export function storyReviewSystemPrompt(reviewRequirements: string, polishRules?: string): string {
  const requirements = (reviewRequirements ?? "").trim();
  const aiFlavorRules = (polishRules ?? "").trim();
  return `${requirements || "你是小说成稿的文字与剧情复核员，不是润色师或续写者。只读对照章节规划与正文，报告有证据支持的问题。"}

${storyReviewOutputContract()}
${aiFlavorRules ? `\n## 作者当前默认润色要求（AI味/自然化标准；只用于判断，不要复述规则）\n${aiFlavorRules}` : ""}`;
}

export function storyReviewUserPrompt(ctx: WritingContext, paragraphs: string[]): string {
  const planning = JSON.stringify(storyReviewPlanningProjection(ctx), null, 2);
  const body = paragraphs.map((paragraph, index) => `[P${index + 1}] ${paragraph}`).join("\n\n");
  const shotIds = (ctx.storyboard?.shots ?? []).map((shot) => shot.id);
  return `请完成以下章节的只读文字与剧情复核。

## 规划依据（只用于核对，不得自行补充未提供的事实）
${planning}

## 正文段落（段落索引从 1 开始）
${body}

## 输出提醒
- 只报告可定位、可执行的问题；每条都要给出正文段落索引或短原文引用。
- 精确控制输出：最多 20 条 issues；ex_post_emotion 最多 6 条；ai_flavor 最多 10 条；weak_hook 最多 1 条；reason/suggestion 尽量 60 字内，硬上限 240 字；不要输出分数、词频或纯词频类 AI 味扫描 issue（系统本地扫描另行列出）。
- 逐句检查 ex_post_emotion、ai_flavor 与 weak_hook；词汇类 AI 味/固定句式由系统扫描，不需要你在 issues 中重复，但请按作者默认润色要求检查需要上下文判断的 AI 味套路。
- 本章正文共 ${paragraphs.length} 段；paragraph_index 不得超过 ${paragraphs.length}。
${shotIds.length ? `- 本章有效 shot_id：${shotIds.join("、")}；不要输出列表外的 id。` : "- 本章没有分镜 shot_id，不要输出 shot_id。"}
- source_field 必须写明对应的规划来源路径；确实无法对应时填“未注明”，不能省略；若有关联分镜，shot_id 必须使用输入里的实际 id。
- 不要因为规划资料缺少某字段就臆测正文错误；可把信息不足写成低置信度的提醒。
- 不要自动写回正文，不要提供整章重写。
- 再次强调：category/severity 必须使用输出契约中的英文枚举值；quote 必须逐字来自正文；不要增加任何额外字段。`;
}
