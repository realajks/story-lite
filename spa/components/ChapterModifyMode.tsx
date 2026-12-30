"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import type { Editor } from "@tiptap/core";
import type { Chapter } from "../types";
import { resetEditorHistory } from "../lib/editorHistory";
import { BODY_LOCKED_MESSAGE } from "../lib/chapterLockMessage";
import FormatToolbar from "./FormatToolbar";
import ModifyProofreadPanel from "./ModifyProofreadPanel";
import { ProofHighlightExtension } from "../lib/proofHighlight";

type InsertLength = "auto" | "short" | "medium" | "long";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 服务端返回的纯文本段落 → TipTap 安全 HTML（每行一段） */
function textToParagraphHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => `<p>${escapeHtml(s)}</p>`)
    .join("");
}

export type ChapterModifyModeHandle = {
  isDirty: () => boolean;
  save: () => Promise<{ ok: boolean; message?: string }>;
  discardDraft: () => void;
};

/**
 * 修改模式：左侧沿用故事导航，右侧只显示正文编辑框。
 * 手动保存；保存后撤销历史清零，Ctrl+Z 不会越过最近保存点。
 * AI 插入只在预览确认后写入，插入是一次普通编辑，未保存前可 Ctrl+Z 撤销。
 * 未保存的修改会暂存在浏览器本地，供刷新/关闭后恢复；不写入服务器正式正文。
 */
