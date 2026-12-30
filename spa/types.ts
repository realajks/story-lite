// 与后端共享的领域类型（前后端独立维护，保持字段名一致）

export type LengthType = "short" | "medium" | "long";
export type StoryStatus =
  | "collecting"
  | "ready"
  | "outlining"
  | "outline_draft"
  | "outline_confirmed"
  | "detailing"
  | "done";

export interface Character {
  name: string;
  role: string;
  note: string;
}

export interface Story {
  id: string;
  title: string;
  genre: string;
  style: string;
  core_idea: string;
  characters: Character[];
  ending: string;
  target_words: number;
  length_type: LengthType;
  volume_idea: string;
  story_brief?: string; // 总体剧情梗概（作者构想的剧情走向，AI 规划参考）
  story_notes: string;
  story_template?: string;
  detail_method?: string; // 细纲方法论套名（空=内置默认）
  storyboard_method?: string; // 分镜细纲方法论套名（空=默认细纲模版）
  mode?: "simple" | "full";    // 界面模式：simple=简易（折叠高级）；full=完整（缺省）
  default_style?: string;      // 故事默认写作要求（缺省=默认写作要求）
  planned_volumes?: number; // 计划分卷数（volumes 架构；空=AI 自定）
  architecture?: "volumes" | "chapters" | "flow";
  status: StoryStatus;
  extra: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}

export interface Readiness {
  ready: boolean;
  missing: string[];
}

export interface StoryQuestion {
  id: string;
  story_id: string;
  question: string;
  answer: string;
  answered: boolean;
  created_at: number;
}

/** 卷总纲关键节点（章纲按此逐条覆盖） */
export interface SynopsisBeat {
  seq: number;
  title: string;
  actors?: string[];
  event: string;
  turn?: string;
  cost?: string;
  chapter_hint?: number;
}

export interface Volume {
  id: string;
  story_id: string;
  vol_no: number;
  title: string;
  chapter_from: number;
  chapter_to: number;
  theme: string;
  summary: string;
  status: "draft" | "confirmed";
  created_at: number;
  updated_at?: number;
  chapter_word_target?: number; // 每章默认字数
  word_target?: number;         // 本卷总目标字数（用户设定）
  chapter_count?: number;       // 本卷计划章数（用户设定）
  synopsis_beats?: SynopsisBeat[]; // 卷总纲关键节点（AI 生成/作者确认；章纲逐条覆盖）
}

export type StoryReviewCategory =
  | "event_coverage"
  | "causality"
  | "motivation"
  | "pov"
  | "emotion_arc"
  | "scene_transition"
  | "scene_pacing"
  | "ending"
  | "ex_post_emotion"
  | "weak_hook"
  | "ai_flavor"
  | "other";

export type StoryReviewSeverity = "critical" | "major" | "minor" | "suggestion";

export interface StoryReviewIssue {
  id: string;
  category: StoryReviewCategory;
  severity: StoryReviewSeverity;
  /** One-based paragraph index; a short quote is accepted when an index is unavailable. */
  paragraph_index?: number;
  quote?: string;
  shot_id?: string;
  /** One-based scene index for legacy brief scenes or when no shot id exists. */
  scene_index?: number;
  source_field: string;
  reason: string;
  suggestion: string;
  confidence: number;
}

export interface StoryReviewScore {
  total: number;
  existing: { max: number; score: number; deduction: number; issue_count: number };
  toxic: {
    max: number;
    score: number;
    ex_post_emotion: { max: number; score: number; deduction: number; issue_count: number };
    mechanical_connectors: {
      max: number;
      score: number;
      deduction: number;
      total_hits: number;
      hits_per_1000: number;
      allowed_hits: number;
      ai_flavor_issue_count?: number;
      ai_flavor_deduction?: number;
      scan_deduction?: number;
    };
    weak_hook: { max: number; score: number; deduction: number; weak: boolean };
  };
}

export interface StoryReviewScoringSnapshot {
  severity: { critical: number; major: number; minor: number; suggestion: number };
  existing_max: number;
  ex_post_max: number;
  ai_flavor_max: number;
  weak_hook_max: number;
  scan_allowed_per_1000: number;
  scan_penalty_per_excess: number;
}

