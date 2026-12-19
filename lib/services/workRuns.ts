import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

/**
 * 工作过程中心：把每个 AI 任务记录成可展开的“工作运行 + 步骤”。
 * - 运行中的事件/流式日志放内存，供顶部工作状态打开的全屏弹窗实时查看；
 * - 任务创建、步骤变化、完成时写入 data/work-runs/<runId>.json；
 * - 已完成记录保留最近 50 次且不超过 14 天；服务重启后，未完成记录标记为已中断；
 * - 浏览器刷新/重新打开网页时，运行中任务仍由服务端继续执行，工作记录可直接重查。
 */
export type WorkRunStatus = "running" | "done" | "failed" | "cancelled";
export type WorkStepStatus = "waiting" | "running" | "done" | "failed" | "skipped" | "cancelled";

export interface WorkStepLogs {
  reasoning?: string;
  prose?: string;
  info?: string[];
}

export interface WorkStep {
  id: string;
  label: string;
  /** 批量流水线阶段名（章设定 / 分析相关信息 / 分镜细纲 / 成章 / 审计 / 定稿归纳） */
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
  logs?: WorkStepLogs;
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
  /** 显式创建、由业务代码自己维护步骤的批量任务（不随 Job label 自动改写步骤） */
  managed?: boolean;
}

export interface NewWorkStep {
  id?: string;
  label: string;
  stage?: string;
  chapterId?: string;
  chapterNo?: number;
  chapterTitle?: string;
  status?: WorkStepStatus;
  model?: string;
  workflow?: string;
}

export interface NewWorkRun {
  id?: string;
  kind: string;
  action?: string;
  label: string;
  storyId?: string;
  volumeId?: string;
  chapterId?: string;
  model?: string;
  workflow?: string;
  managed?: boolean;
  steps: NewWorkStep[];
}

const RUN_DIR = path.join(config.dataDir, "work-runs");
const MAX_RUNS = 50;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_LOG_CHARS = 200000;
const MAX_INFO_ITEMS = 80;

const runs = new Map<string, WorkRun>();
let loaded = false;
let seq = 0;

function ensureDir(): string {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  return RUN_DIR;
}

function fileOf(id: string): string {
  return path.join(RUN_DIR, `${id}.json`);
}

function genRunId(): string {
  seq += 1;
  return `run-${Date.now().toString(36)}-${seq}`;
}

function persist(run: WorkRun): void {
  try {
    ensureDir();
    const file = fileOf(run.id);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(run));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn("[work] 保存工作记录失败:", (e as Error).message);
  }
}

function stepId(runId: string, index: number): string {
  return `${runId}-s${index + 1}`;
}

function markInterrupted(run: WorkRun): void {
  const now = Date.now();
  run.status = "failed";
  run.finishedAt = now;
  run.error = run.error || "服务重启，任务已中断";
  for (const s of run.steps) {
    if (s.status === "running") {
      s.status = "failed";
      s.finishedAt = now;
      s.error = s.error || "服务重启，任务已中断";
    } else if (s.status === "waiting") {
      s.status = "skipped";
      s.finishedAt = now;
    }
  }
}

function prune(): void {
  const now = Date.now();
  const finished = [...runs.values()]
    .filter((r) => r.status !== "running")
    .sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt));
  const remove = new Set<string>();
  finished.forEach((r, i) => {
    if (i >= MAX_RUNS || now - (r.finishedAt ?? r.startedAt) > KEEP_MS) remove.add(r.id);
  });
  for (const id of remove) {
    runs.delete(id);
    try { fs.rmSync(fileOf(id), { force: true }); } catch { /* ignore */ }
  }
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  try {
    ensureDir();
    for (const name of fs.readdirSync(RUN_DIR)) {
      if (!name.endsWith(".json")) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(RUN_DIR, name), "utf8")) as WorkRun;
        if (!raw?.id || !Array.isArray(raw.steps)) continue;
        if (raw.status === "running") {
          markInterrupted(raw);
          persist(raw);
        }
        runs.set(raw.id, raw);
      } catch { /* 损坏的单条记录忽略 */ }
    }
    prune();
  } catch (e) {
    console.warn("[work] 载入工作记录失败:", (e as Error).message);
  }
}

function cloneRun(run: WorkRun, withLogs: boolean): WorkRun {
  const copy: WorkRun = {
    ...run,
    steps: run.steps.map((s) => ({ ...s, ...(withLogs ? { logs: s.logs ? { ...s.logs, info: s.logs.info ? [...s.logs.info] : undefined } : undefined } : { logs: undefined }) }))
  };
  return copy;
}

