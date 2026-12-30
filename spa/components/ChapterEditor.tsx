"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import NoteSticker from "./NoteSticker";
import PolishDiff from "./PolishDiff";
import DeAIPanel from "./DeAIPanel";
import StoryReviewPanel from "./StoryReviewPanel";
import { buildPolishDiff } from "../lib/polishDiff";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import { useShotMap } from "../hooks/useShotMap";
import { ShotMapRolesExtension } from "../lib/shotMapExtension";
import { chapterPlanApi, detailApi, digestApi, jobsApi, polishApi } from "../api/client";
import type { Note, WritingPreflightResult } from "../types";
import WritingPreflightDialog from "./WritingPreflightDialog";
import ChapterLockButton from "./ChapterLockButton";
import { BODY_LOCKED_MESSAGE } from "../lib/chapterLockMessage";

interface Props {
  chapterId: string;
  title: string;
  /** 书名 / 卷名：用于正文区书眉 */
  bookTitle?: string;
  volTitle?: string;
  onBack: () => void;
  onModify?: () => void;
  onChanged?: () => Promise<void>;
}

interface Segment { plot_point_id: string; seq: number; ai: string; user: string; }
interface PlotPointInfo { id: string; seq: number; function?: string; summary?: string; }

export default function ChapterEditor({ chapterId, title, bookTitle, volTitle, onBack, onModify, onChanged }: Props) {
  const [wordCount, setWordCount] = useState(0);
  /** 专注模式：隐藏左侧卷章树 / 右侧便签 / 工具条，离开编辑器自动恢复 */
  const [focusMode, setFocusMode] = useState(false);
  useEffect(() => {
    document.body.classList.toggle("st-focus", focusMode);
    return () => { document.body.classList.remove("st-focus"); };
  }, [focusMode]);
  const runningHead = `${[bookTitle, volTitle].filter(Boolean).join(" · ")}${bookTitle || volTitle ? "　/　" : ""}${title || "未命名章"}　·　正文 ${wordCount} 字`;
  const rootStyle = { "--rh": `"${runningHead.replace(/["\\]/g, "")}"` } as CSSProperties;
  const [hasPlan, setHasPlan] = useState(false);
  const [hasDetailPoints, setHasDetailPoints] = useState(false);
  const [hasStoryboard, setHasStoryboard] = useState(false);
  const [showShotMap, setShowShotMap] = useState(true);
  const [shotMapDirty, setShotMapDirty] = useState(false);
  const [shotMapKey, setShotMapKey] = useState(0);
  const [shotMapRedrawing, setShotMapRedrawing] = useState(false);
  const shotMapDirtyRef = useRef(false);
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
  const [polish, setPolish] = useState<{ original: string; polished: string; note: string; polish_template?: string; content_updated_at: number } | null>(null);
  const [polishing, setPolishing] = useState(false);
  const [polishInstruction, setPolishInstruction] = useState("");
  const [polishList, setPolishList] = useState<string[]>([]);
  const [polishTplSel, setPolishTplSel] = useState("");

  // M4/M5
  const [aiWriting, setAiWriting] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [storyReviewEnabled, setStoryReviewEnabled] = useState(true);
  const [deaiEnabled, setDeaiEnabled] = useState(true);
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
  // 自动复核修订会反复写回正文：运行期间锁编辑，结束后从服务器补拉最新正文
  const autoReviewJobRunning = Boolean(storyId && jobs.some((j) => j.kind === "story_review" && j.action === "auto_fix" && j.storyId === storyId && j.chapterId === chapterId));
  const [styleSel, setStyleSel] = useState("");
  const [opMsg, setOpMsg] = useState("");
  const [digesting, setDigesting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [settingsLocked, setSettingsLocked] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [deaiOpen, setDeaiOpen] = useState(false);
  const [polishOpen, setPolishOpen] = useState(false);
  // 右侧章便签栏
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [notesWidth, setNotesWidth] = useState(() => Number(localStorage.getItem("st-notes-w") || 250));
  const [notesHidden, setNotesHidden] = useState(() => localStorage.getItem("st-notes-hide") === "1");
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const [writing, setWriting] = useState(false);
  const writerActive = writing || writerJobRunning;
  const shotMap = useShotMap(chapterId, {
    enabled: !writerActive && wordCount > 0 && hasStoryboard,
    refreshKey: shotMapKey,
    auto: true
  });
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
      shotMapDirtyRef.current = false;
      setShotMapDirty(false);
      setShotMapKey((v) => v + 1);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, [chapterId]);

  const editor = useEditor({
    extensions: [StarterKit, Placeholder.configure({ placeholder: "暂无正文，点击正文框进入修改模式。" }), ShotMapRolesExtension],
    content: "",
    editable: false,
    editorProps: {
      attributes: {
        class: "chapter-editor-prose",
        tabindex: "-1",
        // 只读展示：不使用编辑器内部滚动，让整页自然滚动；正文上方的点击层负责进修改模式
        style: "max-height:none;overflow:visible;border-radius:12px;"
      }
    },
    onUpdate: ({ editor: ed }) => {
      setWordCount(ed.getText().replace(/\s+/g, "").length);
      if (!shotMapDirtyRef.current) {
        shotMapDirtyRef.current = true;
        setShotMapDirty(true);
      }
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void doSave(ed.getHTML()), 900);
    }
  });

  const resyncShotMap = useCallback(() => {
    shotMapDirtyRef.current = false;
    setShotMapDirty(false);
    setShotMapKey((v) => v + 1);
  }, []);

  useEffect(() => {
    if (!editor) return;
    const roles = new Map<number, "main" | "secondary">();
    if (showShotMap && shotMap.view && !shotMap.view.stale) {
      for (const r of shotMap.view.ranges) {
        if (r.role !== "main" && r.role !== "secondary") continue;
        for (let i = r.from; i <= r.to; i += 1) roles.set(i, r.role);
      }
    }
    (editor.commands as unknown as { setShotMapRoles: (m: Map<number, "main" | "secondary">) => void }).setShotMapRoles(roles);
  }, [editor, shotMap.view, showShotMap]);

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
          // 初始载入不能计入撤销历史：否则连续 Ctrl+Z 会退回到编辑器刚创建时的空白文档，
          // 自动保存随即把空稿写回服务器（2026-12-27 事故修复）。
          if (cur) {
            editor.chain().setContent(cur, { emitUpdate: false }).setMeta("addToHistory", false).run();
          }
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
          // 复核与润色共用「润色 / 文字与剧情复核」工作流（enabled 跟随 polisher）
          setStoryReviewEnabled(sData.workflowEnabled?.polisher !== false);
          setDeaiEnabled(sData.workflowEnabled?.deai !== false);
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
            fetch("/api/styles/polish-templates").then((r) => r.json()).then((pd) => {
              if (!cancelled) setPolishList(pd.templates ?? []);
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
  const reloadContentFromServer = useCallback(async (): Promise<boolean> => {
    if (!editor) return false;
    try {
      const res = await fetch(`/api/chapters/${chapterId}/content`);
      if (!res.ok) return false;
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
        return false;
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
      resyncShotMap();
      return true;
    } catch {
      return false;
    }
  }, [editor, chapterId, resyncShotMap]);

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
  useJobEndRefresh(writerJobRunning && !writing, async () => {
    const reloaded = await reloadContentFromServer();
    if (reloaded) setOpMsg("成章任务已结束，正文已刷新；过程与结果可在顶部工作状态栏查看。");
  });
  useJobEndRefresh(polishJobRunning && !polishing, loadPendingPolish);
  useJobEndRefresh(autoReviewJobRunning, async () => { await reloadContentFromServer(); });

  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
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

  // 润色提示词模板：选择即记忆（按故事持久化；空串 = 跟随当前写作要求自动配对）
  const setPolishTplPersist = (v: string) => {
    setPolishTplSel(v);
    if (storyId) localStorage.setItem(`st-polish-template-${storyId}`, v);
  };
  useEffect(() => {
    if (!storyId || !polishList.length) return;
    const saved = localStorage.getItem(`st-polish-template-${storyId}`);
    if (saved !== null) {
      setPolishTplSel(saved === "" || polishList.includes(saved) ? saved : "");
    }
  }, [storyId, polishList]);
  useEffect(() => {
    if (!polishOpen) return;
    let cancelled = false;
    fetch("/api/styles/polish-templates").then((r) => r.json()).then((pd) => {
      if (!cancelled && Array.isArray(pd.templates)) setPolishList(pd.templates);
    }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [polishOpen]);

  const pairedPolishName = useMemo(() => {
    const s = (styleSel || "默认写作要求").trim();
    const cand = s.endsWith("润色要求") ? s : `${s.endsWith("写作要求") ? s.slice(0, -4) : s}润色要求`;
    if (polishList.includes(cand)) return cand;
    const hints = ["权谋", "情感", "女频", "喜剧", "武侠", "玄幻", "仙侠", "悬疑", "科幻", "历史"];
    for (const kw of hints) {
      if (s.includes(kw)) {
        const hit = polishList.find((n) => n !== "默认润色要求" && n.includes(kw));
        if (hit) return hit;
      }
    }
    return "默认润色要求";
  }, [styleSel, polishList]);

  const runDraft = async (pipeline: "legacy" | "plan" = "plan") => {
    if (writing || writerJobRunning) return;
    if (locked) {
      setError(BODY_LOCKED_MESSAGE);
      return;
    }
    // 成章 = 重写：确认后服务端旧稿清空留档并后台生成
    const hadText = Boolean(editor?.getText().trim());
    if (hadText && !window.confirm("正文已有旧稿。成章会先清空旧稿再全新生成（旧稿自动留档，可回滚）。确定继续？")) return;
    setWriting(true);
    setError("");
    setOpMsg("");
    try {
      const res = await fetch(`/api/writer/chapters/${chapterId}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "", style: styleSel || undefined, pipeline })
      });
      const d = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(d.error ?? "启动成章失败");
      editor?.commands.setContent("", { emitUpdate: false });
      // 清空后 TipTap 空文档的 HTML 是 "<p></p>"（不是空字符串）。若这里记成 ""，
      // 成章结束补拉正文时 editor.getHTML() !== lastSavedHtmlRef.current 会把空稿误判成
      // “有未保存手改”，从而跳过 reloadContentFromServer，正文框一直空着（2026-12-30 事故）。
      lastSavedHtmlRef.current = editor?.getHTML() ?? "";
      setWordCount(0);
      setSegments([]);
      setOpMsg("已开始成章（后台运行）。思考与正文过程见顶部工作状态栏；完成后正文会自动刷新。");
      refreshJobs();
    } catch (e) {
      setError((e as Error).message || "启动成章失败");
    } finally {
      setWriting(false);
    }
  };

  /** 写前检查：有阻断/提醒时先展示，由作者决定返回修改或继续 */
  const draftWithAI = async (pipeline: "legacy" | "plan" = "plan") => {
    if (writing || writerJobRunning) return;
    if (locked) {
      setError(BODY_LOCKED_MESSAGE);
      return;
    }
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
    const job = jobs.find((j) => j.kind === "writer" && j.storyId === storyId && j.chapterId === chapterId);
    if (!job) return;
    void jobsApi.abort(job.id)
      .then(() => refreshJobs())
      .catch((e) => setError((e as Error).message || "中断失败"));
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

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/outline/chapters/${chapterId}`).then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        setLocked(Boolean(d?.chapter?.locked));
        setSettingsLocked(Boolean(d?.chapter?.settings_locked));
      }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [chapterId]);

  const openModifyMode = async () => {
    if (!onModify || !editor) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const html = editor.getHTML();
    if (html !== lastSavedHtmlRef.current) {
      const ok = await doSave(html);
      if (!ok) return;
    }
    onModify();
  };

  // ===== M3 润色 =====
  const runPolish = async () => {
    setPolishing(true);
    setError("");
    setPolish(null);
    void polishApi.clearPending(chapterId).catch(() => {});
    try {
      const res = await fetch(`/api/polish/chapters/${chapterId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction: polishInstruction,
          style: styleSel || undefined,
          polishTemplate: polishTplSel || undefined
        })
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
      setPolishOpen(false);
      void polishApi.clearPending(chapterId).catch(() => {});
      resyncShotMap();
    }
  };

  const discardPolish = () => {
    setPolish(null);
    setPolishOpen(false);
    void polishApi.clearPending(chapterId).catch(() => {});
  };

  const redrawShotMap = async () => {
    if (!editor || shotMapRedrawing) return;
    setShotMapRedrawing(true);
    try {
      const html = editor.getHTML();
      if (html !== lastSavedHtmlRef.current) {
        const ok = await doSave(html);
        if (!ok) return;
      }
      resyncShotMap();
    } finally {
      setShotMapRedrawing(false);
    }
  };

  return (
    <div className="chapter-editor" style={rootStyle}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
        <button className="btn sm" onClick={onBack}>← 返回</button>
        <span style={{ fontWeight: 600 }}>{title || "未命名章"}</span>
        <span className="ed-stat">正文 {wordCount} 字</span>
        {savedAt && <span className="ed-stat">已保存 {savedAt}</span>}
        {loading && <span className="ed-stat">载入中…</span>}
        <button
          className={`btn sm${focusMode ? " primary" : ""}`}
          onClick={() => setFocusMode((v) => !v)}
          title="专注模式：隐藏左侧卷章树、右侧便签栏与工具条；再点一次退出"
        >{focusMode ? "退出专注" : "专注"}</button>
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
            <button className="btn sm" disabled={writerActive || busyChapter || (!hasPlan && !hasDetailPoints && !hasStoryboard)} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : hasStoryboard ? "按新分镜细纲/事件写完整章（写前会先做规则检查）" : hasDetailPoints ? "按旧版剧情点细纲写完整章（旧数据兼容）" : hasPlan ? "按旧章纲/事件写完整章（兼容）" : "先生成分镜细纲，再成章"} onClick={() => void draftWithAI("plan")}>
              {writerActive ? "写作中…" : "🤖 成章"}
            </button>
            {writerActive && (
              <button className="btn sm" onClick={stopDraft} disabled={!writerJobRunning && !writing}>停止</button>
            )}
          </>
        )}
        {onModify && (
          <button
            className="btn sm"
            disabled={writerActive || autoReviewJobRunning}
            title={writerActive || autoReviewJobRunning
              ? "有正文生成/自动修订任务正在进行中，请等待完成后再进入修改模式"
              : "进入专注修改模式：只保留左侧导航和正文编辑框"}
            onClick={() => void openModifyMode()}
          >
            ✍️ 修改模式
          </button>
        )}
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
        <ChapterLockButton
          chapterId={chapterId}
          locked={locked}
          settingsLocked={settingsLocked}
          onStateChange={(next) => {
            setLocked(next.locked);
            setSettingsLocked(next.settings_locked);
          }}
          onChanged={onChanged}
        />
      </div>
      {!writerActive && storyId && reviewOpen && (
        <div
          className="modal-mask"
          style={{ zIndex: 900, background: "var(--modal-mask, rgba(0,0,0,.45))" }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setReviewOpen(false); }}
        >
          <div
            className="card"
            style={{ width: 1040, maxWidth: "96vw", maxHeight: "92vh", overflowY: "auto", padding: 16, marginBottom: 0 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
              <button className="btn sm ghost" onClick={() => setReviewOpen(false)}>关闭 ✕</button>
            </div>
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
            resyncShotMap();
          }}
            />
          </div>
        </div>
      )}
      {!writerActive && storyId && deaiOpen && (
        <div
          className="modal-mask"
          style={{ zIndex: 900, background: "var(--modal-mask, rgba(0,0,0,.45))" }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setDeaiOpen(false); }}
        >
          <div
            className="card"
            style={{ width: 1040, maxWidth: "96vw", maxHeight: "92vh", overflowY: "auto", padding: 16, marginBottom: 0 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
              <button className="btn sm ghost" onClick={() => setDeaiOpen(false)}>关闭 ✕</button>
            </div>
            <DeAIPanel
          storyId={storyId}
          chapterId={chapterId}
          enabled={deaiEnabled}
          hasContent={wordCount > 0}
          refreshKey={savedAt}
          style={styleSel || undefined}
          onBeforeRun={async () => {
            if (!editor) return false;
            const html = editor.getHTML();
            if (html === lastSavedHtmlRef.current) return true;
            return doSave(html);
          }}
          onBeforeRevision={async () => {
            if (!editor) return { ok: false, message: "编辑器尚未就绪，请稍后重试。" };
            const html = editor.getHTML();
            if (html === lastSavedHtmlRef.current) return { ok: true, saved: false };
            const ok = await doSave(html);
            return ok ? { ok: true, saved: true } : { ok: false, message: "保存当前正文失败，已取消修改。" };
          }}
          onBeforeApply={() => {
            if (!editor) return { ok: false, message: "编辑器尚未就绪，请稍后重试。" };
            if (editor.getHTML() !== lastSavedHtmlRef.current) {
              return { ok: false, message: "编辑器里有未保存的修改，请先保存后再应用去AI味修订。" };
            }
            return { ok: true };
          }}
          onContentApplied={async (r) => {
            editor?.commands.setContent(r.revised, { emitUpdate: false });
            if (editor) lastSavedHtmlRef.current = editor.getHTML();
            contentUpdatedAtRef.current = Number(r.updated_at) || contentUpdatedAtRef.current;
            setWordCount(r.word_count);
            setSavedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
            setPolish(null);
            void polishApi.clearPending(chapterId).catch(() => {});
            resyncShotMap();
          }}
            />
          </div>
        </div>
      )}
      {locked && <div className="notice warn" style={{ marginBottom: 8 }}>🔒 {BODY_LOCKED_MESSAGE}</div>}
      {error && <div className="notice error" style={{ marginBottom: 8 }}>{error}</div>}
      {opMsg && !error && (
        <div className="notice" style={{ marginBottom: 8, borderColor: "var(--green)", color: "var(--text)" }}>✅ {opMsg}</div>
      )}
      {writerJobRunning && !writing && (
        <div className="notice info" style={{ marginBottom: 8 }}>⏳ 本章正在成章（后台运行），思考与正文过程见顶部工作状态栏；完成后自动刷新正文。</div>
      )}
      {polishJobRunning && !polishing && (
        <div className="notice info" style={{ marginBottom: 8 }}>⏳ 润色对照正在后台生成，完成后可在「润色」弹窗查看。</div>
      )}
      {minorNames.length > 0 && (
        <div className="notice warn" style={{ marginBottom: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 200 }}>👤 疑似路人（只出现一次，已建卡）：{minorNames.join("、")}</span>
          <button className="btn sm danger" onClick={() => void removeMinorCharacters()}>删除这些角色</button>
          <button className="btn sm ghost" onClick={() => setMinorNames([])}>保留</button>
        </div>
      )}
      <div className="ce-tools">
        <div className="ce-tool" title="只分析、自动修订到 85；报告与修订在弹窗中查看。">
          <div className="card-title" style={{ fontSize: 13, marginBottom: 4 }}>🧭 文字与剧情复核</div>
          <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>只分析、自动修订到 85；报告与修订在弹窗中查看。</div>
          <button
            className="btn sm"
            disabled={!storyId || writerActive}
            title={!storyId ? "正文载入中…" : writerActive ? "有正文生成任务正在进行中" : "打开文字与剧情复核弹窗"}
            onClick={() => setReviewOpen(true)}
          >打开复核</button>
        </div>
        <div className="ce-tool" title="检测后生成修改预览；问题标注与修改对照在弹窗中查看。">
          <div className="card-title" style={{ fontSize: 13, marginBottom: 4 }}>🧹 去AI味</div>
          <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>检测后生成修改预览；问题标注与修改对照在弹窗中查看。</div>
          <button
            className="btn sm"
            disabled={!storyId || writerActive}
            title={!storyId ? "正文载入中…" : writerActive ? "有正文生成任务正在进行中" : "打开去AI味弹窗"}
            onClick={() => setDeaiOpen(true)}
          >打开去AI味</button>
        </div>
        <div className="ce-tool" title="选择润色提示词模板、写润色指令、查看润色对照。">
          <div className="card-title" style={{ fontSize: 13, marginBottom: 4 }}>✨ 润色</div>
          <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
            选择润色提示词模板、写润色指令、查看润色对照（当前：{polishTplSel || `跟随写作要求·${pairedPolishName}`}）。
          </div>
          <button className="btn sm" onClick={() => setPolishOpen(true)}>
            {polishing || polishJobRunning ? "润色中…" : polish ? "查看润色对照" : "打开润色"}
          </button>
        </div>
      </div>
      <div className="ce-row">
        <div className="ce-main">
      {hasStoryboard && wordCount > 0 && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 12, color: "var(--text-dim)", marginBottom: 6 }}>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" style={{ width: "auto" }} checked={showShotMap}
              onChange={(e) => setShowShotMap(e.target.checked)} />
            重头戏底色
          </label>
          {shotMapDirty ? (
            <span>正文已修改，保存后自动更新标注（当前按上次映射显示）。</span>
          ) : shotMap.loading ? (
            <span>重头戏段落标注中…</span>
          ) : shotMap.error ? (
            <span style={{ color: "var(--red)" }}>标注失败：{shotMap.error}</span>
          ) : shotMap.view?.stale ? (
            <span>正文或镜头结构已变化，重头戏标注已过期。</span>
          ) : shotMap.view?.ranges.some((r) => r.role) ? (
            <>
              <span className="tag highlight">主重头戏</span>
              <span className="tag highlight secondary">副重头戏</span>
              <span>段落级近似</span>
            </>
          ) : null}
          <button className="btn sm" disabled={shotMap.loading || shotMapRedrawing}
            onClick={() => void redrawShotMap()}>
            {shotMapRedrawing ? "保存中…" : "重新标注"}
          </button>
        </div>
      )}
      <div style={{ position: "relative" }}>
        <EditorContent editor={editor} className="chapter-editor-body" />
        {onModify && (
          <button
            type="button"
            aria-label="点击进入修改模式"
            title={writerActive || autoReviewJobRunning
              ? "有正文生成/自动修订任务正在进行中，请等待完成后再进入修改模式"
              : "点击进入修改模式"}
            disabled={writerActive || autoReviewJobRunning}
            onClick={() => void openModifyMode()}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              padding: 0,
              background: "transparent",
              border: "none",
              cursor: writerActive || autoReviewJobRunning ? "default" : "pointer",
              zIndex: 2
            }}
          />
        )}
      </div>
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

      {/* ===== M3 润色（指令与对照全部在弹窗中） ===== */}
      {polishOpen && <div
        className="modal-mask"
        style={{ zIndex: 900, background: "var(--modal-mask, rgba(0,0,0,.45))" }}
        onMouseDown={(e) => { if (e.target === e.currentTarget) setPolishOpen(false); }}
      >
        <div
          className="card"
          style={{ width: 960, maxWidth: "96vw", maxHeight: "92vh", overflowY: "auto", padding: 16, marginBottom: 0 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <b>✨ 润色</b>
            <button className="btn sm ghost" onClick={() => setPolishOpen(false)}>关闭 ✕</button>
          </div>
          {error && <div className="notice error" style={{ marginBottom: 8, whiteSpace: "pre-line" }}>{error}</div>}
          {polish && polishDiff ? (
            <div className="ed-panel" style={{ marginTop: 0 }}>
              <div className="ed-panel-head" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span>✨ 润色对照</span>
                {polish.polish_template && <span className="tag">{polish.polish_template}</span>}
                <span className="ed-stat">{polish.note}</span>
              </div>
              <PolishDiff result={polishDiff} />
              <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn sm primary" onClick={() => void applyPolish()}>✓ 应用润色</button>
                <button className="btn sm" onClick={() => { setPolish(null); void polishApi.clearPending(chapterId).catch(() => {}); }}>换模板 / 重新润色</button>
                <button className="btn sm" onClick={discardPolish}>放弃</button>
                <span className="ed-stat">应用后才会写入本章正文；编辑器里的内容在应用前不变。</span>
              </div>
            </div>
          ) : (
            <div className="ed-panel" style={{ marginTop: 0 }}>
              <div className="ed-panel-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span>✨ 润色模板与指令</span>
                <span className="ed-stat">模板库在「写作设置 → 文风润色要求」管理；选择会按故事自动记住</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-dim)" }}
                  title="选择本次润色使用的提示词模板；默认跟随当前写作要求自动配对">
                  <span>提示词模板</span>
                  <select
                    className="ed-input"
                    style={{ minWidth: 240 }}
                    value={polishTplSel}
                    disabled={polishing || busyChapter}
                    onChange={(e) => setPolishTplPersist(e.target.value)}
                  >
                    <option value="">跟随写作要求（自动配对：{pairedPolishName}）</option>
                    {polishList.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input className="ed-input" value={polishInstruction}
                  onChange={(e) => setPolishInstruction(e.target.value)}
                  placeholder="补充润色指令（可选，例如：只修明显不符合风格之处 / 把动作链拆短一点…）" />
                <button className="btn sm primary" disabled={polishing || busyChapter} title={busyChapter ? "有 AI 任务正在进行中，请等待完成" : undefined} onClick={() => void runPolish()}>
                  {polishing ? "润色中…" : "开始润色"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>}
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
