import path from "node:path";
import fs from "node:fs";
import {
  storiesRoot, storyDir, storyFile, writeJSON, readJSON, resolveStoryFolder,
  listStoryDirs, sanitizeFolderName, ensureDir, withWriteLock
} from "./storage.js";
import { uid, now } from "../db/index.js";
import { DEFAULT_STYLE, ensureStoryStyles } from "../review/styles.js";
import { isLegacyLayout, migrateStoryLayout } from "./migrate.js";

export type LengthType = "short" | "medium" | "long";

/** 故事结构架构：卷/章 ｜ 单一章节（无卷）｜ 整篇（无章，单文档） */
export type StoryArchitecture = "volumes" | "chapters" | "flow";
export const ARCHITECTURE_LABELS: Record<StoryArchitecture, string> = {
  volumes: "卷/章架构",
  chapters: "单一章节架构",
  flow: "整篇架构（不分章）"
};
/** 按预计字数推导篇幅档位（未填字数时按架构兜底）。篇幅类型已废弃，仅用于派生展示/默认架构建议 */
export function effectiveLengthType(s: { target_words?: number; architecture?: StoryArchitecture }): LengthType {
  const w = Number(s.target_words) || 0;
  if (w > 0) return w < 50000 ? "short" : w < 200000 ? "medium" : "long";
  const arch = s.architecture ?? "volumes";
  return arch === "flow" ? "short" : arch === "chapters" ? "medium" : "long";
}

/** 体量展示文案：有字数 →「约 X 万字」；无字数 → 按档位给区间描述 */
export function volumeLabel(s: { target_words?: number; architecture?: StoryArchitecture }): string {
  const w = Number(s.target_words) || 0;
  if (w > 0) return `约 ${(w / 10000).toFixed(1)} 万字`;
  const l = effectiveLengthType(s);
  return l === "short" ? "短篇（约 3 万字）" : l === "medium" ? "中篇（约 10–20 万字）" : "长篇（20 万字以上）";
}

/** 默认架构（字数已不在故事层设定）：一律卷/章；仅极老数据按遗留 length_type=short 给整篇 */
export function defaultArchitecture(_words?: number, legacyLength?: string): StoryArchitecture {
  return legacyLength === "short" ? "flow" : "volumes";
}
export type StoryStatus =
  | "collecting" // 采集中（信息不完整，可引导提问）
  | "ready" // 信息足够，可生成大纲
  | "outlining" // 大纲生成中
  | "outline_draft" // 大纲草稿（待确认）
  | "outline_confirmed" // 大纲已确认
  | "detailing" // 细纲生成中
  | "done";

export interface Character {
  name: string;
  role: string;
  note: string;
}

export interface StoryInput {
  title?: string;
  architecture?: StoryArchitecture; // 结构架构：volumes/chapters/flow
  genre?: string;
  style?: string;
  core_idea?: string;
  characters?: Character[];
  ending?: string;
  target_words?: number;
  length_type?: LengthType;
  volume_idea?: string;
  /** 总体剧情梗概：作者构想的剧情走向（阶段/大事件/多线怎么交织；AI 规划的重要参考，可选） */
  story_brief?: string;
  /** 界面模式：simple=简易（折叠高级入口，创建时勾选，可切换）；full=完整（现状，缺省）。数据无差异 */
  mode?: "simple" | "full";
  story_notes?: string; // 设定与红线（作者定下的规矩/重要事实/碎片想法，AI 最高优先级参考）
  default_style?: string; // 默认文风模板名
  story_template?: string; // 故事模板（大纲/细纲结构指导；空=按题材自动命中）
  detail_method?: string;  // 细纲方法论套名（故事默认；空=内置默认「细纲通用模版」）
  planned_volumes?: number; // 计划分卷数（volumes 架构：生成大纲时严格按此分卷；空=AI 按体量自定）
  style_off?: string[];   // 故事级停用的文风模板名（副本保留，只是不参与/不显示）
  status?: StoryStatus;
  extra?: Record<string, unknown>;
}

export interface Story extends StoryInput {
  id: string;
  style_off: string[];
  folder: string; // 项目文件夹名（中文可）
  status: StoryStatus;
  architecture: StoryArchitecture;
  created_at: number;
  updated_at: number;
}

// ===== 读写 story.json =====

function loadFromDir(dir: string): Story | null {
  const meta = readJSON<Partial<Story>>(path.join(dir, "story.json"), {});
  if (!meta.id) return null;
  // 老布局自动升级为 卷/章子目录（幂等：迁移后 outline.json 已改名，不再触发）
  if (isLegacyLayout(dir)) {
    try {
      migrateStoryLayout(dir, meta.id as string);
    } catch (e) {
      console.error(`[story] ${meta.title ?? meta.id} 布局迁移失败（仍按老布局读取）:`, (e as Error).message);
    }
  }
  return {
    id: meta.id as string,
    folder: path.basename(dir),
    title: meta.title ?? "",
    genre: meta.genre ?? "",
    style: meta.style ?? "",
    core_idea: meta.core_idea ?? "",
    characters: meta.characters ?? [],
    ending: meta.ending ?? "",
    target_words: meta.target_words ?? 0,
    length_type: meta.length_type ?? "medium",
    volume_idea: meta.volume_idea ?? "",
    story_brief: meta.story_brief ?? "",
    mode: meta.mode === "simple" ? "simple" : "full",
    story_notes: meta.story_notes ?? "",
    default_style: meta.default_style ?? DEFAULT_STYLE,
    story_template: meta.story_template ?? "",
    detail_method: meta.detail_method ?? "",
    planned_volumes: typeof meta.planned_volumes === "number" && meta.planned_volumes > 0 ? meta.planned_volumes : undefined,
    style_off: Array.isArray(meta.style_off) ? meta.style_off : [],
    status: (meta.status as StoryStatus) ?? "collecting",
    architecture: (meta.architecture as StoryArchitecture) ?? "volumes",
    extra: meta.extra ?? {},
    created_at: meta.created_at ?? Date.now(),
    updated_at: meta.updated_at ?? Date.now()
  };
}

