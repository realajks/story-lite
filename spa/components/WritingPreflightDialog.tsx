"use client";

import type { WritingPreflightIssue, WritingPreflightResult } from "../types";

const SOURCE_LABEL: Record<WritingPreflightResult["source"], string> = {
  storyboard: "新分镜细纲",
  brief: "旧版规格/场次",
  plot_points: "旧版剧情点",
  legacy_plan: "旧章纲事件",
  summary: "仅章节概要"
};

function IssueRow({ issue }: { issue: WritingPreflightIssue }) {
  const color = issue.severity === "block" ? "var(--danger, #c33)" : issue.severity === "warn" ? "var(--warning, #a66a00)" : "var(--text-dim)";
  return (
    <div className="notice" style={{ borderLeft: `3px solid ${color}`, background: "var(--bg-soft, #fafafa)", marginBottom: 6, fontSize: 13 }}>
      <div style={{ color, fontWeight: 600 }}>
        {issue.severity === "block" ? "阻断" : issue.severity === "warn" ? "提醒" : "说明"}
        {issue.scene ? ` · 第 ${issue.scene} 场/镜` : ""}
        {issue.field ? ` · ${issue.field}` : ""}
      </div>
      <div style={{ marginTop: 2 }}>{issue.message}</div>
      {issue.hint && <div style={{ color: "var(--text-dim)", marginTop: 2 }}>建议：{issue.hint}</div>}
    </div>
  );
}

/** 成章/扩写前的只读写前检查结果。没有阻断时可以确认继续；有阻断时只能返回修改。 */
export default function WritingPreflightDialog({
  result,
  onCancel,
  onContinue
}: {
  result: WritingPreflightResult;
  onCancel: () => void;
  onContinue: () => void;
}) {
  const warnings = result.warnings ?? [];
  const infos = result.info ?? [];
  return (
    <div className="modal-mask">
      <div className="sticker-modal pp-edit-modal" style={{ width: 760, maxWidth: "96vw" }}>
        <div className="sticker-modal-head">🧭 写前检查 · {SOURCE_LABEL[result.source] ?? result.source}</div>
        <div className="pp-edit-body">
          {result.blocked ? (
            <div className="notice error" style={{ marginBottom: 10 }}>
              当前输入缺失必需依据，还不能开始写作。请先补本章概要、分镜/场次或事件。
            </div>
          ) : warnings.length === 0 ? (
            <div className="notice success" style={{ marginBottom: 10 }}>
              写前检查通过，没有需要提醒的项。
            </div>
          ) : (
            <div className="notice warn" style={{ marginBottom: 10 }}>
              发现 {warnings.length} 条提醒。它们不一定会让正文失败；你可以返回修改，也可以确认继续。
            </div>
          )}
          {result.blocking.map((x, i) => <IssueRow key={`b-${i}`} issue={x} />)}
          {warnings.map((x, i) => <IssueRow key={`w-${i}`} issue={x} />)}
          {infos.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>说明（{infos.length}）</summary>
              <div style={{ marginTop: 6 }}>{infos.map((x, i) => <IssueRow key={`i-${i}`} issue={x} />)}</div>
            </details>
          )}
        </div>
        <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className="btn sm" onClick={onCancel}>返回修改</button>
          {!result.blocked && <button className="btn sm primary" onClick={onContinue}>仍然继续</button>}
        </div>
      </div>
    </div>
  );
}
