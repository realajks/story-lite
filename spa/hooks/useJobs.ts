import { useEffect, useRef, useState } from "react";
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

/**
 * 监听某个后台任务从“运行中”变“已结束”，在结束时触发刷新。
 * 用于用户切页/返回后补拉结果（例如成章正文、复核报告、待应用润色对照）。
 */
export function useJobEndRefresh(running: boolean, refresh: () => void | Promise<void>): void {
  const wasRunning = useRef(false);
  const cb = useRef(refresh);
  cb.current = refresh;
  useEffect(() => {
    if (running) {
      wasRunning.current = true;
      return;
    }
    if (wasRunning.current) {
      wasRunning.current = false;
      void cb.current();
    }
  }, [running]);
}

/** 判断某任务是否在跑（供按钮禁用）：同一 story 下规划类任意 / 正文类同 kind 同对象 */
export function jobBusy(jobs: JobInfo[], matcher: { kind?: string; storyId: string; volumeId?: string; chapterId?: string }): boolean {
  const PLAN = new Set(["outline", "volume_regen", "volume_draft", "volume_synopsis", "chapter_plan", "detail", "chapter_analyze", "character_suggest", "storyboard"]);
  const REVIEW_CONFLICT = new Set(["writer", "polish", "story_review", "deai"]);
  return jobs.some((j) => {
    if (j.storyId !== matcher.storyId) return false;
    // 批量成章期间同一故事独占：任何按钮都视为忙；批量本身也等其它任务结束
    if (j.kind === "batch_writer" || matcher.kind === "batch_writer") return true;
    if (!matcher.kind) {
      if (PLAN.has(j.kind)) return true;
      // 未指定任务类型但指定了章节（如“本章是否忙”）：同章正文类任务也算忙
      return Boolean(matcher.chapterId && matcher.chapterId === j.chapterId && REVIEW_CONFLICT.has(j.kind));
    }
    if (PLAN.has(matcher.kind)) return PLAN.has(j.kind);
    // 同章正文类任务互斥：成章/润色/定稿归纳/按复核修订/复核 任一在跑，其余都等它完成
    if (
      matcher.chapterId && matcher.chapterId === j.chapterId &&
      REVIEW_CONFLICT.has(matcher.kind) && REVIEW_CONFLICT.has(j.kind)
    ) return true;
    if (j.kind !== matcher.kind) return false;
    if (matcher.chapterId) return j.chapterId === matcher.chapterId;
    if (matcher.volumeId) return j.volumeId === matcher.volumeId;
    return true;
  });
}
