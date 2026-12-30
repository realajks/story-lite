"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  applyProofFixes,
  collectEditorProofBlocks,
  localProofreadBlocks,
  locateProofIssue,
  normalizeProofCategory,
  proofCategoryLabel,
  type ProofIssue
} from "../lib/chineseProofread";
import { clearProofHighlight, jumpToProofRange } from "../lib/proofHighlight";

function issueSignature(issue: ProofIssue): string {
  return `${issue.category}|${issue.quote}|${issue.reason}`;
}

function IssueCard({
  issue,
  readOnly,
  active,
  onJump,
  onApply,
  onIgnore
}: {
  issue: ProofIssue;
  readOnly: boolean;
  active: boolean;
  onJump: () => void;
  onApply?: () => void;
  onIgnore?: () => void;
}) {
  const isError = issue.severity === "error";
  const canFix = Boolean(issue.fix && onApply);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        onJump();
      }}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onJump();
        }
      }}
      className={`proof-issue-item${active ? " active" : ""}`}
      title="点击定位到左侧正文对应位置"
      style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", marginTop: 8, background: "var(--bg)", cursor: "pointer" }}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <span className="badge faint">{proofCategoryLabel(issue.category)}</span>
        <span className="badge faint" style={{ color: isError ? "var(--red)" : "var(--text-dim)" }}>
          {isError ? "明确错误" : "疑似/提醒"}
        </span>
        <span style={{ flex: 1 }} />
        {onApply && issue.fix && (
          <button
            type="button"
            className="btn sm"
            disabled={readOnly}
            title={readOnly ? "正文已锁定，修改请解锁。" : issue.autoFix ? "应用这一条修改" : "疑似问题：确认后逐条修改（不进入一键修改）"}
            onClick={(e) => { e.stopPropagation(); onApply(); }}
          >
            修改
          </button>
        )}
        {onIgnore && (
          <button
            type="button"
            className="btn sm ghost"
            title="本次检查中忽略这一条（不改正文）"
            onClick={(e) => { e.stopPropagation(); onIgnore(); }}
          >
            忽略
          </button>
        )}
      </div>
      <div style={{ marginTop: 6, fontWeight: 600, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>“{issue.quote}”</div>
      <div style={{ marginTop: 4, fontSize: 13, whiteSpace: "pre-wrap" }}>{issue.reason}</div>
      {issue.suggestion && (
        <div style={{ marginTop: 4, fontSize: 13, whiteSpace: "pre-wrap", color: "var(--text-dim)" }}>
          建议：<span style={{ color: "var(--text)" }}>{issue.suggestion}</span>
        </div>
      )}
      {!canFix && onApply && (
        <div className="ed-stat" style={{ marginTop: 4 }}>这一条没有可直接替换的写法，请人工确认后手动改。</div>
      )}
    </div>
  );
}

/**
 * 修改模式右侧的检查清单：点击问题定位并高亮左侧正文，是否修改由作者自己决定。
 * 修改按钮仍写入当前编辑器（可 Ctrl+Z），不会自动保存；忽略只在当前这次检查有效。
 */