function saveStory(story: Story): void {
  const { folder, ...rest } = story;
  const dir = path.join(storiesRoot, folder);
  ensureDir(dir);
  writeJSON(storyFile(dir, "story"), rest);
}

/** 供 outline/detail 服务直接写 story.json（避免循环依赖） */
export function saveStoryInternal(story: Story): void {
  saveStory(story);
}

// ===== CRUD =====

export function listStories(): Story[] {
  return listStoryDirs()
    .map(loadFromDir)
    .filter((s): s is Story => s !== null)
    .sort((a, b) => b.updated_at - a.updated_at);
}

export function getStory(id: string): Story | null {
  const dir = storyDir(id);
  return dir ? loadFromDir(dir) : null;
}

export async function createStory(input: StoryInput): Promise<Story> {
  const t = now();
  const id = uid("st");
  const folder = resolveStoryFolder(input.title ?? "", id);
  const story: Story = {
    id,
    folder,
    title: input.title ?? "",
    genre: input.genre ?? "",
    style: input.style ?? "",
    core_idea: input.core_idea ?? "",
    characters: input.characters ?? [],
    ending: input.ending ?? "",
    target_words: input.target_words ?? 0,
    length_type: input.length_type ?? "medium",
    volume_idea: input.volume_idea ?? "",
    story_brief: input.story_brief ?? "",
    mode: input.mode === "simple" ? "simple" : "full",
    story_notes: input.story_notes ?? "",
    default_style: input.default_style ?? DEFAULT_STYLE,
    story_template: input.story_template ?? "",
    detail_method: input.detail_method ?? "",
    planned_volumes: typeof input.planned_volumes === "number" && input.planned_volumes > 0 ? input.planned_volumes : undefined,
    style_off: input.style_off ?? [],
    status: "collecting",
    architecture: input.architecture ?? defaultArchitecture(input.target_words, input.length_type),
    extra: input.extra ?? {},
    created_at: t,
    updated_at: t
  };
  await withWriteLock(() => saveStory(story));
  ensureStoryStyles(id); // 建故事即把总库模板整份复制到故事级
  return story;
}

export async function updateStory(id: string, patch: StoryInput): Promise<Story | null> {
  const story = getStory(id);
  if (!story) return null;
  const merged: Story = {
    ...story,
    ...patch,
    characters: patch.characters ?? story.characters,
    extra: { ...(story.extra ?? {}), ...(patch.extra ?? {}) },
    updated_at: now()
  };
  await withWriteLock(() => saveStory(merged));
  return getStory(id);
}

export function setStoryStatus(id: string, status: StoryStatus): Story | null {
  // 同步路径下也保持文件写（内部同步）
  const story = getStory(id);
  if (!story) return null;
  story.status = status;
  story.updated_at = now();
  saveStory(story);
  return story;
}

export async function deleteStory(id: string): Promise<void> {
  const dir = storyDir(id);
  if (!dir) return;
  await withWriteLock(() => {
    fsRmRecursive(dir);
  });
}

function fsRmRecursive(dir: string): void {
  // 删除整个项目文件夹（含全部项目数据）
  fs.rmSync(dir, { recursive: true, force: true });
}

/** 判断信息是否足够生成大纲 */
export function storyReadyness(s: Story): { ready: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!s.genre) missing.push("题材/类型");
  if (!s.core_idea) missing.push("核心创意");
  return { ready: missing.length === 0, missing };
}

// ===== 引导提问记录（questions.json）=====

export interface StoryQuestion {
  id: string;
  story_id: string;
  question: string;
  answer: string;
  answered: boolean;
  created_at: number;
}

function questionsFile(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? storyFile(dir, "questions") : null;
}

export function addQuestion(storyId: string, question: string): StoryQuestion {
  const file = questionsFile(storyId);
  if (!file) throw new Error("故事不存在");
  const q: StoryQuestion = {
    id: uid("q"),
    story_id: storyId,
    question,
    answer: "",
    answered: false,
    created_at: now()
  };
  const list = readJSON<StoryQuestion[]>(file, []);
  list.push(q);
  writeJSON(file, list);
  return q;
}

export function answerQuestion(id: string, answer: string): void {
  // 需要找到属于哪个故事：扫描各项目 questions.json
  for (const dir of listStoryDirs()) {
    const list = readJSON<StoryQuestion[]>(storyFile(dir, "questions"), []);
    const q = list.find((x) => x.id === id);
    if (q) {
      q.answer = answer;
      q.answered = true;
      writeJSON(storyFile(dir, "questions"), list);
      return;
    }
  }
}

export function listQuestions(storyId: string): StoryQuestion[] {
  const file = questionsFile(storyId);
  return file ? readJSON<StoryQuestion[]>(file, []) : [];
}

export function deleteQuestions(storyId: string): void {
  const file = questionsFile(storyId);
  if (file) writeJSON(file, []);
}

export { sanitizeFolderName };
