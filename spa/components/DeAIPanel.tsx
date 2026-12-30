"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deaiApi } from "../api/client";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import DeAIAnnotated from "./DeAIAnnotated";
import { SelectableDiff } from "./PolishDiff";
import { applySelectedDiffBlocks, buildSelectableDiff } from "../lib/polishDiff";
import type { DeAIIssue, DeAIRevision, DeAIView } from "../types";

const DEFAULT_TEMPLATE = "默认去AI味提示词";

function defaultSelectionFor(issues: DeAIIssue[]): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const issue of issues) {
    next[issue.id] = issue.severity === "major";
  }
  return next;
}

const SEV_META: Record<DeAIIssue["severity"], { label: string; color: string; bg: string }> = {
  major: { label: "严重", color: "#b91c1c", bg: "rgba(185, 28, 28, 0.12)" },
  minor: { label: "次要", color: "#b45309", bg: "rgba(180, 83, 9, 0.12)" },
  suggestion: { label: "建议", color: "#4b5563", bg: "rgba(75, 85, 99, 0.12)" }
};

/** 独立“去AI味”工作流：全章检测 + 默认仅勾 major + 局部段落贴片改写（未勾选段落物理隔离一字不动）。 */
export default function DeAIPanel({
  storyId,
  chapterId,
  enabled,
  hasContent,
  refreshKey,
  style,
  onBeforeRun,
  onBeforeRevision,
  onBeforeApply,
  onContentApplied
}: {
  storyId: string;
  chapterId: string;
  enabled: boolean;
  hasContent: boolean;
  refreshKey?: number | string;
  style?: string;
  onBeforeRun?: () => Promise<boolean>;
  onBeforeRevision?: () => Promise<{ ok: boolean; saved?: boolean; message?: string }>;
  onBeforeApply?: () => { ok: boolean; message?: string } | Promise<{ ok: boolean; message?: string }>;
  onContentApplied?: (result: { revised: string; note: string; word_count: number; updated_at: number }) => void | Promise<void>;
}) {
  const [view, setView] = useState<DeAIView>({ report: null, stale: false });
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [revising, setRevising] = useState(false);
  const [applying, setApplying] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [revision, setRevision] = useState<DeAIRevision | null>(null);
  const [revisionError, setRevisionError] = useState("");
  const [revisionNotice, setRevisionNotice] = useState("");
  const [reportRefresh, setReportRefresh] = useState(0);
  const [templates, setTemplates] = useState<string[]>([DEFAULT_TEMPLATE]);
  const [templateName, setTemplateName] = useState(DEFAULT_TEMPLATE);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [annotatedContent, setAnnotatedContent] = useState("");
  const [acceptedBlocks, setAcceptedBlocks] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [issueListOpen, setIssueListOpen] = useState(false);
  const requestSeq = useRef(0);
  const jobs = useJobs();
  const deaiJobs = jobs.filter((j) => j.kind === "deai" && j.storyId === storyId && j.chapterId === chapterId);
  const detectJob = deaiJobs.find((j) => j.action === "detect");
  const reviseJob = deaiJobs.find((j) => j.action === "revise");
  const detectJobRunning = Boolean(detectJob);
  const reviseJobRunning = Boolean(reviseJob);
  const detecting = running || detectJobRunning;
  const revisingRunning = revising || reviseJobRunning;
  const busy = jobBusy(jobs, { storyId, chapterId, kind: "deai" });
  const report = view.report;
  const reportUsable = Boolean(report && report.status === "completed" && !view.stale);

  // 重置章节/模板切换时的局部状态
  useEffect(() => {
    setView({ report: null, stale: false });
    setRevision(null);
    setRevisionError("");
    setRevisionNotice("");
    setActionMessage("");
    setLoadError("");
    setAnnotationsOpen(false);
    setAnnotatedContent("");
    setAcceptedBlocks({});
    setSelectedIds({});
    setIssueListOpen(false);
  }, [chapterId]);

  // 报告更新时默认只勾选 major 条目；若无 major 则默认全不选，避免磨平口语毛刺
  useEffect(() => {
    if (report && report.status === "completed" && !view.stale) {
      setSelectedIds(defaultSelectionFor(report.issues));
    } else {
      setSelectedIds({});
    }
  }, [report?.scanned_at, report?.status, view.stale]);

  // 读取去AI味提示词库；选择按故事记忆
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/deai-templates")
      .then((r) => r.json())
      .then((d: { templates?: unknown; default?: unknown }) => {
        if (cancelled) return;
        const list = Array.isArray(d.templates) && d.templates.length
          ? d.templates.filter((x): x is string => typeof x === "string")
          : [DEFAULT_TEMPLATE];
        setTemplates(list);
        const def = typeof d.default === "string" && list.includes(d.default) ? d.default : list[0];
        const saved = localStorage.getItem(`st-deai-template-${storyId}`);
        setTemplateName(saved && list.includes(saved) ? saved : def);
      })
      .catch(() => {
        if (!cancelled) setTemplates([DEFAULT_TEMPLATE]);
      });
    return () => { cancelled = true; };
  }, [storyId]);

  const loadPendingRevision = useCallback(async () => {
    try {
      const [r, contentRes] = await Promise.all([
        deaiApi.pendingRevision(chapterId),
        fetch(`/api/chapters/${chapterId}/content`).then((res) => (res.ok ? res.json() : null)).catch(() => null)
      ]);
      if (!r.result) return;
      const updated = Number((contentRes as { updated_at?: number } | null)?.updated_at) || 0;
      if (!updated || r.result.content_updated_at === updated) {
        setRevision(r.result);
      } else {
        setRevision(null);
        void deaiApi.clearPendingRevision(chapterId).catch(() => {});
      }
    } catch {
      /* 忽略：不阻断面板 */
    }
  }, [chapterId]);

  useEffect(() => {
    void loadPendingRevision();
  }, [loadPendingRevision]);

  useJobEndRefresh(detectJobRunning && !running, () => setReportRefresh((v) => v + 1));
  useJobEndRefresh(reviseJobRunning && !revising, loadPendingRevision);

  useEffect(() => {
    if (detecting) return;
    let active = true;
    const seq = ++requestSeq.current;
    setLoading(true);
    void deaiApi.get(chapterId)
      .then((next) => {
        if (active && seq === requestSeq.current) {
          setView(next);
          setLoadError("");
          if (next.report?.status === "completed" && !next.stale) setAnnotationsOpen(true);
        }
      })
      .catch((e) => {
        if (active && seq === requestSeq.current) setLoadError((e as Error).message || "读取去AI味报告失败");
      })
      .finally(() => {
        if (active && seq === requestSeq.current) setLoading(false);
      });
    return () => { active = false; };
  }, [chapterId, refreshKey, reportRefresh, detecting]);

  useEffect(() => {
    setAcceptedBlocks({});
  }, [revision]);

  // 任务运行期间加快顶部任务条刷新
  useEffect(() => {
    if (!detecting && !revisingRunning && !busy) return;
    refreshJobs();
    const timer = window.setInterval(() => refreshJobs(), 500);
    return () => window.clearInterval(timer);
  }, [detecting, revisingRunning, busy]);

  // 标注读取当前正文（报告未过期时才展示）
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
  }, [chapterId, report, view.stale, refreshKey]);

  const sortedIssues = useMemo(() => {
    if (!report?.issues?.length) return [];
    return [...report.issues].sort((a, b) => (a.paragraph_index ?? 99999) - (b.paragraph_index ?? 99999));
  }, [report?.issues]);

  const majorCount = useMemo(() => sortedIssues.filter((i) => i.severity === "major").length, [sortedIssues]);
  const minorCount = useMemo(() => sortedIssues.filter((i) => i.severity === "minor").length, [sortedIssues]);
  const pickedIds = useMemo(
    () => sortedIssues.filter((i) => selectedIds[i.id]).map((i) => i.id),
    [sortedIssues, selectedIds]
  );

  const generatePreview = async (reportToUse: NonNullable<DeAIView["report"]>, explicitIds?: string[]) => {
    if (!reportToUse || reportToUse.status !== "completed" || reportToUse.issues.length === 0) return;
    if (revisingRunning || applying) return;
    const idsToUse = explicitIds ?? reportToUse.issues.filter((issue) => selectedIds[issue.id]).map((issue) => issue.id);
    if (idsToUse.length === 0) {
      setActionMessage("当前没有勾选任何建议；如需改写请至少勾选一条。");
      setIssueListOpen(true);
      return;
    }
    setRevising(true);
    setActionMessage("");
    setRevisionError("");
    setRevisionNotice("");
    setRevision(null);
    void deaiApi.clearPendingRevision(chapterId).catch(() => {});
    try {
      if (onBeforeRevision) {
        const pre = await onBeforeRevision();
        if (!pre.ok) {
          setActionMessage(pre.message || "保存当前正文失败，已取消修改。");
          setReportRefresh((v) => v + 1);
          return;
        }
        if (pre.saved) {
          setActionMessage("正文有未保存的修改，已先保存；检测报告已过期，请重新检测后再生成预览。");
          setReportRefresh((v) => v + 1);
          return;
        }
      }
      const next = await deaiApi.revise(chapterId, idsToUse, style);
      setRevision(next);
      setAnnotationsOpen(true);
    } catch (e) {
      setActionMessage((e as Error).message || "生成修改预览失败，正文未被修改。");
      setReportRefresh((v) => v + 1);
    } finally {
      setRevising(false);
      refreshJobs();
    }
  };

  const runDetect = async () => {
    if (!enabled || !hasContent || loading || detecting || revisingRunning || applying || busy) return;
    setRunning(true);
    setActionMessage("");
    setRevisionError("");
    setRevisionNotice("");
    setRevision(null);
    void deaiApi.clearPendingRevision(chapterId).catch(() => {});
    try {
      if (onBeforeRun && !(await onBeforeRun())) return;
      const next = await deaiApi.run(chapterId, { template: templateName || undefined, style });
      setView(next);
      if (next.report?.status === "completed" && !next.stale) {
        setAnnotationsOpen(true);
        const defaultMap = defaultSelectionFor(next.report.issues);
        setSelectedIds(defaultMap);
        const majorIds = next.report.issues.filter((i) => i.severity === "major").map((i) => i.id);
        if (next.report.issues.length === 0) {
          setActionMessage("本次按当前提示词未报告问题；这不等于质量验证通过。");
        } else if (majorIds.length > 0) {
          await generatePreview(next.report, majorIds);
        } else {
          setIssueListOpen(false);
          setActionMessage(`未检出严重(major)AI病灶（仅有 ${next.report.issues.length} 条次要建议）。为保住口语毛刺、避免拉高朱雀 AIGC，默认不自动改写；确需微调可展开下方清单手动勾选。`);
        }
      }
    } catch (e) {
      setActionMessage((e as Error).message || "去AI味检测未完成；正文未被修改。");
      setReportRefresh((v) => v + 1);
    } finally {
      setRunning(false);
      refreshJobs();
    }
  };

  const discardRevision = () => {
    setRevision(null);
    setRevisionError("");
    setAcceptedBlocks({});
    void deaiApi.clearPendingRevision(chapterId).catch(() => {});
  };

  const selectableDiff = useMemo(
    () => (revision ? buildSelectableDiff(revision.original, revision.revised) : null),
    [revision]
  );

  const applyRevision = async () => {
    if (!revision || !selectableDiff || applying) return;
    const acceptedChanged = selectableDiff.blocks.some((b) => b.kind !== "same" && acceptedBlocks[b.id] !== false);
    if (!acceptedChanged) {
      setRevisionError("没有勾选任何修改块；请至少采用一处，或点放弃。");
      return;
    }
    const finalHtml = applySelectedDiffBlocks(selectableDiff, acceptedBlocks);
    if (!finalHtml.trim()) {
      setRevisionError("应用勾选后正文为空，已取消。");
      return;
    }
    setApplying(true);
    setRevisionError("");
    setRevisionNotice("");
    try {
      if (onBeforeApply) {
        const pre = await onBeforeApply();
        if (!pre.ok) {
          setRevisionError(pre.message || "编辑器有未保存的修改，已取消应用。");
          return;
        }
      }
      const result = await deaiApi.applyRevision(chapterId, {
        content: finalHtml,
        expected_updated_at: revision.content_updated_at,
        expected_scanned_at: revision.deai_scanned_at
      });
      setRevision(null);
      setAcceptedBlocks({});
      setRevisionNotice(`已应用去AI味修订（旧稿已自动留档），当前约 ${result.word_count} 字。检测报告现在已过期；建议一章只去AI味 1 遍，勿反复复洗。`);
      setReportRefresh((v) => v + 1);
      try {
        await onContentApplied?.({
          revised: finalHtml,
          note: revision.note,
          word_count: result.word_count,
          updated_at: result.updated_at
        });
      } catch (e) {
        setRevisionError((e as Error).message || "修订已保存，但当前页面刷新失败，请手动刷新。");
      }
    } catch (e) {
      setRevisionError((e as Error).message || "应用去AI味修订失败，正文未被修改。");
      setReportRefresh((v) => v + 1);
    } finally {
      setApplying(false);
      refreshJobs();
    }
  };

  const selectOnlyMajor = () => {
    if (!report) return;
    setSelectedIds(defaultSelectionFor(report.issues));
  };
  const selectAll = () => {
    if (!report) return;
    const next: Record<string, boolean> = {};
    for (const i of report.issues) next[i.id] = true;
    setSelectedIds(next);
  };
  const selectNone = () => setSelectedIds({});

  const statusText = !report
    ? "未检测"
    : view.stale
      ? "报告已过期"
      : report.status === "incomplete"
        ? "检测未完成"
        : revision
          ? "预览就绪"
          : "检测完成";
  const templateMismatch = Boolean(report && report.template_name !== templateName);
  const disabled = !enabled || !hasContent || loading || detecting || revisingRunning || applying || busy;

  return (
    <>
      <div className="card" style={{ marginBottom: 8 }}>
        <div className="card-title" style={{ fontSize: 13 }}>
          🧹 去AI味
          <span className={`badge ${view.stale ? "draft" : report?.status === "completed" ? "confirmed" : "faint"}`}>{statusText}</span>
          <span style={{ flex: 1 }} />
        </div>
        <div className="card-sub" style={{ fontSize: 12 }}>
          检改分离 · 局部贴片：先用「去AI味 · 检测」全章扫描，再用「去AI味 · 改写」仅对勾选的病灶段做纯剪刀修改，未勾选段落物理隔离一字不动。
        </div>
        <div className="notice info" style={{ marginTop: 6, fontSize: 12 }}>
          ⚡ 降朱雀铁律：默认只修「严重」病灶、未勾选段落物理隔离一字不动；同一章切勿连续去AI味 2 遍以上，否则会磨平口语毛刺反而拉高 AIGC。
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-dim)" }}
            title="去AI味提示词库保存在“写作设置 → 去AI味提示词”，可新建、编辑、删除；这里选择本次使用的模板。">
            提示词模板
            <select
              className="ed-input"
              style={{ width: 190 }}
              value={templateName}
              onChange={(e) => {
                const name = e.target.value;
                setTemplateName(name);
                localStorage.setItem(`st-deai-template-${storyId}`, name);
              }}
              disabled={detecting || revisingRunning}
            >
              {templates.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <button
            className="btn sm primary"
            disabled={disabled}
            title={!enabled
              ? "请在 AI 设置中启用「去AI味」工作流"
              : !hasContent
                ? "本章还没有正文"
                : detecting || revisingRunning
                  ? "去AI味检测/局部贴片生成中…"
                  : busy
                    ? "有 AI 任务正在进行中，请等待完成"
                    : "全章检测后默认只对「严重(major)」病灶生成局部贴片预览；不会直接改正文"}
            onClick={() => void runDetect()}
          >
            {detecting ? "检测中…" : revisingRunning ? "贴片生成中…" : report ? "🧹 重新检测（仅修严重）" : "🧹 去AI味（检测+仅修严重）"}
          </button>
          {reportUsable && report && report.issues.length > 0 && (
            <button
              className="btn sm"
              disabled={disabled || pickedIds.length === 0}
              onClick={() => void generatePreview(report, pickedIds)}
            >
              {revisingRunning ? "生成中…" : `按已选 ${pickedIds.length} 条生成修改预览`}
            </button>
          )}
        </div>

        {!enabled && <div className="notice warn" style={{ marginTop: 6 }}>「去AI味」工作流已关闭；可在 AI 设置中启用。</div>}
        {loadError && <div className="notice error" style={{ marginTop: 6 }}>读取去AI味报告失败：{loadError}</div>}
        {templateMismatch && report && (
          <div className="notice info" style={{ marginTop: 6 }}>
            当前检测报告使用的是「{report.template_name}」；你当前选的是「{templateName}」。按建议修改仍会按报告中的模板进行；要换模板请重新检测。
          </div>
        )}
        {actionMessage && (
          <div className="notice warn" role="alert" style={{ marginTop: 6, whiteSpace: "pre-line" }}>{actionMessage}</div>
        )}
        {revisionNotice && (
          <div className="notice" style={{ marginTop: 6, borderColor: "var(--green)", color: "var(--text)" }}>{revisionNotice}</div>
        )}
        {loading && <div className="ed-stat" style={{ marginTop: 6 }}>读取去AI味检测报告…</div>}
        {report?.status === "incomplete" && (
          <div className="notice warn" style={{ marginTop: 6, whiteSpace: "pre-line" }}>
            检测未完成：{report.failure_reason || "原因未知"}
          </div>
        )}
        {report?.status === "completed" && view.stale && (
          <div className="notice warn" style={{ marginTop: 6 }}>
            正文或去AI味提示词已变化，检测报告已过期；请重新检测后再按建议修改。
          </div>
        )}
        {report?.status === "completed" && !view.stale && report.issues.length === 0 && (
          <div className="ed-stat" style={{ marginTop: 8 }}>
            本次按「{report.template_name}」未报告问题；这不等于质量验证通过。
          </div>
        )}
        {reportUsable && report && report.issues.length > 0 && (
          <div style={{ marginTop: 8, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 8px" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
              <span>
                严重(major) <b>{majorCount}</b> 条 · 次要(minor) <b>{minorCount}</b> 条 · 当前已选 <b>{pickedIds.length}</b> 条
              </span>
              <span style={{ flex: 1 }} />
              <button className="btn sm" disabled={disabled} onClick={selectOnlyMajor}>仅选严重（推荐）</button>
              <button className="btn sm" disabled={disabled} onClick={selectAll}>全选</button>
              <button className="btn sm" disabled={disabled} onClick={selectNone}>清空</button>
              <button className="btn sm" onClick={() => setIssueListOpen((v) => !v)}>
                {issueListOpen ? `收起勾选清单（${pickedIds.length}/${sortedIssues.length}）` : `展开勾选清单（${pickedIds.length}/${sortedIssues.length}）`}
              </button>
            </div>
            {majorCount === 0 && (
              <div className="ed-stat" style={{ marginTop: 4 }}>
                未检出严重(major)AI病灶（仅有 {sortedIssues.length} 条次要建议）。为保住口语毛刺、避免拉高朱雀 AIGC，建议不再改写；确需微调可展开上方清单手动勾选。
              </div>
            )}
            {issueListOpen && (
              <div style={{ marginTop: 6, maxHeight: 280, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                {sortedIssues.map((issue) => {
                  const meta = SEV_META[issue.severity];
                  const checked = Boolean(selectedIds[issue.id]);
                  return (
                    <label
                      key={issue.id}
                      style={{
                        display: "flex",
                        gap: 6,
                        alignItems: "flex-start",
                        fontSize: 12,
                        padding: "4px 6px",
                        borderRadius: 4,
                        background: checked ? "rgba(59, 130, 246, 0.08)" : "transparent",
                        cursor: disabled ? "default" : "pointer"
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={(e) => setSelectedIds((prev) => ({ ...prev, [issue.id]: e.target.checked }))}
                        style={{ marginTop: 2 }}
                      />
                      <div style={{ flex: 1, lineHeight: 1.5 }}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "0 5px",
                            borderRadius: 3,
                            fontSize: 11,
                            color: meta.color,
                            background: meta.bg,
                            marginRight: 6
                          }}
                        >
                          {meta.label}
                        </span>
                        <b>{issue.paragraph_index ? `P${issue.paragraph_index}` : "全文"} · {issue.rule_id} {issue.rule_name}</b>
                        {issue.quote && <span style={{ color: "var(--text-dim)" }}> — “{issue.quote.slice(0, 60)}{issue.quote.length > 60 ? "…" : ""}”</span>}
                        <div style={{ color: "var(--text-dim)", fontSize: 11 }}>
                          {issue.reason}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {report && (
          <div className="ed-stat" style={{ marginTop: 6 }}>
            报告时间：{new Date(report.scanned_at).toLocaleString("zh-CN")} · 模板：{report.template_name}
          </div>
        )}
      </div>

      {revision && selectableDiff && reportUsable && report && (
        <div className="ed-panel" style={{ marginTop: 10 }}>
          <div className="ed-panel-head">
            <span>🧹 去AI味 · 局部贴片预览</span>
            <span className="ed-stat">{revision.note}</span>
          </div>
          {report.issues.length > 0 && (
            <div style={{ marginTop: 8, border: "1px solid var(--border)", borderRadius: 6, padding: "6px 8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <b style={{ fontSize: 13 }}>📝 问题标注（原文）</b>
                <span className="ed-stat">{report.issues.length} 条问题 · 底色标出引文，〔〕提示规则、原因与建议</span>
                <span style={{ flex: 1 }} />
                <button className="btn sm" onClick={() => setAnnotationsOpen((v) => !v)}>
                  {annotationsOpen ? "收起问题标注" : "展开问题标注"}
                </button>
              </div>
              {annotationsOpen && (
                annotatedContent
                  ? <DeAIAnnotated contentHtml={annotatedContent} issues={report.issues} />
                  : <div className="ed-stat">读取问题标注的正文…</div>
              )}
            </div>
          )}
          <div className="ed-stat" style={{ marginTop: 8 }}>
            修改对照：勾选要采用的修改块；取消勾选则保留原文。未在本次勾选清单里的段落已物理锁定。
          </div>
          {revision.applied.length > 0 && (
            <div className="ed-stat" style={{ marginTop: 4 }}>
              已应用建议（{revision.applied.length} 条）：{revision.applied.map((item) => `${item.rule_id} ${item.rule_name}`).join("、")}
            </div>
          )}
          {revision.skipped.length > 0 && (
            <div className="notice warn" style={{ marginTop: 4, whiteSpace: "pre-line" }}>
              未应用 {revision.skipped.length} 条：{revision.skipped.map((item) => `${item.id}（${item.reason}）`).join("；")}
            </div>
          )}
          <SelectableDiff
            result={selectableDiff}
            accepted={acceptedBlocks}
            onToggle={(id, next) => setAcceptedBlocks((prev) => ({ ...prev, [id]: next }))}
            disabled={applying}
          />
          {revisionError && <div className="notice error" style={{ marginTop: 8 }}>{revisionError}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button className="btn sm primary" disabled={applying} onClick={() => void applyRevision()}>
              {applying ? "应用中…" : "✓ 应用去AI味修订"}
            </button>
            <button className="btn sm" disabled={applying} onClick={discardRevision}>放弃</button>
            <span className="ed-stat">应用后才会写入本章正文；应用前编辑器里的内容不变，旧稿会自动留档。</span>
          </div>
        </div>
      )}
    </>
  );
}
