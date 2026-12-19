import { useCallback, useState } from "react";
import { useJobs, refreshJobs } from "../hooks/useJobs";
import { jobsApi } from "../api/client";
import WorkCenterModal from "./WorkCenterModal";

/**
 * 顶部工作指示条：空闲 = 常驻浅色徽标；工作 = 高亮显示「正在做什么 · 模型名」+「中断」按钮。
 * 放模式指示（正常/破限）左侧。
 * 「中断」= POST /api/jobs/[id]/abort：服务端中止 AI 请求（AbortController 立刻取消网络流），任务收尾后从栏中消失。
 */
export default function JobsIndicator() {
  const jobs = useJobs();
  const [aborting, setAborting] = useState<Record<string, boolean>>({});
  const [workOpen, setWorkOpen] = useState(false);
  const latest = jobs.length > 0 ? jobs[jobs.length - 1] : undefined; // 最近开始的排最后（listJobs 按 startedAt 升序）

  const abort = useCallback(async (id: string) => {
    setAborting((m) => ({ ...m, [id]: true }));
    try {
      await jobsApi.abort(id);
      refreshJobs();
    } catch {
      /* 任务可能刚好结束：刷新即可 */
      refreshJobs();
    } finally {
      setTimeout(() => {
        setAborting((m) => {
          const next = { ...m };
          delete next[id];
          return next;
        });
      }, 1500);
    }
  }, []);

  if (!latest) {
    return (
      <>
        <span
          className="job-chip idle"
          role="button"
          tabIndex={0}
          title="当前没有 AI 任务在运行；点击查看最近工作过程与成果"
          style={{ cursor: "pointer" }}
          onClick={() => setWorkOpen(true)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setWorkOpen(true); }}
        >
          <span className="job-dot" />
          空闲
        </span>
        {workOpen && <WorkCenterModal onClose={() => setWorkOpen(false)} />}
      </>
    );
  }

  // 注意：必须先判空再读字段（之前把这段放在判空之前，空闲时 latest 为 undefined 直接崩）
  const latestText = latest.progress
    ? `${latest.label}（${latest.progress.current}/${latest.progress.total}）`
    : latest.label;
  // 多个任务时逐个显示（规划类同故事互斥，正常情况下最多 1-2 个）
  return (
    <>
      <span className="job-chip busy" title={`${jobs.map((j) => `${j.label}（${j.model}）`).join("；")}`}>
        <span
          role="button"
          tabIndex={0}
          style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer" }}
          onClick={() => setWorkOpen(true)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setWorkOpen(true); }}
          title="点击查看工作过程"
        >
          <span className="job-spin" />
          <span className="job-text">
            {jobs.length > 1 ? (
              <>
                {jobs.length} 个任务运行中
                <small> · {latestText}（{latest.model}）…</small>
              </>
            ) : (
              <>
                {latestText}
                <small> · {latest.model}</small>
              </>
            )}
          </span>
        </span>
        {jobs.length > 1 ? (
          <span className="job-abort-group">
            {jobs.map((j) => (
              <button
                key={j.id}
                className="job-abort"
                disabled={Boolean(j.aborting) || Boolean(aborting[j.id])}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); void abort(j.id); }}
                title={`中断：${j.label}`}
              >
                {j.aborting || aborting[j.id] ? "中断中…" : "中断"}
              </button>
            ))}
          </span>
        ) : (
          <button
            className="job-abort"
            disabled={Boolean(latest.aborting) || Boolean(aborting[latest.id])}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); void abort(latest.id); }}
            title="中断正在进行的 AI 推理工作（立即取消请求，已生成的部分不保存）"
          >
            {latest.aborting || aborting[latest.id] ? "中断中…" : "中断"}
          </button>
        )}
      </span>
      {workOpen && <WorkCenterModal onClose={() => setWorkOpen(false)} />}
    </>
  );
}