/** 新建一次工作运行；批量任务可预先登记全部步骤，其他任务通常只有一个步骤。 */
export function createWorkRun(input: NewWorkRun): WorkRun {
  ensureLoaded();
  const id = input.id || genRunId();
  if (runs.has(id)) throw new Error("工作运行 id 已存在");
  const now = Date.now();
  const steps: WorkStep[] = input.steps.map((s, i) => ({
    id: s.id || stepId(id, i),
    label: s.label,
    stage: s.stage,
    chapterId: s.chapterId,
    chapterNo: s.chapterNo,
    chapterTitle: s.chapterTitle,
    status: s.status ?? "waiting",
    model: s.model,
    workflow: s.workflow,
    ...(s.status === "running" ? { startedAt: now } : {})
  }));
  const run: WorkRun = {
    id,
    kind: input.kind,
    action: input.action,
    label: input.label,
    storyId: input.storyId,
    volumeId: input.volumeId,
    chapterId: input.chapterId,
    model: input.model,
    workflow: input.workflow,
    status: "running",
    startedAt: now,
    steps,
    managed: Boolean(input.managed)
  };
  runs.set(id, run);
  persist(run);
  return cloneRun(run, true);
}

export function setWorkRunJobId(runId: string, jobId: string): void {
  ensureLoaded();
  const run = runs.get(runId);
  if (!run) return;
  run.jobId = jobId;
  persist(run);
}

export function appendWorkLog(runId: string, sid: string, kind: "reasoning" | "prose" | "info", text: string): void {
  ensureLoaded();
  const run = runs.get(runId);
  const step = run?.steps.find((s) => s.id === sid);
  if (!step || !text) return;
  if (!step.logs) step.logs = {};
  if (kind === "info") {
    step.logs.info = [...(step.logs.info ?? []), text].slice(-MAX_INFO_ITEMS);
    return;
  }
  const current = step.logs[kind] ?? "";
  const next = current + text;
  step.logs[kind] = next.length > MAX_LOG_CHARS ? next.slice(-MAX_LOG_CHARS) : next;
}

export function startWorkStep(runId: string, sid: string, patch?: Partial<WorkStep>): void {
  ensureLoaded();
  const run = runs.get(runId);
  const step = run?.steps.find((s) => s.id === sid);
  if (!step) return;
  step.status = "running";
  step.startedAt = Date.now();
  step.finishedAt = undefined;
  step.error = undefined;
  if (patch) Object.assign(step, patch);
  if (run) persist(run);
}

export function updateWorkStep(runId: string, sid: string, patch: Partial<WorkStep>): void {
  ensureLoaded();
  const run = runs.get(runId);
  const step = run?.steps.find((s) => s.id === sid);
  if (!step) return;
  Object.assign(step, patch);
  if (run) persist(run);
}

export function finishWorkStep(
  runId: string,
  sid: string,
  status: "done" | "failed" | "skipped" | "cancelled",
  patch?: { result?: string; error?: string; progress?: WorkStep["progress"] }
): void {
  ensureLoaded();
  const run = runs.get(runId);
  const step = run?.steps.find((s) => s.id === sid);
  if (!step) return;
  step.status = status;
  step.finishedAt = Date.now();
  if (patch?.result !== undefined) step.result = patch.result;
  if (patch?.error !== undefined) step.error = patch.error;
  if (patch?.progress) step.progress = patch.progress;
  if (run) persist(run);
}

/** 自动任务（Job 包装）的一步运行：随 Job 的 label/progress 更新。 */
export function updateAutoRunFromJob(runId: string, patch: { label?: string; progress?: WorkStep["progress"] }): void {
  ensureLoaded();
  const run = runs.get(runId);
  if (!run || run.managed || run.steps.length !== 1) return;
  const step = run.steps[0];
  if (patch.label) step.label = patch.label;
  if (patch.progress) step.progress = patch.progress;
  persist(run);
}

export function finishWorkRun(
  runId: string,
  status: Exclude<WorkRunStatus, "running">,
  patch?: { result?: string; error?: string }
): void {
  ensureLoaded();
  const run = runs.get(runId);
  if (!run) return;
  const now = Date.now();
  run.status = status;
  run.finishedAt = now;
  if (patch?.result !== undefined) run.result = patch.result;
  if (patch?.error !== undefined) run.error = patch.error;
  for (const step of run.steps) {
    if (step.status === "running") {
      step.status = status === "done" ? "done" : status === "cancelled" ? "cancelled" : "failed";
      step.finishedAt = now;
      if (status === "failed" && patch?.error) step.error = step.error || patch.error;
    } else if (step.status === "waiting") {
      step.status = "skipped";
      step.finishedAt = now;
    }
  }
  // 自动任务（单步骤）把运行结果同步到步骤上，工作弹窗里点击该步骤也能看到成果
  if (run.managed !== true && run.steps.length === 1 && patch?.result && !run.steps[0].result) {
    run.steps[0].result = patch.result;
  }
  persist(run);
  prune();
}

export function getWorkRun(runId: string): WorkRun | null {
  ensureLoaded();
  const run = runs.get(runId);
  return run ? cloneRun(run, true) : null;
}

/** 摘要列表：活动任务在前，然后按结束/开始时间倒序；默认不带长日志。 */
export function listWorkRuns(limit = 50): WorkRun[] {
  ensureLoaded();
  const all = [...runs.values()];
  const active = all.filter((r) => r.status === "running").sort((a, b) => a.startedAt - b.startedAt);
  const finished = all.filter((r) => r.status !== "running").sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt));
  return [...active, ...finished].slice(0, Math.max(1, limit)).map((r) => cloneRun(r, false));
}
