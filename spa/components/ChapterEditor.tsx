"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import NoteSticker from "./NoteSticker";
import PolishDiff from "./PolishDiff";
import StoryReviewPanel from "./StoryReviewPanel";
import { buildPolishDiff } from "../lib/polishDiff";
import { useJobs, jobBusy, useJobEndRefresh } from "../hooks/useJobs";
import { chapterPlanApi, detailApi, digestApi, outlineApi, polishApi, storyReviewApi } from "../api/client";
import type { Note, WritingPreflightResult } from "../types";
import WritingPreflightDialog from "./WritingPreflightDialog";

interface Props {
  chapterId: string;
  title: string;
  onBack: () => void;
}

interface Segment { plot_point_id: string; seq: number; ai: string; user: string; }
interface WriterResult { ai_draft: string; segments: { plot_point_id: string; html: string }[]; word_count: number; note: string; }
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
  const [hasPlan, setHasPlan] = useState(false);
  const [hasDetailPoints, setHasDetailPoints] = useState(false);
  const [hasStoryboard, setHasStoryboard] = useState(false);
  const [preflight, setPreflight] = useState<WritingPreflightResult | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{ pipeline: "legacy" | "plan" } | null>(null);
  const [savedAt, setSavedAt] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 最近一次已保存（或刚载入）的编辑器 HTML；用于判断“正文是否真有未保存改动”，
  // 避免在点击复核/修订前无谓保存、把按内容版本判定的复核报告误判为过期。
  const lastSavedHtmlRef = useRef<string>("");
  /** 当前正文的服务器版本（updated_at），用于恢复/校验润色对照是否过期 */
  const contentUpdatedAtRef = useRef<number>(0);

  // M3
  const [polish, setPolish] = useState<{ original: string; polished: string; note: string; content_updated_at: number } | null>(null);
  const [polishing, setPolishing] = useState(false);
  const [polishInstruction, setPolishInstruction] = useState("");

  // M4/M5
  const [aiWriting, setAiWriting] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [autoStoryReview, setAutoStoryReview] = useState(false);
  const [storyReviewEnabled, setStoryReviewEnabled] = useState(true);
  /** 定稿归纳提示的「疑似路人」名字（已建卡）→ 一键清理用 */
  const [minorNames, setMinorNames] = useState<string[]>([]);
  const [storyId, setStoryId] = useState("");
  const [styleList, setStyleList] = useState<string[]>([]);
  const jobs = useJobs();
  // 章级正文任务在跑：成章/润色（storyId 载入后才生效）
  const busyChapter = Boolean(storyId && jobBusy(jobs, { storyId, chapterId }));
  // 精确匹配本章的 writer / 纯润色任务（busyChapter 是同章正文任务总览）
  const writerJobRunning = Boolean(storyId && jobs.some((j) => j.kind === "writer" && j.storyId === storyId && j.chapterId === chapterId));
  const polishJobRunning = Boolean(storyId && jobs.some((j) => j.kind === "polish" && !j.action && j.storyId === storyId && j.chapterId === chapterId));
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
      lastSavedHtmlRef.current = html;
      contentUpdatedAtRef.current = Number(data.updated_at) || 0;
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

  // 载入：正文（新结构）+ 设置 + 剧情点
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const [cRes, sRes, dRes] = await Promise.all([
          fetch(`/api/chapters/${chapterId}/content`),
          fetch(`/api/settings`),
          fetch(`/api/detail/chapters/${chapterId}`)
        ]);
        const cData = await cRes.json();
        if (!cancelled) {
          const cur = cData.user_version || cData.ai_draft || "";
          if (cur) editor.commands.setContent(cur, { emitUpdate: false });
          lastSavedHtmlRef.current = editor.getHTML();
          contentUpdatedAtRef.current = Number(cData.updated_at) || 0;
          setWordCount(cData.word_count ?? 0);
          setSegments(cData.segments ?? []);
          if (cData.user_version_at) setSavedAt(new Date(cData.user_version_at).toLocaleTimeString("zh-CN", { hour12: false }));
        }
        const sData = await sRes.json();
        if (!cancelled) {
          setAiWriting(sData.aiWriting === true);
          setDigestEnabled(sData.digestEnabled !== false);
          setAutoStoryReview(sData.autoStoryReview === true);
          // 复核与润色共用「润色 / 文字与剧情复核」工作流（enabled 跟随 polisher）
          setStoryReviewEnabled(sData.workflowEnabled?.polisher !== false);
        }
        const dData = await dRes.json();
        if (!cancelled && dData.plot_points) {
          setPoints(dData.plot_points.map((p: PlotPointInfo) => ({ id: p.id, seq: p.seq, function: p.function, summary: p.summary })));
          const sid = dData.chapter?.story_id ?? "";
          setStoryId(sid);
          if (sid) {
            fetch("/api/styles/templates").then((r) => r.json()).then((sd) => {
              if (!cancelled) setStyleList(sd.templates ?? []);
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

  /** 后台成章结束后从服务器补拉正文；有未保存手改时不覆盖编辑器 */
  const reloadContentFromServer = useCallback(async () => {
    if (!editor) return;
    try {
      const res = await fetch(`/api/chapters/${chapterId}/content`);
      if (!res.ok) return;
      const cData = await res.json() as {
        user_version?: string;
        ai_draft?: string;
        updated_at?: number;
        word_count?: number;
        segments?: Segment[];
        user_version_at?: number;
      };
      if (editor.getHTML() !== lastSavedHtmlRef.current) {
        setOpMsg("后台成章已完成，但编辑器里有未保存修改；请先保存或刷新页面查看新稿。");
        return;
      }
      const cur = cData.user_version || cData.ai_draft || "";
      editor.commands.setContent(cur, { emitUpdate: false });
      lastSavedHtmlRef.current = editor.getHTML();
      contentUpdatedAtRef.current = Number(cData.updated_at) || 0;
      setWordCount(cData.word_count ?? 0);
      setSegments(cData.segments ?? []);
      if (cData.user_version_at) setSavedAt(new Date(cData.user_version_at).toLocaleTimeString("zh-CN", { hour12: false }));
      setPolish(null);
      void polishApi.clearPending(chapterId).catch(() => {});
    } catch {
      /* 忽略：可在页面内手动重试 */
    }
  }, [editor, chapterId]);

  /** 恢复待应用润色对照（切页/刷新后）；正文版本不一致的旧对照直接作废 */
  const loadPendingPolish = useCallback(async () => {
    try {
      const r = await polishApi.pending(chapterId);
      const pending = r.result;
      if (!pending) return;
      if (pending.content_updated_at && contentUpdatedAtRef.current && pending.content_updated_at !== contentUpdatedAtRef.current) {
        void polishApi.clearPending(chapterId).catch(() => {});
        return;
      }
      setPolish(pending);
    } catch {
      /* 忽略：不阻断编辑 */
    }
  }, [chapterId]);

  useEffect(() => {
    if (loading || !editor) return;
    void loadPendingPolish();
  }, [loading, editor, chapterId, loadPendingPolish]);

  // 后台任务结束（用户切页后返回）时补拉结果
  useJobEndRefresh(writerJobRunning && !writing, reloadContentFromServer);
  useJobEndRefresh(polishJobRunning && !polishing, loadPendingPolish);

  // 成章进行中暂时锁定编辑，避免与后台写入的新稿冲突
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!writerJobRunning);
  }, [editor, writerJobRunning]);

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
  useEffect(() => {
    void chapterPlanApi.get(chapterId).then((r) => setHasPlan(Boolean(r.plan))).catch(() => setHasPlan(false));
    void detailApi.get(chapterId).then((d) => setHasDetailPoints((d.plot_points ?? []).length > 0)).catch(() => setHasDetailPoints(false));
    void fetch(`/api/storyboards/chapters/${chapterId}`).then((r) => r.json()).then((d) => setHasStoryboard(Boolean(d.storyboard))).catch(() => setHasStoryboard(false));
    setPreflight(null);
    setPendingDraft(null);
  }, [chapterId]);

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
    if (editor) lastSavedHtmlRef.current = editor.getHTML();
    setWordCount(r.word_count ?? 0);
    setSegments((r.segments ?? []).map((s, i) => ({ plot_point_id: s.plot_point_id, seq: i + 1, ai: s.html, user: s.html })));
    setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
  };

  // 文风：选择即记忆（按故事持久化），下次进入自动恢复
  const setStylePersist = (v: string) => {
    setStyleSel(v);
    if (storyId) localStorage.setItem(`st-wm-style-${storyId}`, v);
  };
  useEffect(() => {
    if (!storyId) return;
    const ps = localStorage.getItem(`st-wm-style-${storyId}`);
    if (ps && styleList.includes(ps)) setStyleSel(ps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyId, styleList]);

  const runDraft = async (pipeline: "legacy" | "plan" = "plan") => {
    // 成章 = 重写：确认后旧稿清空留档，再全新生成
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
    const doneBox: { value: WriterResult | null } = { value: null };
    try {
      if (hadText) {
        await fetch(`/api/chapters/${chapterId}/content/clear`, { method: "POST" });
        editor?.commands.setContent("", { emitUpdate: false });
        lastSavedHtmlRef.current = "";
        setWordCount(0);
      }
      const res = await fetch(`/api/writer/chapters/${chapterId}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "", style: styleSel || undefined, pipeline }),
        signal: ctrl.signal
      });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "生成失败");
      }
      streamAbort.current = ctrl;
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
            doneBox.value = JSON.parse(data) as WriterResult;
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
      if (doneBox.value) {
        applyWriterResult(doneBox.value);
        setStreamPanel(false);
        setOpMsg(`已按「成章」工作流设置 · 写作要求「${styleSel || "默认写作要求"}」全新成章${hadText ? "（旧稿已清空留档）" : ""}，可在下方剧情点栏对照修改`);
        // 定稿归纳自动执行（仅在总开关开启时；失败静默可在工具栏手动再试）
        try { if (storyId && digestEnabled) await digestApi.run(chapterId); } catch { /* 可在工具栏手动再试 */ }
        // 成章后自动文字与剧情复核（默认关闭；只读报告，不改正文；复核工作流关闭时跳过）
        try {
          if (autoStoryReview && storyReviewEnabled) await storyReviewApi.run(chapterId);
        } catch { /* 复核失败不阻断成章；复核面板会显示未完成状态 */ }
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

  /** 写前检查：有阻断/提醒时先展示，由作者决定返回修改或继续 */
  const draftWithAI = async (pipeline: "legacy" | "plan" = "plan") => {
    if (writing) return;
    setPendingDraft({ pipeline });
    try {
      const res = await fetch(`/api/writer/chapters/${chapterId}/preflight`, { method: "POST" });
      const data = await res.json().catch(() => ({})) as WritingPreflightResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "写前检查失败");
      if (data.blocked || (data.warnings ?? []).length > 0) {
        setPreflight(data);
        return;
      }
      setPendingDraft(null);
      await runDraft(pipeline);
    } catch (e) {
      setPendingDraft(null);
      setError((e as Error).message);
    }
  };

  const stopDraft = () => {
    // 物理中断：本地 SSE 连接立刻断开；服务端在请求断开时由 req.signal 监听自动 abortJob
    streamAbort.current?.abort();
  };

  // 📋 定稿归纳：一次完成 章剧情摘要/人物经历/故事线进度/正文伏笔候选 + 自动补齐新人物卡（覆盖式，以当前正文为准）
  const runDigest = async () => {
    if (!storyId || digesting || busyChapter) return;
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
      const created = Number(res.characters_created ?? 0);
      const createdTxt = created > 0 ? `；新建角色 ${created} 个（${(res.created_names ?? []).join("、")}）` : "";
      const suspectsTxt = (res.suspects ?? []).length
        ? `；疑似同一人：${(res.suspects ?? []).map((x) => `${x.name}≈${x.maybe_same_as}`).join("、")}（未合并，请到角色管理确认）`
        : "";
      const minorTxt = (res.minor_characters ?? []).length
        ? `；疑似路人（只出现一次，已建卡）：${(res.minor_characters ?? []).join("、")} → 可到角色管理按需删除`
        : "";
      setMinorNames(res.minor_characters ?? []);
      setOpMsg(
        `📋 定稿归纳完成：章摘要${res.chapter_summary ? "✓" : "—"} · 人物经历 ${res.characters_updated} 位` +
        (res.unknown_names.length ? `（未建档：${res.unknown_names.join("、")}）` : "") +
        createdTxt + suspectsTxt + minorTxt +
        ` · 故事线 ${res.lines_updated} 条${cand}。正文再改动后可重跑，结果覆盖旧版。`
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDigesting(false);
    }
  };

  /** 一键清理定稿归纳提示的「疑似路人」角色（已建卡；删了可重跑归纳再建） */
  const removeMinorCharacters = async () => {
    if (!storyId || !minorNames.length) return;
    if (!confirm(`删除疑似路人角色？\n${minorNames.join("、")}\n删除后如需恢复可重跑定稿归纳。`)) return;
    try {
      const res = await fetch(`/api/characters/story/${storyId}/delete-by-names`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ names: minorNames })
      });
      const d = await res.json().catch(() => ({})) as { removed?: string[]; error?: string };
      if (!res.ok) throw new Error(d.error ?? "删除失败");
      setOpMsg(`已删除疑似路人角色：${(d.removed ?? []).join("、") || "（无）"}`);
      setMinorNames([]);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 🔒 锁定定稿 / 解锁：锁定章在重生成章目时保留，作为后续规划的事实边界 */
  const toggleLock = async () => {
    try {
      await outlineApi.updateChapter(chapterId, { locked: !locked });
      const next = !locked;
      setLocked(next);
      setOpMsg(next
        ? "🔒 已锁定定稿：重生成章目时本章保留、后续规划以本章为事实依据（正文再改动请重新「📋 定稿归纳」）。"
        : "🔓 已解锁：重生成章目时本章不再受保护（旧稿仍会留档）。");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void fetch(`/api/outline/chapters/${chapterId}`).then((r) => r.json())
      .then((d) => setLocked(Boolean(d?.chapter?.locked))).catch(() => { /* ignore */ });
  }, [chapterId]);

  // ===== M3 润色 =====
  const runPolish = async () => {
    setPolishing(true);
    setError("");
    setPolish(null);
    void polishApi.clearPending(chapterId).catch(() => {});
    try {
      const res = await fetch(`/api/polish/chapters/${chapterId}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instruction: polishInstruction, style: styleSel || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "润色失败");
      if (!String(data.polished ?? "").trim()) throw new Error("模型未返回润色后的正文，请重试或换模型");
      setPolish(data);
    } catch (e) { setError((e as Error).message); } finally { setPolishing(false); }
  };

  /** 润色对照：以原文为底，标出删除/新增（不并排两份稿） */
  /** 润色对照：以原文为底，标出删除/新增（不并排两份稿） */
  const polishDiff = useMemo(
    () => (polish ? buildPolishDiff(polish.original, polish.polished) : null),
    [polish]
  );
  const polishPanelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (polish) polishPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [polish]);

  const applyPolish = async () => {
    if (!polish) return;
    if (editor && editor.getHTML() !== lastSavedHtmlRef.current) {
      setError("正文有未保存的修改，请先保存或刷新后再应用润色对照。");
      return;
    }
    if (polish.content_updated_at && contentUpdatedAtRef.current && polish.content_updated_at !== contentUpdatedAtRef.current) {
      setError("正文已变化，这份润色对照已失效，请重新润色。");
      return;
    }
    const ok = await doSave(polish.polished);
    if (ok) {
      editor?.commands.setContent(polish.polished, { emitUpdate: false });
      if (editor) lastSavedHtmlRef.current = editor.getHTML();
      setPolish(null);
      setPolishInstruction("");
      void polishApi.clearPending(chapterId).catch(() => {});
    }
  };

  const discardPolish = () => {
    setPolish(null);
    void polishApi.clearPending(chapterId).catch(() => {});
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
            <label className="ed-model-pick" title="本章使用的写作要求（总库模板）；选择会自动记住，下次进入本故事恢复">
              <span>写作要求</span>
              <select className="ed-input" value={styleSel} onChange={(e) => setStylePersist(e.target.value)}>
                <option value="">默认写作要求</option>
                {styleList.filter((x) => x !== "默认写作要求").map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
            <button className="btn sm" disabled={writing || busyChapter || (!hasPlan && !hasDetailPoints && !hasStoryboard)} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : hasStoryboard ? "按新分镜细纲/事件写完整章（写前会先做规则检查）" : hasDetailPoints ? "按旧版剧情点细纲写完整章（旧数据兼容）" : hasPlan ? "按旧章纲/事件写完整章（兼容）" : "先生成分镜细纲，再成章"} onClick={() => void draftWithAI("plan")}>
              {writing ? "写作中…" : "🤖 成章"}
            </button>
          </>
        )}
        <button className="btn sm" disabled={polishing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : undefined} onClick={() => void runPolish()}>
          {polishing ? "润色中…" : "✨ 润色"}
        </button>
        {digestEnabled && (
          <button
            className="btn sm"
            disabled={digesting || busyChapter || !editor || !editor.getText().trim()}
            title={busyChapter
              ? "有 AI 任务正在进行中，请等待完成"
              : "📋 定稿归纳：一次完成 章剧情摘要 + 人物经历 + 故事线进度 + 正文伏笔候选 + 自动补齐新人物卡。以当前正文为准、覆盖旧结果（正文改动后重跑；AI 成章的章写完会自动执行；开关在 AI 设置里）"}
            onClick={() => void runDigest()}
          >
            {digesting ? "归纳中…" : "📋 定稿归纳"}
          </button>
        )}
        <button
          className={`btn sm ${locked ? "" : "ghost"}`}
          title={locked
            ? "已锁定定稿：重生成章目时本章保留、后续规划以已写内容为准续推。点击解锁"
            : "锁定定稿：重生成章目时保留本章，后续章节细纲以你写的内容为准承接续写"}
          onClick={() => void toggleLock()}
        >
          {locked ? "🔓 解锁" : "🔒 锁定定稿"}
        </button>
        <button className="btn sm primary" disabled={!editor} title="保存正文内容；写作要求的选择会自动记住，无需点此保存" onClick={() => editor && void doSave(editor.getHTML())}>保存</button>
      </div>
      {!writing && storyId && (
        <StoryReviewPanel
          storyId={storyId}
          chapterId={chapterId}
          enabled={storyReviewEnabled}
          hasContent={wordCount > 0}
          refreshKey={savedAt}
          style={styleSel || undefined}
          onBeforeRun={async () => {
            if (!editor) return false;
            const html = editor.getHTML();
            if (html === lastSavedHtmlRef.current) return true; // 正文未改：不必重写，避免刷新 updated_at / 误判报告过期
            return doSave(html);
          }}
          onBeforeRevision={async () => {
            if (!editor) return { ok: false, message: "编辑器尚未就绪，请稍后重试。" };
            const html = editor.getHTML();
            if (html === lastSavedHtmlRef.current) return { ok: true, saved: false };
            const ok = await doSave(html);
            return ok ? { ok: true, saved: true } : { ok: false, message: "保存当前正文失败，已取消修订。" };
          }}
          onRevisionApplied={async (r) => {
            editor?.commands.setContent(r.revised, { emitUpdate: false });
            if (editor) lastSavedHtmlRef.current = editor.getHTML();
            contentUpdatedAtRef.current = Number(r.updated_at) || contentUpdatedAtRef.current;
            setWordCount(r.word_count);
            setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
            setPolish(null);
            void polishApi.clearPending(chapterId).catch(() => {});
          }}
        />
      )}
      {error && <div className="notice error" style={{ marginBottom: 8 }}>{error}</div>}
      {opMsg && !error && (
        <div className="notice" style={{ marginBottom: 8, borderColor: "var(--green)", color: "var(--text)" }}>✅ {opMsg}</div>
      )}
      {writerJobRunning && !writing && (
        <div className="notice info" style={{ marginBottom: 8 }}>⏳ 本章正在成章（后台运行），完成后会自动刷新正文。</div>
      )}
      {polishJobRunning && !polishing && (
        <div className="notice info" style={{ marginBottom: 8 }}>⏳ 润色对照正在后台生成，完成后会自动显示。</div>
      )}
      {minorNames.length > 0 && (
        <div className="notice warn" style={{ marginBottom: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 200 }}>👤 疑似路人（只出现一次，已建卡）：{minorNames.join("、")}</span>
          <button className="btn sm danger" onClick={() => void removeMinorCharacters()}>删除这些角色</button>
          <button className="btn sm ghost" onClick={() => setMinorNames([])}>保留</button>
        </div>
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
                <span style={{ flex: 1 }}>📌 本章便签（仅本地记录，不进入 AI）{notes.length ? `（${notes.length}）` : ""}</span>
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

      {/* ===== M3 润色对照（单栏：原文 + 删除线/绿底标改动） ===== */}
      {polish && polishDiff && (
        <div className="ed-panel" ref={polishPanelRef}>
          <div className="ed-panel-head"><span>✨ 润色对照</span><span className="ed-stat">{polish.note}</span></div>
          <PolishDiff result={polishDiff} />
          <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
            <button className="btn sm primary" onClick={() => void applyPolish()}>✓ 应用润色</button>
            <button className="btn sm" onClick={discardPolish}>放弃</button>
            <span className="ed-stat">应用后才会写入本章正文；编辑器里的内容在应用前不变。</span>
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
      {preflight && (
        <WritingPreflightDialog
          result={preflight}
          onCancel={() => { setPreflight(null); setPendingDraft(null); }}
          onContinue={() => {
            const p = pendingDraft;
            setPreflight(null);
            setPendingDraft(null);
            if (p) void runDraft(p.pipeline);
          }}
        />
      )}
    </div>
  );
}