export interface StoryReviewToxicScan {
  sentence_count: number;
  char_count: number;
  total_connector_hits: number;
  hits_per_1000: number;
  words: { word: string; count: number }[];
  examples: {
    paragraph_index: number;
    sentence_index: number;
    text: string;
    words: string[];
  }[];
}

export type StoryReviewFailureStage =
  | "schema"
  | "parse"
  | "location"
  | "request"
  | "no_content"
  | "disabled"
  | "model_unavailable"
  | "other";

export interface StoryReviewReport {
  schema_version: 1;
  status: "completed" | "incomplete";
  reviewed_at: number;
  content_updated_at: number;
  content_hash: string;
  planning_hash: string;
  issues: StoryReviewIssue[];
  score?: StoryReviewScore;
  scoring?: StoryReviewScoringSnapshot;
  toxic_scan?: StoryReviewToxicScan;
  failure_reason?: string;
  failure_stage?: StoryReviewFailureStage;
  validation_errors?: string[];
  raw_output?: string;
  raw_output_truncated?: boolean;
}

export interface StoryReviewRevision {
  original: string;
  revised: string;
  note: string;
  content_updated_at: number;
  word_count: number;
  review_reviewed_at: number;
}

export interface StoryReviewApplyResult {
  ok: boolean;
  backed_up: boolean;
  content: string;
  updated_at: number;
  word_count: number;
}

// ===== 去AI味（独立工作流）=====

export type DeAISeverity = "major" | "minor" | "suggestion";

export interface DeAIIssue {
  id: string;
  rule_id: string;
  rule_name: string;
  severity: DeAISeverity;
  paragraph_index?: number;
  quote?: string;
  reason: string;
  suggestion: string;
  confidence: number;
}

export type DeAIFailureStage =
  | "schema"
  | "parse"
  | "location"
  | "request"
  | "no_content"
  | "disabled"
  | "model_unavailable"
  | "other";

export interface DeAIReport {
  schema_version: 1;
  status: "completed" | "incomplete";
  scanned_at: number;
  content_updated_at: number;
  content_hash: string;
  template_name: string;
  template_hash: string;
  issues: DeAIIssue[];
  failure_reason?: string;
  failure_stage?: DeAIFailureStage;
  validation_errors?: string[];
  raw_output?: string;
  raw_output_truncated?: boolean;
}

export interface DeAIView {
  report: DeAIReport | null;
  stale: boolean;
}

export interface DeAIRevision {
  original: string;
  revised: string;
  note: string;
  content_updated_at: number;
  word_count: number;
  deai_scanned_at: number;
  template_name: string;
  applied: { id: string; rule_id: string; rule_name: string }[];
  skipped: { id: string; reason: string }[];
}

export interface DeAIApplyResult {
  ok: boolean;
  backed_up: boolean;
  content: string;
  updated_at: number;
  word_count: number;
}

export type WorkRunStatus = "running" | "done" | "failed" | "cancelled";
export type WorkStepStatus = "waiting" | "running" | "done" | "failed" | "skipped" | "cancelled";

export interface WorkStep {
  id: string;
  label: string;
  stage?: string;
  chapterId?: string;
  chapterNo?: number;
  chapterTitle?: string;
  status: WorkStepStatus;
  progress?: { current: number; total: number; chapterNo?: number; chapterTitle?: string };
  result?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  model?: string;
  workflow?: string;
  logs?: { reasoning?: string; prose?: string; info?: string[] };
}

export interface WorkRun {
  id: string;
  jobId?: string;
  kind: string;
  action?: string;
  label: string;
  storyId?: string;
  volumeId?: string;
  chapterId?: string;
  model?: string;
  workflow?: string;
  status: WorkRunStatus;
  startedAt: number;
  finishedAt?: number;
  steps: WorkStep[];
  result?: string;
  error?: string;
  managed?: boolean;
}

export interface AssistantActionOutcome {
  type: string;
  summary: string;
  status: "ok" | "error";
  result?: string;
  error?: string;
}

export interface AssistantChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  at: number;
  actions?: AssistantActionOutcome[];
  pending?: boolean;
}

