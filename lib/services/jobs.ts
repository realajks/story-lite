/**
 * 运行时 AI 任务注册表（内存态，单进程有效）：
 * - 每个长时间 AI 生成（大纲/卷章纲/细纲/成章/审查/润色/学习…）在 route 层 startJob，
 *   完成/失败 finally endJob。
 * - GET /api/jobs 暴露给前端轮询 → 顶部工作指示条（空闲/工作中 + 模型 + 在做什么）。
 * - 同目标防重：startJob 前用 assertFree 检查，同一作用对象已有同类任务则抛 409 语义错误。
 *
 * 防重粒度（两类）：
 * - 规划类（kind ∈ PLAN_KINDS，动卷/章目录树）：同一 storyId 全局互斥（防树写冲突）。
 * - 正文类（writer/review/polish/learn…）：按 chapterId 互斥。
 */

export type JobKind =
  | "outline"        // 整书大纲生成
  | "volume_regen"   // 卷章纲生成
  | "volume_draft"   // 卷级草案
  | "detail"         // 细纲生成
  | "writer"         // 成章（流式）
  | "review"         // 文风审查
  | "polish"         // 润色
  | "learn"          // 风格学习
  | "notes"          // 便签总结
  | "suggest";       // 角色建议

export interface JobInfo {
  id: string;
  kind: JobKind;
  storyId: string;
  volumeId?: string;
  chapterId?: string;
  /** 人类可读：正在做什么（如 生成第 1 卷《赘婿篇》章纲） */
  label: string;
  /** 工作流键（planner/writer/reviewer/polisher/learner），决定用哪个模型配置 */
  workflow: string;
  /** 实际模型名（如 deepseek-v4-flash） */
  model: string;
  startedAt: number;
}

const PLAN_KINDS: JobKind[] = ["outline", "volume_regen", "volume_draft", "detail"];

const jobs = new Map<string, JobInfo>();
let seq = 0;

function genId(): string {
  seq += 1;
  return `job-${Date.now()}-${seq}`;
}

/** 同目标冲突检查：返回与该任务冲突的现有任务（无则 null） */
export function findConflict(input: {
  kind: JobKind;
  storyId: string;
  volumeId?: string;
  chapterId?: string;
}): JobInfo | null {
  for (const j of jobs.values()) {
    if (j.storyId !== input.storyId) continue;
    if (PLAN_KINDS.includes(input.kind) && PLAN_KINDS.includes(j.kind)) {
      // 规划类：同一故事任何规划任务在跑即冲突（防卷/章目录树写冲突）
      return j;
    }
    if (j.kind === input.kind) {
      // 正文类：同 kind 按对象粒度（chapterId / volumeId）冲突
      const sameObj =
        (input.chapterId && j.chapterId === input.chapterId) ||
        (input.volumeId && j.volumeId === input.volumeId) ||
        (!input.chapterId && !input.volumeId);
      if (sameObj) return j;
    }
  }
  return null;
}

/** 登记任务开始；若同目标已有任务在跑则抛错（调用方 route 层转 409） */
export function startJob(input: Omit<JobInfo, "id" | "startedAt">): JobInfo {
  const conflict = findConflict(input);
  if (conflict) {
    throw new Error(`「${conflict.label}」正在进行中（${conflict.model}），请等待完成后再操作。`);
  }
  const job: JobInfo = { ...input, id: genId(), startedAt: Date.now() };
  jobs.set(job.id, job);
  return job;
}

/** 结束任务（成功或失败都必须调用） */
export function endJob(id: string): void {
  jobs.delete(id);
}

/** 当前全部活动任务（按开始时间排序，新任务在后） */
export function listJobs(): JobInfo[] {
  return [...jobs.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/** 是否正忙：存在与 matcher 同 story 且（规划类任意 / 正文类同 kind+同对象）的任务 */
export function isBusy(matcher: { kind?: JobKind; storyId: string; volumeId?: string; chapterId?: string }): boolean {
  for (const j of jobs.values()) {
    if (j.storyId !== matcher.storyId) continue;
    if (!matcher.kind) {
      if (PLAN_KINDS.includes(j.kind)) return true;
      continue;
    }
    if (PLAN_KINDS.includes(matcher.kind)) {
      if (PLAN_KINDS.includes(j.kind)) return true;
      continue;
    }
    if (j.kind === matcher.kind) {
      const sameObj =
        (matcher.chapterId && j.chapterId === matcher.chapterId) ||
        (matcher.volumeId && j.volumeId === matcher.volumeId) ||
        (!matcher.chapterId && !matcher.volumeId);
      if (sameObj) return true;
    }
  }
  return false;
}

/** 包装一次 AI 生成：startJob（同目标冲突抛错）→ fn → finally endJob */
export async function withJob<T>(
  input: Omit<JobInfo, "id" | "startedAt">,
  fn: () => Promise<T>
): Promise<T> {
  const job = startJob(input);
  try {
    return await fn();
  } finally {
    endJob(job.id);
  }
}
