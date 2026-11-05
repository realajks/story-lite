"use client";

import { useCallback, useEffect, useState } from "react";
import { notesApi } from "../api/client";
import NoteSticker from "./NoteSticker";
import type { Note } from "../types";

interface Props {
  storyId: string;
  chapterId: string;
  label: string; // 章节显示名（用于标签）
  rail?: boolean;      // 右侧栏模式
  onHide?: () => void; // 收起整栏
}

export default function ChapterNotes({ storyId, chapterId, label, rail, onHide }: Props) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await notesApi.listChapter(chapterId);
      setNotes(r.notes);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [chapterId]);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (!draft.trim()) return;
    try {
      await notesApi.createForChapter(chapterId, draft.trim());
      setDraft("");
      setOpen(false);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="scoped-notes" style={{ marginTop: rail ? 0 : 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <span className="ed-section-title">📌 本章便签（写作本章时可见）</span>
        <span className="ed-stat">{notes.length ? `已贴 ${notes.length} 张` : "暂无"}</span>
        <div style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => setOpen((v) => !v)}>{open ? "收起" : "＋ 贴一张"}</button>
        {onHide && <button className="btn sm" title="收起整栏（便签不删）" onClick={onHide}>»</button>}
      </div>
      {msg && <div className="notice error" style={{ marginBottom: 6 }}>{msg}</div>}
      {open && (
        <div style={{ marginBottom: 8 }}>
          <textarea
            className="ed-input" rows={3} value={draft} placeholder="临时想到的剧情/思路/伏笔…写这一章前贴在这里"
            onChange={(e) => setDraft(e.target.value)} style={{ width: "100%", boxSizing: "border-box", resize: "vertical" }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <button className="btn sm primary" onClick={() => void add()}>贴上</button>
          </div>
        </div>
      )}
      {loading ? <div className="ed-stat">加载中…</div> : (
        notes.length > 0 && (
          <div className="sticker-wall">
            {notes.map((n) => <NoteSticker key={n.id} note={n} tag={label} onChanged={() => void load()} />)}
          </div>
        )
      )}
    </div>
  );
}
