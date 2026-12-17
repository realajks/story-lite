"use client";

import { useCallback, useEffect, useState } from "react";
import { notesApi } from "../api/client";
import NoteSticker from "./NoteSticker";
import type { Note } from "../types";

interface Props {
  storyId: string;
  volumeId: string;
  label: string; // 卷显示名
  rail?: boolean;      // 右侧栏模式（去掉顶部大间距）
  onHide?: () => void; // 收起整栏
}

export default function VolumeNotes({ storyId, volumeId, label, rail, onHide }: Props) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await notesApi.listVolume(volumeId);
      setNotes(r.notes);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [volumeId]);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (!draft.trim()) return;
    try {
      await notesApi.createForVolume(volumeId, draft.trim());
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
        <span className="ed-section-title">📌 本卷便签（章节细纲未定先存这里）</span>
        <span className="ed-stat">{notes.length ? `${notes.length} 张` : "暂无"}</span>
        <div style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => setOpen((v) => !v)}>{open ? "收起" : "＋ 贴一张"}</button>
        {onHide && <button className="btn sm" title="收起整栏（便签不删）" onClick={onHide}>»</button>}
      </div>
      {msg && <div className="notice error" style={{ marginBottom: 6 }}>{msg}</div>}
      {open && (
        <div style={{ marginBottom: 8 }}>
          <textarea
            className="ed-input" rows={3} value={draft} placeholder="本卷的想法/还没细分到章的点子…"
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