export interface AssistantPendingView {
  id: string;
  createdAt: number;
  reply: string;
  actions: { type: string; summary: string; destructive: boolean }[];
}

export interface AssistantStatus {
  enabled: boolean;
  ready: boolean;
  model?: string;
  reason?: string;
}

export interface AssistantChatResponse {
  messages: AssistantChatMessage[];
  pending: AssistantPendingView | null;
  changed: boolean;
  status: AssistantStatus;
}

export interface StoryReviewView {
  report: StoryReviewReport | null;
  stale: boolean;
}

export interface StoryReviewAutoVersion {
  /** 0=原稿，N=第 N 轮修订后的版本 */
  round: number;
  score: number;
  max_score: number;
  word_count: number;
  note?: string;
  reviewed_at: number;
  content_hash: string;
  /** 这次复核发现的问题（全部留档；最终统一总修订只取 round=0） */
  issues: StoryReviewIssue[];
}

export interface StoryReviewAutoFinalRevision {
  attempted: boolean;
  applied: boolean;
  base_round: number | null;
  issue_source_round: number | null;
  issue_count: number;
  score?: number;
  max_score?: number;
  word_count?: number;
  issues?: StoryReviewIssue[];
  message: string;
}

export interface StoryReviewAutoHistory {
  schema_version: 1;
  started_at: number;
  finished_at?: number;
  target: number;
  max_rounds: number;
  reached: boolean;
  restored_best: boolean;
  /** 已评分版本中分数最高者 */
  best_round: number | null;
  /** 最终留在正文里的版本 */
  chosen_round: number | null;
  message: string;
  versions: StoryReviewAutoVersion[];
  final_unified?: StoryReviewAutoFinalRevision;
}

export interface StoryReviewAutoResult extends StoryReviewView {
  /** 已完成的修订轮数（每轮 = 复核 + 一次写回正文） */
  rounds: number;
  /** 目标综合评分 */
  target: number;
  /** 最终评分是否达到目标 */
  reached: boolean;
  /** 本次是否改动并写回过正文 */
  applied: boolean;
  /** 结束原因与结果说明 */
  message: string;
  /** 结束时正文 HTML 与版本信息，供编辑器刷新 */
  content: string;
  updated_at: number;
  word_count: number;
  /** 每版修改的评分记录与最终选中的版本 */
  history: StoryReviewAutoHistory;
  best_round: number | null;
  chosen_round: number | null;
  restored_best: boolean;
}

export interface Chapter {
  id: string;
  story_id: string;
  volume_id: string | null;
  chapter_no: number;
  title: string;
  attributes: string[];
  summary: string;
  word_target: number;
  status: "draft" | "confirmed";
  created_at: number;
  updated_at?: number;
  detail_plan?: { min?: number; max?: number; word?: number };
  lines?: string[]; // 本章推进的故事线 id（多线规划）
  locked?: boolean;         // 锁定定稿（重生成章纲时保留，作为后续规划事实边界）
  settings_locked?: boolean; // 锁定章设定（批量成章不改写章设定、不做 AI 分析；分镜/正文照常）
  prose_summary?: string;   // 定稿归纳产出的章剧情摘要
  digested_at?: number;     // 最近定稿归纳时间
  hook?: string;
  value_from?: string;
  value_to?: string;
  turn?: string;
  cost?: string;
  beat_role?: string;
  intensity?: number;
  /** 读者主情绪（好奇/期待/紧张/不安/愤怒/心疼/爽/震撼/释然/憋屈…） */
  reader_emotion?: string;
  /** 读者情绪强度 1–10（与“冲突强度”intensity 区分） */
  emotion_level?: number;
  /** 情绪走向（如 不安→紧张→松一口气，结尾留钩） */
  emotion_arc?: string;
  conflict_form?: string;
  /** 章纲（卷纲 + 章概要 → 章纲 + 事件表） */
  plan?: ChapterPlan;
}

export interface ChapterPlanEvent {
  what: string;
  where?: string;
  who?: string[];
  weight: "重点" | "推进" | "过渡" | "钩子";
  pov?: string;
  goal?: string;
  obstacle?: string;
  cost?: string;
  midpoint?: boolean;
  props?: string[];
  payoff?: string;
}

