"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { outlineApi, digestApi } from "../api/client";
import type { Chapter, Story } from "../types";
import DetailPanel from "./DetailPanel";
import ChapterNotes from "./ChapterNotes";
import { useJobs, jobBusy } from "../hooks/useJobs";

/**
 * 章节页（点左侧章名进入）：顶部章节概要；下方左右两栏可拖拽调宽——
 * 左：正文栏。点「🤖 成章」= 重写：先清空旧稿（服务端 .legacy 留档可回滚），
 *    瀑布流直接在正文栏逐字填充，完成后正文栏即新稿（可点 ✏️ 进入全屏编辑器修改）。
 * 右：细纲（DetailPanel 无概要头）+ 本章便签（可收起展开）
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
  const [content, setContent] = useState<{ user_version: string; ai_draft: string; hasUser: boolean; hasAi: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  // 左右分栏：正文宽度百分比（默认 50%）
  const [leftPct, setLeftPct] = useState(50);
  const dragRef = useRef<{ startX: number; startPct: number } | null>(null);
  // 本章便签收起（持久化）
  const [notesHidden, setNotesHidden] = useState(() => localStorage.getItem("st-cpn-hide") === "1");

  // ===== 成章（流式）=====
  const [aiWriting, setAiWriting] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(true);
  const [providerList, setProviderList] = useState<{ name: string; label: string }[]>([]);
  const [modelOverride, setModelOverride] = useState("");
  const [styleList, setStyleList] = useState<string[]>([]);
  const [styleSel, setStyleSel] = useState("");
  const [writing, setWriting] = useState(false);
  const jobs = useJobs();
  const busyChapter = jobBusy(jobs, { storyId: story.id, chapterId });
  const busyWriter = jobBusy(jobs, { storyId: story.id, chapterId, kind: "writer" });
  const [streamText, setStreamText] = useState("");
  const [streamPhase, setStreamPhase] = useState<"thinking" | "prose" | "mapping">("thinking");
  const [genMsg, setGenMsg] = useState("");
  // 章设定编辑（单章架构下也可单独改某章）
  const [chEditOpen, setChEditOpen] = useState(false);
  const [chForm, setChForm] = useState({ title: "", attributes: "", summary: "", word_target: 3000 });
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

  useEffect(() => { localStorage.setItem("st-cpn-hide", notesHidden ? "1" : "0"); }, [notesHidden]);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/chapters/${chapterId}/content`).then((res) => res.json()).catch(() => ({}));
      const user = (r as { user_version?: string }).user_version ?? "";
      const ai = (r as { ai_draft?: string }).ai_draft ?? "";
      setContent({ user_version: user, ai_draft: ai, hasUser: !!user, hasAi: !!ai });
    } catch { setContent(null); } finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, [chapterId]);

  // 载入设置（是否开放成章、模型下拉、文风下拉）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sData = await fetch("/api/settings").then((r) => r.json());
        if (cancelled) return;
        setAiWriting(sData.aiWriting === true);
        setDigestEnabled(sData.digestEnabled !== false);
        setProviderList(
          Object.keys(sData.providers ?? {})
            .filter((n) => sData.providers[n]?.key_set || ((n === "local" || n === "custom") && Boolean(sData.providers[n]?.baseUrl)))
            .map((n) => ({ name: n, label: sData.labels?.[n] ?? n }))
        );
      } catch { /* ignore */ }
      try {
        const sd = await fetch(`/api/stories/${story.id}/styles`).then((r) => r.json()).catch(() => ({}));
        if (!cancelled) setStyleList(Array.isArray(sd.enabled ?? sd.story) ? (sd.enabled ?? sd.story) : []);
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
  const body = content?.hasUser ? content.user_version : content?.hasAi ? content.ai_draft : "";

  /**
   * 🤖 成章 = 重写：正文栏有旧稿先确认 → 清空旧稿（服务端 .legacy 留档）→
   * 正文栏变空白，SSE 瀑布流直接在正文栏逐字填充 → 完成后正文栏即新稿。
   */
  const draftWithAI = async () => {
    if (!ch || writing) return;
    const hadOld = Boolean(body);
    if (hadOld && !window.confirm("正文栏已有旧稿。成章会先清空旧稿再全新生成（旧稿自动留档，可回滚）。确定继续？")) return;
    setWriting(true);
    setGenMsg("");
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
      // 1) 清空旧稿并刷新 → 正文栏空白
      if (hadOld) {
        await fetch(`/api/chapters/${chapterId}/content/clear`, { method: "POST" });
        await load();
      }
      // 2) 流式生成（正文栏此刻为空，瀑布流直接落位）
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
      setGenMsg(`已由 ${modelDesc} · 文风「${styleSel || "默认文风"}」全新成章${hadOld ? "（旧稿已清空留档）" : ""}。点 ✏️ 全屏编辑可继续修改。`);
      // 定稿归纳自动执行（总开关开启时；失败静默不阻断成章结果）
      try { if (digestEnabled) await digestApi.run(chapterId); } catch { /* 归纳失败不提示（可在编辑器手动再试） */ }
      await onChanged();
    } catch (e) {
      if ((e as Error).name === "AbortError" || ctrl.signal.aborted) {
        setGenMsg(hadOld ? "已停止生成：旧稿已清空留档，正文栏为空。可再次成章或手动写作。" : "已停止生成（未写入）。");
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

  const stopDraft = () => streamAbort.current?.abort();

  const openChEdit = () => {
    if (!ch) return;
    setChMsg("");
    setChForm({
      title: ch.title ?? "",
      attributes: Array.isArray(ch.attributes) ? ch.attributes.join("、") : "",
      summary: ch.summary ?? "",
      word_target: ch.word_target ?? 3000
    });
    setChEditOpen(true);
  };

  const saveChEdit = async () => {
    if (!ch) return;
    setChSaving(true);
    setChMsg("");
    try {
      const payload = {
        title: chForm.title.trim() || ch.title,
        attributes: chForm.attributes.split(/[、,，]/).map((x) => x.trim()).filter(Boolean),
        summary: chForm.summary,
        word_target: Math.max(100, Number(chForm.word_target) || 3000)
      };
      const res = await outlineApi.updateChapter(chapterId, payload);
      if (!res?.chapter) throw new Error("保存失败");
      setChEditOpen(false);
      await onChanged();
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
            <span className="badge confirmed" title="🔒 已锁定定稿：重生成章纲时保留本章，后续卷/章纲以已写内容为准续推">🔒 定稿</span>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={openChEdit} title="修改本章设定：章名/属性标签/概要/目标字数">⚙️ 章设定</button>
          <button className="btn sm primary" onClick={onEdit} title="进入全屏编辑器写正文">✏️ 编辑正文</button>
        </div>
        <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 6 }}>
          章节属性：{ch?.attributes?.length ? ch.attributes.map((a) => <span key={a} className="tag">{a}</span>) : "（未标注）"}
        </div>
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
                <label className="ed-model-pick" title="本章使用的文风（故事级模板）；选择会自动记住">
                  <span>文风</span>
                  <select className="ed-input" style={{ minWidth: 120, padding: "4px 8px" }} value={styleSel}
                    onChange={(e) => setStylePersist(e.target.value)}>
                    <option value="">默认文风</option>
                    {styleList.filter((x) => x !== "默认文风").map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                <button className="btn sm primary" disabled={writing || busyWriter || busyChapter || !ch} title={busyWriter || busyChapter ? "有 AI 任务正在进行中，请等待完成" : "清空旧稿后按右栏细纲全新写作，正文栏实时逐字显示"}
                  onClick={() => void draftWithAI()}>
                  {writing || busyWriter ? "写作中…" : "🤖 成章"}
                </button>
                {writing && (
                  <button className="btn sm" onClick={stopDraft} disabled={!writing}>停止</button>
                )}
                {genMsg && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{genMsg}</span>}
              </div>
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
                      本章还没有正文。点上方「🤖 成章」让 AI 对照右栏细纲现写，或点击这里进入编辑器手动写作 / 在「资料起稿」导入已写正文。
                    </div>}
            </div>
          </div>
        </div>

        <div className="chapter-page-divider" onMouseDown={onDividerDown} title="拖动调整左右宽度" />

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <DetailPanel story={story} chapter={chapter} chapterId={chapterId} showSummaryCard={false} />
            {notesHidden ? (
              <button className="btn sm" style={{ alignSelf: "flex-start" }} title="展开本章便签" onClick={() => setNotesHidden(false)}>
                📌 展开章便签
              </button>
            ) : (
              <div className="card">
                <ChapterNotes storyId={story.id} chapterId={chapterId} label={`第${ch?.chapter_no ?? "?"}章${ch?.title ? " " + ch.title : ""}`} rail onHide={() => setNotesHidden(true)} />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 章设定编辑 */}
      {chEditOpen && (
        <div className="modal-mask">
          <div className="sticker-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="sticker-modal-head">⚙️ 章设定 · 第 {ch?.chapter_no ?? "?"} 章{ch?.title ? `《${ch.title}》` : ""}</div>
            {chMsg && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{chMsg}</div>}
            <label className="field">
              <span className="label">章名</span>
              <input className="ed-input" value={chForm.title} onChange={(e) => setChForm({ ...chForm, title: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">属性标签（顿号分隔，可多个：开端、铺垫、高潮…）</span>
              <input className="ed-input" value={chForm.attributes} onChange={(e) => setChForm({ ...chForm, attributes: e.target.value })} placeholder="如：开端、重逢、冲突" />
            </label>
            <label className="field">
              <span className="label">本章剧情概要（AI 据此生成细纲）</span>
              <textarea className="ed-input" rows={4} value={chForm.summary} onChange={(e) => setChForm({ ...chForm, summary: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">目标字数</span>
              <input type="number" min={100} step={100} className="ed-input" value={chForm.word_target} onChange={(e) => setChForm({ ...chForm, word_target: Number(e.target.value) })} />
            </label>
            <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setChEditOpen(false)}>关闭</button>
              <button className="btn sm primary" disabled={chSaving} onClick={() => void saveChEdit()}>
                {chSaving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
