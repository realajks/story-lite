"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { storyReviewApi } from "../api/client";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import { SelectableDiff } from "./PolishDiff";
import { applySelectedDiffBlocks, buildSelectableDiff } from "../lib/polishDiff";
import type {
  StoryReviewCategory,
  StoryReviewFailureStage,
  StoryReviewIssue,
  StoryReviewRevision,
  StoryReviewSeverity,
  StoryReviewView
} from "../types";

const CATEGORY_LABEL: Record<StoryReviewCategory, string> = {
  event_coverage: "事件覆盖",
  causality: "因果衔接",
  motivation: "人物动机",
  pov: "POV 连续",
  emotion_arc: "情绪弧线",
  scene_transition: "场景转场",
  scene_pacing: "场景与节奏",
  ending: "结尾落点（本章承诺）",
  ex_post_emotion: "事后旁白总结情绪",
  ai_flavor: "AI味/套路化表达",
  weak_hook: "章尾钩子软弱（追读牵引）",
  other: "其他"
};

const SEVERITY_LABEL: Record<StoryReviewSeverity, string> = {
  critical: "严重",
  major: "重要",
  minor: "一般",
  suggestion: "建议"
};

const FAILURE_STAGE_LABEL: Record<StoryReviewFailureStage, string> = {
  schema: "结果格式不符合约定",
  parse: "模型输出不是合法 JSON",
  location: "引用定位校验失败",
  request: "模型请求失败",
  no_content: "本章没有正文",
  disabled: "「润色 / 文字与剧情复核」工作流已关闭",
  model_unavailable: "复核模型不可用",
  other: "其他原因"
};

const TOXIC_CATEGORIES = new Set<StoryReviewCategory>(["ex_post_emotion", "ai_flavor", "weak_hook"]);

function locationText(issue: StoryReviewIssue): string {
  const parts: string[] = [];
  if (issue.paragraph_index) parts.push(`第 ${issue.paragraph_index} 段`);
  if (issue.quote) parts.push(`“${issue.quote}”`);
  if (issue.shot_id) parts.push(`分镜 ${issue.shot_id}`);
  if (issue.scene_index) parts.push(`场景 ${issue.scene_index}`);
  return parts.join(" · ");
}

