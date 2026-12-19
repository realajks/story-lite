"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { outlineApi, jobsApi } from "../api/client";
import type { Chapter, Story, WritingPreflightResult } from "../types";
import StoryboardPanel from "./StoryboardPanel";
import WritingPreflightDialog from "./WritingPreflightDialog";
import StoryReviewPanel from "./StoryReviewPanel";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import ChapterFormFields, { chapterFormFrom, chapterFormPayload, type ChapterFormValues } from "./ChapterFormFields";

/**
 * 章节页（点左侧章名进入）：顶部章节概要；下方左右两栏可拖拽调宽——
 * 左：正文栏。点「🤖 成章」= 重写：旧稿留档后后台生成，过程看顶部工作过程弹窗，
 *    完成后正文栏自动刷新为新稿（可点 ✏️ 进入全屏编辑器修改）。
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
  // 左右分栏：正文宽度百分比（默认 50%）
  const [leftPct, setLeftPct] = useState(50);
  const dragRef = useRef<{ startX: number; startPct: number } | null>(null);
  // ===== 成章（流式）=====
  const [aiWriting, setAiWriting] = useState(false);
  const [storyReviewEnabled, setStoryReviewEnabled] = useState(true);
  const [styleList, setStyleList] = useState<string[]>([]);
  const [styleSel, setStyleSel] = useState("");
  const [writing, setWriting] = useState(false);
  const [hasDetailPoints, setHasDetailPoints] = useState(false);
  const [hasStoryboard, setHasStoryboard] = useState(false);
  const [storyboardRevision, setStoryboardRevision] = useState(0);
  const [preflight, setPreflight] = useState<WritingPreflightResult | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{ pipeline: "legacy" | "plan" } | null>(null);
  const jobs = useJobs();
  const busyChapter = jobBusy(jobs, { storyId: story.id, chapterId });
  const busyWriter = jobBusy(jobs, { storyId: story.id, chapterId, kind: "writer" });
  // 精确匹配本章 writer 任务（busyWriter 还包含同章其它正文任务，用于按钮禁用）
  const writerJobRunning = jobs.some((j) => j.kind === "writer" && j.storyId === story.id && j.chapterId === chapterId);
  const autoReviewJobRunning = jobs.some(
    (j) => j.kind === "story_review" && j.action === "auto_fix" && j.storyId === story.id && j.chapterId === chapterId
  );
  const [genMsg, setGenMsg] = useState("");
  // 章设定编辑（单章架构下也可单独改某章）
  const [chEditOpen, setChEditOpen] = useState(false);
  const [chForm, setChForm] = useState<ChapterFormValues>(chapterFormFrom());
  const [chSaving, setChSaving] = useState(false);
  const [chMsg, setChMsg] = useState("");
  const handleStoryboardChange = useCallback((has: boolean) => {
    setHasStoryboard(has);
    setStoryboardRevision((v) => v + 1);
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/chapters/${chapterId}/content`).then((res) => res.json()).catch(() => ({})) as {
        user_version?: string;
        ai_draft?: string;
        updated_at?: number;
      };
      const user = r.user_version ?? "";
      const ai = r.ai_draft ?? "";
      setContent({ user_version: user, ai_draft: ai, hasUser: !!user, hasAi: !!ai, updated_at: Number(r.updated_at) || 0 });
      void fetch(`/api/detail/chapters/${chapterId}`).then((res) => (res.ok ? res.json() : null)).then((d) => {
        if (d) setHasDetailPoints((d.plot_points ?? []).length > 0);
      }).catch(() => {});
    } catch {
      setContent(null);
    } finally { setLoading(false); }
  };

  // 后台成章结束（用户切页/刷新后返回）时自动补拉正文
  useJobEndRefresh(writerJobRunning && !writing, async () => {
    await load();
    await onChanged();
    setGenMsg("成章任务已结束，正文已刷新；过程与结果可在顶部工作状态栏查看。");
  });
  useJobEndRefresh(autoReviewJobRunning, async () => {
    await load();
    await onChanged();
  });

  useEffect(() => {
    setHasDetailPoints(false);
    setHasStoryboard(false);
    setPreflight(null);
    setPendingDraft(null);
    void load();
  }, [chapterId]);

  // 载入设置（是否开放成章、文风下拉）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sData = await fetch("/api/settings").then((r) => r.json());
        if (cancelled) return;
        setAiWriting(sData.aiWriting === true);
        // 复核与润色共用「润色 / 文字与剧情复核」工作流（enabled 跟随 polisher）
        setStoryReviewEnabled(sData.workflowEnabled?.polisher !== false);
      } catch { /* ignore */ }
      try {
        const sd = await fetch("/api/styles/templates").then((r) => r.json()).catch(() => ({}));
        if (!cancelled) setStyleList(Array.isArray(sd.templates) ? sd.templates : []);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [story.id, chapterId]);

  // 文风：选择即记忆（按故事持久化，与全屏编辑器共用，下次进入自动恢复）
  const setStylePersist = (v: string) => {
    setStyleSel(v);
    localStorage.setItem(`st-wm-style-${story.id}`, v);
  };
  useEffect(() => {
    const ps = localStorage.getItem(`st-wm-style-${story.id}`);
    if (ps && styleList.includes(ps)) setStyleSel(ps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story.id, styleList]);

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
  const writerActive = writing || writerJobRunning;

  /**
   * 🤖 成章 = 重写：正文栏有旧稿先确认 → 服务端留档旧稿并后台生成；
   * 过程（思考链/正文滚动）在顶部工作状态栏的全屏弹窗查看，完成后正文栏自动刷新。
   */
  const runDraft = async (pipeline: "legacy" | "plan" = "plan") => {
    if (!ch || writing || writerJobRunning) return;
    const hadOld = Boolean(body);
    if (hadOld && !window.confirm("正文栏已有旧稿。成章会先清空旧稿再全新生成（旧稿自动留档，可回滚）。确定继续？")) return;
    setWriting(true);
    setGenMsg("");
    try {
      const res = await fetch(`/api/writer/chapters/${chapterId}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "", style: styleSel || undefined, pipeline })
      });
      const d = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(d.error ?? "启动成章失败");
      await load();
      setGenMsg("已开始成章（后台运行）。可在顶部工作状态栏查看思考与正文过程；完成后正文会自动刷新。");
      refreshJobs();
    } catch (e) {
      setGenMsg((e as Error).message || "启动成章失败");
    } finally {
      setWriting(false);
    }
  };

  /** 写前先做只读规则检查；有阻断/提醒时先展示，由作者决定返回修改或继续 */
  const draftWithAI = async (pipeline: "legacy" | "plan" = "plan") => {
    if (!ch || writing || writerJobRunning) return;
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
      setGenMsg((e as Error).message);
    }
  };

  const stopDraft = () => {
    const job = jobs.find((j) => j.kind === "writer" && j.storyId === story.id && j.chapterId === chapterId);
    if (!job) return;
    void jobsApi.abort(job.id)
      .then(() => refreshJobs())
      .catch((e) => setGenMsg((e as Error).message || "中断失败"));
  };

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
              {writerActive ? (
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
                {writerActive && (
                  <button className="btn sm" onClick={stopDraft} disabled={!writerJobRunning}>停止</button>
                )}
                {genMsg && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{genMsg}</span>}
                {writerJobRunning && !writing && (
                  <span style={{ fontSize: 12, color: "var(--text-dim)" }}>本章正在成章（后台运行），思考与正文过程见顶部工作状态栏；完成后自动刷新…</span>
                )}
              </div>
            )}

            {!loading && !writerActive && (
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
              style={{ cursor: writerActive ? "default" : "pointer" }}
              onClick={writerActive ? undefined : onEdit}
              title={writerActive ? undefined : "点击进入全屏编辑器修改正文"}
            >
              {loading ? <div className="ed-stat">加载中…</div> :
                writerActive ? (
                  <div className="notice info">⏳ 成章进行中。思考过程与滚动正文请在顶部工作状态栏查看；完成后这里会自动刷新。</div>
                ) : body ? <div dangerouslySetInnerHTML={{ __html: body }} /> :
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
            if (p) void runDraft(p.pipeline);
          }}
        />
      )}
    </div>
  );
}
