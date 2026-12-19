"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { assistantApi } from "../api/client";
import type { AssistantChatMessage, AssistantPendingView, AssistantStatus } from "../types";

const EXAMPLES = [
  "帮我新增一个角色卡：主角的师父，表面温和、实际在试探主角。",
  "给第 3 章加一条伏笔：主角捡到的玉佩刻着师父的名字。",
  "帮我把第 5 章的章节概要改得更紧张一点，并调整章设定。",
  "给第 6 章生成分镜细纲。",
  "新增第 2 卷《入城风云》，并加上前 3 章的大纲和设定。"
];

function timeText(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function bubbleStyle(isUser: boolean, isPending = false): CSSProperties {
  return {
    alignSelf: isUser ? "flex-end" : "flex-start",
    maxWidth: isUser ? "82%" : "92%",
    padding: "10px 12px",
    borderRadius: 12,
    background: isUser ? "var(--accent-soft)" : "var(--bg-elev2)",
    border: `1px solid ${isUser ? "var(--accent)" : isPending ? "var(--warning, #a66a00)" : "var(--border)"}`,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    fontSize: 13,
    lineHeight: 1.7,
    color: "var(--text)"
  };
}

export default function AssistantPanel({ storyId, onChanged }: { storyId: string; onChanged: () => Promise<void> }) {
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [pending, setPending] = useState<AssistantPendingView | null>(null);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const load = async () => {
    try {
      const r = await assistantApi.get(storyId);
      setMessages(r.messages);
      setPending(r.pending);
      setStatus(r.status);
    } catch (e) {
      setError((e as Error).message || "读取助手对话失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    setPending(null);
    setError("");
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending, pending, error]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending || pending || !status?.ready) return;
    setSending(true);
    setError("");
    setInput("");
    const tempId = `local-${Date.now()}`;
    const temp: AssistantChatMessage = { id: tempId, role: "user", content: text, at: Date.now() };
    setMessages((prev) => [...prev, temp]);
    try {
      const r = await assistantApi.send(storyId, text);
      setMessages(r.messages);
      setPending(r.pending);
      setStatus(r.status);
      if (r.changed) void onChanged().catch(() => {});
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setInput(text);
      setError((e as Error).message || "发送失败");
    } finally {
      setSending(false);
    }
  };

  const confirm = async () => {
    if (!pending || confirming) return;
    setConfirming(true);
    setError("");
    try {
      const r = await assistantApi.confirm(storyId, pending.id);
      setMessages(r.messages);
      setPending(r.pending);
      setStatus(r.status);
      if (r.changed) void onChanged().catch(() => {});
    } catch (e) {
      setError((e as Error).message || "确认失败");
    } finally {
      setConfirming(false);
    }
  };

  const cancel = async () => {
    if (!pending || cancelling) return;
    setCancelling(true);
    setError("");
    try {
      const r = await assistantApi.cancel(storyId, pending.id);
      setMessages(r.messages);
      setPending(r.pending);
      setStatus(r.status);
    } catch (e) {
      setError((e as Error).message || "取消失败");
    } finally {
      setCancelling(false);
    }
  };

  const ready = Boolean(status?.ready);
  const inputDisabled = loading || sending || Boolean(pending) || !ready;

  return (
    <>
    <div style={{ display: "flex", flexDirection: "column", height: "calc(100vh - 170px)", minHeight: 520 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: 17 }}>🤖 AI 助手</h2>
        {status?.model && <span className="badge faint">{status.model}</span>}
        <span style={{ flex: 1 }} />
        <span className="ed-stat">只操作当前故事 · 破坏性操作会先弹窗确认 · 动作由服务器校验</span>
      </div>

      {status && !status.ready && (
        <div className="notice error" style={{ marginBottom: 10 }}>
          {status.reason || "AI 辅助工作流不可用，请到 AI 设置 → AI 辅助中填写模型。"}
        </div>
      )}
      {status && status.ready && (
        <div className="card-sub" style={{ marginBottom: 10 }}>
          我可以新增/修改角色卡、故事线、伏笔、分卷和章节设定，也可以启动分镜、成章、复核工作流。聊天会按当前故事保存；删除、覆盖已有正文/分镜、自动修订等操作需要你确认后才会执行。
        </div>
      )}
      {error && <div className="notice error" style={{ marginBottom: 10, whiteSpace: "pre-wrap" }}>{error}</div>}

      <div className="card" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 0, overflow: "hidden" }}>
        <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
          {loading && <div className="empty"><span className="spinner" /> 加载对话…</div>}
          {!loading && messages.length === 0 && (
            <div style={{ margin: "auto", maxWidth: 700, textAlign: "center", padding: "20px 0" }}>
              <div style={{ fontSize: 34, marginBottom: 6 }}>🤖</div>
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>告诉我你想怎么调整这本故事</div>
              <div className="ed-stat" style={{ marginBottom: 16, whiteSpace: "normal" }}>
                我不会直接碰文件、代码、AI 设置或其他故事。当前故事里的锁定章节只供参考，不能修改。
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="btn sm"
                    style={{ whiteSpace: "normal", textAlign: "left", lineHeight: 1.6, maxWidth: 330 }}
                    disabled={!ready}
                    onClick={() => { setInput(ex); inputRef.current?.focus(); }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} style={{ display: "flex", flexDirection: "column", alignItems: m.role === "user" ? "flex-end" : "flex-start", gap: 4 }}>
              <div style={bubbleStyle(m.role === "user", m.pending)}>
                {m.content}
                {m.pending && (
                  <div style={{ marginTop: 6 }}>
                    <span className="badge draft">待确认，尚未执行</span>
                  </div>
                )}
                {m.actions?.length ? (
                  <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                    {m.actions.map((a, i) => (
                      <div key={`${m.id}-a-${i}`} style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12, color: a.status === "error" ? "var(--red)" : "var(--text-dim)", whiteSpace: "normal" }}>
                        <span>{a.status === "ok" ? "✅" : "❌"}</span>
                        <span style={{ flex: 1 }}>
                          {a.summary}
                          {a.status === "error" && a.error ? `：${a.error}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
              <span className="ed-stat" style={{ fontSize: 11 }}>{timeText(m.at)}</span>
            </div>
          ))}

          {sending && (
            <div style={{ alignSelf: "flex-start", maxWidth: "92%" }}>
              <div style={{ ...bubbleStyle(false), display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span className="spinner" /> AI 正在思考并校验要执行的操作…
              </div>
            </div>
          )}
        </div>

        <div style={{ borderTop: "1px solid var(--border)", padding: 12, display: "flex", gap: 8, alignItems: "flex-end", flexShrink: 0 }}>
          <textarea
            ref={inputRef}
            className="ed-input"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={ready ? "告诉助手你要修改什么…（Enter 发送，Shift+Enter 换行）" : "AI 辅助尚未配置，请先到 AI 设置填写模型"}
            disabled={inputDisabled}
            style={{ flex: 1, resize: "vertical", minHeight: 56, maxHeight: 180 }}
          />
          <button className="btn primary" disabled={inputDisabled || !input.trim()} onClick={() => void send()}>
            {sending ? "处理中…" : "发送"}
          </button>
        </div>
      </div>
    </div>

      {pending && typeof document !== "undefined" && createPortal(
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div className="card" style={{ width: 640, maxWidth: "96vw", maxHeight: "88vh", overflowY: "auto" }}>
            <div className="card-title">⚠️ 确认 AI 助手操作</div>
            <div className="card-sub">
              以下操作会修改当前故事。其中标记为「破坏性」的操作涉及删除、覆盖已有正文/分镜或自动重写；确认后整批才会执行，取消则一项也不执行。
            </div>
            {pending.reply && (
              <div className="notice info" style={{ whiteSpace: "pre-wrap", marginBottom: 10 }}>{pending.reply}</div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
              {pending.actions.map((a, i) => (
                <div key={`${pending.id}-a-${i}`} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-elev2)" }}>
                  <span>{a.destructive ? "⚠️" : "•"}</span>
                  <span style={{ flex: 1, fontSize: 13, whiteSpace: "pre-wrap" }}>{a.summary}</span>
                  {a.destructive && <span className="badge draft" style={{ color: "var(--red)", whiteSpace: "nowrap" }}>破坏性</span>}
                </div>
              ))}
            </div>
            {pending.actions.some((a) => a.destructive) && (
              <div className="notice warn" style={{ marginBottom: 10 }}>
                其中 {pending.actions.filter((a) => a.destructive).length} 项属于破坏性操作。请确认后再执行。
              </div>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => void cancel()} disabled={confirming || cancelling}>{cancelling ? "取消中…" : "取消"}</button>
              <button className="btn primary" onClick={() => void confirm()} disabled={confirming || cancelling}>{confirming ? "执行中…" : "确认执行"}</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
