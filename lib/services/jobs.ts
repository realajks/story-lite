/**
 * 运行时 AI 任务注册表（内存态，单进程有效）：
 * - 每个长时间 AI 生成（大纲/卷章纲/细纲/成章/审查/润色/学习…）在 route 层 startJob，
 *   完成/失败 finally endJob。
 * - GET /api/jobs 暴露给前端轮询 → 顶部工作指示条（空闲/工作中 + 模型 + 在做什么）。
 * - 同目标防重：startJob 前用 assertFree 检查，同一作用对象已有同类任务则抛 409 语义错误。
 *
 * 防重粒度（两类）：
 * - 规划类（kind ∈ PLAN_KINDS，动卷/章目录树）：同一 storyId 全局互斥（防树写冲突）。
 * - 正文类（writer/polish…）：按 chapterId 互斥。
 */
import { setLogJob, clearLogJob, setLogStory, clearLogStory } from "./aiLog.js";
import { createWorkRun, finishWorkRun, setWorkRunJobId, updateAutoRunFromJob } from "./workRuns.js";

export type JobKind =
  | "outline"        // 整书大纲生成
  | "volume_regen"   // 卷章纲生成
  | "volume_draft"   // 卷级草案
  | "volume_synopsis" // 卷总纲（详细剧情梗概）生成
  | "chapter_plan"   // 章纲 + 事件表（实验管线）
  | "batch_writer"   // 批量生成章节正文（一次 N 章，服务端串行）
  | "design_import"  // 设计稿导入（后台：结构 + 角色/线/总纲/细纲）
  | "detail"         // 细纲生成
  | "chapter_analyze" // 章设定分析（剧情概要 → 属性/情绪/结构字段，只读建议）
  | "character_suggest" // AI 建议角色（剧情概述+卷纲 → 角色候选卡，不落库）
  | "storyboard"      // 章节分镜细纲（事件分镜）
  | "story_review"    // 成稿文字与剧情复核（只读报告）
  | "deai"           // 去AI味检测 / 按建议修改
  | "insert"         // 修改模式：AI 插入一段剧情（只生成预览，插入由前端确认）
  | "writer"         // 成章（流式）
  | "polish"         // 润色
  | "notes"          // 便签总结
  | "suggest";       // 角色建议

export interface JobInfo {
  id: string;
  /** 对应的工作过程记录 id（工作状态全屏弹窗用） */
  runId?: string;
  kind: JobKind;
  storyId: string;
  volumeId?: string;
  chapterId?: string;
  /** 人类可读：正在做什么（如 生成第 1 卷《赘婿篇》章纲） */
  label: string;
  /** 同一 kind 下的细分子动作（如 review_revise / digest），供前端精确识别任务；可省略 */
  action?: string;
  /** 工作流键（material/planner/writer/polisher/storyReview），决定用哪个模型配置 */
  workflow: string;
  /** 实际模型名（如 deepseek-v4-flash） */
  model: string;
  startedAt: number;
  /** 进度（批量任务用：当前第几章/共几章） */
  progress?: { current: number; total: number; chapterNo?: number; chapterTitle?: string };
  /** 是否已被用户请求中断（进行中的中断请求；任务收尾后随任务消失） */
  aborting?: boolean;
}

const PLAN_KINDS: JobKind[] = ["outline", "volume_regen", "volume_draft", "volume_synopsis", "chapter_plan", "detail", "design_import", "chapter_analyze", "character_suggest", "storyboard"];
/**
 * 同章正文互斥任务：成章 / 润色 / 定稿归纳（复用 polish）/ 按复核修订（复用 polish）/
 * 文字与剧情复核。它们任一在跑时，同章其它正文类任务都等待完成，避免读到半成品。
 */
const REVIEW_CONFLICT_KINDS = new Set<JobKind>(["writer", "polish", "story_review", "deai", "insert"]);

