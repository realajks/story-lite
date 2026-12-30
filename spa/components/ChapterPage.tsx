"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { outlineApi } from "../api/client";
import type { Chapter, Story } from "../types";
import StoryboardPanel from "./StoryboardPanel";
import { useJobs, useJobEndRefresh } from "../hooks/useJobs";
import ChapterFormFields, { chapterFormFrom, chapterFormPayload, type ChapterFormValues } from "./ChapterFormFields";
import ChapterLockButton from "./ChapterLockButton";

/**
 * 章节设定页：顶部章节概要；下方左右两栏——
 * 左：只读显示当前正文，点击整块进入成章界面。
 * 右：章节分镜细纲（StoryboardPanel）。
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

  // 章设定编辑（单章架构下也可单独改某章）
  const [chEditOpen, setChEditOpen] = useState(false);
  const [chForm, setChForm] = useState<ChapterFormValues>(chapterFormFrom());
  const [chSaving, setChSaving] = useState(false);
  const [chMsg, setChMsg] = useState("");

  const jobs = useJobs();
  const writerJobRunning = jobs.some((j) => j.kind === "writer" && j.storyId === story.id && j.chapterId === chapterId);
  const autoReviewJobRunning = jobs.some(
    (j) => j.kind === "story_review" && j.action === "auto_fix" && j.storyId === story.id && j.chapterId === chapterId
  );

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
    } catch {
      setContent(null);
    } finally { setLoading(false); }
  };

  // 后台成章/自动复核结束（用户切页/刷新后返回）时自动补拉正文
  useJobEndRefresh(writerJobRunning, async () => {
    await load();
    await onChanged();
  });
  useJobEndRefresh(autoReviewJobRunning, async () => {
    await load();
    await onChanged();
  });

  useEffect(() => {
    setContent(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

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
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={openChEdit} title="修改本章设定：章名/属性标签/概要/目标字数/读者情绪/情绪强度/情绪走向">⚙️ 章设定</button>
          <ChapterLockButton
            chapterId={chapterId}
            locked={Boolean(ch?.locked)}
            settingsLocked={Boolean(ch?.settings_locked)}
            onChanged={onChanged}
          />
          <button className="btn sm primary" onClick={onEdit} title="进入成章界面">✏️ 编辑正文</button>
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
          <div
            className="card"
            style={{ cursor: "pointer" }}
            onClick={onEdit}
            title="点击进入成章界面"
          >
            <div className="card-title" style={{ fontSize: 14 }}>📖 正文</div>
            <div
              className="chapter-page-body"
              style={{ cursor: "pointer", maxHeight: "none", overflowY: "visible" }}
              title="点击进入成章界面"
            >
              {loading ? <div className="ed-stat">加载中…</div> :
                body ? <div dangerouslySetInnerHTML={{ __html: body }} /> :
                  <div className="empty" style={{ padding: "30px 0" }}>
                    本章还没有正文。
                  </div>}
            </div>
          </div>
        </div>

        <div className="chapter-page-divider" onMouseDown={onDividerDown} title="拖动调整左右宽度" />

        <div style={{ flex: 1, minWidth: 0 }}>
          <StoryboardPanel story={story} chapter={chapter} chapterId={chapterId} />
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
                showSettingsLock={false}
              />
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setChEditOpen(false)}>关闭</button>
              <ChapterLockButton
                chapterId={chapterId}
                locked={Boolean(ch?.locked)}
                settingsLocked={Boolean(ch?.settings_locked)}
                onChanged={onChanged}
                onStateChange={(next) => {
                  setChForm((f) => ({ ...f, settingsLocked: next.settings_locked }));
                }}
              />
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
