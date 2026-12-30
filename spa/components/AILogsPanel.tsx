import { useCallback, useEffect, useState } from "react";
import { aiLogsApi, type AILogRecord, type AILogSummary } from "../api/client";

const WORKFLOW_LABEL: Record<string, string> = {
  material: "资料分析",
  planner: "规划 / 定稿归纳",
  chapterOutline: "章纲 / 细纲",
  writer: "成章",
  polisher: "润色 / 文字与剧情复核",
  deai: "去AI味 · 检测",
  deaiRevise: "去AI味 · 改写",
  storyReview: "文字与剧情复核（旧）",
  assistant: "AI 辅助",
  "": "—"
};

const RANGES: { label: string; ms: number }[] = [
  { label: "全部", ms: 0 },
  { label: "最近 1 小时", ms: 60 * 60 * 1000 },
  { label: "最近 24 小时", ms: 24 * 60 * 60 * 1000 },
  { label: "最近 7 天", ms: 7 * 24 * 60 * 60 * 1000 }
];

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}
const fmtNum = (n?: number) => (n === undefined ? "—" : n.toLocaleString("zh-CN"));
const fmtSec = (ms: number) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`);

/**
 * AI 请求日志（token 消耗统计）：
 * - 每次 AI 请求一行：时间 / 工作流 / 模型 / 提供方 / 输入·输出·总 token / 耗时 / 吞吐(tok/s) / 成败。
 * - 顶部汇总：请求数、成功/失败、token 合计、平均输出吞吐。
 * - 数据来自 GET /api/ai-logs（服务端 <DATA_DIR>/ai-usage.jsonl，20MB 轮转，最多保留 5000 行）。
 */
export default function AILogsPanel() {
  const [records, setRecords] = useState<AILogRecord[]>([]);
  const [summary, setSummary] = useState<AILogSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [workflow, setWorkflow] = useState("");
  const [range, setRange] = useState(0);
  const [limit, setLimit] = useState(200);
  const [auto, setAuto] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const since = range > 0 ? Date.now() - range : undefined;
      const r = await aiLogsApi.list({ limit, workflow: workflow || undefined, since });
      setRecords(r.records ?? []);
      setSummary(r.summary ?? null);
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [limit, workflow, range]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!auto) return;
    const t = window.setInterval(() => void load(true), 5000);
    return () => window.clearInterval(t);
  }, [auto, load]);

  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="card-title" style={{ marginBottom: 6 }}>
        📊 AI 消耗日志（token 统计）
        <span style={{ flex: 1 }} />
        <label style={{ fontSize: 12, color: "var(--text-dim)", display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 400 }}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          自动刷新（5s）
        </label>
      </div>
      <div className="card-sub" style={{ fontSize: 12, marginBottom: 10 }}>
        每次 AI 请求记一行：工作流、模型、输入/输出 token、耗时与输出吞吐（tok/s）。日志只记录用量与错误摘要，不记录正文内容；按 20MB 轮转保留最近 5000 行。
      </div>

      <div className="ailog-toolbar">
        <span style={{ fontSize: 12, color: "var(--text-dim)" }}>工作流</span>
        <select value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
          <option value="">全部</option>
          {Object.entries(WORKFLOW_LABEL).filter(([k]) => k).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span style={{ fontSize: 12, color: "var(--text-dim)" }}>时间</span>
        <select value={range} onChange={(e) => setRange(Number(e.target.value))}>
          {RANGES.map((r) => <option key={r.label} value={r.ms}>{r.label}</option>)}
        </select>
        <span style={{ fontSize: 12, color: "var(--text-dim)" }}>条数</span>
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
          {[100, 200, 500, 2000].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button className="btn sm" onClick={() => void load()} disabled={loading}>{loading ? "读取中…" : "🔄 刷新"}</button>
        <span style={{ flex: 1 }} />
        {err && <span style={{ color: "var(--red)", fontSize: 12 }}>{err}</span>}
      </div>

      {summary && (
        <div className="ailog-summary">
          <span>请求 <b>{summary.calls}</b> 次（成功 {summary.ok} / 失败 {summary.failed}）</span>
          <span>输入 token <b>{fmtNum(summary.promptTokens)}</b></span>
          <span>输出 token <b>{fmtNum(summary.completionTokens)}</b></span>
          <span>总 token <b>{fmtNum(summary.totalTokens)}</b></span>
          {summary.reasoningTokens > 0 && <span>推理 token <b>{fmtNum(summary.reasoningTokens)}</b></span>}
          {summary.cachedTokens > 0 && <span>缓存命中输入 <b>{fmtNum(summary.cachedTokens)}</b></span>}
          <span>总耗时 <b>{fmtSec(summary.totalMs)}</b></span>
          <span>输出吞吐 <b>{summary.tps}</b> tok/s</span>
        </div>
      )}

      <div className="ailog-wrap">
        <table className="ailog-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>工作流</th>
              <th>模型</th>
              <th>提供方</th>
              <th className="num">输入</th>
              <th className="num">输出</th>
              <th className="num">总</th>
              <th className="num">耗时</th>
              <th className="num">吞吐 tok/s</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            {records.length === 0 && (
              <tr><td colSpan={10} style={{ color: "var(--text-faint)" }}>暂无记录（每完成一次 AI 请求后会出现一行）</td></tr>
            )}
            {records.map((r, i) => (
              <tr key={`${r.ts}-${i}`}>
                <td style={{ whiteSpace: "nowrap" }}>{fmtTime(r.ts)}</td>
                <td>{WORKFLOW_LABEL[r.workflow] ?? r.workflow ?? "—"}</td>
                <td>{r.model}</td>
                <td>{r.provider}</td>
                <td className="num">{fmtNum(r.promptTokens)}</td>
                <td className="num">{fmtNum(r.completionTokens)}</td>
                <td className="num">{fmtNum(r.totalTokens)}</td>
                <td className="num">{fmtSec(r.durationMs)}</td>
                <td className="num">{r.ok && r.tps !== undefined ? r.tps : "—"}</td>
                <td>
                  {r.ok ? (
                    <span className="ok">成功</span>
                  ) : (
                    <>
                      <span className="fail">{r.aborted ? "已中断" : "失败"}</span>
                      {r.error && <span className="sub" title={r.error}>{r.error.slice(0, 60)}</span>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
