import { useEffect, useState } from "react";
import { jobsApi, type JobInfo } from "../api/client";

/**
 * 全局运行时任务轮询（顶部工作指示条数据源）：
 * - 每 3s GET /api/jobs 拉一次活动任务（刷新后依然能反映后台仍在跑的任务）；
 * - 页面 focus 时立即刷新，避免切回时状态滞后；
 * - 组件通过 useJobs() 订阅同一份数据（模块级缓存，多组件共享一次轮询）。
 */

let cache: JobInfo[] = [];
let listeners = new Set<(jobs: JobInfo[]) => void>();
let polling = false;

function emit() {
  listeners.forEach((fn) => fn(cache));
}

async function pollOnce(): Promise<void> {
  try {
    const r = await jobsApi.list();
    cache = r.jobs ?? [];
    emit();
  } catch {
    /* 服务不可达时保留上次状态（指示条按旧状态显示） */
  }
}

function ensurePolling(): void {
  if (polling) return;
  polling = true;
  void pollOnce();
  const t = window.setInterval(() => void pollOnce(), 3000);
  const onFocus = () => void pollOnce();
  window.addEventListener("focus", onFocus);
  // 页面卸载时清理（SPA 单页常驻，通常只在关闭时触发）
  window.addEventListener("beforeunload", () => {
    window.clearInterval(t);
    window.removeEventListener("focus", onFocus);
  });
}

/** 订阅当前活动任务列表 */
export function useJobs(): JobInfo[] {
  const [jobs, setJobs] = useState<JobInfo[]>(cache);
  useEffect(() => {
    ensurePolling();
    listeners.add(setJobs);
    return () => {
      listeners.delete(setJobs);
    };
  }, []);
  return jobs;
}

/** 手动触发一次刷新（组件在发起 AI 请求后调用，指示条立即出现） */
export function refreshJobs(): void {
  void pollOnce();
}

/** 判断某任务是否在跑（供按钮禁用）：同一 story 下规划类任意 / 正文类同 kind 同对象 */
export function jobBusy(jobs: JobInfo[], matcher: { kind?: string; storyId: string; volumeId?: string; chapterId?: string }): boolean {
  const PLAN = new Set(["outline", "volume_regen", "volume_draft", "volume_synopsis", "chapter_plan", "detail", "chapter_analyze", "character_suggest", "storyboard"]);
  const REVIEW_CONFLICT = new Set(["writer", "polish", "story_review"]);
  return jobs.some((j) => {
    if (j.storyId !== matcher.storyId) return false;
    // 批量成章期间同一故事独占：任何按钮都视为忙；批量本身也等其它任务结束
    if (j.kind === "batch_writer" || matcher.kind === "batch_writer") return true;
    if (!matcher.kind) return PLAN.has(j.kind);
    if (PLAN.has(matcher.kind)) return PLAN.has(j.kind);
    if (
      matcher.chapterId && matcher.chapterId === j.chapterId &&
      (matcher.kind === "story_review" || j.kind === "story_review") &&
      REVIEW_CONFLICT.has(matcher.kind) && REVIEW_CONFLICT.has(j.kind)
    ) return true;
    if (j.kind !== matcher.kind) return false;
    if (matcher.chapterId) return j.chapterId === matcher.chapterId;
    if (matcher.volumeId) return j.volumeId === matcher.volumeId;
    return true;
  });
}
