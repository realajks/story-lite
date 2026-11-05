import { useJobs } from "../hooks/useJobs";

/**
 * 顶部工作指示条：空闲 = 常驻浅色徽标；工作 = 高亮显示「正在做什么 · 模型名」。
 * 放模式指示（正常/破限）左侧。
 */
export default function JobsIndicator() {
  const jobs = useJobs();
  const busy = jobs.length > 0;
  const latest = jobs[jobs.length - 1]; // 最近开始的排最后（listJobs 按 startedAt 升序）

  if (!busy || !latest) {
    return (
      <span className="job-chip idle" title="当前没有 AI 任务在运行">
        <span className="job-dot" />
        空闲
      </span>
    );
  }
  // 多个任务时逐个显示（规划类同故事互斥，正常情况下最多 1-2 个）
  return (
    <span className="job-chip busy" title={`${jobs.map((j) => `${j.label}（${j.model}）`).join("；")}`}>
      <span className="job-spin" />
      <span className="job-text">
        {jobs.length > 1 ? (
          <>
            {jobs.length} 个任务运行中
            <small> · {latest.label}（{latest.model}）…</small>
          </>
        ) : (
          <>
            {latest.label}
            <small> · {latest.model}</small>
          </>
        )}
      </span>
    </span>
  );
}