const jobs = new Map<string, JobInfo>();
/** 批量成章的停止请求（按 storyId：当前章写完后停止，不打断正在生成的章） */
const batchCancel = new Set<string>();
/** 进行中任务的中断器：id → AbortController（POST /api/jobs/[id]/abort 触发） */
const aborters = new Map<string, AbortController>();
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
    // 批量成章会连续写多章正文：同一故事期间独占，避免与其它 AI 任务互相破坏
    if (input.kind === "batch_writer" || j.kind === "batch_writer") {
      return j;
    }
    if (
      input.chapterId && input.chapterId === j.chapterId &&
      REVIEW_CONFLICT_KINDS.has(input.kind) && REVIEW_CONFLICT_KINDS.has(j.kind)
    ) return j;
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
  aborters.set(job.id, new AbortController());
  if (job.runId) setWorkRunJobId(job.runId, job.id);
  return job;
}

/** 结束任务（成功或失败都必须调用） */
export function endJob(id: string): void {
  jobs.delete(id);
  aborters.delete(id);
}

/** 取任务中断信号（交给 AI 客户端 opts.signal）：任务结束时由调用方决定；已中断则立即为 aborted */
export function jobSignal(id: string): AbortSignal | undefined {
  return aborters.get(id)?.signal;
}

/**
 * 请求中断一个正在运行的任务：
 * - 置 aborting 标记并 abort 该任务的 AbortController（AI 请求会被立刻取消）；
 * - 返回是否找到该任务。
 */
export function abortJob(id: string): { found: boolean; job?: JobInfo } {
  const j = jobs.get(id);
  if (!j) return { found: false };
  j.aborting = true;
  aborters.get(id)?.abort(new DOMException("用户请求中断任务", "AbortError"));
  return { found: true, job: j };
}

/** 中断某故事当前全部进行中的任务（任务栏「工作中断」按钮用） */
export function abortJobsForStory(storyId: string): number {
  let n = 0;
  for (const j of [...jobs.values()]) {
    if (j.storyId !== storyId) continue;
    j.aborting = true;
    aborters.get(j.id)?.abort(new DOMException("用户请求中断任务", "AbortError"));
    n += 1;
  }
  return n;
}

