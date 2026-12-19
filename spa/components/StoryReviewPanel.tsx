"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { storyReviewApi } from "../api/client";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import { SelectableDiff } from "./PolishDiff";
import StoryReviewAnnotated from "./StoryReviewAnnotated";
import StoryReviewIssueGroups from "./StoryReviewIssueGroups";
import RevisionEditArea from "./RevisionEditArea";
import { applySelectedDiffBlocks, buildSelectableDiff } from "../lib/polishDiff";
import {
  STORY_REVIEW_CATEGORY_LABEL as CATEGORY_LABEL,
  STORY_REVIEW_SEVERITY_LABEL as SEVERITY_LABEL
} from "../lib/storyReviewLabels";
import type {
  StoryReviewAutoHistory,
  StoryReviewCategory,
  StoryReviewFailureStage,
  StoryReviewIssue,
  StoryReviewRevision,
  StoryReviewView
} from "../types";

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

function autoVersionLabel(round: number): string {
  return round === 0 ? "原稿" : `第 ${round} 轮修订后`;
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
  const [revisionKind, setRevisionKind] = useState<"manual" | "auto">("manual");
  const [revisionEditMode, setRevisionEditMode] = useState<"edit" | "blocks">("edit");
  const [editedContent, setEditedContent] = useState("");
  const [revisionError, setRevisionError] = useState("");
  const [revisionNotice, setRevisionNotice] = useState("");
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoNotice, setAutoNotice] = useState<{ message: string; reached: boolean } | null>(null);
  const [autoHistory, setAutoHistory] = useState<StoryReviewAutoHistory | null>(null);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [annotatedContent, setAnnotatedContent] = useState("");
  const [selectedAccepted, setSelectedAccepted] = useState<Record<string, boolean>>({});
  const requestSeq = useRef(0);
  const jobs = useJobs();
  const busy = jobBusy(jobs, { storyId, chapterId, kind: "story_review" });
  const storyReviewJobs = jobs.filter((j) => j.kind === "story_review" && j.storyId === storyId && j.chapterId === chapterId);
  const autoJob = storyReviewJobs.find((j) => j.action === "auto_fix");
  const autoJobRunning = Boolean(autoJob);
  const autoActive = autoRunning || autoJobRunning;
  const reviewJobRunning = storyReviewJobs.some((j) => j.action !== "auto_fix");
  // 只认本次「按复核报告修改润色」任务；同章的润色/定稿归纳也是 kind=polish，但 action 不同
  const revisionJob = jobs.find(
    (j) => j.kind === "polish" && j.action === "review_revise" && j.storyId === storyId && j.chapterId === chapterId
  );
  const revisionModel = revisionJob?.model || "";
  const revisionRunning = revising || Boolean(revisionJob);

  const showRevision = useCallback((next: StoryReviewRevision | null, kind: "manual" | "auto" = "manual") => {
    setRevision(next);
    setRevisionKind(kind);
    setEditedContent(next?.revised ?? "");
    setRevisionEditMode("edit");
    setSelectedAccepted({});
    setRevisionError("");
  }, []);

  useEffect(() => {
    showRevision(null);
    setRevisionError("");
    setRevisionNotice("");
    setAutoRunning(false);
    setAutoNotice(null);
    setAutoHistory(null);
    setAnnotationsOpen(false);
    setAnnotatedContent("");
    setLoadError("");
    setActionMessage("");
  }, [chapterId, showRevision]);

  const loadPendingRevision = useCallback(async () => {
    try {
      const r = await storyReviewApi.pendingRevision(chapterId);
      if (r.result) showRevision(r.result, "manual");
    } catch {
      /* 忽略：不阻断复核面板 */
    }
  }, [chapterId, showRevision]);

  const loadAutoHistory = useCallback(async () => {
    try {
      const r = await storyReviewApi.autoHistory(chapterId);
      setAutoHistory(r.history);
    } catch {
      /* 忽略：不阻断复核面板 */
    }
  }, [chapterId]);

  useEffect(() => {
    void loadPendingRevision();
  }, [chapterId, loadPendingRevision]);

  useEffect(() => {
    void loadAutoHistory();
  }, [chapterId, loadAutoHistory]);

  // 后台复核/修订结束后补拉最新状态（用户切页后返回）
  useJobEndRefresh(reviewJobRunning && !running, () => setReportRefresh((v) => v + 1));
  useJobEndRefresh(Boolean(revisionJob) && !revising, loadPendingRevision);
  useJobEndRefresh(autoJobRunning && !autoRunning, () => {
    setReportRefresh((v) => v + 1);
    void loadAutoHistory();
  });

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
    if (!running && !revising && !autoRunning && !busy) return;
    refreshJobs();
    const timer = window.setInterval(() => refreshJobs(), 500);
    return () => window.clearInterval(timer);
  }, [running, revising, autoRunning, busy]);

  const run = async () => {
    if (running || revising || applying || autoRunning || busy || !enabled || !hasContent) return;
    setRunning(true);
    setRevision(null);
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
    setActionMessage("");
    setRevisionNotice("");
    setAutoNotice(null);
    try {
      if (onBeforeRun && !(await onBeforeRun())) return;
      const seq = ++requestSeq.current;
      const next = await storyReviewApi.run(chapterId);
      if (seq === requestSeq.current) {
        setView(next);
        if (next.report?.status === "completed" && !next.stale) setAnnotationsOpen(true);
      }
    } catch (e) {
      setActionMessage((e as Error).message || "复核未完成；正文未被修改。");
    } finally {
      setRunning(false);
      refreshJobs();
    }
  };

  const runAuto = async () => {
    if (running || revising || applying || autoRunning || busy || !enabled || !hasContent) return;
    if (!window.confirm(
      "将自动执行「复核 → 按报告修订并写回正文 → 再复核」，直到综合评分达到 85 分或达到 6 轮上限。\n\n" +
      "每一轮修订都会直接覆盖正文，旧稿会自动留档（content.json.legacy-<时间>）；每版评分与发现的问题都会记录。\n" +
      "如果 6 轮后仍未达到 85 分，会先回到评分最高的那一版，再只把原稿第一轮发现的问题合并做一次统一总修订；总修订后评分低于最高分则回退最高分版本。\n\n" +
      "期间请勿在编辑器手动修改正文。继续？"
    )) return;
    setAutoRunning(true);
    showRevision(null);
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
    setActionMessage("");
    setRevisionNotice("");
    setAutoNotice(null);
    setAutoHistory(null);
    try {
      if (onBeforeRun && !(await onBeforeRun())) return;
      let beforeContent = "";
      try {
        const res = await fetch(`/api/chapters/${chapterId}/content`);
        if (res.ok) {
          const data = await res.json() as { user_version?: string; ai_draft?: string };
          beforeContent = data.user_version || data.ai_draft || "";
        }
      } catch {
        /* 取不到起始稿时不阻断自动修订 */
      }
      const next = await storyReviewApi.auto(chapterId, style || undefined);
      setView({ report: next.report, stale: next.stale });
      setAutoNotice({ message: next.message, reached: next.reached });
      setAutoHistory(next.history);
      if (next.report?.status === "completed" && !next.stale) setAnnotationsOpen(true);
      if (next.applied) {
        await onRevisionApplied?.({
          revised: next.content,
          note: next.message,
          word_count: next.word_count,
          updated_at: next.updated_at
        });
      }
      if (beforeContent.trim() && next.content !== beforeContent && next.report?.status === "completed" && !next.stale) {
        showRevision({
          original: beforeContent,
          revised: next.content,
          note: next.message,
          content_updated_at: next.updated_at,
          word_count: next.word_count,
          review_reviewed_at: next.report.reviewed_at
        }, "auto");
      }
      setReportRefresh((v) => v + 1);
    } catch (e) {
      setActionMessage((e as Error).message || "自动复核修订失败；请查看报告状态。");
      setReportRefresh((v) => v + 1);
      void loadAutoHistory();
    } finally {
      setAutoRunning(false);
      refreshJobs();
    }
  };

  const report = view.report;
  const score = report?.score;
  const scan = report?.toxic_scan;
  // 只分析报告的正文标注：读取当前正文（与报告生成时内容一致时才展示）
  useEffect(() => {
    if (!report || report.status !== "completed" || view.stale) {
      setAnnotatedContent("");
      return;
    }
    let active = true;
    void fetch(`/api/chapters/${chapterId}/content`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { user_version?: string; ai_draft?: string } | null) => {
        if (active) setAnnotatedContent(data?.user_version || data?.ai_draft || "");
      })
      .catch(() => {
        if (active) setAnnotatedContent("");
      });
    return () => { active = false; };
  }, [chapterId, report, view.stale]);
  const revisionDisabled = !enabled || !hasContent || loading || running || autoRunning || busy || revisionRunning || applying ||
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
    showRevision(null);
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
      showRevision(next, "manual");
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
    showRevision(null);
    void storyReviewApi.clearPendingRevision(chapterId).catch(() => {});
  };

  const revisionDiff = useMemo(
    () => (revision && revisionEditMode === "blocks" ? buildSelectableDiff(revision.original, editedContent) : null),
    [revision, revisionEditMode, editedContent]
  );

  const revisionAcceptedCount = useMemo(() => {
    if (!revisionDiff) return 0;
    return revisionDiff.blocks.filter((b) => b.kind !== "same" && selectedAccepted[b.id] !== false).length;
  }, [revisionDiff, selectedAccepted]);

  const selectedContent = useMemo(() => {
    if (!revisionDiff) return "";
    return applySelectedDiffBlocks(revisionDiff, selectedAccepted);
  }, [revisionDiff, selectedAccepted]);

  const revisionApplyDisabled = !revision || (
    revisionEditMode === "edit"
      ? !editedContent.trim() || (revisionKind === "auto" ? editedContent === revision.revised : editedContent === revision.original)
      : !revisionDiff || revisionDiff.changedBlocks === 0 || revisionAcceptedCount === 0 ||
        (revisionKind === "auto" && selectedContent === revision.revised)
  );
  const revisionApplyTitle = revisionEditMode === "edit"
    ? !editedContent.trim()
      ? "修订稿为空，无法应用"
      : revisionKind === "auto" && editedContent === revision?.revised
        ? "当前稿已是这一版；要修改请先编辑内容"
        : revisionKind === "manual" && editedContent === revision?.original
          ? "当前内容与原稿一致，无需应用"
          : "应用编辑器里的修改并覆盖正文；旧稿自动留档"
    : !revisionDiff || revisionDiff.changedBlocks === 0
      ? "本次修订没有改动正文"
      : revisionAcceptedCount === 0
        ? "没有勾选任何修改"
        : revisionKind === "auto" && selectedContent === revision?.revised
          ? "当前稿已是这一版，没有需要应用的修改"
          : "应用所勾选的修改并覆盖正文；旧稿自动留档";

  const applyRevision = async () => {
    if (!revision || applying) return;
    const contentToApply = revisionEditMode === "edit" ? editedContent : selectedContent;
    if (!contentToApply.trim()) {
      setRevisionError("修订稿为空，无法应用。");
      return;
    }
    if (revisionKind === "auto" && contentToApply === revision.revised) return;
    if (revisionEditMode === "edit" && revisionKind !== "auto" && contentToApply === revision.original) return;
    setApplying(true);
    setRevisionError("");
    let result: { ok: boolean; backed_up: boolean; content: string; updated_at: number; word_count: number };
    try {
      result = await storyReviewApi.applyRevision(chapterId, {
        content: contentToApply,
        expected_updated_at: revision.content_updated_at,
        expected_reviewed_at: revision.review_reviewed_at
      });
    } catch (e) {
      setRevisionError((e as Error).message || "应用修订失败，正文未被修改。");
      setReportRefresh((v) => v + 1);
      setApplying(false);
      return;
    }
    showRevision(null);
    setActionMessage("");
    setRevisionNotice(`已应用修订（旧稿已自动留档），当前约 ${result.word_count} 字。复核报告现在已过期，请重新复核获取新评分。`);
    setReportRefresh((v) => v + 1);
    try {
      await onRevisionApplied?.({
        revised: contentToApply,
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

  const disabled = loading || running || revising || applying || autoRunning || busy || !enabled || !hasContent;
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
            className="btn sm"
            disabled={disabled}
            onClick={() => void run()}
            title={!enabled
              ? "请在 AI 设置中启用「润色 / 文字与剧情复核」工作流"
              : !hasContent
                ? "本章还没有正文"
                : autoActive
                  ? "自动修订进行中，请等待完成"
                  : busy && !running
                  ? "有 AI 任务正在进行中，请等待完成"
                  : "只分析：生成只读复核报告，不修改正文；结果会在正文中用底色与〔〕标注问题"}
          >
            {running ? "分析中…" : "🔍 只分析"}
          </button>
          <button
            className="btn sm primary"
            disabled={disabled}
            onClick={() => void runAuto()}
            title={!enabled
              ? "请在 AI 设置中启用「润色 / 文字与剧情复核」工作流"
              : !hasContent
                ? "本章还没有正文"
                : autoActive
                  ? (autoJob?.label || "自动复核修订进行中")
                  : busy
                    ? "有 AI 任务正在进行中，请等待完成"
                    : "自动复核：评分后立即按报告修订并写回，再复核；不到 85 分继续改，达到 85 分或 6 轮上限停止（旧稿自动留档）"}
          >
            {autoActive ? "自动修订中…" : "⚡ 自动修订到85"}
          </button>
        </div>
        <div className="card-sub" style={{ fontSize: 12 }}>
          对照当前正文与写作上下文检查剧情、因果、人物、视角、情绪和场景，并按当前默认润色要求逐句扫描 AI 味与三类毒瘤。只分析只生成只读报告并在正文下方标注；自动修订会按报告自动改稿并重测，直到综合评分达到 85 分（最多 6 轮）。评分与词频由系统计算，不额外消耗模型输出。
        </div>

        {loading && <div className="ed-stat">读取复核报告中…</div>}
        {!enabled && <div className="notice warn" style={{ marginTop: 6 }}>「润色 / 文字与剧情复核」工作流已关闭；可在 AI 设置中启用。</div>}
        {loadError && <div className="notice error" style={{ marginTop: 6, whiteSpace: "pre-line" }}>读取复核报告失败：{loadError}</div>}
        {actionMessage && (
          <div className="notice warn" role="alert" style={{ marginTop: 6, whiteSpace: "pre-line" }}>{actionMessage}</div>
        )}
        {autoNotice && (
          <div
            className="notice"
            style={{
              marginTop: 6,
              borderColor: autoNotice.reached ? "var(--green)" : "var(--accent)",
              color: "var(--text)",
              whiteSpace: "pre-line"
            }}
          >
            {autoNotice.reached ? "✅" : "⚠️"} {autoNotice.message}
          </div>
        )}
        {autoHistory && autoHistory.versions.length > 0 && (
          <div style={{ marginTop: 6, padding: "6px 8px", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 }}>
            <div>
              <b>自动修订记录：</b>
              {autoHistory.versions.map((version, index) => (
                <span key={version.round}>
                  {index > 0 ? " → " : ""}
                  {autoVersionLabel(version.round)} {version.score} 分
                </span>
              ))}
              {autoHistory.final_unified?.applied
                ? (
                  <span>
                    ；统一总修订已应用{autoHistory.final_unified.score !== undefined
                      ? `（最终 ${autoHistory.final_unified.score}/${autoHistory.final_unified.max_score ?? 100} 分）`
                      : ""}
                    {autoHistory.final_unified.base_round !== null
                      ? `，底稿为${autoVersionLabel(autoHistory.final_unified.base_round)}`
                      : ""}
                  </span>
                )
                : autoHistory.chosen_round !== null && (
                  <span>；最终采用 {autoVersionLabel(autoHistory.chosen_round)}</span>
                )}
              {autoHistory.restored_best && <span className="badge draft" style={{ marginLeft: 6 }}>已回退最高分版本</span>}
            </div>
            {autoHistory.message && (
              <div style={{ marginTop: 4, color: "var(--text-dim)" }}>{autoHistory.message}</div>
            )}
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: "pointer", color: "var(--text-dim)" }}>查看每版评分、修订说明与问题记录</summary>
              <div style={{ marginTop: 4, display: "grid", gap: 6 }}>
                {autoHistory.versions.map((version) => (
                  <div key={version.round} style={{ color: "var(--text-dim)" }}>
                    <div style={{ fontSize: 12 }}>
                      {autoVersionLabel(version.round)}：{version.score}/{version.max_score} 分 · 约 {version.word_count} 字
                      {version.note ? ` · 修订说明：${version.note}` : ""}
                      {!autoHistory.final_unified?.applied && autoHistory.chosen_round === version.round ? " · ✅ 最终采用" : ""}
                    </div>
                    {version.issues?.length ? (
                      <details style={{ marginTop: 2 }}>
                        <summary style={{ cursor: "pointer", fontSize: 12 }}>本轮记录 {version.issues.length} 条问题（同段合并显示）</summary>
                        <StoryReviewIssueGroups issues={version.issues} />
                      </details>
                    ) : (
                      <div className="ed-stat" style={{ marginTop: 2 }}>本轮未记录问题</div>
                    )}
                  </div>
                ))}
              </div>
            </details>
            {autoHistory.final_unified && (
              <div style={{ marginTop: 8, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
                <div>
                  <b>统一总修订：</b>
                  {autoHistory.final_unified.applied ? "已应用" : "未保留"}
                  {" "}· 使用原稿问题 {autoHistory.final_unified.issue_count} 条
                  {autoHistory.final_unified.score !== undefined
                    ? ` · 总修订后评分 ${autoHistory.final_unified.score}/${autoHistory.final_unified.max_score ?? 100}`
                    : ""}
                </div>
                {autoHistory.final_unified.message && (
                  <div style={{ marginTop: 2, color: "var(--text-dim)" }}>{autoHistory.final_unified.message}</div>
                )}
                {autoHistory.final_unified.issues?.length ? (
                  <details style={{ marginTop: 2 }}>
                    <summary style={{ cursor: "pointer" }}>
                      总修订后的复核问题（{autoHistory.final_unified.issues.length} 条，同段合并显示）
                    </summary>
                    <StoryReviewIssueGroups issues={autoHistory.final_unified.issues} />
                  </details>
                ) : null}
              </div>
            )}
          </div>
        )}
        {reviewJobRunning && !running && (
          <div className="notice info" style={{ marginTop: 6 }}>复核正在后台运行，完成后会自动刷新报告。</div>
        )}
        {autoJobRunning && !autoRunning && (
          <div className="notice info" style={{ marginTop: 6 }}>
            自动复核修订正在后台运行{autoJob?.label ? `（${autoJob.label}）` : ""}，完成后会自动刷新报告。
          </div>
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
            <div style={{ marginTop: 4, fontSize: 12 }}>复核/自动修订已停止；可修正问题后重新复核。</div>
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

        {report?.status === "completed" && !view.stale && annotatedContent && report.issues.length > 0 && (
          <div style={{ marginTop: 8, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 13 }}>📝 正文标注（只分析结果）</b>
              <span className="ed-stat">{report.issues.length} 条问题 · 底色标出引文，〔〕提示原因与建议</span>
              <span style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setAnnotationsOpen((v) => !v)}>
                {annotationsOpen ? "收起标注" : "展开正文标注"}
              </button>
            </div>
            {annotationsOpen && <StoryReviewAnnotated contentHtml={annotatedContent} issues={report.issues} />}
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
            <div className="card-title">
              {revisionKind === "auto"
                ? "⚡ 自动修订最终稿 · 对照预览（可编辑）"
                : "🛠 按复核报告修改润色 · 对照预览（可编辑）"}
            </div>
            {revision.note && <div className="notice info" style={{ marginTop: 6, whiteSpace: "pre-line" }}>修订说明：{revision.note}</div>}
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
              <button
                className={`btn sm ${revisionEditMode === "edit" ? "primary" : ""}`}
                disabled={applying}
                onClick={() => {
                  setSelectedAccepted({});
                  setRevisionEditMode("edit");
                }}
              >
                ✏️ 直接编辑全文
              </button>
              <button
                className={`btn sm ${revisionEditMode === "blocks" ? "primary" : ""}`}
                disabled={applying}
                onClick={() => {
                  setSelectedAccepted({});
                  setRevisionEditMode("blocks");
                }}
              >
                🧩 逐块采用
              </button>
              <span className="ed-stat">
                直接编辑可改任意位置（含未检测出问题的段落）；Ctrl+Z 撤回上一步。
              </span>
            </div>
            {revisionEditMode === "edit" ? (
              <>
                <RevisionEditArea
                  key={`${revisionKind}:${revision.content_updated_at}:${revision.review_reviewed_at}`}
                  initialHtml={editedContent}
                  onChange={setEditedContent}
                />
                {editedContent !== revision.revised && (
                  <div className="ed-stat" style={{ marginTop: 4 }}>已手动修改修订稿；点击下方按钮后才会写入正文。</div>
                )}
              </>
            ) : (
              <>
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
              </>
            )}
            {revisionError && <div className="notice error" style={{ marginTop: 8 }}>{revisionError}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn" disabled={applying} onClick={discardRevision}>
                {revisionKind === "auto" ? "关闭（保留当前稿）" : "放弃润色"}
              </button>
              <button
                className="btn primary"
                disabled={applying || revisionApplyDisabled}
                onClick={() => void applyRevision()}
                title={revisionApplyTitle}
              >
                {applying ? "应用中…" : revisionEditMode === "edit" ? "应用修改" : "全部接受"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
