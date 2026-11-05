"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { notesApi } from "../api/client";
import NoteSticker from "./NoteSticker";
import type { Note } from "../types";

interface TreeVol { id: string; vol_no: number; title: string; chapters: { id: string; chapter_no: number; title: string }[]; }

type Tab = "story" | "volume" | "chapter";

const TAB_LABEL: Record<Tab, string> = { story: "故事便签（整体想法）", volume: "卷便签", chapter: "章便签" };

export default function NotesPanel({ storyId }: { storyId: string }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [archived, setArchived] = useState<Note[]>([]);
  const [tree, setTree] = useState<TreeVol[]>([]);
  const [tab, setTab] = useState<Tab>("story");
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [addTarget, setAddTarget] = useState(""); // 卷/章 tab 里选择目标
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const [nRes, aRes, tRes] = await Promise.all([
        notesApi.list(storyId),
        notesApi.list(storyId, true),
        fetch(`/api/outline/story/${storyId}`).then((r) => r.json())
      ]);
      setNotes(nRes.notes);
      setArchived(aRes.notes);
      setTree(tRes.volumes ?? []);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [storyId]);

  useEffect(() => { void load(); }, [load]);

  const volName = (id: string) => {
    const v = tree.find((x) => x.id === id);
    return v ? `${v.vol_no}卷${v.title ? " · " + v.title : ""}` : "（卷）";
  };
  const chName = (id: string) => {
    for (const v of tree) {
      const c = v.chapters.find((x) => x.id === id);
      if (c) return `${v.vol_no}卷 第${c.chapter_no}章${c.title ? " " + c.title : ""}`;
    }
    return "（章）";
  };
  const labelOf = (n: Note) => (n.scope === "volume" ? volName(n.target_id ?? "") : n.scope === "chapter" ? chName(n.target_id ?? "") : "");

  const shown = useMemo(() => {
    if (tab === "story") return notes.filter((n) => n.scope === "story");
    if (tab === "volume") return notes.filter((n) => n.scope === "volume");
    if (tab === "chapter") return notes.filter((n) => n.scope === "chapter");
    return notes;
  }, [notes, tab]);

  const add = async () => {
    const content = draft.trim();
    if (!content) return;
    try {
      if (tab === "volume" && addTarget) {
        await notesApi.createForVolume(addTarget, content);
      } else if (tab === "chapter" && addTarget) {
        await notesApi.createForChapter(addTarget, content);
      } else {
        await notesApi.create(storyId, content, { scope: "story" });
      }
      setDraft("");
      setOpen(false);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const targetOptions = tab === "volume"
    ? tree.map((v) => <option key={v.id} value={v.id}>{volName(v.id)}</option>)
    : tab === "chapter"
      ? tree.flatMap((v) => v.chapters.map((c) => <option key={c.id} value={c.id}>{chName(c.id)}</option>))
      : null;

  return (
    <div>
      <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
        {(["story", "volume", "chapter"] as Tab[]).map((t) => (
          <button key={t} className={`btn sm${tab === t ? " primary" : ""}`} onClick={() => { setTab(t); setAddTarget(""); }}>
            {TAB_LABEL[t]}（{notes.filter((n) => n.scope === t).length}）
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => setOpen((v) => !v)}>{open ? "收起" : "＋ 贴一张"}</button>
      </div>
      {msg && <div className="notice error" style={{ marginBottom: 8 }}>{msg}</div>}

      {open && (
        <div style={{ marginBottom: 10, background: "var(--bg-elev)", border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 12 }}>
          {tab !== "story" && (
            <select className="ed-input" style={{ marginBottom: 6 }} value={addTarget} onChange={(e) => setAddTarget(e.target.value)}>
              <option value="">{tab === "volume" ? "选择要贴到的卷…" : "选择要贴到的章…"}</option>
              {targetOptions}
            </select>
          )}
          <textarea className="ed-input" rows={3} value={draft} placeholder="碎片想法 / 剧情思路 / 伏笔…" onChange={(e) => setDraft(e.target.value)} style={{ width: "100%", boxSizing: "border-box", resize: "vertical" }} />
          <button className="btn sm primary" style={{ marginTop: 6 }} disabled={tab !== "story" && !addTarget} onClick={() => void add()}>贴上{tab === "story" ? "（故事级）" : ""}</button>
        </div>
      )}

      {loading ? (
        <div className="empty"><span className="spinner" />加载中…</div>
      ) : shown.length === 0 ? (
        <div className="empty">{tab === "story" ? "还没有故事级便签。整体想法点「＋ 贴一张」记下来；卷/章的想法到对应页面贴。" : "这一层还没有便签。"}</div>
      ) : (
        <div className="sticker-wall">
          {shown.map((n) => <NoteSticker key={n.id} note={n} tag={labelOf(n)} onChanged={() => void load()} />)}
        </div>
      )}

      {archived.length > 0 && (
        <details style={{ marginTop: 14 }}>
          <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--text-dim)" }}>
            🗄 已归档（{archived.length}）· 点开可取消归档
          </summary>
          <div className="sticker-wall" style={{ marginTop: 10 }}>
            {archived.map((n) => <NoteSticker key={n.id} note={n} tag={labelOf(n)} onChanged={() => void load()} />)}
          </div>
        </details>
      )}
    </div>
  );
}
