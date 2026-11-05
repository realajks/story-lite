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
  mode?: "simple" | "full";    // 界面模式：simple=简易（折叠高级）；full=完整（缺省）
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
  focus_lines?: string[];       // 本卷聚焦推进的故事线 id（多线规划）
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
  prose_summary?: string;   // 定稿归纳产出的章剧情摘要
  digested_at?: number;     // 最近定稿归纳时间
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
}

export interface ChapterDetail {
  chapter: Chapter | null;
  plot_points: PlotPoint[];
  detail_generated_at?: number | null; // 本章细纲最近生成时间（detail.json mtime）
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
  perFeature?: { planner: number; writer: number; reviewer: number; polisher: number; learner: number };
  maxTokens?: Record<string, number>;
  maxTokenDefaults?: Record<string, number>;
  maxTokenMin?: Record<string, number>;
  maxTokenMax?: number;
  aiWriting?: boolean;
  workflowProvider?: Record<string, string>;
  workflowEnabled?: Record<string, boolean>;
  workflowLabels?: Record<string, string>;
  modelOptions?: Record<string, string[]>;
  defaultProvider: string;
  labels: Record<string, string>;
  globalSkill?: { enabled?: boolean; content?: string };
  // "破除限制"：开启时内容最优先注入每次 AI 调用
  digestEnabled?: boolean;                 // 定稿归纳总开关（缺省开）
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