export default function StoryReviewPanel({
  storyId,
  chapterId,
  enabled,
  hasContent,
  refreshKey,
  style,
  onBeforeRun,
  onBeforeRevision,
  onRevisionApplied
}: {
  storyId: string;
  chapterId: string;
  enabled: boolean;
  hasContent: boolean;
  refreshKey?: number | string;
  style?: string;
  onBeforeRun?: () => Promise<boolean>;
  /**
   * 修订前检查/保存：返回 saved=true 表示刚刚保存了未落盘的正文改动
   * （正文版本变化后复核报告即过期，本次修订应中止并提示先重新复核）。
   */
  onBeforeRevision?: () => Promise<{ ok: boolean; saved?: boolean; message?: string }>;
  onRevisionApplied?: (result: { revised: string; note: string; word_count: number; updated_at: number }) => void | Promise<void>;
}) {
  const [view, setView] = useState<StoryReviewView>({ report: null, stale: false });
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [reportRefresh, setReportRefresh] = useState(0);
  const [revising, setRevising] = useState(false);
  const [applying, setApplying] = useState(false);
  const [revision, setRevision] = useState<StoryReviewRevision | null>(null);
  const [revisionError, setRevisionError] = useState("");
  const [revisionNotice, setRevisionNotice] = useState("");
  const [selectedAccepted, setSelectedAccepted] = useState<Record<string, boolean>>({});
  const requestSeq = useRef(0);
  const jobs = useJobs();
  const busy = jobBusy(jobs, { storyId, chapterId, kind: "story_review" });
  const reviewJobRunning = jobs.some((j) => j.kind === "story_review" && j.storyId === storyId && j.chapterId === chapterId);
  // 只认本次「按复核报告修改润色」任务；同章的润色/定稿归纳也是 kind=polish，但 action 不同
  const revisionJob = jobs.find(
    (j) => j.kind === "polish" && j.action === "review_revise" && j.storyId === storyId && j.chapterId === chapterId
  );
  const revisionModel = revisionJob?.model || "";
  const revisionRunning = revising || Boolean(revisionJob);

  useEffect(() => {
    setRevision(null);
    setRevisionError("");
    setRevisionNotice("");
    setLoadError("");
    setActionMessage("");
  }, [chapterId]);

  const loadPendingRevision = useCallback(async () => {
    try {
      const r = await storyReviewApi.pendingRevision(chapterId);
      if (r.result) setRevision(r.result);
    } catch {
      /* 忽略：不阻断复核面板 */
    }
  }, [chapterId]);

  useEffect(() => {
    void loadPendingRevision();
  }, [chapterId, loadPendingRevision]);

  // 后台复核/修订结束后补拉最新状态（用户切页后返回）
  useJobEndRefresh(reviewJobRunning && !running, () => setReportRefresh((v) => v + 1));
  useJobEndRefresh(Boolean(revisionJob) && !revising, loadPendingRevision);

  useEffect(() => {
    if (running) return;
    let active = true;
    const seq = ++requestSeq.current;
    setLoading(true);
    void storyReviewApi.get(chapterId).then((next) => {
      if (active && seq === requestSeq.current) {
        setView(next);
        setLoadError("");
      }
    }).catch((e) => {
      if (active && seq === requestSeq.current) setLoadError((e as Error).message || "读取复核报告失败");
    }).finally(() => {
      if (active && seq === requestSeq.current) setLoading(false);
    });
    return () => { active = false; };
  }, [chapterId, refreshKey, reportRefresh, running]);

  // 本面板发起复核/修订时，立即刷新顶部任务条，并在任务期间加快轮询（0.5s），
  // 让「按复核修订 · 模型」尽早出现；其它任务忙碌时也加快轮询，结束后尽快恢复按钮状态。
  useEffect(() => {
    if (!running && !revising && !busy) return;
    refreshJobs();
    const timer = window.setInterval(() => refreshJobs(), 500);
    return () => window.clearInterval(timer);
  }, [running, revising, busy]);

  const run = async () => {
    if (running || revising || applying || busy || !enabled || !hasContent) return;
    setRunning(true);
    setRevision(null);
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
    setActionMessage("");
    setRevisionNotice("");
    try {
      if (onBeforeRun && !(await onBeforeRun())) return;
      const seq = ++requestSeq.current;
      const next = await storyReviewApi.run(chapterId);
      if (seq === requestSeq.current) {
        setView(next);
      }
    } catch (e) {
      setActionMessage((e as Error).message || "复核未完成；正文未被修改。");
    } finally {
      setRunning(false);
      refreshJobs();
    }
  };

  const report = view.report;
  const score = report?.score;
  const scan = report?.toxic_scan;
  const revisionDisabled = !enabled || !hasContent || loading || running || busy || revisionRunning || applying ||
    view.stale || report?.status !== "completed";
  const revisionTitle = !enabled
    ? "「润色 / 文字与剧情复核」工作流已关闭"
    : !hasContent
      ? "本章还没有正文"
      : revisionRunning
        ? `正在生成修订稿${revisionModel ? `（${revisionModel}）` : ""}，请等待完成`
        : applying
          ? "正在应用修订，请等待完成"
          : view.stale
            ? "报告已过期，请先重新复核"
            : report?.status !== "completed"
              ? "请先完成复核"
              : busy
                ? "有 AI 任务正在进行中，请等待完成"
                : "按当前复核报告生成修订稿；先显示对照，应用前不会覆盖正文";

  const requestRevision = async () => {
    if (revisionDisabled || !report || report.status !== "completed") return;
    if (!window.confirm(
      "将调用「润色 / 文字与剧情复核」模型，按当前复核报告生成修订稿。\n\n" +
      "先生成修订对照，只有你点击「全部接受」才会覆盖正文；旧稿会自动留档。\n\n" +
      "继续？"
    )) return;
    setRevising(true);
    setActionMessage("");
    setRevisionNotice("");
    setRevisionError("");
    setRevision(null);
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
    try {
      if (onBeforeRevision) {
        const pre = await onBeforeRevision();
        if (!pre.ok) {
          setActionMessage(pre.message || "保存当前正文失败，已取消修订。");
          setReportRefresh((v) => v + 1);
          return;
        }
        if (pre.saved) {
          setActionMessage("正文有未保存的修改，已先保存；复核报告已过期，请先重新复核，再按报告修改正文。");
          setReportRefresh((v) => v + 1);
          return;
        }
      }
      const next = await storyReviewApi.revise(chapterId, style || undefined);
      setRevision(next);
      setSelectedAccepted({});
    } catch (e) {
      // 保留错误提示（不要被随后刷新报告的 GET 清空）；同时刷新报告以反映过期状态
      setActionMessage((e as Error).message || "生成修订稿失败，正文未被修改。");
      setReportRefresh((v) => v + 1);
    } finally {
      setRevising(false);
      refreshJobs();
    }
  };

  const discardRevision = () => {
    setRevision(null);
    setRevisionError("");
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
  };

  const revisionDiff = useMemo(
    () => (revision ? buildSelectableDiff(revision.original, revision.revised) : null),
    [revision]
  );

  const revisionAcceptedCount = useMemo(() => {
    if (!revisionDiff) return 0;
    return revisionDiff.blocks.filter((b) => b.kind !== "same" && selectedAccepted[b.id] !== false).length;
  }, [revisionDiff, selectedAccepted]);

  const selectedContent = useMemo(() => {
    if (!revisionDiff) return "";
    return applySelectedDiffBlocks(revisionDiff, selectedAccepted);
  }, [revisionDiff, selectedAccepted]);

  const applyRevision = async () => {
    if (!revision || applying) return;
    setApplying(true);
    setRevisionError("");
    let result: { ok: boolean; backed_up: boolean; content: string; updated_at: number; word_count: number };
    try {
      result = await storyReviewApi.applyRevision(chapterId, {
        content: selectedContent,
        expected_updated_at: revision.content_updated_at,
        expected_reviewed_at: revision.review_reviewed_at
      });
    } catch (e) {
      setRevisionError((e as Error).message || "应用修订失败，正文未被修改。");
      setReportRefresh((v) => v + 1);
      setApplying(false);
      return;
    }
    setRevision(null);
    setActionMessage("");
    setRevisionNotice(`已应用修订（旧稿已自动留档），当前约 ${result.word_count} 字。复核报告现在已过期，请重新复核获取新评分。`);
    setReportRefresh((v) => v + 1);
    try {
      await onRevisionApplied?.({
        revised: selectedContent,
        note: revision.note,
        word_count: result.word_count,
        updated_at: result.updated_at
      });
    } catch (e) {
      setActionMessage((e as Error).message || "修订已保存，但当前页面刷新失败，请手动刷新。");
    } finally {
      setApplying(false);
      refreshJobs();
    }
  };

  const disabled = loading || running || revising || applying || busy || !enabled || !hasContent;
  const statusText = !report
    ? "未复核"
    : view.stale
      ? "报告已过期"
      : report.status === "incomplete"
        ? "复核未完成"
        : "复核完成 · 只读报告";
  const connectorAllowed = score?.toxic.mechanical_connectors.allowed_hits;
  const scoring = report?.scoring;
  const severity = scoring?.severity ?? { critical: 10, major: 6, minor: 3, suggestion: 1 };
  const totalMax = score ? score.existing.max + score.toxic.max : 100;
  const scanAllow = scoring?.scan_allowed_per_1000 ?? 2;
  const scanPenalty = scoring?.scan_penalty_per_excess ?? 2;

  return (
    <>
      <div className="card" style={{ marginBottom: 8 }}>
        <div className="card-title" style={{ fontSize: 13 }}>
          🧭 文字与剧情复核
          <span className={`badge ${view.stale ? "draft" : report?.status === "completed" ? "confirmed" : "faint"}`}>{statusText}</span>
          <span style={{ flex: 1 }} />
          <button
            className="btn sm primary"
            disabled={disabled}
            onClick={() => void run()}
            title={!enabled
              ? "请在 AI 设置中启用「润色 / 文字与剧情复核」工作流"
              : !hasContent
                ? "本章还没有正文"
                : busy && !running
                  ? "有 AI 任务正在进行中，请等待完成"
                  : "手动生成只读文字与剧情复核报告，不修改正文"}
          >
            {running ? "复核中…" : busy ? "有 AI 任务运行中" : report ? "重新复核" : "手动复核"}
          </button>
        </div>
        <div className="card-sub" style={{ fontSize: 12 }}>
          对照当前正文与写作上下文检查剧情、因果、人物、视角、情绪和场景，并按当前默认润色要求逐句扫描 AI 味与三类毒瘤；仅生成只读报告。评分与词频由系统计算，不额外消耗模型输出。
        </div>

        {loading && <div className="ed-stat">读取复核报告中…</div>}
        {!enabled && <div className="notice warn" style={{ marginTop: 6 }}>「润色 / 文字与剧情复核」工作流已关闭；可在 AI 设置中启用。</div>}
        {loadError && <div className="notice error" style={{ marginTop: 6, whiteSpace: "pre-line" }}>读取复核报告失败：{loadError}</div>}
        {actionMessage && (
          <div className="notice warn" role="alert" style={{ marginTop: 6, whiteSpace: "pre-line" }}>{actionMessage}</div>
        )}
        {reviewJobRunning && !running && (
          <div className="notice info" style={{ marginTop: 6 }}>复核正在后台运行，完成后会自动刷新报告。</div>
        )}
        {revisionNotice && (
          <div className="notice" style={{ marginTop: 6, borderColor: "var(--green)", color: "var(--text)" }}>✅ {revisionNotice}</div>
        )}
        {report?.status === "incomplete" && (
          <div className="notice warn" style={{ marginTop: 6 }}>
            <div>
              <b>复核未完成</b>
              {report.failure_stage ? ` · ${FAILURE_STAGE_LABEL[report.failure_stage]}` : ""}
            </div>
            <div style={{ whiteSpace: "pre-line", marginTop: 4 }}>{report.failure_reason || "未生成有效报告。"}</div>
            <div style={{ marginTop: 4, fontSize: 12 }}>正文未被修改；可修正问题后重新复核。</div>
            {report.validation_errors?.length ? (
              <details style={{ marginTop: 6 }}>
                <summary style={{ cursor: "pointer", fontSize: 12 }}>校验明细（{report.validation_errors.length} 项）</summary>
                <ul style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12 }}>
                  {report.validation_errors.map((item, index) => <li key={index} style={{ marginTop: 2 }}>{item}</li>)}
                </ul>
              </details>
            ) : null}
            {report.raw_output ? (
              <details style={{ marginTop: 6 }}>
                <summary style={{ cursor: "pointer", fontSize: 12 }}>
                  模型原始输出{report.raw_output_truncated ? "（已截断至 20000 字符）" : ""}
                </summary>
                <pre style={{ marginTop: 4, maxHeight: 260, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 11, background: "rgba(0,0,0,.04)", padding: 8, borderRadius: 6 }}>{report.raw_output}</pre>
              </details>
            ) : null}
          </div>
        )}

        {report?.status === "completed" && score && (
          <div style={{ marginTop: 8, padding: 8, border: "1px solid var(--border)", borderRadius: 6, background: "rgba(0,0,0,.02)" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 18 }}>综合评分 {score.total}<span style={{ fontSize: 12, fontWeight: 400 }}>/{totalMax}</span></b>
              <span className="badge faint">现有叙事 {score.existing.score}/{score.existing.max}</span>
              <span className="badge faint">三毒瘤 {score.toxic.score}/{score.toxic.max}</span>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
             现有问题 {score.existing.issue_count} 条（扣 {score.existing.deduction}）·
              事后旁白 {score.toxic.ex_post_emotion.score}/{score.toxic.ex_post_emotion.max}（{score.toxic.ex_post_emotion.issue_count} 条）·
              AI味/机械表达 {score.toxic.mechanical_connectors.score}/{score.toxic.mechanical_connectors.max}（扫描允许 {score.toxic.mechanical_connectors.allowed_hits} 次，命中 {score.toxic.mechanical_connectors.total_hits} 次，扣 {score.toxic.mechanical_connectors.deduction}；AI味条目 {score.toxic.mechanical_connectors.ai_flavor_issue_count ?? 0} 条）·
              章尾钩子 {score.toxic.weak_hook.score}/{score.toxic.weak_hook.max}
            </div>
            <details style={{ marginTop: 4, fontSize: 12 }}>
              <summary style={{ cursor: "pointer" }}>评分规则</summary>
              <div style={{ color: "var(--text-dim)", marginTop: 3, lineHeight: 1.7 }}>
                现有叙事 {score.existing.max} 分：严重 -{severity.critical} / 重要 -{severity.major} / 一般 -{severity.minor} / 建议 -{severity.suggestion}，扣完为止。<br />
                三毒瘤 {score.toxic.max} 分：事后旁白 {score.toxic.ex_post_emotion.max} 分（同权重）；AI味/机械表达 {score.toxic.mechanical_connectors.max} 分（扫描每千字允许 {scanAllow} 次、超出每次 -{scanPenalty}，AI味条目按同权重扣分，合并封顶 -{score.toxic.mechanical_connectors.max}）；章尾钩子 {score.toxic.weak_hook.max} 分（同权重）。<br />
                总分 = 现有叙事分 + 三毒瘤分，满分 {totalMax}；仅用于快速定位，不替代作者判断。评分标准来自「文字与剧情复核」skill 的检测标准，本条报告按生成时的标准快照展示。
              </div>
            </details>
            {scan && (
              <details style={{ marginTop: 4, fontSize: 12 }}>
                <summary style={{ cursor: "pointer" }}>
                  AI味/机械表达扫描：命中 {scan.total_connector_hits} 次 / 每千字 {scan.hits_per_1000.toFixed(2)} 次
                  {connectorAllowed !== undefined ? `（允许 ${connectorAllowed} 次）` : ""}
                </summary>
                <div style={{ marginTop: 4, color: "var(--text-dim)" }}>
                  {scan.words.length
                    ? `词频：${scan.words.map((w) => `${w.word}×${w.count}`).join("、")}`
                    : "未命中高频连接词/AI副词（含对话）。"}
                </div>
                {scan.examples.length > 0 && (
                  <ul style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12 }}>
                    {scan.examples.map((e, i) => (
                      <li key={i} style={{ marginTop: 2 }}>第 {e.paragraph_index} 段第 {e.sentence_index} 句：{e.text}</li>
                    ))}
                  </ul>
                )}
              </details>
            )}
          </div>
        )}

        {report?.status === "completed" && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <button
              className="btn sm primary"
              disabled={revisionDisabled}
              title={revisionTitle}
              onClick={() => void requestRevision()}
            >
              {revisionRunning ? "生成修订稿中…" : "🛠 按复核报告修改润色"}
            </button>
            {revisionRunning && (
              <span className="notice info" style={{ margin: "0", padding: "4px 8px", fontSize: 12 }}>
                {revisionModel ? `正在用 ${revisionModel} 生成修订稿…` : "正在生成修订稿…"}（见顶部工具栏；期间不可重复点击）
              </span>
            )}
            {!revisionRunning && !view.stale && (
              <span className="ed-stat">
                {busy ? "有 AI 任务进行中，完成后可复核或修订。" : "先生成对照预览，确认后才覆盖正文；旧稿留档。"}
              </span>
            )}
            {view.stale && <span className="ed-stat">报告已过期，请先重新复核。</span>}
          </div>
        )}

        {report?.status === "completed" && (
          <details style={{ marginTop: 8, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 8px" }}>
            <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>
              {report.issues.length > 0 ? `查看详细检查结果（${report.issues.length} 条问题）` : "查看详细检查结果（本次未报告问题）"}
            </summary>
            {report.issues.length === 0 && !view.stale && (
              <div className="ed-stat" style={{ marginTop: 6 }}>本次未报告具体问题；这不等于质量验证通过。</div>
            )}
            {report.issues.length > 0 && (
              <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                {report.issues.map((issue) => (
                  <article key={issue.id} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: 8 }}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <b>{CATEGORY_LABEL[issue.category]}</b>
                      {TOXIC_CATEGORIES.has(issue.category) && <span className="badge draft">三毒瘤</span>}
                      <span className="badge faint">{SEVERITY_LABEL[issue.severity]}</span>
                      <span className="ed-stat">置信度 {Math.round(issue.confidence * 100)}%</span>
                    </div>
                    {locationText(issue) && <div style={{ fontSize: 12, marginTop: 4, color: "var(--text-dim)" }}>{locationText(issue)}</div>}
                    <div style={{ fontSize: 12, marginTop: 4 }}><b>对应来源：</b>{issue.source_field}</div>
                    <div style={{ fontSize: 12, marginTop: 4 }}><b>原因：</b>{issue.reason}</div>
                    <div style={{ fontSize: 12, marginTop: 4 }}><b>建议：</b>{issue.suggestion}</div>
                  </article>
                ))}
              </div>
            )}
          </details>
        )}
        {report && <div className="ed-stat" style={{ marginTop: 6 }}>报告时间：{new Date(report.reviewed_at).toLocaleString("zh-CN")}</div>}
      </div>

      {revision && (
        <div className="modal-mask" style={{ position: "fixed", inset: 0, background: "var(--modal-mask, rgba(0,0,0,.45))", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}>
          <div className="card" style={{ width: 980, maxWidth: "96vw", maxHeight: "92vh", overflow: "auto", padding: 16 }}>
            <div className="card-title">🛠 按复核报告修改润色 · 对照预览</div>
            {revision.note && <div className="notice info" style={{ marginTop: 6, whiteSpace: "pre-line" }}>修订说明：{revision.note}</div>}
            {revisionDiff && (
              <SelectableDiff
                result={revisionDiff}
                accepted={selectedAccepted}
                onToggle={(id, next) => setSelectedAccepted((m) => ({ ...m, [id]: next }))}
                disabled={applying}
              />
            )}
            {revisionDiff && revisionDiff.changedBlocks > 0 && (
              <div className="ed-stat" style={{ marginTop: 4 }}>
                已选 {revisionAcceptedCount} / {revisionDiff.changedBlocks} 处修改；未勾选的段落保留原文。
              </div>
            )}
            {revisionError && <div className="notice error" style={{ marginTop: 8 }}>{revisionError}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn" disabled={applying} onClick={discardRevision}>放弃润色</button>
              <button
                className="btn primary"
                disabled={applying || !revisionDiff || revisionDiff.changedBlocks === 0 || revisionAcceptedCount === 0}
                onClick={() => void applyRevision()}
                title={revisionDiff?.changedBlocks === 0 ? "本次修订没有改动正文" : revisionAcceptedCount === 0 ? "没有勾选任何修改" : "应用所勾选的修改并覆盖正文；旧稿自动留档"}
              >
                {applying ? "应用中…" : "全部接受"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
