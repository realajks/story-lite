"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { workApi } from "../api/client";
import type { WorkRun, WorkStep, WorkStepStatus } from "../types";

const STEP_STATUS_LABEL: Record<WorkStepStatus, string> = {
  waiting: "等待",
  running: "进行中",
  done: "完成",
  failed: "失败",
  skipped: "跳过",
  cancelled: "已取消"
};

const RUN_STATUS_LABEL: Record<WorkRun["status"], string> = {
  running: "运行中",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消"
};

function statusColor(status: string): string {
  if (status === "done") return "var(--green)";
  if (status === "failed") return "var(--red)";
  if (status === "running") return "var(--accent)";
  return "var(--text-faint)";
}

function timeText(ms?: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function stepProgressText(step: WorkStep): string {
  if (!step.progress) return "";
  if (step.progress.chapterNo) return `第 ${step.progress.chapterNo} 章`;
  return `${step.progress.current}/${step.progress.total}`;
}

function runProgressText(run: WorkRun): string {
  if (!run.steps.length) return "";
  const done = run.steps.filter((s) => s.status === "done").length;
  const running = run.steps.find((s) => s.status === "running");
  return running ? `${done}/${run.steps.length} 项完成 · ${running.label}` : `${done}/${run.steps.length} 项完成`;
}

function AutoScrollPre({ text, follow, tall = false }: { text: string; follow: boolean; tall?: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const atBottomRef = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || !follow || !atBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [text, follow]);
  return (
    <pre
      ref={ref}
      style={tall ? proseLogStyle : logStyle}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
      }}
    >{text}</pre>
  );
}

