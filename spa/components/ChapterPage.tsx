"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { outlineApi, digestApi } from "../api/client";
import type { Chapter, ChapterValidation, Story, WritingPreflightResult } from "../types";
import StoryboardPanel from "./StoryboardPanel";
import ChapterCheckBar from "./ChapterCheckBar";
import WritingPreflightDialog from "./WritingPreflightDialog";
import StoryReviewPanel from "./StoryReviewPanel";
import { useJobs, jobBusy } from "../hooks/useJobs";
import ChapterFormFields, { chapterFormFrom, chapterFormPayload, type ChapterFormValues } from "./ChapterFormFields";

/**
 * 章节页（点左侧章名进入）：顶部章节概要；下方左右两栏可拖拽调宽——
 * 左：正文栏。点「🤖 成章」= 重写：先清空旧稿（服务端 .legacy 留档可回滚），
 *    瀑布流直接在正文栏逐字填充，完成后正文栏即新稿（可点 ✏️ 进入全屏编辑器修改）。
 * 右：章节分镜细纲（StoryboardPanel）。成章统一读取新分镜优先、旧细纲兼容的上下文。
 */
export default function ChapterPage({
  story, chapter, chapterId, onEdit, onChanged
}: {
  story: Story;
  chapter: Chapter | null;
  chapterId: string;
  onEdit: () => void;
  onChanged: () => Promise<void>;
}) {
  const [content, setContent] = useState<{ user_version: string; ai_draft: string; hasUser: boolean; hasAi: boolean; updated_at: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [validation, setValidation] = useState<ChapterValidation | null>(null);
  const [validationStale, setValidationStale] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState("");
  // 左右分栏：正文宽度百分比（默认 50%）
  const [leftPct, setLeftPct] = useState(50);
  const dragRef = useRef<{ startX: number; startPct: number } | null>(null);
  // ===== 成章（流式）=====
  const [aiWriting, setAiWriting] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [storyReviewEnabled, setStoryReviewEnabled] = useState(true);
  const [providerList, setProviderList] = useState<{ name: string; label: string }[]>([]);
  const [modelOverride, setModelOverride] = useState("");
  const [styleList, setStyleList] = useState<string[]>([]);
  const [styleSel, setStyleSel] = useState("");
  const [writing, setWriting] = useState(false);
  const [hasDetailPoints, setHasDetailPoints] = useState(false);
  const [hasStoryboard, setHasStoryboard] = useState(false);
  const [storyboardRevision, setStoryboardRevision] = useState(0);
  const [preflight, setPreflight] = useState<WritingPreflightResult | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{ pipeline: "legacy" | "plan"; mode: "write" | "expand" } | null>(null);
  const jobs = useJobs();
  const busyChapter = jobBusy(jobs, { storyId: story.id, chapterId });
  const busyWriter = jobBusy(jobs, { storyId: story.id, chapterId, kind: "writer" });
  const [streamText, setStreamText] = useState("");
  const [streamPhase, setStreamPhase] = useState<"thinking" | "prose" | "mapping">("thinking");
  const [genMsg, setGenMsg] = useState("");
  // 章设定编辑（单章架构下也可单独改某章）
  const [chEditOpen, setChEditOpen] = useState(false);
  const [chForm, setChForm] = useState<ChapterFormValues>(chapterFormFrom());
  const [chSaving, setChSaving] = useState(false);
  const [chMsg, setChMsg] = useState("");
  const streamAbort = useRef<AbortController | null>(null);
  const bodyBoxRef = useRef<HTMLDivElement | null>(null);
  // 流式增量先攒 ref，定时批量刷屏（~16 次/秒），避免逐片重渲染长文导致画面冻结
  const streamPending = useRef("");
  const reasonPending = useRef("");
  const gotText = useRef(false);
  const [streamReason, setStreamReason] = useState("");
  const [reasonOpen, setReasonOpen] = useState(true);
  const streamDrain = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleStoryboardChange = useCallback((has: boolean) => {
    setHasStoryboard(has);
    setStoryboardRevision((v) => v + 1);
  }, []);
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

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/chapters/${chapterId}/content`).then((res) => res.json()).catch(() => ({})) as {
        user_version?: string;
        ai_draft?: string;
        updated_at?: number;
        validation?: ChapterValidation | null;
        validation_stale?: boolean;
      };
      const user = r.user_version ?? "";
      const ai = r.ai_draft ?? "";
      setContent({ user_version: user, ai_draft: ai, hasUser: !!user, hasAi: !!ai, updated_at: Number(r.updated_at) || 0 });
      setValidation(r.validation ?? null);
      setValidationStale(Boolean(r.validation_stale));
      void fetch(`/api/detail/chapters/${chapterId}`).then((res) => (res.ok ? res.json() : null)).then((d) => {
        if (d) setHasDetailPoints((d.plot_points ?? []).length > 0);
      }).catch(() => {});
    } catch {
      setContent(null);
      setValidation(null);
      setValidationStale(false);
    } finally { setLoading(false); }
  };

  useEffect(() => {
    setHasDetailPoints(false);
    setHasStoryboard(false);
    setPreflight(null);
    setPendingDraft(null);
    void load();
  }, [chapterId]);

  const runCheck = async () => {
    if (checking) return;
    setChecking(true);
    setCheckMsg("");
    try {
      const res = await fetch(`/api/chapters/${chapterId}/validate`, { method: "POST" });
      const d = await res.json().catch(() => ({})) as { validation?: ChapterValidation; error?: string };
      if (!res.ok) throw new Error(d.error ?? "体检失败");
      setValidation(d.validation ?? null);
      setValidationStale(false);
      await onChanged();
    } catch (e) {
      setCheckMsg((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  // 载入设置（是否开放成章、模型下拉、文风下拉）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sData = await fetch("/api/settings").then((r) => r.json());
        if (cancelled) return;
        setAiWriting(sData.aiWriting === true);
        setDigestEnabled(sData.digestEnabled !== false);
        setStoryReviewEnabled(sData.workflowEnabled?.storyReview !== false);
        setProviderList(
          Object.keys(sData.providers ?? {})
            .filter((n) => sData.providers[n]?.key_set || ((n === "local" || n === "custom") && Boolean(sData.providers[n]?.baseUrl)))
            .map((n) => ({ name: n, label: sData.labels?.[n] ?? n }))
        );
      } catch { /* ignore */ }
      try {
        const sd = await fetch("/api/styles/templates").then((r) => r.json()).catch(() => ({}));
        if (!cancelled) setStyleList(Array.isArray(sd.templates) ? sd.templates : []);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [story.id, chapterId]);

  // 成章模型/文风：选择即记忆（按故事持久化，与全屏编辑器共用，下次进入自动恢复）
  const setOverridePersist = (v: string) => {
    setModelOverride(v);
    localStorage.setItem(`st-wm-provider-${story.id}`, v);
  };
  const setStylePersist = (v: string) => {
    setStyleSel(v);
    localStorage.setItem(`st-wm-style-${story.id}`, v);
  };
  useEffect(() => {
    const pm = localStorage.getItem(`st-wm-provider-${story.id}`);
    if (pm && providerList.some((p) => p.name === pm)) setModelOverride(pm);
    const ps = localStorage.getItem(`st-wm-style-${story.id}`);
    if (ps && styleList.includes(ps)) setStyleSel(ps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story.id, providerList, styleList]);

  // 瀑布流自动滚到底（正文栏本身是滚动容器；思考过程变化时也跟随）
  useEffect(() => {
    const el = bodyBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [streamText, streamPhase, streamReason, reasonOpen]);
  const reasonBoxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = reasonBoxRef.current;
    if (el && reasonOpen) el.scrollTop = el.scrollHeight;
  }, [streamReason, reasonOpen]);

  useEffect(() => () => {
    if (streamDrain.current) clearTimeout(streamDrain.current);
  }, []);

  const onDividerDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startPct: leftPct };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const total = document.querySelector(".chapter-page-split")?.getBoundingClientRect().width ?? 1200;
      const delta = ((ev.clientX - dragRef.current.startX) / total) * 100;
      setLeftPct(Math.min(70, Math.max(30, dragRef.current.startPct + delta)));
    };
    const onUp = () => {
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const ch = chapter;
  const canWrite = hasDetailPoints || hasStoryboard || Boolean(ch?.plan && ch.plan.events?.length);
  const body = content?.hasUser ? content.user_version : content?.hasAi ? content.ai_draft : "";

  /**
   * 🤖 成章 = 重写：正文栏有旧稿先确认 → 清空旧稿（服务端 .legacy 留档）→
   * 正文栏变空白，SSE 瀑布流直接在正文栏逐字填充 → 完成后正文栏即新稿。
   */
  const runDraft = async (pipeline: "legacy" | "plan" = "plan", mode: "write" | "expand" = "write") => {
    if (!ch || writing) return;
    const isExpand = mode === "expand";
    const hadOld = Boolean(body);
    if (isExpand && !hadOld) {
      setGenMsg("本章还没有正文，不能扩写。");
      return;
    }
    if (hadOld && !window.confirm(isExpand
      ? "扩写会先清空旧稿，再按体检结果重写为完整新稿（旧稿自动留档，可回滚）。确定继续？"
      : "正文栏已有旧稿。成章会先清空旧稿再全新生成（旧稿自动留档，可回滚）。确定继续？")) return;
    setWriting(true);
    setGenMsg("");
    setCheckMsg("");
    if (streamDrain.current) { clearTimeout(streamDrain.current); streamDrain.current = null; }
    streamPending.current = "";
    reasonPending.current = "";
    gotText.current = false;
    setStreamText("");
    setStreamReason("");
    setReasonOpen(true);
    setStreamPhase("thinking");
    const ctrl = new AbortController();
    streamAbort.current = ctrl;
    try {
      // 1) 成章：清空旧稿并刷新 → 正文栏空白；扩写由服务端读取现有稿后自行清空留档
      if (hadOld && !isExpand) {
        await fetch(`/api/chapters/${chapterId}/content/clear`, { method: "POST" });
        await load();
      }
      // 2) 流式生成（正文栏此刻为空，瀑布流直接落位）
      const res = await fetch(isExpand
        ? `/api/writer/chapters/${chapterId}/expand/stream`
        : `/api/writer/chapters/${chapterId}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isExpand
          ? { provider: modelOverride || undefined, style: styleSel || undefined }
          : { instruction: "", provider: modelOverride || undefined, style: styleSel || undefined, pipeline }),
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
        } else if (event === "error") {
          let msg = "生成失败";
          try {
            const j = JSON.parse(data) as { message?: string };
            if (j.message) msg = j.message;
          } catch { /* 默认 */ }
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
      // 3) 服务端已把新稿落库：刷新正文栏显示
      await load();
      const modelDesc = modelOverride ? (providerList.find((p) => p.name === modelOverride)?.label ?? modelOverride) : "按设置（默认）";
      setGenMsg(isExpand
        ? `已按体检扩写为完整新稿${hadOld ? "（旧稿已清空留档）" : ""}。点 ✏️ 全屏编辑可继续修改。`
        : `已由 ${modelDesc} · 写作要求「${styleSel || "默认写作要求"}」${pipeline === "plan" ? "按统一写作上下文" : ""}全新成章${hadOld ? "（旧稿已清空留档）" : ""}。点 ✏️ 全屏编辑可继续修改。`);
      // 定稿归纳自动执行（总开关开启时；失败静默不阻断成章结果）
      try { if (digestEnabled) await digestApi.run(chapterId); } catch { /* 归纳失败不提示（可在编辑器手动再试） */ }
      await onChanged();
    } catch (e) {
      const aborted = (e as Error).name === "AbortError" || ctrl.signal.aborted;
      // 扩写由服务端清空旧稿：无论中断/失败都重新读一次，避免界面显示过期的正文/体检
      if (isExpand) {
        try { await load(); } catch { /* ignore */ }
      }
      if (aborted) {
        setGenMsg(isExpand
          ? "已停止扩写（如服务端已开始，旧稿已留档；正文以当前保存为准）。"
          : hadOld ? "已停止生成：旧稿已清空留档，正文栏为空。可再次成章或手动写作。" : "已停止生成（未写入）。");
      } else {
        setGenMsg((e as Error).message);
      }
    } finally {
      setWriting(false);
      setStreamText("");
      setStreamPhase("thinking");
      if (streamDrain.current) { clearTimeout(streamDrain.current); streamDrain.current = null; }
      streamPending.current = "";
      reasonPending.current = "";
    }
  };

  /** 写前先做只读规则检查；有阻断/提醒时先展示，由作者决定返回修改或继续 */
  const draftWithAI = async (pipeline: "legacy" | "plan" = "plan", mode: "write" | "expand" = "write") => {
    if (!ch || writing) return;
    if (mode === "expand" && !body) {
      setGenMsg("本章还没有正文，不能扩写。");
      return;
    }
    setPendingDraft({ pipeline, mode });
    try {
      const res = await fetch(`/api/writer/chapters/${chapterId}/preflight`, { method: "POST" });
      const data = await res.json().catch(() => ({})) as WritingPreflightResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "写前检查失败");
      if (data.blocked || (data.warnings ?? []).length > 0) {
        setPreflight(data);
        return;
      }
      setPendingDraft(null);
      await runDraft(pipeline, mode);
    } catch (e) {
      setPendingDraft(null);
      setGenMsg((e as Error).message);
    }
  };

  const stopDraft = () => streamAbort.current?.abort();

  const openChEdit = () => {
    if (!ch) return;
    setChMsg("");
    setChForm(chapterFormFrom(ch));
    setChEditOpen(true);
  };

  const saveChEdit = async () => {
    if (!ch) return;
    setChSaving(true);
    setChMsg("");
    try {
      const parsed = chapterFormPayload(chForm);
      const payload = {
        title: parsed.title.trim() || ch.title,
        attributes: parsed.attributes,
        summary: parsed.summary,
        word_target: parsed.word_target || 3000,
        reader_emotion: parsed.reader_emotion,
        emotion_level: parsed.emotion_level,
        emotion_arc: parsed.emotion_arc,
        beat_role: parsed.beat_role,
        intensity: parsed.intensity,
        value_from: parsed.value_from,
        value_to: parsed.value_to,
        turn: parsed.turn,
        cost: parsed.cost,
        conflict_form: parsed.conflict_form,
        hook: parsed.hook
      };
      const res = await outlineApi.updateChapter(chapterId, payload);
      if (!res?.chapter) throw new Error("保存失败");
      setChEditOpen(false);
      await onChanged();
      // 目标字数可能变了：重新读正文与体检（content GET 会算 validation_stale）
      await load();
    } catch (e) {
      setChMsg((e as Error).message);
    } finally {
      setChSaving(false);
    }
  };

  return (
    <div>
      {/* 顶部章节概要 */}
      <div className="card">
        <div className="card-title">
          第 {ch?.chapter_no ?? "?"} 章 {ch?.title && `《${ch.title}》`}
          <span className={`badge ${ch?.status === "confirmed" ? "confirmed" : "draft"}`}>
            {ch?.status === "confirmed" ? "已确认" : "草稿"}
          </span>
          {ch?.locked && (
            <span className="badge confirmed" title="🔒 已锁定定稿：重生成章目时保留本章，后续规划以已写内容为准续推">🔒 定稿</span>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={openChEdit} title="修改本章设定：章名/属性标签/概要/目标字数/读者情绪/情绪强度/情绪走向">⚙️ 章设定</button>
          <button className="btn sm primary" onClick={onEdit} title="进入全屏编辑器写正文">✏️ 编辑正文</button>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 6 }}>
          章节属性：{ch?.attributes?.length ? ch.attributes.map((a) => <span key={a} className="tag">{a}</span>) : "（未标注）"}
        </div>
        {(ch?.reader_emotion || ch?.emotion_level || ch?.emotion_arc) && (
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 6 }}>
            📈 读者情绪：{ch?.reader_emotion || "未定"}{ch?.emotion_level ? `（${ch.emotion_level}/10）` : ""}
            {ch?.emotion_arc ? ` · ${ch.emotion_arc}` : ""}
          </div>
        )}
        <div>{ch?.summary || "（无章级概括）"}</div>
      </div>

      {/* 左右分栏（可拖） */}
      <div className="chapter-page-split" style={{ display: "flex", alignItems: "stretch", gap: 0 }}>
        <div style={{ width: `${leftPct}%`, minWidth: 0 }}>
          <div className="card" style={{ height: "100%" }}>
            <div className="card-title" style={{ fontSize: 14 }}>
              📖 正文
              {writing ? (
                <span className="badge draft">AI 写作中…</span>
              ) : content?.hasUser ? (
                <span className="badge confirmed">你的稿/导入稿</span>
              ) : content?.hasAi ? (
                <span className="badge draft">AI 草稿</span>
              ) : null}
              <span style={{ flex: 1 }} />
              <button className="btn sm" onClick={onEdit}>✏️ 全屏编辑</button>
            </div>

            {aiWriting && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
                <label className="ed-model-pick" title="仅对「🤖 成章」生效；选择会自动记住，下次进入本故事自动恢复">
                  <span>成章模型</span>
                  <select className="ed-input" style={{ minWidth: 148, padding: "4px 8px" }} value={modelOverride}
                    onChange={(e) => setOverridePersist(e.target.value)}>
                    <option value="">按设置（默认）</option>
                    {providerList.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
                  </select>
                </label>
                <label className="ed-model-pick" title="本章使用的写作要求（总库模板）；选择会自动记住">
                  <span>写作要求</span>
                  <select className="ed-input" style={{ minWidth: 120, padding: "4px 8px" }} value={styleSel}
                    onChange={(e) => setStylePersist(e.target.value)}>
                    <option value="">默认写作要求</option>
                    {styleList.filter((x) => x !== "默认写作要求").map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                <button className="btn sm primary" disabled={writing || busyWriter || busyChapter || !canWrite}
                  title={busyWriter || busyChapter ? "有 AI 任务正在进行中，请等待完成" : hasStoryboard ? "按新分镜细纲/事件写完整章（写前会先做规则检查）" : hasDetailPoints ? "按旧版剧情点细纲写完整章（旧数据兼容）" : canWrite ? "按旧章纲/事件成章（兼容；没有分镜时回退）" : "先生成分镜细纲，再成章"}
                  onClick={() => void draftWithAI("plan")}>
                  {writing || busyWriter ? "写作中…" : "🤖 成章"}
                </button>
                {writing && (
                  <button className="btn sm" onClick={stopDraft} disabled={!writing}>停止</button>
                )}
                {genMsg && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{genMsg}</span>}
              </div>
            )}

            {!loading && !writing && (content?.hasUser || content?.hasAi || validation) && (
              <ChapterCheckBar
                validation={validation}
                stale={validationStale}
                checking={checking}
                canCheck={Boolean(content?.hasUser || content?.hasAi)}
                targetWords={ch?.word_target}
                onCheck={() => void runCheck()}
                showExpand={Boolean(
                  aiWriting && canWrite && validation && !validationStale &&
                  validation.issues.some((i) => i.code === "WORD_LOW")
                )}
                expandDisabled={writing || busyChapter || busyWriter}
                onExpand={() => void draftWithAI("plan", "expand")}
                message={checkMsg}
              />
            )}

            {!loading && !writing && (
              <StoryReviewPanel
                storyId={story.id}
                chapterId={chapterId}
                enabled={storyReviewEnabled}
                hasContent={Boolean(content?.hasUser || content?.hasAi)}
                refreshKey={`${content?.updated_at ?? 0}:${storyboardRevision}:${JSON.stringify(chapter ?? null)}`}
                style={styleSel || undefined}
                onRevisionApplied={async () => { await load(); }}
              />
            )}

            {/* 正文栏：成章时 = 瀑布流逐字填充；平时 = 现有正文 / 空态 */}
            <div
              className="chapter-page-body"
              style={{ cursor: writing ? "default" : "pointer" }}
              onClick={writing ? undefined : onEdit}
              title={writing ? undefined : "点击进入全屏编辑器修改正文"}
              ref={bodyBoxRef}
            >
              {loading ? <div className="ed-stat">加载中…</div> :
                writing || streamText ? (
                  <>
                    {streamReason.length > 0 && reasonOpen && (
                      <div className="ed-reason-block" style={{ marginBottom: 8 }}>
                        <div className="ed-reason-head" onClick={() => setReasonOpen((v) => !v)}>{reasonOpen ? "🧠 思考过程（点击收起）" : "🧠 思考过程（点击展开）"}</div>
                        <div className="ed-reason" ref={reasonBoxRef}>{streamReason}</div>
                      </div>
                    )}
                    {streamReason.length > 0 && !reasonOpen && streamPhase !== "thinking" && (
                      <div style={{ marginBottom: 6 }}>
                        <button className="btn sm" style={{ padding: "1px 8px" }} onClick={() => setReasonOpen(true)}>🧠 已思考 {streamReason.replace(/\s/g, "").length} 字 · 展开</button>
                      </div>
                    )}
                    {!streamText && streamPhase === "thinking" && !streamReason && (
                      <div className="ed-stat" style={{ marginBottom: 6 }}>AI 构思中（若支持会在此显示思考过程），正文即将出现……</div>
                    )}
                    {streamPhase === "mapping" && (
                      <div className="ed-stat" style={{ marginBottom: 6 }}>正文完成，正在按剧情点整理分段……</div>
                    )}
                    <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                      {streamText}
                      <span className="ed-stream-cursor">▍</span>
                    </div>
                  </>
                ) :
                  body ? <div dangerouslySetInnerHTML={{ __html: body }} /> :
                    <div className="empty" style={{ padding: "30px 0" }}>
                      本章还没有正文。点上方「🤖 成章」让 AI 对照右栏章节细纲现写，或点击这里进入编辑器手动写作 / 在「资料起稿」导入已写正文。
                    </div>}
            </div>
          </div>
        </div>

        <div className="chapter-page-divider" onMouseDown={onDividerDown} title="拖动调整左右宽度" />

        <div style={{ flex: 1, minWidth: 0 }}>
          <StoryboardPanel story={story} chapter={chapter} chapterId={chapterId} onStoryboardChange={handleStoryboardChange} />
        </div>
      </div>

      {/* 章设定编辑 */}
      {chEditOpen && (
        <div className="modal-mask">
          <div className="sticker-modal pp-edit-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680 }}>
            <div className="sticker-modal-head">⚙️ 章设定 · 第 {ch?.chapter_no ?? "?"} 章{ch?.title ? `《${ch.title}》` : ""}</div>
            <div className="pp-edit-body">
              {chMsg && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{chMsg}</div>}
              <ChapterFormFields
                value={chForm}
                onChange={(patch) => setChForm((f) => ({ ...f, ...patch }))}
                chapterId={chapterId}
              />
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setChEditOpen(false)}>关闭</button>
              <button className="btn sm primary" disabled={chSaving} onClick={() => void saveChEdit()}>
                {chSaving ? "保存中…" : "保存"}
              </button>
            </div>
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
            if (p) void runDraft(p.pipeline, p.mode);
          }}
        />
      )}
    </div>
  );
}