export interface ChapterPlanStakes {
  personal?: string;
  relational?: string;
  mainline?: string;
}

export interface ChapterPlan {
  summary: string;
  turn?: string;
  cost?: string;
  hook?: string;
  info_gap?: string;
  stakes?: ChapterPlanStakes;
  props?: string[];
  pov?: string;
  beat_ref?: string;
  target_words?: number;
  events: ChapterPlanEvent[];
  generated_at?: number;
  edited_at?: number;
  model?: string;
}

export interface VolumeWithChapters extends Volume {
  chapters: Chapter[];
}

export interface OutlineTree {
  volumes: VolumeWithChapters[];
}

export interface PlotPoint {
  id: string;
  story_id: string;
  chapter_id: string;
  seq: number;
  function: string;
  summary: string;
  word_estimate: number;
  crosses_chapter: number;
  carried_from: number;
  status: "draft" | "confirmed";
  created_at: number;
  /** 写法模式（通用透传：方法论套声明的执行阶段，成章时触发对应规程） */
  mode?: string;
  /** 本剧情点推进的故事线 id（多线规划；可 1 条或多条） */
  lines?: string[];
  /** 所属幕（1/2/3；细纲分幕结构） */
  act?: number;
  /** 这一拍谁的什么诉求 */
  goal?: string;
  /** 谁用什么挡（人的主动施压/制度硬约束） */
  obstacle?: string;
  /** 这一拍谁付出了什么 */
  cost?: string;
  /** 强度 1–5 */
  intensity?: number;
  /** 章末钩子（仅最后一拍） */
  hook?: string;
  /** 本点兑现的读者回报（照抄策划卡） */
  payoff?: string;
  /** 本章中点反转是否落在本点 */
  midpoint?: number;
  /** 这一拍跟随的视角人物（群像多视角） */
  pov?: string;
  /** 本拍必须出现/被使用或改变的物件、声音 */
  props?: string[];
  /** 本拍最小地点锚点 */
  where?: string;
}

/** 章节策划卡（细纲第一段调用产出） */
export interface ChapterCard {
  role: string;
  goal: string;
  stakes: { personal?: string; relational?: string; mainline?: string };
  value: { from: string; to: string };
  opening_hook: { type: string; text: string };
  payoff: string[];
  ending: { type: string; text: string };
  opposition: string[];
  info_mode: string;
  midpoint: string;
  generated_at?: number;
  edited_at?: number;
}

/** 一场戏：成章的写作单元 */
export interface ChapterBriefScene {
  seq: number;
  name: string;
  location: string;
  time: string;
  cast: string[];
  pov: string;
  spine: string;
  entrance: string;
  anchors: string[];
  emotion: string;
  exit: string;
  transition_from_prev?: string;
  mode: "dramatize" | "summary";
  words?: number;
}

/** 本章硬性规格/场次/出场人物/专属要求（detail-brief.json） */
export interface ChapterBrief {
  logline?: string;
  pov: string;
  tone: string;
  word_range: { min: number; max: number };
  /** 本章情绪任务：读者读完该留下什么感觉 + 最该被扎一下的瞬间 */
  emotional_task?: string;
  /** 叙事切口：从哪一刻进入、第一句给什么 */
  entry?: string;
  /** 场次表（2–4 场；成章按场写） */
  scenes?: ChapterBriefScene[];
  /** 旧分幕结构（保留兼容） */
  acts: { name: string; target_words: number; purpose: string; scenes: string }[];
  cast: { name: string; state: string; want?: string; style?: string }[];
  must_include: string[];
  forbidden: string[];
  expansion: string;
  ending_image?: string;
  /** 本章强度曲线（3–8 个 1–5 的整数） */
  intensity_curve?: number[];
  /** 本章策划卡（价值轴/目标/赌注/回报/结尾类型/信息差/中点） */
  card?: ChapterCard;
  generated_at?: number;
  edited_at?: number;
}

export interface ChapterDetail {
  chapter: Chapter | null;
  plot_points: PlotPoint[];
  /** 本章规格（旧细纲无） */
  brief?: ChapterBrief | null;
  detail_generated_at?: number | null; // 本章细纲最近生成时间（detail.json mtime）
}