function StepDetail({ step }: { step: WorkStep }) {
  const logs = step.logs;
  const hasLogs = Boolean(logs?.reasoning || logs?.prose || logs?.info?.length);
  return (
    <div style={{ marginTop: 10, border: "1px solid var(--border)", borderRadius: 6, padding: 10, background: "var(--bg)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <b>{step.label}</b>
        <span className="badge faint" style={{ color: statusColor(step.status) }}>{STEP_STATUS_LABEL[step.status]}</span>
        {step.stage && <span className="badge faint">{step.stage}</span>}
        {step.startedAt && <span className="ed-stat">开始 {timeText(step.startedAt)}</span>}
        {step.finishedAt && <span className="ed-stat">结束 {timeText(step.finishedAt)}</span>}
      </div>
      {step.progress && <div className="ed-stat" style={{ marginTop: 4 }}>{stepProgressText(step)}</div>}
      {step.result && <div style={{ marginTop: 6, fontSize: 13, whiteSpace: "pre-wrap" }}><b>成果：</b>{step.result}</div>}
      {step.error && <div className="notice error" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>{step.error}</div>}
      {!hasLogs && !step.result && !step.error && step.status === "waiting" && (
        <div className="ed-stat" style={{ marginTop: 6 }}>等待前面的工作完成…</div>
      )}
      {logs?.reasoning && (
        <details style={{ marginTop: 8 }} open={step.status === "running"}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>🧠 思考过程</summary>
          <AutoScrollPre text={logs.reasoning} follow={step.status === "running"} />
        </details>
      )}
      {logs?.prose && (
        <details style={{ marginTop: 8 }} open={step.status === "running"}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>✍️ 正文输出</summary>
          <AutoScrollPre text={logs.prose} follow={step.status === "running"} tall />
        </details>
      )}
      {logs?.info?.length ? (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>过程记录</summary>
          <div style={{ marginTop: 4, fontSize: 12, whiteSpace: "pre-wrap", color: "var(--text-dim)" }}>{logs.info.join("\n")}</div>
        </details>
      ) : null}
    </div>
  );
}

const logStyle = {
  margin: "6px 0 0",
  padding: 8,
  height: 240,
  overflow: "auto",
  whiteSpace: "pre-wrap" as const,
  wordBreak: "break-word" as const,
  fontSize: 12,
  lineHeight: 1.7,
  background: "var(--bg-elev2)",
  borderRadius: 6
};

// 生成正文模块至少占半屏，内容更长时最多到 80vh 再内部滚动，保留运行中自动跟随最新行。
const proseLogStyle = {
  ...logStyle,
  height: "auto",
  minHeight: "50vh",
  maxHeight: "80vh"
};

export default function WorkCenterModal({ onClose }: { onClose: () => void }) {
  const [runs, setRuns] = useState<WorkRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkRun | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [aborting, setAborting] = useState(false);
  const [listLoaded, setListLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    const loadList = async () => {
      try {
        const r = await workApi.list(50);
        if (!active) return;
        setRuns(r.runs);
        setListLoaded(true);
        setError("");
        setSelectedId((prev) => (prev && r.runs.some((x) => x.id === prev) ? prev : (r.runs.find((x) => x.status === "running")?.id ?? r.runs[0]?.id ?? null)));
      } catch (e) {
        if (active) setError((e as Error).message || "读取工作记录失败");
      }
    };
    void loadList();
    const timer = window.setInterval(() => void loadList(), 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    setDetail(null);
    setSelectedStepId(null);
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    const load = async () => {
      try {
        const r = await workApi.get(selectedId);
        if (!active) return;
        setDetail(r.run);
      } catch (e) {
        if (active) setError((e as Error).message || "读取工作详情失败");
      }
    };
    void load();
    if (detail?.status === "running") {
      const timer = window.setInterval(() => void load(), 500);
      return () => { active = false; window.clearInterval(timer); };
    }
    return () => { active = false; };
  }, [selectedId, detail?.status]);

  const activeRuns = runs.filter((r) => r.status === "running");
  const finishedRuns = runs.filter((r) => r.status !== "running");
  const selectedStep = useMemo(() => {
    if (!detail) return null;
    return detail.steps.find((s) => s.id === selectedStepId) ?? null;
  }, [detail, selectedStepId]);

  useEffect(() => {
    if (!detail) return;
    if (selectedStepId && detail.steps.some((s) => s.id === selectedStepId)) return;
    setSelectedStepId((detail.steps.find((s) => s.status === "running") ?? detail.steps[detail.steps.length - 1])?.id ?? null);
  }, [detail, selectedStepId]);

  const abortSelected = async () => {
    if (!detail || aborting) return;
    setAborting(true);
    setError("");
    try {
      await workApi.abort(detail.id);
      const r = await workApi.get(detail.id);
      setDetail(r.run);
    } catch (e) {
      setError((e as Error).message || "中断失败");
    } finally {
      setAborting(false);
    }
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 2000, display: "flex", alignItems: "stretch", justifyContent: "stretch" }}
      onClick={onClose}
    >
      <div
        style={{ width: "100vw", maxWidth: "none", height: "100vh", background: "var(--bg-elev)", display: "flex", flexDirection: "column", overflow: "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
          <b style={{ fontSize: 16 }}>🧭 工作过程</b>
          <span className="ed-stat">{activeRuns.length} 项进行中 · 最近保留 {runs.length} 次</span>
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose}>收起</button>
        </div>
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
          <aside style={{ width: 310, borderRight: "1px solid var(--border)", overflowY: "auto", padding: 10, flexShrink: 0 }}>
            {error && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{error}</div>}
            {!listLoaded && <div className="ed-stat">读取工作记录中…</div>}
            {listLoaded && runs.length === 0 && <div className="ed-stat">还没有工作记录。</div>}
            {activeRuns.length > 0 && (
              <>
                <div className="ed-stat" style={{ marginBottom: 4 }}>进行中</div>
                {activeRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className="btn sm"
                    style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 6, background: selectedId === run.id ? "var(--accent-soft)" : undefined, borderColor: selectedId === run.id ? "var(--accent)" : undefined, overflow: "hidden" }}
                    onClick={() => setSelectedId(run.id)}
                  >
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span className="job-spin" style={{ flexShrink: 0 }} />
                      <b style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{run.label}</b>
                    </div>
                    <div className="ed-stat" style={{ whiteSpace: "normal", marginTop: 3 }}>{runProgressText(run)}</div>
                    <div className="ed-stat" style={{ whiteSpace: "normal", fontFamily: "var(--mono)" }}>{(run.model || "")}{run.model ? " · " : ""}{timeText(run.startedAt)}</div>
                  </button>
                ))}
              </>
            )}
            {finishedRuns.length > 0 && (
              <>
                <div className="ed-stat" style={{ margin: "8px 0 4px" }}>最近完成</div>
                {finishedRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className="btn sm"
                    style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 6, background: selectedId === run.id ? "var(--accent-soft)" : undefined, borderColor: selectedId === run.id ? "var(--accent)" : undefined, overflow: "hidden" }}
                    onClick={() => setSelectedId(run.id)}
                  >
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ width: 7, height: 7, borderRadius: "50%", background: statusColor(run.status), flexShrink: 0 }} />
                      <b style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{run.label}</b>
                      <span className="badge faint" style={{ color: statusColor(run.status), flexShrink: 0 }}>{RUN_STATUS_LABEL[run.status]}</span>
                    </div>
                    <div className="ed-stat" style={{ whiteSpace: "normal", marginTop: 3 }}>{runProgressText(run)}</div>
                    <div className="ed-stat" style={{ whiteSpace: "normal", fontFamily: "var(--mono)" }}>{(run.model || "")}{run.model ? " · " : ""}{timeText(run.finishedAt ?? run.startedAt)}</div>
                  </button>
                ))}
              </>
            )}
          </aside>
          <main style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 16 }}>
            {!detail && <div className="ed-stat">选择左侧工作查看步骤、成果与流式输出。</div>}
            {detail && (
              <>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 260 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <h3 style={{ fontSize: 17 }}>{detail.label}</h3>
                      <span className="badge faint" style={{ color: statusColor(detail.status) }}>{RUN_STATUS_LABEL[detail.status]}</span>
                      <span className="badge faint">{detail.kind}</span>
                    </div>
                    <div className="ed-stat" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>
                      {detail.model || "—"} · 开始 {timeText(detail.startedAt)}{detail.finishedAt ? ` · 结束 ${timeText(detail.finishedAt)}` : ""}
                    </div>
                    {detail.result && <div style={{ marginTop: 8, fontSize: 13, whiteSpace: "pre-wrap" }}><b>成果：</b>{detail.result}</div>}
                    {detail.error && <div className="notice error" style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{detail.error}</div>}
                  </div>
                  {detail.status === "running" && (
                    <button className="btn sm" disabled={aborting} onClick={() => void abortSelected()}>{aborting ? "中断中…" : "⏹ 中断"}</button>
                  )}
                </div>

                <div style={{ marginTop: 14 }}>
                  <div className="ed-stat" style={{ marginBottom: 6 }}>工作进度（{detail.steps.length} 步）</div>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead>
                      <tr style={{ color: "var(--text-faint)", textAlign: "left" }}>
                        <th style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>工作</th>
                        <th style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)", width: 90 }}>状态</th>
                        <th style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)", width: 110 }}>进度</th>
                        <th style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>成果 / 说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.steps.map((step) => (
                        <tr
                          key={step.id}
                          style={{ cursor: "pointer", background: selectedStepId === step.id ? "var(--accent-soft)" : undefined }}
                          onClick={() => setSelectedStepId(step.id)}
                        >
                          <td style={{ padding: "7px 8px", borderBottom: "1px solid var(--border)" }}>
                            {step.stage && <span className="tag" style={{ marginRight: 6 }}>{step.stage}</span>}
                            {step.label}
                          </td>
                          <td style={{ padding: "7px 8px", borderBottom: "1px solid var(--border)", color: statusColor(step.status), fontWeight: 600 }}>
                            {step.status === "running" && <span className="job-spin" style={{ marginRight: 5 }} />}
                            {STEP_STATUS_LABEL[step.status]}
                          </td>
                          <td style={{ padding: "7px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-dim)" }}>{stepProgressText(step)}</td>
                          <td style={{ padding: "7px 8px", borderBottom: "1px solid var(--border)", color: step.error ? "var(--red)" : "var(--text-dim)" }}>
                            {step.error || step.result || (step.status === "waiting" ? "等待" : "")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {selectedStep ? <StepDetail step={selectedStep} /> : <div className="ed-stat" style={{ marginTop: 10 }}>点击表格中的工作项查看详情、成果和实时输出。</div>}
                </div>
              </>
            )}
          </main>
        </div>
      </div>
    </div>,
    document.body
  );
}