/** 当前全部活动任务（按开始时间排序，新任务在后） */
export function listJobs(): JobInfo[] {
  return [...jobs.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/** 是否正忙：存在与 matcher 同 story 且（规划类任意 / 正文类同 kind+同对象）的任务 */
export function isBusy(matcher: { kind?: JobKind; storyId: string; volumeId?: string; chapterId?: string }): boolean {
  for (const j of jobs.values()) {
    if (j.storyId !== matcher.storyId) continue;
    if (j.kind === "batch_writer" || matcher.kind === "batch_writer") return true;
    if (!matcher.kind) {
      if (PLAN_KINDS.includes(j.kind)) return true;
      // 未指定任务类型但指定了章节（如“本章是否忙”）：同章正文类任务也算忙
      if (matcher.chapterId && matcher.chapterId === j.chapterId && REVIEW_CONFLICT_KINDS.has(j.kind)) return true;
      continue;
    }
    if (PLAN_KINDS.includes(matcher.kind)) {
      if (PLAN_KINDS.includes(j.kind)) return true;
      continue;
    }
    if (
      matcher.chapterId && matcher.chapterId === j.chapterId &&
      REVIEW_CONFLICT_KINDS.has(matcher.kind) && REVIEW_CONFLICT_KINDS.has(j.kind)
    ) return true;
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

/** 请求停止某故事的批量成章：只在"当前章写完后"生效 */
export function requestBatchCancel(storyId: string): void { batchCancel.add(storyId); }
export function isBatchCancelRequested(storyId: string): boolean { return batchCancel.has(storyId); }
export function clearBatchCancel(storyId: string): void { batchCancel.delete(storyId); }

/** 更新运行中任务的展示信息（label/进度）；任务已结束时静默忽略 */
export function updateJob(id: string, patch: Partial<Pick<JobInfo, "label" | "progress">>): void {
  const j = jobs.get(id);
  if (!j) return;
  if (typeof patch.label === "string" && patch.label) j.label = patch.label;
  if (patch.progress) j.progress = patch.progress;
}

function summarizeWorkResult(result: unknown): string | undefined {
  if (result == null) return undefined;
  if (typeof result === "string") return result.slice(0, 240);
  if (typeof result !== "object") return "完成";
  const obj = result as Record<string, unknown>;
  const warn = Array.isArray(obj.warnings) && obj.warnings.length ? ` · ${obj.warnings.length} 条提醒` : "";
  if (typeof obj.work_summary === "string" && obj.work_summary.trim()) {
    return `${obj.work_summary.trim()}${warn}`;
  }
  if (typeof obj.word_count === "number") return `完成 · ${obj.word_count} 字${warn}`;
  if (Array.isArray(obj.generated)) return `完成 · 生成 ${obj.generated.length} 章${warn}`;
  if (Array.isArray(obj.saved)) return `完成 · 保存 ${obj.saved.length} 章${warn}`;
  if (typeof obj.chapters_count === "number") return `完成 · ${obj.chapters_count} 章${warn}`;
  if (obj.storyboard && typeof obj.storyboard === "object") return "分镜细纲已生成";
  const report = obj.report as { status?: unknown; score?: { total?: unknown } } | undefined;
  if (report && typeof report === "object") {
    const score = report.score && typeof report.score.total === "number" ? ` · ${report.score.total} 分` : "";
    return report.status === "completed" ? `复核完成${score}` : "复核未完成";
  }
  if (Array.isArray(obj.warnings) && obj.warnings.length) return `完成 · ${obj.warnings.length} 条提醒`;
  return "完成";
}

/**
 * 启动一个后台 Job（不等待完成）。返回 job / runId / promise。
 * - 传入 runId 时由调用方负责创建并管理步骤（批量流水线）；
 * - 未传 runId 时自动创建一条单步骤工作记录。
 */
export function launchJob<T>(
  input: Omit<JobInfo, "id" | "startedAt">,
  fn: (
    update: (patch: Partial<Pick<JobInfo, "label" | "progress">>) => void,
    signal: AbortSignal
  ) => Promise<T>
): { job: JobInfo; runId: string; promise: Promise<T> } {
  const job = startJob(input);
  let runId = input.runId;
  if (!runId) {
    const run = createWorkRun({
      kind: input.kind,
      action: input.action,
      label: input.label,
      storyId: input.storyId,
      volumeId: input.volumeId,
      chapterId: input.chapterId,
      model: input.model,
      workflow: input.workflow,
      managed: false,
      steps: [{ label: input.label, status: "running" }]
    });
    runId = run.id;
    job.runId = run.id;
    setWorkRunJobId(run.id, job.id);
  }
  setLogJob(job.id);
  setLogStory(input.storyId);
  const promise = (async () => {
    try {
      const result = await fn((patch) => {
        updateJob(job.id, patch);
        if (runId) updateAutoRunFromJob(runId, patch);
      }, jobSignal(job.id) as AbortSignal);
      if (runId) finishWorkRun(runId, "done", { result: summarizeWorkResult(result) });
      return result;
    } catch (e) {
      const message = (e as Error)?.message || "任务失败";
      const aborted = (e as Error)?.name === "AbortError" || Boolean(jobSignal(job.id)?.aborted) || /已中断|Abort/.test(message);
      if (runId) finishWorkRun(runId, aborted ? "cancelled" : "failed", { error: message });
      throw e;
    } finally {
      endJob(job.id);
      clearLogJob();
      clearLogStory();
    }
  })();
  return { job, runId: runId as string, promise };
}

/**
 * 包装一次 AI 生成：startJob（同目标冲突抛错）→ fn(update) → finally endJob。
 * fn 可用 update({label,progress}) 实时改写顶部指示条（批量任务用）。
 */
export async function withJob<T>(
  input: Omit<JobInfo, "id" | "startedAt">,
  fn: (
    update: (patch: Partial<Pick<JobInfo, "label" | "progress">>) => void,
    signal: AbortSignal
  ) => Promise<T>
): Promise<T> {
  return launchJob(input, fn).promise;
}
