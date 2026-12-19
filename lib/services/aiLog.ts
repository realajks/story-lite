import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "./storage.js";

/**
 * AI 请求日志（token 消耗统计）：
 * - 每次 AI 请求（chat / chatStream / chatJSON）记一条：时间、工作流、模型、提供方、
 *   输入/输出/总 token（含推理/缓存）、耗时、吞吐量（tok/s）、成败与错误摘要。
 * - 追加写 <DATA_DIR>/ai-usage.jsonl（一行一条 JSON，便于 tail / 导出；单文件超 20MB 轮转为 .1）。
 * - 日志失败不影响业务（一律 try/catch 吞掉）。
 * - 只记录 usage；不记录正文/提示词（避免把故事内容写进日志）。
 */

export interface AILogRecord {
  ts: number;
  /** 工作流（planner/writer/polisher/storyReview/material），未知时为空串 */
  workflow: string;
  /** 关联任务 id（withJob / startJob）与故事 id，便于按故事/任务查看 */
  jobId?: string;
  storyId?: string;
  provider: string;
  model: string;
  /** 单次请求（chatStream 为一次 SSE 连接）耗时毫秒 */
  durationMs: number;
  /** 是否成功（HTTP 200 且解析成功；取消/中断也算失败，带 aborted 标记） */
  ok: boolean;
  /** 用户点击「中断」导致的中断（AbortError） */
  aborted?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cachedTokens?: number;
  /** 输出吞吐量：completionTokens / durationMs * 1000（tok/s）；无 usage 时不写 */
  tps?: number;
  error?: string;
}

const LOG_FILE = path.join(dataRoot, "ai-usage.jsonl");
const MAX_BYTES = 20 * 1024 * 1024;
const KEEP_LINES = 5000;

/** 工作流当前上下文（Node 单进程：并发调用时以最近写入为准；对日志用途足够） */
let currentWorkflow = "";
let currentJobId = "";
let currentStoryId = "";

export function setLogContext(workflow: string): void {
  if (workflow) currentWorkflow = workflow;
}
export function clearLogContext(): void {
  currentWorkflow = "";
}
export function getLogWorkflow(): string {
  return currentWorkflow;
}

export function setLogJob(jobId: string): void {
  currentJobId = jobId;
}
export function clearLogJob(): void {
  currentJobId = "";
}
export function getLogJob(): string {
  return currentJobId;
}

export function setLogStory(storyId: string): void {
  currentStoryId = storyId;
}
export function clearLogStory(): void {
  currentStoryId = "";
}
export function getLogStory(): string {
  return currentStoryId;
}

/** 追加一条日志；文件过大时轮转为 .1（只保留最近若干行） */
export function appendAILog(rec: AILogRecord): void {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    // 轮转：保留最近 KEEP_LINES 行到 .1，再重写当前文件
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > MAX_BYTES) {
        const lines = fs.readFileSync(LOG_FILE, "utf-8").split("\n").filter(Boolean);
        const keep = lines.slice(-KEEP_LINES).join("\n") + "\n";
        fs.writeFileSync(`${LOG_FILE}.1`, keep, "utf-8");
        fs.writeFileSync(LOG_FILE, "", "utf-8");
      }
    } catch {
      /* 文件不存在等：忽略 */
    }
    fs.appendFileSync(LOG_FILE, JSON.stringify(rec) + "\n", "utf-8");
  } catch (e) {
    console.error("[ai-log] 写日志失败:", (e as Error).message);
  }
}

export interface AILogFilter {
  limit?: number;
  workflow?: string;
  ok?: boolean;
  since?: number;
  until?: number;
  /** 按故事过滤（记录里存了 story_id） */
  storyId?: string;
}

/** 读最近 N 条（新在前） */
export function readAILogs(filter: AILogFilter = {}): AILogRecord[] {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(LOG_FILE, "utf-8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
  const limit = Math.max(1, Math.min(2000, filter.limit ?? 200));
  const out: AILogRecord[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    let rec: AILogRecord;
    try {
      rec = JSON.parse(lines[i]) as AILogRecord;
    } catch {
      continue;
    }
    if (filter.workflow && rec.workflow !== filter.workflow) continue;
    if (filter.ok !== undefined && rec.ok !== filter.ok) continue;
    if (filter.since && rec.ts < filter.since) continue;
    if (filter.until && rec.ts > filter.until) continue;
    const sid = (rec as AILogRecord & { storyId?: string }).storyId;
    if (filter.storyId && sid !== filter.storyId) continue;
    out.push(rec);
  }
  return out;
}

export interface AILogSummary {
  /** 区间内请求数 / 成功数 / 失败数 */
  calls: number;
  ok: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  /** 总耗时（毫秒） */
  totalMs: number;
  /** 输出吞吐量：completionTokens / 成功请求耗时小时数（tok/s，按合计） */
  tps: number;
}

export function summarizeAILogs(records: AILogRecord[]): AILogSummary {
  const s: AILogSummary = { calls: 0, ok: 0, failed: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalMs: 0, tps: 0 };
  let outTokens = 0;
  let outMs = 0;
  for (const r of records) {
    s.calls += 1;
    if (r.ok) s.ok += 1;
    else s.failed += 1;
    s.promptTokens += r.promptTokens ?? 0;
    s.completionTokens += r.completionTokens ?? 0;
    s.totalTokens += r.totalTokens ?? 0;
    s.reasoningTokens += r.reasoningTokens ?? 0;
    s.cachedTokens += r.cachedTokens ?? 0;
    s.totalMs += r.durationMs ?? 0;
    if (r.ok && r.completionTokens) {
      outTokens += r.completionTokens;
      outMs += Math.max(1, r.durationMs ?? 0);
    }
  }
  s.tps = outMs > 0 ? Math.round((outTokens / (outMs / 1000)) * 10) / 10 : 0;
  return s;
}
