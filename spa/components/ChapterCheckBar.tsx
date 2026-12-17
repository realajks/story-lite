import type { ChapterValidation } from "../types";

/**
 * 章级体量体检条（纯规则结果展示）：
 * - 显示 达标/字数不足/待重检/未体检；
 * - 可展开 issue 明细；
 * - 手动「体检」；字数不足时可选「按体检扩写」（由父组件控制是否显示/可用）。
 */
export default function ChapterCheckBar({
  validation,
  stale,
  checking,
  canCheck,
  targetWords,
  onCheck,
  showExpand = false,
  expandDisabled = false,
  onExpand,
  message
}: {
  validation: ChapterValidation | null;
  stale: boolean;
  checking: boolean;
  canCheck: boolean;
  targetWords?: number;
  onCheck: () => void;
  showExpand?: boolean;
  expandDisabled?: boolean;
  onExpand?: () => void;
  message?: string | null;
}) {
  const warnCount = validation?.issues.filter((i) => i.level === "warn").length ?? 0;
  let status = "";
  let color = "var(--text-dim)";
  if (stale) {
    status = "待重检（正文或目标已变）";
  } else if (!validation) {
    status = targetWords ? `未体检 · 目标 ${targetWords} 字` : "未体检";
  } else {
    color = validation.pass ? "var(--green)" : "var(--red)";
    status = `${validation.pass ? "✓ 达标" : "✗ 未达标"} · ${validation.word_count} / ${validation.target_words} 字`;
    if (warnCount) status += ` · 提示 ${warnCount} 条`;
  }

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg-elev)",
        padding: "6px 8px",
        marginBottom: 8
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>🩺 体量体检</span>
        <span className="badge" style={{ color, borderColor: color }}>{status}</span>
        <span style={{ flex: 1 }} />
        <button
          className="btn sm"
          disabled={checking || !canCheck}
          title={canCheck ? "按当前正文重新体检（纯规则，不调模型）" : "本章还没有正文"}
          onClick={onCheck}
        >
          {checking ? "体检中…" : validation ? "🩺 重检" : "🩺 体检"}
        </button>
        {showExpand && onExpand && (
          <button
            className="btn sm primary"
            disabled={checking || expandDisabled || !canCheck}
            title="按细纲剧情点与体检结果，把现有稿扩写为完整新稿（旧稿自动留档）"
            onClick={onExpand}
          >
            ✍️ 按体检扩写
          </button>
        )}
      </div>
      {message && <div style={{ fontSize: 12, color: "var(--red)", marginTop: 4 }}>{message}</div>}
      {validation && validation.issues.length > 0 && (
        <details style={{ marginTop: 6, fontSize: 12 }}>
          <summary style={{ cursor: "pointer", color: "var(--text-dim)" }}>
            查看体检详情（{validation.issues.length}{stale ? "，上次结果·可能过期" : ""}）
          </summary>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {validation.issues.map((issue, i) => (
              <li key={i} style={{ color: issue.level === "fail" ? "var(--red)" : "var(--text-dim)" }}>
                {issue.level === "fail" ? "未达标" : "提示"}：{issue.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