// ===== 章节分镜细纲（事件分镜）=====

export type StoryboardEndBeatType = string;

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
  type: StoryboardEndBeatType;
  is_chapter_hook: boolean;
}

export type StoryboardHighlightRole = "main" | "secondary" | "";
export type StoryboardHighlightCriterion = "irreversible" | "inescapable" | "stakes";

export interface StoryboardShot {
  id: string;
  seq: number;
  title: string;
  where: string;
  time: string;
  transition_from_prev?: string;
  cast: StoryboardCast[];
  pov: string;
  /** 事件链：谁（为什么）→ 做了什么 → 谁/局面如何反应 */
  conflict_action: string;
  reveals: StoryboardReveal[];
  value: { from: string; to: string };
  end_beat: StoryboardEndBeat;
  /** 本章重头戏角色：main=主（每章 1 个），secondary=副（可选 1 个） */
  highlight_role?: StoryboardHighlightRole;
  /** 选择重头戏的理由 / 本镜必须写透的点 */
  highlight_reason?: string;
  /** 实际命中的三条选择标准 */
  highlight_criteria?: StoryboardHighlightCriterion[];
  word_budget: number;
  forbidden: string[];
  supplements: StoryboardSupplement[];
  /** 质感目标：只写效果/潜台词，不写具体演法 */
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
  status: "draft" | "confirmed";
  frame: StoryboardFrame;
  shots: StoryboardShot[];
  self_check: { passed: boolean; issues: string[] };
  generated_at: number;
  edited_at?: number;
  model?: string;
  method?: string;
}

export interface StoryboardMethodConfig {
  shots_min: number;
  shots_max: number;
  tags: string[];
  strong_tags: string[];
  budget_tolerance: number;
}

// ===== 成章正文 → 分镜的段落归属（只用于显示重头戏底色） =====

export interface ShotMapRangeView {
  shot_id: string;
  from: number;
  to: number;
  seq: number;
  title: string;
  role: StoryboardHighlightRole;
  reason: string;
  criteria: StoryboardHighlightCriterion[];
}

export interface ShotMapView {
  map: unknown;
  ranges: ShotMapRangeView[];
  stale: boolean;
  paragraph_count: number;
  can_generate: boolean;
  reason: "ready" | "stale" | "no_map" | "no_content" | "no_storyboard" | "no_highlight";
}

// ===== 成章写前检查 =====

export type WritingPreflightSeverity = "block" | "warn" | "info";

export interface WritingPreflightIssue {
  code: string;
  severity: WritingPreflightSeverity;
  field: string;
  scene?: number;
  message: string;
  hint?: string;
}

export interface WritingPreflightResult {
  chapter_id: string;
  source: "storyboard" | "brief" | "plot_points" | "legacy_plan" | "summary";
  blocked: boolean;
  blocking: WritingPreflightIssue[];
  warnings: WritingPreflightIssue[];
  info: WritingPreflightIssue[];
  generated_at: number;
}

export interface StoryDetail {
  story: Story;
  readiness: Readiness;
  questions: StoryQuestion[];
}

export interface ProviderInfo {
  baseUrl: string;
  model: string;
  apiKey?: string;
  key_set: boolean;
  key_masked: string;
}

export type NoteScope = "story" | "volume" | "chapter";

export interface Note {
  id: string;
  story_id: string;
  scope: NoteScope;
  target_id: string | null;
  title: string;
  content: string;
  archived?: boolean;
  created_at: number;
  updated_at: number;
}

