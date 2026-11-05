"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import NoteSticker from "./NoteSticker";
import { useJobs, jobBusy } from "../hooks/useJobs";
import { digestApi, outlineApi } from "../api/client";
import type { Note } from "../types";

interface Props {
  chapterId: string;
  title: string;
  onBack: () => void;
}

interface Segment { plot_point_id: string; seq: number; ai: string; user: string; }
interface WriterResult { ai_draft: string; segments: { plot_point_id: string; html: string }[]; word_count: number; note: string; }
interface LearnDiff { label: string; original: string; modified: string; changed: boolean; }
interface LearnResult {
  version: number; diff_summary: string;
  added: { rule_id: string; description: string; example?: string }[];
  modified: { rule_id: string; description: string }[];
  reinforced: { rule_id: string; description: string }[];
  diff: LearnDiff[];
}
interface PlotPointInfo { id: string; seq: number; function?: string; summary?: string; }

function ToolBtn({ onClick, active, label, title }: {
  onClick: () => void; active?: boolean; label: string; title?: string;
}) {
  return (
    <button type="button" className={`ed-btn${active ? " active" : ""}`}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick} title={title}>
      {label}
    </button>
  );
}

export default function ChapterEditor({ chapterId, title, onBack }: Props) {
  const [wordCount, setWordCount] = useState(0);
  const [savedAt, setSavedAt] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // M3
  const [review, setReview] = useState<{ checked_at: number; stats: { charCount: number; sentenceCount: number; paragraphCount: number }; deviations: { metric: string; label: string; value: number; range: [number, number]; unit: string; level: string }[]; hits: { paragraph: number; snippet: string; rule: string; problem: string; suggestion: string }[]; verified: number[]; note?: string } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [polish, setPolish] = useState<{ original: string; polished: string; note: string } | null>(null);
  const [polishing, setPolishing] = useState(false);
  const [polishInstruction, setPolishInstruction] = useState("");

  // M4/M5
  const [aiWriting, setAiWriting] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [providerList, setProviderList] = useState<{ name: string; label: string }[]>([]);
  const [modelOverride, setModelOverride] = useState("");
  const [storyId, setStoryId] = useState("");
  const [styleList, setStyleList] = useState<string[]>([]);
  const jobs = useJobs();
  // 章级正文任务在跑：成章/审查/润色（storyId 载入后才生效）
  const busyChapter = Boolean(storyId && jobBusy(jobs, { storyId, chapterId }));
  const [styleSel, setStyleSel] = useState("");
  const [opMsg, setOpMsg] = useState("");
  const [digesting, setDigesting] = useState(false);
  const [locked, setLocked] = useState(false);
  // 右侧章便签栏
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [notesWidth, setNotesWidth] = useState(() => Number(localStorage.getItem("st-notes-w") || 250));
  const [notesHidden, setNotesHidden] = useState(() => localStorage.getItem("st-notes-hide") === "1");
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const [writing, setWriting] = useState(false);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [points, setPoints] = useState<PlotPointInfo[]>([]);
  const [learning, setLearning] = useState(false);
  const [learnResult, setLearnResult] = useState<LearnResult | null>(null);
  const [learnHint, setLearnHint] = useState<{ hasAi: boolean; hasUser: boolean; changed: number }>({ hasAi: false, hasUser: false, changed: 0 });

  const doSave = useCallback(async (html: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/chapters/${chapterId}/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: html })
      });
      if (!res.ok) throw new Error("保存失败");
      const data = await res.json();
      setWordCount(data.word_count ?? 0);
      setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
      setError("");
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, [chapterId]);

  const editor = useEditor({
    extensions: [StarterKit, Placeholder.configure({ placeholder: "从这里开始写正文……" })],
    content: "",
    editorProps: { attributes: { class: "chapter-editor-prose" } },
    onUpdate: ({ editor: ed }) => {
      setWordCount(ed.getText().replace(/\s+/g, "").length);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void doSave(ed.getHTML()), 900);
    }
  });

  // 载入：正文（新结构）+ 审查 + 设置 + 学习预览 + 剧情点
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    (async () => {
      try {
        const [cRes, rRes, sRes, lRes, dRes] = await Promise.all([
          fetch(`/api/chapters/${chapterId}/content`),
          fetch(`/api/review/chapters/${chapterId}`),
          fetch(`/api/settings`),
          fetch(`/api/learn/chapters/${chapterId}`),
          fetch(`/api/detail/chapters/${chapterId}`)
        ]);
        const cData = await cRes.json();
        if (!cancelled) {
          const cur = cData.user_version || cData.ai_draft || "";
          if (cur) editor.commands.setContent(cur, { emitUpdate: false });
          setWordCount(cData.word_count ?? 0);
          setSegments(cData.segments ?? []);
          if (cData.user_version_at) setSavedAt(new Date(cData.user_version_at).toLocaleTimeString("zh-CN", { hour12: false }));
        }
        const rData = await rRes.json();
        if (!cancelled && rData.review) setReview(rData.review);
        const sData = await sRes.json();
        if (!cancelled) {
          setAiWriting(sData.aiWriting === true);
          setDigestEnabled(sData.digestEnabled !== false);
          setProviderList(
            Object.keys(sData.providers ?? {})
              // 云服务需已配 Key；local/custom 配好 Base URL 即可选（本地服务常免 Key）
              .filter((n) => sData.providers[n]?.key_set || ((n === "local" || n === "custom") && Boolean(sData.providers[n]?.baseUrl)))
              .map((n) => ({ name: n, label: sData.labels?.[n] ?? n }))
          );
        }
        const lData = await lRes.json();
        if (!cancelled) setLearnHint({ hasAi: lData.hasAi, hasUser: lData.hasUser, changed: lData.diff?.length ?? 0 });
        const dData = await dRes.json();
        if (!cancelled && dData.plot_points) {
          setPoints(dData.plot_points.map((p: PlotPointInfo) => ({ id: p.id, seq: p.seq, function: p.function, summary: p.summary })));
          const sid = dData.chapter?.story_id ?? "";
          setStoryId(sid);
          if (sid) {
            fetch(`/api/stories/${sid}/styles`).then((r) => r.json()).then((sd) => {
              if (!cancelled) setStyleList(sd.enabled ?? sd.story ?? []);
            }).catch(() => { /* ignore */ });
          }
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [chapterId, editor]);

  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (streamDrain.current) clearTimeout(streamDrain.current);
  }, []);

  const reloadNotes = useCallback(async () => {
    try {
      const r = await fetch(`/api/notes/chapter/${chapterId}`);
      const d = await r.json();
      setNotes(d.notes ?? []);
    } catch { /* ignore */ } finally {
      setNotesLoading(false);
    }
  }, [chapterId]);

  useEffect(() => { void reloadNotes(); }, [reloadNotes]);

  // 拖拽调宽（右列）
  const onResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startW: notesWidth };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const w = Math.min(460, Math.max(200, dragRef.current.startW + (dragRef.current.startX - ev.clientX)));
      setNotesWidth(w);
    };
    const onUp = () => {
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  useEffect(() => { localStorage.setItem("st-notes-w", String(notesWidth)); }, [notesWidth]);
  useEffect(() => { localStorage.setItem("st-notes-hide", notesHidden ? "1" : "0"); }, [notesHidden]);

  const chain = () => editor?.chain().focus();

  // ===== M5 成章（方案 A：SSE 流式，正文逐字显示）=====
  const [streamPanel, setStreamPanel] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamPhase, setStreamPhase] = useState<"thinking" | "prose" | "mapping">("thinking");
  const streamBoxRef = useRef<HTMLDivElement | null>(null);
  const streamAbort = useRef<AbortController | null>(null);
  // 流式增量先攒在 ref 里，定时批量刷屏（~16 次/秒），避免逐片重渲染长文导致画面冻结
  const streamPending = useRef("");
  const reasonPending = useRef("");
  const gotText = useRef(false);
  const [streamReason, setStreamReason] = useState("");
  const [reasonOpen, setReasonOpen] = useState(true);
  const streamDrain = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleStreamFlush = () => {
    if (streamDrain.current) return;
    streamDrain.current = setTimeout(() => {
      streamDrain.current = null;
      if (streamPending.current) {
        const chunk = streamPending.current;
        streamPending.current = "";
        setStreamText((t) => t + chunk);
      }
      if (reasonPending.current) {
        const rchunk = reasonPending.current;
        reasonPending.current = "";
        setStreamReason((t) => t + rchunk);
      }
    }, 60);
  };
  const clearStreamFlush = () => {
    if (streamDrain.current) { clearTimeout(streamDrain.current); streamDrain.current = null; }
  };

  useEffect(() => {
    const el = streamBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [streamText, streamPhase, streamReason, reasonOpen]);
  const reasonBoxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = reasonBoxRef.current;
    if (el && reasonOpen) el.scrollTop = el.scrollHeight;
  }, [streamReason, reasonOpen]);

  const applyWriterResult = (r: WriterResult) => {
    editor?.commands.setContent(r.ai_draft, { emitUpdate: false });
    setWordCount(r.word_count ?? 0);
    setSegments((r.segments ?? []).map((s, i) => ({ plot_point_id: s.plot_point_id, seq: i + 1, ai: s.html, user: s.html })));
    setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
    setReview(null);
    setLearnResult(null);
  };

  // 成章模型/文风：选择即记忆（按故事持久化），下次进入自动恢复
  const providerLabel = (name: string) => providerList.find((p) => p.name === name)?.label ?? name;
  const setOverridePersist = (v: string) => {
    setModelOverride(v);
    if (storyId) localStorage.setItem(`st-wm-provider-${storyId}`, v);
  };
  const setStylePersist = (v: string) => {
    setStyleSel(v);
    if (storyId) localStorage.setItem(`st-wm-style-${storyId}`, v);
  };
  useEffect(() => {
    if (!storyId) return;
    const pm = localStorage.getItem(`st-wm-provider-${storyId}`);
    if (pm && providerList.some((p) => p.name === pm)) setModelOverride(pm);
    const ps = localStorage.getItem(`st-wm-style-${storyId}`);
    if (ps && styleList.includes(ps)) setStyleSel(ps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyId, providerList, styleList]);

  const draftWithAI = async () => {
    // 成章 = 重写：编辑器有旧稿先确认，再清空（服务端 .legacy 留档）后全新生成
    const hadText = Boolean(editor?.getText().trim());
    if (hadText && !window.confirm("正文已有旧稿。成章会先清空旧稿再全新生成（旧稿自动留档，可回滚）。确定继续？")) return;
    setWriting(true);
    setError("");
    setOpMsg("");
    clearStreamFlush();
    streamPending.current = "";
    reasonPending.current = "";
    gotText.current = false;
    setStreamText("");
    setStreamReason("");
    setReasonOpen(true);
    setStreamPhase("thinking");
    setStreamPanel(true);
    const ctrl = new AbortController();
    streamAbort.current = ctrl;
    let doneResult: WriterResult | null = null;
    try {
      if (hadText) {
        await fetch(`/api/chapters/${chapterId}/content/clear`, { method: "POST" });
        editor?.commands.setContent("", { emitUpdate: false });
        setWordCount(0);
      }
      const res = await fetch(`/api/writer/chapters/${chapterId}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "", provider: modelOverride || undefined, style: styleSel || undefined }),
        signal: ctrl.signal
      });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "生成失败");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let frame: { event: string; data: string } | null = null;
      const commit = () => {
        if (!frame) return;
        const { event, data } = frame;
        frame = null;
        if (event === "delta") {
          try {
            const j = JSON.parse(data) as { text?: string };
            if (j.text) {
              if (!gotText.current) { gotText.current = true; setReasonOpen(false); }
              setStreamPhase("prose");
              streamPending.current += j.text;
              scheduleStreamFlush();
            }
          } catch { /* ignore */ }
        } else if (event === "reason") {
          try {
            const j = JSON.parse(data) as { text?: string };
            if (j.text) {
              reasonPending.current += j.text;
              scheduleStreamFlush();
            }
          } catch { /* ignore */ }
        } else if (event === "phase") {
          try {
            const j = JSON.parse(data) as { phase?: string };
            if (j.phase === "mapping") setStreamPhase("mapping");
          } catch { /* ignore */ }
        } else if (event === "done") {
          try {
            doneResult = JSON.parse(data) as WriterResult;
          } catch { /* ignore */ }
        } else if (event === "error") {
          let msg = "生成失败";
          try {
            const j = JSON.parse(data) as { message?: string };
            if (j.message) msg = j.message;
          } catch { /* 保留默认 */ }
          throw new Error(msg);
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line === "") { commit(); continue; }
          if (line.startsWith("event:")) {
            if (!frame) frame = { event: line.slice(6).trim(), data: "" };
          } else if (line.startsWith("data:")) {
            if (frame) frame.data += (frame.data ? "\n" : "") + line.slice(5).trimStart();
          }
        }
      }
      commit();
      if (doneResult) {
        applyWriterResult(doneResult);
        setStreamPanel(false);
        setOpMsg(`已由 ${modelOverride ? providerLabel(modelOverride) : "按设置（默认）"} · 文风「${styleSel || "默认文风"}」全新成章${hadText ? "（旧稿已清空留档）" : ""}，可在下方剧情点栏对照修改`);
        // 定稿归纳自动执行（仅在总开关开启时；失败静默可在工具栏手动再试）
        try { if (storyId && digestEnabled) await digestApi.run(chapterId); } catch { /* 可在工具栏手动再试 */ }
      } else if (!ctrl.signal.aborted) {
        throw new Error("连接中断，未收到完整结果");
      }
    } catch (e) {
      if ((e as Error).name === "AbortError" || ctrl.signal.aborted) {
        setError(hadText ? "已停止生成：旧稿已清空留档，正文已清空。可再次成章或手动写作。" : "已停止生成（本次未写入章节）。");
      } else {
        setError((e as Error).message);
      }
    } finally {
      setWriting(false);
      setStreamPanel(false);
      clearStreamFlush();
      streamPending.current = "";
      reasonPending.current = "";
    }
  };

  const stopDraft = () => {
    streamAbort.current?.abort();
  };

    // 📋 定稿归纳：一次完成 章剧情摘要/人物经历/故事线进度/正文伏笔候选（覆盖式，以当前正文为准）
  const runDigest = async () => {
    if (!storyId || digesting) return;
    if (!editor?.getText().trim()) {
      setOpMsg("本章还没有正文，先写正文或成章后再「定稿归纳」。");
      return;
    }
    setDigesting(true);
    setOpMsg("");
    try {
      const r = await digestApi.run(chapterId);
      const res = r.result;
      const cand = res.candidates.length ? `；识别到 ${res.candidates.length} 条正文伏笔候选 → 去「📌 伏笔管理」确认建档` : "";
      setOpMsg(
        `📋 定稿归纳完成：章摘要${res.chapter_summary ? "✓" : "—"} · 人物经历 ${res.characters_updated} 位` +
        (res.unknown_names.length ? `（未建档：${res.unknown_names.join("、")}）` : "") +
        ` · 故事线 ${res.lines_updated} 条${cand}。正文再改动后可重跑，结果覆盖旧版。`
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDigesting(false);
    }
  };

  /** 🔒 锁定定稿 / 解锁：锁定章在重生成章纲时保留，作为后续规划的事实边界 */
  const toggleLock = async () => {
    try {
      await outlineApi.updateChapter(chapterId, { locked: !locked });
      const next = !locked;
      setLocked(next);
      setOpMsg(next
        ? "🔒 已锁定定稿：重生成章纲时本章保留、后续规划以本章为事实依据（正文再改动请重新「📋 定稿归纳」）。"
        : "🔓 已解锁：重生成章纲时本章不再受保护（旧稿仍会留档）。");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void fetch(`/api/outline/chapters/${chapterId}`).then((r) => r.json())
      .then((d) => setLocked(Boolean(d?.chapter?.locked))).catch(() => { /* ignore */ });
  }, [chapterId]);

  // ===== M5 学习 =====
  const runLearn = async () => {
    setLearning(true);
    setError("");
    try {
      const res = await fetch(`/api/learn/chapters/${chapterId}/run`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "学习失败");
      setLearnResult(data.result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLearning(false);
    }
  };

  // ===== M3 审查/润色 =====
  const runReview = async () => {
    setReviewing(true);
    setError("");
    try {
      const res = await fetch(`/api/review/chapters/${chapterId}/run`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "审查失败");
      setReview(data.review);
    } catch (e) { setError((e as Error).message); } finally { setReviewing(false); }
  };

  const runPolish = async () => {
    setPolishing(true);
    setError("");
    try {
      const res = await fetch(`/api/polish/chapters/${chapterId}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instruction: polishInstruction })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "润色失败");
      setPolish(data);
    } catch (e) { setError((e as Error).message); } finally { setPolishing(false); }
  };

  const applyPolish = async () => {
    if (!polish) return;
    const ok = await doSave(polish.polished);
    if (ok) {
      editor?.commands.setContent(polish.polished, { emitUpdate: false });
      setPolish(null);
      setPolishInstruction("");
      setReview(null);
    }
  };

  return (
    <div className="chapter-editor">
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
        <button className="btn sm" onClick={onBack}>← 返回</button>
        <span style={{ fontWeight: 600 }}>{title || "未命名章"}</span>
        <span className="ed-stat">正文 {wordCount} 字</span>
        {savedAt && <span className="ed-stat">已保存 {savedAt}</span>}
        {loading && <span className="ed-stat">载入中…</span>}
        <div style={{ flex: 1 }} />
        {aiWriting && (
          <>
            <label className="ed-model-pick" title="仅对「🤖 成章」生效；选择会自动记住，下次进入本故事自动恢复（无需点保存）">
              <span>成章模型</span>
              <select className="ed-input" value={modelOverride} onChange={(e) => setOverridePersist(e.target.value)}>
                <option value="">按设置（默认）</option>
                {providerList.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
              </select>
            </label>
            <label className="ed-model-pick" title="本章使用的文风（故事级模板）；选择会自动记住，下次进入本故事恢复">
              <span>文风</span>
              <select className="ed-input" value={styleSel} onChange={(e) => setStylePersist(e.target.value)}>
                <option value="">默认文风</option>
                {styleList.filter((x) => x !== "默认文风").map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
            <button className="btn sm" disabled={writing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : "按细纲剧情点写完整章，写作过程实时显示，完成后自动落位"} onClick={() => void draftWithAI()}>
              {writing ? "写作中…" : "🤖 成章"}
            </button>
          </>
        )}
        <button className="btn sm" disabled={learning || !learnHint.hasAi || !learnHint.hasUser || learnHint.changed === 0}
          title={learnHint.changed > 0 ? `有 ${learnHint.changed} 处修改可学习` : "需要 AI 成章 + 你修改后才能学习"}
          onClick={() => void runLearn()}>
          {learning ? "学习中…" : "🧠 学习我的修改"}
        </button>
        <button className="btn sm" disabled={reviewing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : undefined} onClick={() => void runReview()}>
          {reviewing ? "审查中…" : "🔍 文风审查"}
        </button>
        <button className="btn sm" disabled={polishing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : undefined} onClick={() => void runPolish()}>
          {polishing ? "润色中…" : "✨ 润色"}
        </button>
        {digestEnabled && (
          <button
            className="btn sm"
            disabled={digesting || !editor || !editor.getText().trim()}
            title="📋 定稿归纳：一次完成 章剧情摘要 + 人物经历 + 故事线进度 + 正文伏笔候选。以当前正文为准、覆盖旧结果（正文改动后重跑；AI 成章的章写完会自动执行；总开关在 AI 设置里）"
            onClick={() => void runDigest()}
          >
            {digesting ? "归纳中…" : "📋 定稿归纳"}
          </button>
        )}
        <button
          className={`btn sm ${locked ? "" : "ghost"}`}
          title={locked
            ? "已锁定定稿：重生成章纲时本章保留、后续规划以已写内容为准续推。点击解锁"
            : "锁定定稿：重生成章纲时保留本章，后续章纲/细纲以你写的内容为准承接续写"}
          onClick={() => void toggleLock()}
        >
          {locked ? "🔓 解锁" : "🔒 锁定定稿"}
        </button>
        <button className="btn sm primary" disabled={!editor} title="保存正文内容；成章模型/文风的选择会自动记住，无需点此保存" onClick={() => editor && void doSave(editor.getHTML())}>保存</button>
      </div>
      {error && <div className="notice error" style={{ marginBottom: 8 }}>{error}</div>}
      {opMsg && !error && (
        <div className="notice" style={{ marginBottom: 8, borderColor: "var(--green)", color: "var(--text)" }}>✅ {opMsg}</div>
      )}
      {streamPanel && (
        <div className="ed-stream-panel">
          <div className="ed-stream-head">
            <span style={{ fontWeight: 600 }}>
              ✍️ AI 写作中
              {streamPhase === "thinking" ? " · 正在构思…" : streamPhase === "mapping" ? " · 正文完成，正在按剧情点整理分段…" : ""}
            </span>
            {streamReason.length > 0 && !reasonOpen && streamPhase !== "thinking" && (
              <button className="btn sm" style={{ padding: "1px 8px" }} onClick={() => setReasonOpen(true)} title="查看模型刚才的思考过程">
                🧠 已思考 {streamReason.replace(/\s/g, "").length} 字 · 展开
              </button>
            )}
            <span className="ed-stat">{streamText.replace(/\s/g, "").length} 字</span>
            <button className="btn sm" onClick={stopDraft} disabled={!writing}>停止</button>
          </div>
          <div className="ed-stream-body" ref={streamBoxRef}>
            {streamReason.length > 0 && reasonOpen && (
              <div className="ed-reason-block">
                <div className="ed-reason-head" onClick={() => setReasonOpen((v) => !v)}>{reasonOpen ? "🧠 思考过程（点击收起）" : "🧠 思考过程（点击展开）"}</div>
                <div className="ed-reason" ref={reasonBoxRef}>{streamReason}</div>
              </div>
            )}
            {!streamText && streamPhase === "thinking" && !streamReason && (
              <span className="ed-stat">模型思考中（若支持会在此显示思考过程），正文即将出现……</span>
            )}
            {streamText}
            <span className="ed-stream-cursor">▍</span>
          </div>
        </div>
      )}
      {learnHint.hasAi && learnHint.hasUser && learnHint.changed > 0 && (
        <div className="notice" style={{ marginBottom: 8, borderColor: "var(--accent)" }}>
          💡 检测到 {learnHint.changed} 处你的修改（vs AI 原稿），点「🧠 学习我的修改」可提炼进风格库。
        </div>
      )}
      <div className="ce-row">
        <div className="ce-main">
      <div className="chapter-editor-toolbar">
        <ToolBtn label="撤销" title="撤销" onClick={() => chain()?.undo().run()} />
        <ToolBtn label="重做" title="重做" onClick={() => chain()?.redo().run()} />
        <span className="ed-sep" />
        <ToolBtn label="B" title="粗体" active={editor?.isActive("bold")} onClick={() => chain()?.toggleBold().run()} />
        <ToolBtn label="I" title="斜体" active={editor?.isActive("italic")} onClick={() => chain()?.toggleItalic().run()} />
        <ToolBtn label="S" title="删除线" active={editor?.isActive("strike")} onClick={() => chain()?.toggleStrike().run()} />
        <span className="ed-sep" />
        <ToolBtn label="H1" title="一级标题" active={editor?.isActive("heading", { level: 1 })} onClick={() => chain()?.toggleHeading({ level: 1 }).run()} />
        <ToolBtn label="H2" title="二级标题" active={editor?.isActive("heading", { level: 2 })} onClick={() => chain()?.toggleHeading({ level: 2 }).run()} />
        <ToolBtn label="¶" title="正文段落" active={editor?.isActive("paragraph")} onClick={() => chain()?.setParagraph().run()} />
        <span className="ed-sep" />
        <ToolBtn label="• 列表" title="无序列表" active={editor?.isActive("bulletList")} onClick={() => chain()?.toggleBulletList().run()} />
        <ToolBtn label="1. 列表" title="有序列表" active={editor?.isActive("orderedList")} onClick={() => chain()?.toggleOrderedList().run()} />
        <ToolBtn label="“ ”" title="块引用" active={editor?.isActive("blockquote")} onClick={() => chain()?.toggleBlockquote().run()} />
        <ToolBtn label="—" title="分隔线" onClick={() => chain()?.setHorizontalRule().run()} />
      </div>
      <EditorContent editor={editor} className="chapter-editor-body" />
        </div>
        {notesHidden ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 10, paddingLeft: 4, borderLeft: "1px dashed var(--border)", marginLeft: 2 }}>
            <button className="btn sm" title="展开本章便签" onClick={() => setNotesHidden(false)}>📌</button>
          </div>
        ) : (
          <>
            <div className="notes-resizer" title="拖动调整便签栏宽度" onMouseDown={onResizeStart} />
            <aside className="editor-notes" style={{ width: notesWidth }}>
              <div className="editor-notes-head" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ flex: 1 }}>📌 本章便签{notes.length ? `（${notes.length}）` : ""}</span>
                <button className="btn sm" style={{ padding: "1px 7px" }} title="收起便签栏（便签不删除）" onClick={() => setNotesHidden(true)}>»</button>
              </div>
              {notesLoading ? (
                <div className="ed-stat">加载中…</div>
              ) : notes.length === 0 ? (
                <div className="ed-stat" style={{ padding: "4px 2px" }}>本章暂无便签。<br />在「章节细纲」页贴一张，写作时这里会显示出来提醒你。</div>
              ) : (
                <div className="editor-notes-list">
                  {notes.map((n) => <NoteSticker key={n.id} note={n} onChanged={() => void reloadNotes()} />)}
                </div>
              )}
            </aside>
          </>
        )}
      </div>

      {/* ===== M5 学习结果 ===== */}
      {learnResult && (
        <div className="ed-panel">
          <div className="ed-panel-head"><span>🧠 学习完成 · 风格库升至 v{learnResult.version}</span></div>
          <div className="ed-section"><div className="ed-stat">{learnResult.diff_summary}</div></div>
          {learnResult.added.length > 0 && (
            <div className="ed-section">
              <div className="ed-section-title">🆕 新增规则（{learnResult.added.length}）</div>
              {learnResult.added.slice(0, 8).map((r, i) => (
                <div key={i} className="ed-hit">
                  <div><b>{r.rule_id}</b> {r.description}</div>
                  {r.example && <div className="ed-suggestion">例句：「{r.example}」</div>}
                </div>
              ))}
              {learnResult.added.length > 8 && <div className="ed-stat">…共 {learnResult.added.length} 条</div>}
            </div>
          )}
          {learnResult.modified.length > 0 && (
            <div className="ed-section">
              <div className="ed-section-title">✏️ 修正规则（{learnResult.modified.length}）</div>
              {learnResult.modified.slice(0, 6).map((r, i) => (
                <div key={i} className="ed-hit"><div><b>{r.rule_id}</b> {r.description}</div></div>
              ))}
            </div>
          )}
          {learnResult.reinforced.length > 0 && (
            <div className="ed-section">
              <div className="ed-section-title">✅ 强化确认（{learnResult.reinforced.length}）</div>
              <div className="ed-stat">{learnResult.reinforced.slice(0, 10).map((r) => r.rule_id).join("、")}{learnResult.reinforced.length > 10 ? "…" : ""}</div>
            </div>
          )}
        </div>
      )}

      {/* ===== M3 审查结果 ===== */}
      {review && (
        <div className="ed-panel">
          <div className="ed-panel-head">
            <span>文风审查结果 · {new Date(review.checked_at).toLocaleString("zh-CN", { hour12: false })}</span>
            <span className="ed-stat">字数 {review.stats.charCount} · 句 {review.stats.sentenceCount} · 段 {review.stats.paragraphCount}</span>
          </div>
          {review.deviations.length > 0 && (
            <div className="ed-section">
              <div className="ed-section-title">📊 量化自检（{review.deviations.length} 项偏离基准）</div>
              <table className="ed-table">
                <thead><tr><th>指标</th><th>当前值</th><th>基准区间</th><th>级别</th></tr></thead>
                <tbody>
                  {review.deviations.map((d) => (
                    <tr key={d.metric}>
                      <td>{d.label}</td><td>{d.value}{d.unit}</td>
                      <td>{d.range[0]}–{d.range[1]}{d.unit}</td>
                      <td>{d.level === "error" ? "⚠️ 严重" : "⚠ 偏离"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {review.hits.length > 0 ? (
            <div className="ed-section">
              <div className="ed-section-title">📋 意见清单（{review.hits.length} 处命中）</div>
              {review.hits.map((h, i) => (
                <div key={i} className="ed-hit">
                  <div><b>段{h.paragraph}</b> <code>{h.rule}</code> {h.problem}</div>
                  <div className="ed-snippet">「{h.snippet}…」</div>
                  <div className="ed-suggestion">建议：{h.suggestion}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="ed-section"><div className="ed-ok">✅ 意见清单：无命中段落</div></div>
          )}
          <div className="ed-section">
            <div className="ed-section-title">🧾 核验记录区（{review.verified.length} 段无命中）</div>
            <div className="ed-stat">段 {review.verified.join("、") || "—"}{review.note ? ` · AI 说明：${review.note}` : ""}</div>
          </div>
        </div>
      )}

      {/* ===== M3 润色对比 ===== */}
      {polish && (
        <div className="ed-panel">
          <div className="ed-panel-head"><span>✨ 润色对比</span><span className="ed-stat">{polish.note}</span></div>
          <div className="ed-compare">
            <div className="ed-compare-col">
              <div className="ed-compare-title">原文</div>
              <div className="ed-compare-body" dangerouslySetInnerHTML={{ __html: polish.original }} />
            </div>
            <div className="ed-compare-col">
              <div className="ed-compare-title">润色后</div>
              <div className="ed-compare-body" dangerouslySetInnerHTML={{ __html: polish.polished }} />
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button className="btn sm primary" onClick={() => void applyPolish()}>✓ 应用润色</button>
            <button className="btn sm" onClick={() => setPolish(null)}>放弃</button>
          </div>
        </div>
      )}

      {!polish && (
        <div className="ed-panel" style={{ marginTop: 10 }}>
          <div className="ed-panel-head"><span>✨ 润色指令（可选）</span></div>
          <div style={{ display: "flex", gap: 8 }}>
            <input className="ed-input" value={polishInstruction}
              onChange={(e) => setPolishInstruction(e.target.value)}
              placeholder="例如：只修明显不符合风格之处 / 把动作链拆短一点…" />
            <button className="btn sm" disabled={polishing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : undefined} onClick={() => void runPolish()}>
              {polishing ? "润色中…" : "开始润色"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