export default function ModifyProofreadPanel({
  chapterId,
  editor,
  readOnly = false,
  onClose
}: {
  chapterId: string;
  editor: Editor | null;
  readOnly?: boolean;
  onClose: () => void;
}) {
  // 正文在面板打开期间可能被逐条修改/一键修改，用版本号触发重新检查。
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => { setVersion((v) => v + 1); setActiveId(null); };
    editor.on("update", onUpdate);
    return () => { editor.off("update", onUpdate); };
  }, [editor]);

  // 关闭/卸载时清掉正文里的临时定位高亮。
  useEffect(() => () => clearProofHighlight(editor), [editor]);

  const blocks = useMemo(
    () => (editor ? collectEditorProofBlocks(editor) : []),
    [editor, version]
  );
  const text = useMemo(() => blocks.map((b) => b.text).join("\n"), [blocks]);
  const localIssues = useMemo(() => localProofreadBlocks(blocks.map((b) => b.text)), [blocks]);
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [aiIssues, setAiIssues] = useState<ProofIssue[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiHasRun, setAiHasRun] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const visibleLocal = useMemo(
    () => localIssues.filter((issue) => !ignored.has(issueSignature(issue))),
    [localIssues, ignored]
  );
  const autoFixIssues = useMemo(
    () => visibleLocal.filter((issue) => issue.fix && issue.autoFix),
    [visibleLocal]
  );
  const fixableCount = visibleLocal.filter((issue) => issue.fix).length;

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  const jumpIssue = (issue: ProofIssue, id: string) => {
    if (!editor) return;
    const range = locateProofIssue(editor, issue);
    if (!range) {
      setNotice("这条问题在正文中无法定位（引文可能被截断或正文已变化），请自行在正文中查找。");
      return;
    }
    if (!jumpToProofRange(editor, range.from, range.to)) {
      setNotice("左侧正文暂时无法定位到这一条，请稍后重试。");
      return;
    }
    setActiveId(id);
    setNotice("已定位到左侧正文（高亮处），是否修改由你自行判断。");
  };

  const applyIssues = (issues: ProofIssue[], label: string) => {
    if (!editor || readOnly) return;
    const fixes = issues.map((issue) => issue.fix).filter((fix): fix is NonNullable<ProofIssue["fix"]> => Boolean(fix));
    if (fixes.length === 0) return;
    const result = applyProofFixes(editor, fixes);
    setVersion((v) => v + 1);
    setActiveId(null);
    clearProofHighlight(editor);
    setNotice(result.applied > 0
      ? `${label}：已修改 ${result.applied} 处${result.skipped ? `，跳过 ${result.skipped} 处（正文可能已变化）` : ""}。可 Ctrl+Z 撤销，保存请回修改模式点「保存」。`
      : "未找到可替换的位置（正文可能已变化），请重新检查。");
  };

  const ignoreIssues = (issues: ProofIssue[]) => {
    if (issues.length === 0) return;
    setIgnored((prev) => {
      const next = new Set(prev);
      for (const issue of issues) next.add(issueSignature(issue));
      return next;
    });
    setActiveId(null);
    clearProofHighlight(editor);
  };

  const hideAll = () => {
    ignoreIssues(visibleLocal);
    clearProofHighlight(editor);
    setNotice(visibleLocal.length ? `已忽略 ${visibleLocal.length} 条本地问题（仅本次检查有效）。` : "");
  };

  const runAi = async () => {
    if (!text.trim() || aiLoading) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setAiLoading(true);
    setAiError("");
    setAiHasRun(false);
    setAiIssues([]);
    try {
      const res = await fetch(`/api/modify/chapters/${encodeURIComponent(chapterId)}/proofread`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: ac.signal
      });
      const data = await res.json().catch(() => ({})) as { error?: string; issues?: unknown };
      if (!res.ok) throw new Error(data.error || "AI 检查失败");
      const list = Array.isArray(data.issues) ? data.issues : [];
      const mapped: ProofIssue[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const o = item as Record<string, unknown>;
        const quote = String(o.quote ?? "").trim();
        const reason = String(o.reason ?? "").trim();
        if (!quote || !reason) continue;
        const suggestion = String(o.suggestion ?? "").trim();
        mapped.push({
          source: "ai",
          category: normalizeProofCategory(o.category),
          severity: o.severity === "error" ? "error" : "warning",
          quote,
          reason,
          ...(suggestion ? { suggestion } : {})
        });
        if (mapped.length >= 30) break;
      }
      if (ac.signal.aborted) return;
      setAiIssues(mapped);
      setAiHasRun(true);
    } catch (e) {
      if ((e as Error).name === "AbortError" || ac.signal.aborted) return;
      setAiError((e as Error).message || "AI 检查失败");
      setAiHasRun(true);
    } finally {
      if (abortRef.current === ac) {
        abortRef.current = null;
        setAiLoading(false);
      }
    }
  };

  if (typeof document === "undefined") return null;

  return (
    <aside
      className="proof-rail"
      style={{
        width: 380,
        maxWidth: "100%",
        flex: "0 0 380px",
        position: "sticky",
        top: 0,
        alignSelf: "flex-start",
        maxHeight: "calc(100vh - 16px)",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius)",
        boxShadow: "var(--shadow-2)",
        zIndex: 45
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 14px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <b style={{ fontSize: 15 }}>🧐 检查正文</b>
        <span className="ed-stat">本地即时 · AI 可选</span>
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={close} title="收起检查清单（保留正文修改）">关闭</button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px 14px 14px" }}>
        <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
          点击问题项可定位并高亮左侧正文对应位置，是否修改由你自行判断。
          本地检查不调用 AI；AI 深度检查只列问题，不会自动修改正文。
          {readOnly && " 正文已锁定，修改请解锁。"}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <b>本地快速检查</b>
          <span className="ed-stat">发现 {visibleLocal.length} 个可能问题{ignored.size ? `（已忽略 ${ignored.size} 类）` : ""}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button
            type="button"
            className="btn sm primary"
            disabled={readOnly || autoFixIssues.length === 0}
            title={readOnly
              ? "正文已锁定，修改请解锁。"
              : autoFixIssues.length === 0
                ? "没有可一键确定修改的项目"
                : "只修改能确定改法的项目（空格、标点、常见错字等）；疑似项需逐条确认"}
            onClick={() => applyIssues(autoFixIssues, `一键修改（${autoFixIssues.length} 处）`)}
          >
            一键修改{autoFixIssues.length ? `（${autoFixIssues.length}）` : ""}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={visibleLocal.length === 0}
            title="忽略当前列出的全部本地问题（仅本次检查有效）"
            onClick={hideAll}
          >
            全部忽略
          </button>
        </div>
        <div className="ed-stat" style={{ marginTop: 4 }}>
          一键修改只处理可确定改法的项目；的/地/得等疑似项需要逐条点「修改」确认。
        </div>
        {notice && <div className="notice" style={{ marginTop: 8, borderColor: "var(--green)", fontSize: 12 }}>{notice}</div>}
        {visibleLocal.length === 0 ? (
          <div className="notice" style={{ marginTop: 8, borderColor: "var(--green)" }}>
            {localIssues.length === 0 ? "本地规则没有发现明显的标点、用字或空格问题。" : "本地问题已全部忽略（仅本次检查有效）。"}
          </div>
        ) : (
          visibleLocal.map((issue, idx) => {
            const id = `local-${issue.key ?? idx}`;
            return (
              <IssueCard
                key={id}
                issue={issue}
                readOnly={readOnly}
                active={activeId === id}
                onJump={() => jumpIssue(issue, id)}
                onApply={() => applyIssues([issue], "已修改 1 处")}
                onIgnore={() => ignoreIssues([issue])}
              />
            );
          })
        )}
        {fixableCount > 0 && (
          <div className="ed-stat" style={{ marginTop: 6 }}>
            当前列出 {fixableCount} 条可直接修改；其中 {autoFixIssues.length} 条属于一键修改。
          </div>
        )}

        <div style={{ borderTop: "1px solid var(--border)", marginTop: 16, paddingTop: 14 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <b>AI 深度检查</b>
            <span className="ed-stat">语病 / 病句 / 不通顺</span>
            <span style={{ flex: 1 }} />
            <button
              className="btn sm primary"
              disabled={!text.trim() || aiLoading}
              onClick={() => void runAi()}
            >
              {aiLoading ? "AI 检查中…" : aiHasRun ? "重新 AI 检查" : "AI 深度检查"}
            </button>
          </div>
          <div className="card-sub" style={{ fontSize: 12, marginTop: 6 }}>
            使用当前「正文修改」工作流，读取当前编辑器里的全文（包括未保存内容），只返回问题，不会写入正文。
          </div>
          {aiLoading && <div className="ed-stat" style={{ marginTop: 10 }}><span className="spinner" /> AI 正在检查，可能需要几十秒…</div>}
          {aiError && <div className="notice error" style={{ marginTop: 10, whiteSpace: "pre-wrap" }}>{aiError}</div>}
          {aiHasRun && !aiLoading && !aiError && aiIssues.length === 0 && (
            <div className="notice" style={{ marginTop: 10, borderColor: "var(--green)" }}>AI 未发现明显的语病、病句或不通顺问题。</div>
          )}
          {aiIssues.map((issue, idx) => {
            const id = `ai-${idx}`;
            return (
              <IssueCard
                key={id}
                issue={issue}
                readOnly={readOnly}
                active={activeId === id}
                onJump={() => jumpIssue(issue, id)}
              />
            );
          })}
        </div>
      </div>
    </aside>
  );
}