const ChapterModifyMode = forwardRef<ChapterModifyModeHandle, {
  chapterId: string;
  chapter: Chapter | null;
  onExit: () => void;
}>(function ChapterModifyMode({ chapterId, chapter, onExit }, ref) {
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [savedAt, setSavedAt] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [lineMsg, setLineMsg] = useState("");

  const [aiReady, setAiReady] = useState(false);
  const [aiLoaded, setAiLoaded] = useState(false);
  const [aiNote, setAiNote] = useState("");

  const [insertOpen, setInsertOpen] = useState(false);
  const [idea, setIdea] = useState("");
  const [length, setLength] = useState<InsertLength>("auto");
  const [generating, setGenerating] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [insertErr, setInsertErr] = useState("");
  const [dirty, setDirty] = useState(false);
  const [draftInfo, setDraftInfo] = useState<{ content: string; at: number } | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const bodyLocked = Boolean(chapter?.locked);

  const editorRef = useRef<Editor | null>(null);
  const lastSavedRef = useRef("");
  const latestHtmlRef = useRef("");
  const loadedRef = useRef(false);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lineMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKey = `st-modify-draft-${chapterId}`;

  const markDirty = (next: boolean) => {
    dirtyRef.current = next;
    setDirty(next);
  };

  const stopDraftTimer = () => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  };

  const clearLocalDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { /* localStorage 不可用时忽略 */ }
  };

  const writeLocalDraft = (html: string) => {
    if (!loadedRef.current || !html) return;
    try {
      const text = editorRef.current?.getText().replace(/\s+/g, "") || "";
      if (!text) return; // 不把“清空”覆盖到上一份非空草稿上
      localStorage.setItem(draftKey, JSON.stringify({ content: html, at: Date.now() }));
    } catch { /* localStorage 不可用时忽略 */ }
  };

  const notify = (message: string) => {
    setLineMsg(message);
    if (lineMsgTimerRef.current) clearTimeout(lineMsgTimerRef.current);
    lineMsgTimerRef.current = setTimeout(() => setLineMsg(""), 3000);
  };

  const editor = useEditor({
    extensions: [StarterKit, Placeholder.configure({ placeholder: "开始修改正文……" }), ProofHighlightExtension],
    content: "",
    editable: false,
    editorProps: {
      attributes: {
        class: "chapter-editor-prose",
        style: "border-radius:12px;max-height:none;min-height:70vh;padding:32px 40px;font-size:16px;line-height:1.9;"
      }
    },
    onUpdate: ({ editor: ed }) => {
      if (!loadedRef.current) return;
      const html = ed.getHTML();
      latestHtmlRef.current = html;
      const nextDirty = html !== lastSavedRef.current;
      markDirty(nextDirty);
      setWordCount(ed.getText().replace(/\s+/g, "").length);
      stopDraftTimer();
      if (nextDirty) {
        draftTimerRef.current = setTimeout(() => {
          draftTimerRef.current = null;
          writeLocalDraft(html);
        }, 400);
      } else {
        clearLocalDraft();
      }
    }
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  const saveNow = async (): Promise<{ ok: boolean; message?: string }> => {
    const ed = editorRef.current;
    if (bodyLocked) {
      setError(BODY_LOCKED_MESSAGE);
      return { ok: false, message: BODY_LOCKED_MESSAGE };
    }
    if (!loadedRef.current || !ed) return { ok: true };
    if (savingRef.current) return { ok: false, message: "正在保存，请稍候再试。" };
    savingRef.current = true;
    setSaving(true);
    ed.setEditable(false);
    try {
      const html = ed.getHTML();
      if (html === lastSavedRef.current) {
        markDirty(false);
        stopDraftTimer();
        clearLocalDraft();
        setDraftInfo(null);
        return { ok: true };
      }
      const res = await fetch(`/api/chapters/${chapterId}/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: html })
      });
      const data = await res.json().catch(() => ({})) as { error?: string; word_count?: number };
      if (!res.ok) throw new Error(data.error || "保存失败");
      lastSavedRef.current = html;
      latestHtmlRef.current = html;
      markDirty(false);
      stopDraftTimer();
      clearLocalDraft();
      setDraftInfo(null);
      setWordCount(Number(data.word_count) || 0);
      setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
      setError("");
      // 保存点是撤销的下限：清空此前的撤销历史，但保留当前正文/选区/滚动位置。
      resetEditorHistory(ed);
      return { ok: true };
    } catch (e) {
      const message = (e as Error).message || "保存失败";
      setError(message);
      return { ok: false, message };
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const discardDraft = () => {
    stopDraftTimer();
    clearLocalDraft();
    setDraftInfo(null);
  };

  const restoreDraft = () => {
    if (!editor || !draftInfo) return;
    if (bodyLocked) {
      notify(BODY_LOCKED_MESSAGE);
      return;
    }
    if (dirtyRef.current && !window.confirm("恢复本地草稿会覆盖当前未保存的修改，确定继续？")) return;
    editor.chain().setContent(draftInfo.content, { emitUpdate: false }).setMeta("addToHistory", false).run();
    const html = editor.getHTML();
    latestHtmlRef.current = html;
    markDirty(html !== lastSavedRef.current);
    setWordCount(editor.getText().replace(/\s+/g, "").length);
    resetEditorHistory(editor);
    setDraftInfo(null);
    notify("已恢复本地草稿（尚未保存，确认后请点「保存」）。");
  };

  // 修改模式只保留左侧导航 + 正文：隐藏全局顶栏
  useEffect(() => {
    document.body.classList.add("modify-focus");
    return () => { document.body.classList.remove("modify-focus"); };
  }, []);

  // 读取正文 + 修改模式 AI 配置
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/chapters/${chapterId}/content`);
        const data = await res.json().catch(() => ({})) as {
          error?: string; user_version?: string; ai_draft?: string;
          word_count?: number; user_version_at?: number;
        };
        if (!res.ok) throw new Error(data.error || "读取正文失败");
        if (cancelled) return;
        const cur = data.user_version || data.ai_draft || "";
        // 与编辑正文页一致：初始载入不计入撤销历史，避免撤销到空白文档
        editor.chain().setContent(cur, { emitUpdate: false }).setMeta("addToHistory", false).run();
        const html = editor.getHTML();
        lastSavedRef.current = html;
        latestHtmlRef.current = html;
        loadedRef.current = true;
        markDirty(false);
        try {
          const raw = localStorage.getItem(draftKey);
          if (raw) {
            const d = JSON.parse(raw) as { content?: unknown; at?: unknown };
            if (typeof d.content === "string" && d.content && d.content !== html) {
              setDraftInfo({ content: d.content, at: typeof d.at === "number" ? d.at : Date.now() });
            } else {
              localStorage.removeItem(draftKey);
              setDraftInfo(null);
            }
          } else {
            setDraftInfo(null);
          }
        } catch {
          clearLocalDraft();
          setDraftInfo(null);
        }
        setWordCount(Number(data.word_count) || 0);
        if (data.user_version_at) {
          setSavedAt(new Date(data.user_version_at).toLocaleTimeString("zh-CN", { hour12: false }));
        }
        setReady(true);
      } catch (e) {
        if (!cancelled) setError((e as Error).message || "读取正文失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [chapterId, editor]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((r) => r.json())
      .then((s: {
        workflowEnabled?: Record<string, boolean>;
        workflowModel?: Record<string, string>;
        workflowLabels?: Record<string, string>;
      }) => {
        if (cancelled) return;
        const label = s.workflowLabels?.modify || "正文修改";
        const enabled = s.workflowEnabled?.modify !== false;
        const model = String(s.workflowModel?.modify ?? "").trim();
        setAiReady(enabled && Boolean(model));
        setAiNote(!enabled
          ? `「${label}」工作流未启用（AI 设置 → ${label}）`
          : !model
            ? `「${label}」未填写具体模型（AI 设置 → ${label}）`
            : "");
      })
      .catch(() => { if (!cancelled) { setAiReady(false); setAiNote("读取 AI 设置失败"); } })
      .finally(() => { if (!cancelled) setAiLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  const busy = generating || preview !== null;
  const editingDisabled = busy || saving;
  useEffect(() => {
    if (editor) editor.setEditable(ready && !editingDisabled && !bodyLocked);
  }, [editor, ready, editingDisabled, bodyLocked]);

  // 刷新/关闭页面只给浏览器原生提示；未保存内容留在本地草稿，下次进入时可恢复。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      writeLocalDraft(latestHtmlRef.current);
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      stopDraftTimer();
      if (lineMsgTimerRef.current) {
        clearTimeout(lineMsgTimerRef.current);
        lineMsgTimerRef.current = null;
      }
      abortRef.current?.abort();
    };
  }, []);

  const handleExit = () => {
    onExit();
  };

  useImperativeHandle(ref, () => ({
    isDirty: () => dirtyRef.current,
    save: saveNow,
    discardDraft
  }));

  const aiDisabledReason = bodyLocked
    ? BODY_LOCKED_MESSAGE
    : !ready
    ? "正文还在载入…"
    : !aiLoaded
        ? "正在读取修改 AI 设置…"
        : !aiReady
          ? (aiNote || "正文修改 AI 未就绪（AI 设置 → 正文修改）。")
          : "";
  const aiDisabled = Boolean(aiDisabledReason);

  const openInsert = () => {
    if (aiDisabled || !editor) return;
    setInsertErr("");
    setInsertOpen(true);
  };

  const closeInsert = () => {
    abortRef.current?.abort();
    setGenerating(false);
    setPreview(null);
    setInsertErr("");
    setInsertOpen(false);
    anchorRef.current = null;
  };

  const stopInsert = () => {
    abortRef.current?.abort();
  };

  const startInsert = async (reuseAnchor = false) => {
    if (!editor || generating) return;
    const ideaText = idea.trim();
    if (!ideaText) {
      setInsertErr("请先写一下想插入的剧情思路。");
      return;
    }
    if (!reuseAnchor || anchorRef.current === null) {
      anchorRef.current = editor.state.selection.empty
        ? editor.state.selection.from
        : editor.state.selection.to;
    }
    const pos = anchorRef.current;
    if (pos === null) return;
    const beforeRaw = editor.state.doc.textBetween(0, pos, "\n");
    const afterRaw = editor.state.doc.textBetween(pos, editor.state.doc.content.size, "\n");
    const before = beforeRaw.trim().length > 2500 ? beforeRaw.slice(-2500) : beforeRaw;
    const after = afterRaw.trim().length > 2500 ? afterRaw.slice(0, 2500) : afterRaw;

    const ac = new AbortController();
    abortRef.current = ac;
    setInsertErr("");
    setPreview(null);
    setGenerating(true);

    let full = "";
    let finalText = "";
    try {
      const res = await fetch(`/api/modify/chapters/${chapterId}/insert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: ideaText, before, after, length }),
        signal: ac.signal
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(d.error || "生成失败");
      }
      if (!res.body) throw new Error("AI 响应无流");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const handleEvent = (block: string) => {
        let event = "message";
        let dataStr = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) return;
        let data: { text?: unknown; message?: unknown } = {};
        try { data = JSON.parse(dataStr) as { text?: unknown; message?: unknown }; } catch { return; }
        if (event === "delta" && typeof data.text === "string") {
          full += data.text;
          setPreview(full);
        } else if (event === "done") {
          finalText = typeof data.text === "string" ? data.text : full;
          full = finalText;
          setPreview(finalText);
        } else if (event === "error") {
          throw new Error(typeof data.message === "string" ? data.message : "生成失败");
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          handleEvent(block);
        }
      }
      if (buffer.trim()) handleEvent(buffer);
      if (!finalText) finalText = full;
      const text = finalText.trim();
      if (!text) throw new Error("AI 未返回可插入的内容，请重试。");
      setPreview(text);
    } catch (e) {
      if ((e as Error).name === "AbortError" || ac.signal.aborted) {
        setPreview(null);
        setInsertErr("已停止。");
      } else {
        setPreview(null);
        setInsertErr((e as Error).message || "生成失败");
      }
      anchorRef.current = null;
    } finally {
      setGenerating(false);
      if (abortRef.current === ac) abortRef.current = null;
    }
  };

  const applyInsert = async () => {
    if (!editor || preview === null || anchorRef.current === null) return;
    if (bodyLocked) {
      setInsertErr(BODY_LOCKED_MESSAGE);
      return;
    }
    const html = textToParagraphHtml(preview);
    if (!html) {
      setInsertErr("预览为空，不能插入。");
      return;
    }
    const pos = anchorRef.current;
    try {
      editor.setEditable(true);
      const beforeHtml = editor.getHTML();
      editor.chain().focus().insertContentAt(pos, html).run();
      const nextHtml = editor.getHTML();
      if (nextHtml === beforeHtml) throw new Error("当前位置无法插入，请换个位置再试。");
      latestHtmlRef.current = nextHtml;
      anchorRef.current = null;
      setPreview(null);
      setInsertErr("");
      setInsertOpen(false);
      setIdea("");
      markDirty(nextHtml !== lastSavedRef.current);
      notify("已插入正文（尚未保存），确认后请点「保存」。");
    } catch (e) {
      editor.setEditable(false);
      setInsertErr((e as Error).message || "插入失败");
    }
  };

  const title = chapter?.title || "未命名章";
  const chapterNo = chapter?.chapter_no;

  return (
    <div style={{ maxWidth: checkOpen ? 1480 : 980, margin: "0 auto", padding: "18px 24px 130px", transition: "max-width .18s ease" }}>
      <div className={checkOpen ? "modify-check-layout" : undefined}>
      <div className="modify-check-main">
      <div
        style={{
          position: "sticky",
          top: 0,
          zIndex: 40,
          marginBottom: 6,
          background: "var(--bg)"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 0 8px" }}>
          <span style={{ fontSize: 12, color: "var(--text-faint)" }}>修改模式</span>
          {chapterNo ? <span style={{ fontWeight: 600 }}>第 {chapterNo} 章《{title}》</span> : <span style={{ fontWeight: 600 }}>{title}</span>}
          {bodyLocked && (
            <span
              className="badge faint"
              title={BODY_LOCKED_MESSAGE}
              style={{ color: "var(--warn)", borderColor: "var(--warn-line, var(--warn))" }}
            >
              🔒 {BODY_LOCKED_MESSAGE}
            </span>
          )}
          <span style={{ flex: 1 }} />
          <span className="ed-stat">
            {wordCount} 字
            {saving ? " · 保存中…" : dirty ? " · 有未保存修改" : savedAt ? ` · 已保存 ${savedAt}` : ""}
          </span>
          <button
            className="btn sm"
            disabled={!ready}
            title="检查的/地/得、标点、空格和常见用字；可进一步用 AI 检查语病、病句与不通顺"
            onClick={() => setCheckOpen((v) => !v)}
          >{checkOpen ? "收起检查" : "检查"}</button>
          <button
            className="btn sm primary"
            disabled={!ready || bodyLocked || !dirty || saving}
            title={bodyLocked ? BODY_LOCKED_MESSAGE : dirty ? "保存修改结果（落盘）" : "当前没有未保存的修改"}
            onClick={() => void saveNow()}
          >保存</button>
          <button className="btn sm" disabled={saving} onClick={handleExit}>退出修改模式</button>
        </div>
        {!loading && (
          <FormatToolbar
            editor={editor}
            disabled={!ready || editingDisabled}
            readOnly={bodyLocked}
            onNotice={notify}
          />
        )}
      </div>

      {draftInfo && (
        <div className="notice warn" style={{ marginBottom: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 260 }}>
            发现本地未保存草稿（{new Date(draftInfo.at).toLocaleString("zh-CN", { hour12: false })}，约 {draftInfo.content.replace(/<[^>]+>/g, "").replace(/\s+/g, "").length} 字）。恢复后不会自动写入服务器。
          </span>
          <button
            className="btn sm primary"
            disabled={bodyLocked}
            title={bodyLocked ? BODY_LOCKED_MESSAGE : "恢复本地草稿"}
            onClick={restoreDraft}
          >恢复草稿</button>
          <button className="btn sm" onClick={discardDraft}>丢弃草稿</button>
        </div>
      )}
      {error && <div className="notice error" style={{ marginBottom: 10 }}>{error}</div>}
      {lineMsg && <div className="notice info" style={{ marginBottom: 10 }}>{lineMsg}</div>}
      {loading ? (
        <div className="empty"><span className="spinner" />载入正文…</div>
      ) : (
        <EditorContent editor={editor} />
      )}
      </div>

      {checkOpen && (
        <ModifyProofreadPanel
          chapterId={chapterId}
          editor={editor}
          readOnly={bodyLocked}
          onClose={() => setCheckOpen(false)}
        />
      )}
      </div>

      <div
        className="modify-float-actions"
        style={{
          position: "fixed",
          right: checkOpen ? 424 : 28,
          bottom: 28,
          zIndex: 210,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end",
          gap: 10
        }}
      >
        {insertOpen && (
          <div
            className="card"
            style={{
              width: 480,
              maxWidth: "88vw",
              maxHeight: "70vh",
              overflowY: "auto",
              marginBottom: 0,
              boxShadow: "0 12px 38px rgba(0,0,0,0.42)"
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <b>✨ AI 插入剧情</b>
              <span className="ed-stat" style={{ fontSize: 11 }}>插入到当前光标/选区之后</span>
              <span style={{ flex: 1 }} />
              <button className="btn sm ghost" onClick={closeInsert} title="关闭">✕</button>
            </div>

            {preview === null ? (
              <>
                <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
                  只写大概思路即可，AI 会结合插入点前后文补写。预览确认前不会改动正文。
                </div>
                <textarea
                  className="ed-input"
                  rows={3}
                  autoFocus
                  value={idea}
                  disabled={generating}
                  onChange={(e) => setIdea(e.target.value)}
                  placeholder="例：这里让主角和卫子夫争执，最后以他摔门离开收尾"
                />
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
                  <select
                    className="ed-input"
                    style={{ width: 180 }}
                    value={length}
                    disabled={generating}
                    onChange={(e) => setLength(e.target.value as InsertLength)}
                  >
                    <option value="auto">篇幅：自动</option>
                    <option value="short">篇幅：短（约 200–400 字）</option>
                    <option value="medium">篇幅：中（约 400–800 字）</option>
                    <option value="long">篇幅：长（约 800–1500 字）</option>
                  </select>
                  <span style={{ flex: 1 }} />
                  {generating ? (
                    <button className="btn sm" onClick={stopInsert}>停止</button>
                  ) : (
                    <button
                      className="btn sm primary"
                      onClick={() => void startInsert(false)}
                      disabled={!idea.trim()}
                    >
                      生成预览
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
                  {generating
                    ? "正在生成…（预览期间正文暂时只读）"
                    : "预览（可直接修改；确认后插入正文，Ctrl+Z 可撤销）"}
                </div>
                <textarea
                  className="ed-input"
                  rows={9}
                  value={preview}
                  disabled={generating}
                  onChange={(e) => setPreview(e.target.value)}
                />
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
                  <span style={{ flex: 1 }} />
                  {generating ? (
                    <button className="btn sm" onClick={stopInsert}>停止</button>
                  ) : (
                    <>
                      <button className="btn sm" onClick={() => void startInsert(true)} disabled={!idea.trim()}>
                        重新生成
                      </button>
                      <button className="btn sm" onClick={closeInsert}>取消</button>
                      <button
                        className="btn sm primary"
                        onClick={() => void applyInsert()}
                        disabled={!preview.trim()}
                      >
                        插入正文
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
            {insertErr && <div className="notice error" style={{ marginTop: 8, fontSize: 12 }}>{insertErr}</div>}
            {generating && (
              <div className="ed-stat" style={{ marginTop: 8 }}>AI 正在写，生成期间正文暂不可编辑；可点「停止」取消。</div>
            )}
          </div>
        )}

        {!insertOpen && (
          <button
            className="btn primary"
            onClick={openInsert}
            disabled={aiDisabled}
            title={aiDisabledReason || "AI 根据当前光标/选区的前后文，插入一段剧情描述"}
          >
            ✨ 插入剧情
          </button>
        )}
      </div>
    </div>
  );
});

export default ChapterModifyMode;