export interface Settings {
  provider: string;
  providers: Record<string, ProviderInfo>;
  temperature: number;
  perFeature?: { material: number; planner: number; chapterOutline: number; writer: number; modify: number; polisher: number; deai: number; deaiRevise?: number; storyReview: number; assistant: number };
  maxTokens?: Record<string, number>;
  maxTokenDefaults?: Record<string, number>;
  maxTokenMin?: Record<string, number>;
  maxTokenMax?: number;
  aiWriting?: boolean;
  workflowProvider?: Record<string, string>;
  /** 各工作流的具体模型（每个工作流必填；不再回落提供方默认模型） */
  workflowModel?: Record<string, string>;
  workflowEnabled?: Record<string, boolean>;
  workflowLabels?: Record<string, string>;
  modelOptions?: Record<string, string[]>;
  defaultProvider: string;
  labels: Record<string, string>;
  globalSkill?: { enabled?: boolean; content?: string };
  // "破除限制"：开启时内容最优先注入每次 AI 调用
  digestEnabled?: boolean;                 // 定稿归纳总开关（缺省开）
  digestCreateCharacters?: boolean;        // 已废弃：定稿归纳固定自动补齐人物卡（仅兼容旧配置）
  autoStoryReview?: boolean;               // 成章后自动文字与剧情复核（缺省关）
  planAsk?: boolean;                       // 生成前引导问答总开关（缺省开）
  thinking?: Record<string, "auto" | "on" | "off">; // 各工作流思考模式
  thinkingModeLabels?: Record<string, string>;
  thinkingModes?: string[];
}

// ===== 故事线（storylines.json）=====

export type StorylineKind = "主线" | "支线";
export type StorylineState = "进行中" | "已收束" | "搁置";

export interface StorylineEvent {
  chapter_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  summary: string;
  source: "outline" | "prose"; // 细纲打底 / 正文归纳
  updated_at: number;
}

export interface Storyline {
  id: string;
  story_id: string;
  name: string;
  kind: StorylineKind;
  desc: string;
  characters: string[];
  goal: string;
  state: StorylineState;
  /** 活跃卷范围：贯穿全书 = vol_from 1 / vol_to null；卷内短线 = from==to；多卷线 = from..to */
  vol_from: number;
  vol_to: number | null;
  events: StorylineEvent[];
  created_at: number;
  updated_at: number;
}

export interface StorylineList {
  storylines: Storyline[];
}

// ===== 正文伏笔候选（待确认，pending_foreshadows.json）=====

export interface PendingForeshadow {
  id: string;
  story_id: string;
  chapter_id: string;
  chapter_title: string;
  hint: string;
  status: "pending" | "confirmed" | "ignored";
  created_at: number;
}

// ===== 伏笔管理（foreshadows.json）=====

export interface ForeshadowReply {
  chapter_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  text: string;
  at: number;
}

export interface Foreshadow {
  id: string;
  story_id: string;
  volume_id: string;
  chapter_id: string;
  plot_point_id: string;
  vol_no: number;
  chapter_no: number;
  chapter_title: string;
  content: string;
  source: "ai" | "manual";
  replies: ForeshadowReply[];
  shelved?: boolean; // 搁置（所埋章节被删/剧情废弃）；可在伏笔页恢复
  created_at: number;
  updated_at: number;
  closed: boolean; // 服务端补充：有呼应（已收）
}

export interface ForeshadowList {
  foreshadows: Foreshadow[];
  openCount: number;
  total: number;
}

// ===== 资料起稿（材料/分析/落库）=====
export type MaterialCategory = "idea" | "setting" | "characters" | "prose" | "other";

export interface MaterialFile {
  id: string; name: string; category: MaterialCategory;
  kind: "paste" | "upload"; ext: string; size: number; words: number;
  status: "parsed" | "error"; error?: string; created_at: number;
}

export interface MaterialsIndex { files: MaterialFile[]; proseOrder: string[]; }

export interface AnalysisUnit {
  no: number; title: string; fileId: string;
  status: "pending" | "ok" | "error";
  summary: string;
  plot_points: { function: string; summary: string; word_estimate?: number }[];
  foreshadow_candidates: string[];
  characters: { name: string; role: string }[];
  style_notes: string; error?: string;
}

export interface AnalysisGlobal {
  core_idea?: string; genre_suggestion?: string; structure_note?: string;
  characters?: { name?: string; role?: string; profile?: string }[];
  foreshadows?: { text: string; seeded_unit?: number | null; resolved_unit?: number | null; note?: string }[];
  open_hooks?: string[]; style_notes?: string;
}

export interface AnalysisState {
  status: "idle" | "running" | "done" | "error";
  mode: "quick" | "faithful";
  units: AnalysisUnit[];
  global?: AnalysisGlobal;
  error?: string; started_at: number; updated_at: number;
}
