"use client";

import { useEffect, useRef, useState } from "react";
import { outlineApi } from "../api/client";
import type { Note, NoteScope, VolumeWithChapters } from "../types";

interface Props {
  note: Note;
  /** 变更后回调（父组件刷新列表） */
  onChanged: () => void;
  /** 附加小标签（如所在卷/章名） */
  tag?: string;
  compact?: boolean; // 窄栏模式：摘要单行截断
  resizable?: boolean; // 是否可拖拽调宽（每张单独记忆）
}

function summaryOf(content: string, compact: boolean, max = 80): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (compact) return clean.slice(0, 60) + (clean.length > 60 ? "…" : "");
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

function fmtTime(t: number): string {
  const d = new Date(t);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

/** 移动位置选择器：当前项高亮 */
const selStyle = { background: "var(--accent-soft)", borderColor: "var(--accent)", border: "1px solid var(--accent)" } as const;

export default function NoteSticker({ note, onChanged, tag, compact, resizable = true }: Props) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const [width, setWidth] = useState(0); // 0 = 用 CSS 默认
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const v = Number(localStorage.getItem(`st-note-w-${note.id}`));
    if (v > 0) setWidth(v);
    const h = Number(localStorage.getItem(`st-note-h-${note.id}`));
    if (h > 0) setHeight(h);
  }, [note.id]);

  const onGripDown = (e: React.MouseEvent) => {
    if (!resizable || compact) return;
    e.preventDefault();
    e.stopPropagation();
    const cur = boxRef.current?.offsetWidth ?? 168;
    dragRef.current = { startX: e.clientX, startW: width > 0 ? width : cur };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const w = Math.min(360, Math.max(120, dragRef.current.startW + (ev.clientX - dragRef.current.startX)));
      setWidth(w);
    };
    const onUp = () => {
      if (dragRef.current) {
        localStorage.setItem(`st-note-w-${note.id}`, String(width || boxRef.current?.offsetWidth || 168));
      }
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const onGripVDown = (e: React.MouseEvent) => {
    if (!resizable || compact) return;
    e.preventDefault();
    e.stopPropagation();
    const cur = boxRef.current?.offsetHeight ?? 120;
    const startH = height > 0 ? height : cur;
    const drag = { startY: e.clientY, startH };
    const onMove = (ev: MouseEvent) => {
      const h = Math.min(520, Math.max(60, drag.startH + (ev.clientY - drag.startY)));
      setHeight(h);
    };
    const onUp = () => {
      localStorage.setItem(`st-note-h-${note.id}`, String(height || boxRef.current?.offsetHeight || 120));
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // 移动放置位置
  const [moveOpen, setMoveOpen] = useState(false);
  const [treeVols, setTreeVols] = useState<VolumeWithChapters[]>([]);
  const [pick, setPick] = useState<{ scope: NoteScope; targetId: string | null }>({ scope: note.scope, targetId: note.target_id });
  const [moveBusy, setMoveBusy] = useState(false);

  useEffect(() => {
    if (!moveOpen) return;
    outlineApi.tree(note.story_id)
      .then((t) => setTreeVols(t.volumes ?? []))
      .catch(() => setTreeVols([]));
    setPick({ scope: note.scope, targetId: note.target_id });
  }, [moveOpen, note.story_id, note.scope, note.target_id]);

  const placeLabel = (): string => {
    if (note.scope === "story") return "故事级";
    for (const v of treeVols) {
      if (note.scope === "volume" && v.id === note.target_id) return `${v.vol_no}卷${v.title ? "《" + v.title + "》" : ""}`;
      const ch = v.chapters.find((c) => c.id === note.target_id);
      if (note.scope === "chapter" && ch) return `${v.vol_no}卷 · 第${ch.chapter_no}章${ch.title ? "《" + ch.title + "》" : ""}`;
    }
    return "（已移动过 / 该位置已不存在）";
  };

  const doMove = async () => {
    setMoveBusy(true);
    try {
      const res = await fetch(`/api/notes/${note.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: pick.scope, targetId: pick.targetId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "移动失败");
      setMoveOpen(false);
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/notes/${note.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, content })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setOpen(false);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!window.confirm("确定删除这条便签？删除后不可恢复。")) return;
    await fetch(`/api/notes/${note.id}`, { method: "DELETE" });
    onChanged();
  };

  const toggleArchive = async () => {
    await fetch(`/api/notes/${note.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: !note.archived })
    });
    onChanged();
  };

  return (
    <>
      <div ref={boxRef} className={`sticker${compact ? " compact" : ""}${note.archived ? " archived" : ""}`} style={!compact && (width > 0 || height > 0) ? { width: width > 0 ? `${width}px` : undefined, height: height > 0 ? `${height}px` : undefined, overflow: height > 0 ? "hidden" : undefined } : undefined} title={note.content}>
        <div className="sticker-body" onClick={() => { setTitle(note.title); setContent(note.content); setOpen(true); }}>
          <div className="sticker-top">
            {tag && <span className="sticker-tag">{tag}</span>}
            <span style={{ flex: 1 }} />
            <span className="sticker-time">{fmtTime(note.updated_at)}</span>
          </div>
          {note.title && <div className="sticker-title">{note.title}</div>}
          <div className="sticker-summary">{summaryOf(note.content, !!compact)}</div>
        </div>
        <div className="sticker-actions">
          {note.archived ? (
            <>
              <button className="sticker-act" title="取消归档（放回便签墙）" onClick={() => void toggleArchive()}><span className="sticker-ico">↩</span>还原</button>
              <button className="sticker-act danger" title="删除已归档的便签（需确认，不可恢复）" onClick={() => void del()}><span className="sticker-ico">🗑</span>删除</button>
            </>
          ) : (
            <>
              <button className="sticker-act" title="归档（不显示，到故事便签管理「已归档」查看）" onClick={() => void toggleArchive()}><span className="sticker-ico">📦</span>归档</button>
              <button className="sticker-act" title="移动到其它放置位置（故事级 / 某卷 / 某章）" onClick={() => setMoveOpen(true)}><span className="sticker-ico">⇱</span>移动</button>
            </>
          )}
        </div>
        {!compact && (
          <>
            <span className="sticker-grip" onMouseDown={onGripDown} title="拖动调整宽度" />
            <span className="sticker-grip-v" onMouseDown={onGripVDown} title="拖动调整高度" />
          </>
        )}
      </div>

      {open && (
        <div className="modal-mask">
          <div className="sticker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📌 便签详情</div>
            <input className="ed-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题（可选，留空自动按内容截取）" style={{ marginBottom: 8 }} />
            <textarea
              className="ed-input sticker-modal-text"
              rows={10}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="完整内容…"
              autoFocus
            />
            {err && <div className="notice error" style={{ marginTop: 6 }}>{err}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={busy} onClick={() => void save()}>
                {busy ? "保存中…" : "保存"}
              </button>
              <button className="btn sm" onClick={() => setOpen(false)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {moveOpen && (
        <div className="modal-mask">
          <div className="sticker-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="sticker-modal-head">⇱ 移动便签 · 放置位置</div>
            <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
              当前：{placeLabel()}。选择新位置后点「移动」，便签会出现在目标位置的便签区；内容不变。
            </div>
            <div style={{ maxHeight: 300, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8, padding: 6 }}>
              <label className="fs-target" style={pick.scope === "story" ? selStyle : undefined}>
                <input type="radio" name={`move-${note.id}`} checked={pick.scope === "story"} onChange={() => setPick({ scope: "story", targetId: null })} style={{ width: "auto" }} />
                故事级（故事总览的「便签」页可见）
              </label>
              {treeVols.map((v) => (
                <div key={v.id}>
                  <label className="fs-target" style={pick.scope === "volume" && pick.targetId === v.id ? selStyle : undefined}>
                    <input type="radio" name={`move-${note.id}`} checked={pick.scope === "volume" && pick.targetId === v.id} onChange={() => setPick({ scope: "volume", targetId: v.id })} style={{ width: "auto" }} />
                    {v.vol_no}卷 {v.title ? `《${v.title}》` : ""}
                    {v.chapters.length === 0 ? <span style={{ color: "var(--text-faint)", fontSize: 12 }}>（粗略，未展开章节）</span> : null}
                  </label>
                  {v.chapters.map((c) => (
                    <label key={c.id} className="fs-target fs-target-ch" style={pick.scope === "chapter" && pick.targetId === c.id ? selStyle : undefined}>
                      <input type="radio" name={`move-${note.id}`} checked={pick.scope === "chapter" && pick.targetId === c.id} onChange={() => setPick({ scope: "chapter", targetId: c.id })} style={{ width: "auto" }} />
                      第{c.chapter_no}章{c.title ? ` ${c.title}` : ""}
                    </label>
                  ))}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setMoveOpen(false)}>取消</button>
              <button className="btn sm primary" disabled={moveBusy} onClick={() => void doMove()}>
                {moveBusy ? "移动中…" : "移动"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
