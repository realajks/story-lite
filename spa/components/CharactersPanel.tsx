"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useJobs, useJobEndRefresh } from "../hooks/useJobs";

interface Rel { id?: string; name?: string; note: string; }
interface CharEvent {
  id: string; chapter_id: string; vol_no: number; chapter_no: number;
  chapter_title: string; summary: string; updated_at: number;
}
interface Char {
  id: string; story_id: string; name: string; role: string;
  profile: string; relations: string; relations_list: Rel[]; notes: string;
  dna?: string;
  story_events?: CharEvent[];
}

interface Props {
  storyId: string;
  story: { title: string; genre: string; core_idea: string; ending: string };
}

interface CharForm {
  name: string;
  role: string;
  profile: string;
  notes: string;
  dna: string;
}

const EMPTY_CHAR: CharForm = { name: "", role: "", profile: "", notes: "", dna: "" };

type EditState = { mode: "new" } | { mode: "edit"; id: string } | null;

// ===== 角色分栏（主角/反派/常驻与配角/功能与背景）=====
const ROLE_SECTIONS = [
  { key: "hero", title: "主角", icon: "👑" },
  { key: "villain", title: "反派", icon: "😈" },
  { key: "support", title: "常驻 / 配角", icon: "👥" },
  { key: "bg", title: "功能 / 背景", icon: "🌫️" }
] as const;
type SectionKey = (typeof ROLE_SECTIONS)[number]["key"];

function roleKeyOf(role?: string): SectionKey {
  const r = (role || "").toLowerCase();
  if (r.includes("主角") || r.includes("核心")) return "hero";
  if (r.includes("反派") || r.includes("对手") || r.includes("敌")) return "villain";
  if (r.includes("配角") || r.includes("常驻") || r.includes("导师") || r.includes("搭档") || r.includes("盟友") || r.includes("关键")) return "support";
  return "bg";
}

interface CharSecProps {
  members: Char[];
  nameOf: Map<string, string>;
  incomingOf: (cid: string) => Char[];
  onMove: (fromId: string, toId: string) => void;
  onEdit: (c: Char) => void;
  onRemove: (id: string) => void;
}

/** 单个栏位：栏内瀑布流 + 栏内拖拽排序（禁止跨栏） */
function CharacterSection({ members, nameOf, incomingOf, onMove, onEdit, onRemove }: CharSecProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [pos, setPos] = useState<{ p: Record<string, { x: number; y: number }>; w: Record<string, number>; h: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  // 拖拽排序结束后浏览器常会补发一次 click（误弹编辑框），记录最后拖拽时间以拦截
  const lastDragAt = useRef(0);
  const [sizes, setSizes] = useState<Record<string, { h?: number }>>(() => {
    const o: Record<string, { h?: number }> = {};
    for (const c of members) {
      try {
        const j = JSON.parse(localStorage.getItem(`st-charsz-${c.id}`) || "{}");
        if (j && typeof j.h === "number") o[c.id] = { h: j.h };
      } catch { /* ignore */ }
    }
    return o;
  });
  const applySize = (id: string, patch: { h?: number }, persist = true) => {
    setSizes((prev) => {
      const cur = prev[id] ?? {};
      const next = { ...prev, [id]: { ...cur, ...patch } };
      if (persist) { try { localStorage.setItem(`st-charsz-${id}`, JSON.stringify({ h: next[id].h })); } catch { /* ignore */ } }
      return next;
    });
  };

  const rzRef = useRef<{ id: string; sx: number; sy: number; base: number } | null>(null);

  // 仅底缘拖高（120–680px）
  const startRz = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const el = cardRefs.current.get(id);
    if (!el) return;
    // 关键：卡片本身 draggable，若不临时禁用，原生 HTML5 拖拽会劫持
    // mousedown 之后的移动，导致 mousemove/mouseup 收不到——拖拽完全失灵。
    el.draggable = false;
    rzRef.current = { id, sx: e.clientX, sy: e.clientY, base: el.offsetHeight };
    document.body.style.userSelect = "none";
    const mv = (ev: MouseEvent) => {
      const d = rzRef.current;
      const card = d ? cardRefs.current.get(d.id) : null;
      if (!d || !card) return;
      const h = Math.min(680, Math.max(120, Math.round(d.base + (ev.clientY - d.sy))));
      card.style.height = h + "px";
      card.style.overflowY = "auto";
    };
    const upBlur = () => up();
    const up = () => {
      const d = rzRef.current;
      const card = d ? cardRefs.current.get(d.id) : null;
      rzRef.current = null;
      if (card) card.draggable = true; // 恢复卡片拖拽排序能力
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", mv);
      document.removeEventListener("mouseup", up);
      window.removeEventListener("blur", upBlur);
      lastDragAt.current = Date.now(); // 拖高结束后拦截误触发的 click
      if (d && card) {
        const h = Math.round(parseFloat(card.style.height || "0"));
        if (h >= 120) applySize(d.id, { h });
      }
    };
    document.addEventListener("mousemove", mv);
    document.addEventListener("mouseup", up);
    window.addEventListener("blur", upBlur);
  };

  // 等宽瀑布流：所有卡统一自动列宽，按“最短列”填充；只保留手动高度与拖拽排序。
  // 卡宽基准 276px（旧 230px ×1.2 = 加宽 20%），列数仍按容器宽度自适应、最少 3 列最多 9 列。
  const layout = () => {
    const wrap = wrapRef.current;
    if (!wrap || members.length === 0) { setPos(null); return; }
    const gap = 12;
    const width = wrap.clientWidth || 800;
    const cols = Math.min(9, Math.max(3, Math.round(width / 276)));
    const u = (width - gap * (cols - 1)) / cols;
    const colY = new Array<number>(cols).fill(0);
    const p: Record<string, { x: number; y: number }> = {};
    const w: Record<string, number> = {};
    const heights: number[] = [];
    // 统一宽度 u，逐卡量高（手动高度已由 style.height 生效）
    for (const c of members) {
      w[c.id] = u;
      const el = cardRefs.current.get(c.id);
      if (el) { el.style.width = u + "px"; heights.push(el.offsetHeight); }
      else heights.push(180);
    }
    members.forEach((c, i) => {
      const h = heights[i];
      let best = 0;
      let bestCost = Infinity;
      for (let s = 0; s < cols; s++) {
        const cost = colY[s] + h;
        if (cost < bestCost) { bestCost = cost; best = s; }
      }
      const top = colY[best];
      p[c.id] = { x: best * (u + gap), y: top };
      colY[best] = top + h + gap;
    });
    setPos({ p, w, h: Math.max(0, ...colY) - gap });
  };

  useEffect(() => { requestAnimationFrame(layout); }, [members, sizes]);
  useEffect(() => {
    const onR = () => requestAnimationFrame(layout);
    window.addEventListener("resize", onR);
    return () => window.removeEventListener("resize", onR);
  }, [members]);

  return (
    <div ref={wrapRef} style={{ position: "relative", minHeight: 40 }}>
      {members.map((c) => {
        const rl = c.role || "";
        const tone = rl.includes("主角") ? " tone-hero" : rl.includes("反派") ? " tone-villain" : rl.includes("配角") ? " tone-support" : "";
        const incoming = incomingOf(c.id).filter((o) => !c.relations_list.some((r) => r.id === o.id));
        const sz = sizes[c.id] || {};
        const pc = pos?.p?.[c.id];
        const wc = pos?.w?.[c.id];
        const hasDna = Boolean(c.dna);
        return (
          <div
            key={c.id}
            className={`char-card${tone}${sz.h ? " fixed-h" : ""}`}
            ref={(el) => { if (el) cardRefs.current.set(c.id, el); else cardRefs.current.delete(c.id); }}
            draggable
            onClick={() => { if (Date.now() - lastDragAt.current < 400) return; onEdit(c); }}
            onDragStart={(e) => { lastDragAt.current = Date.now(); setDragId(c.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); }}
            onDragOver={(e) => { e.preventDefault(); if (overId !== c.id) setOverId(c.id); }}
            onDrop={(e) => { e.preventDefault(); if (dragId && dragId !== c.id) onMove(dragId, c.id); }}
            onDragEnd={() => { lastDragAt.current = Date.now(); setDragId(null); setOverId(null); }}
            title="点击编辑；整卡可拖拽排序（仅本栏内）；底缘拖高"
            style={{
              position: pos ? "absolute" : undefined,
              left: pc?.x,
              top: pc?.y,
              width: wc,
              maxWidth: "none", // 覆盖 .char-card 的 max-width:320px（那是给预览 flex 布局用的）
              height: sz.h,
              ...(dragId === c.id ? { opacity: 0.4 } : overId === c.id ? { boxShadow: "0 0 0 2px var(--accent)", transform: "translateY(2px)" } : undefined)
            }}
          >
            <div className="char-head">
              <span className="char-avatar">{c.name?.slice(0, 1) || "?"}</span>
              <span className="char-name">{c.name || "未命名"}</span>
              {c.role && <span className="sticker-tag">{c.role}</span>}
              {hasDna && <span className="tag mode" title="已填角色 DNA（可选自由小传）">🧬 DNA</span>}
            </div>
            {c.profile && <div className="ed-snippet">{c.profile}</div>}
            {(c.relations_list.length > 0 || incoming.length > 0 || c.relations) && (
              <div className="char-rels">
                {c.relations_list.map((r) => (
                  <div key={r.id ?? r.name} className="rel-line">→ {nameOf.get(r.id ?? "") ?? r.name ?? "（角色已删除）"}：{r.note}</div>
                ))}
                {incoming.map((o) => (
                  <div key={o.id} className="rel-line inbound">← {o.name || "未命名"}：{o.relations_list.find((r) => r.id === c.id)?.note}</div>
                ))}
                {c.relations && <div className="rel-line legacy" title="历史自由文本关系">旧：{c.relations}</div>}
              </div>
            )}
            {c.notes && <div className="char-notes">💡 {c.notes}</div>}
            <div className="char-card-actions">
              <button className="sticker-act" title="编辑" onClick={(e) => { e.stopPropagation(); onEdit(c); }}><span className="sticker-ico">✏️</span>编辑</button>
              <button className="sticker-act danger" title="删除（其它卡片指向它的关系一并清除）" onClick={(e) => { e.stopPropagation(); onRemove(c.id); }}><span className="sticker-ico">🗑</span>删除</button>
            </div>
            <span className="char-rz char-rz-h" title="拖高（120–680px）" onMouseDown={(e) => startRz(e, c.id)} />
          </div>
        );
      })}
      {pos && <div style={{ height: pos.h, pointerEvents: "none" }} />}
    </div>
  );
}

export default function CharactersPanel({ storyId, story }: Props) {
  const [chars, setChars] = useState<Char[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editState, setEditState] = useState<EditState>(null);
  const [form, setForm] = useState<CharForm>(EMPTY_CHAR);
  const [relList, setRelList] = useState<Rel[]>([]);
  const [newRelTarget, setNewRelTarget] = useState("");
  const [newRelNote, setNewRelNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<Char[]>([]);
  const [suggestNote, setSuggestNote] = useState("");
  // 故事经历：编辑单条
  const [evEdit, setEvEdit] = useState<{ id: string; draft: string } | null>(null);
  const [evBusy, setEvBusy] = useState(false);
  // 拖拽排序
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const jobs = useJobs();
  const suggestJobRunning = jobs.some((j) => j.kind === "character_suggest" && j.storyId === storyId);
  const charsRef = useRef<Char[]>([]);
  charsRef.current = chars;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/characters/story/${storyId}`);
      const data = await res.json();
      setChars((data.characters ?? []).map((c: Char) => ({ ...c, relations_list: c.relations_list ?? [] })));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [storyId]);

  useEffect(() => { void load(); }, [load]);

  /** 恢复后台生成完但尚未处理的角色建议；已在角色卡里的人会自动剔除 */
  const loadPendingSuggestions = useCallback(async () => {
    try {
      const res = await fetch(`/api/characters/story/${storyId}/suggest`);
      const data = await res.json() as {
        result?: {
          characters?: Char[];
          suspects?: { name?: string; maybe_same_as?: string }[];
        } | null;
      };
      const pending = data.result;
      if (!pending || !Array.isArray(pending.characters)) return;
      const existing = new Set(charsRef.current.map((c) => (c.name || "").trim()).filter(Boolean));
      const list = pending.characters
        .map((c) => ({ ...c, relations_list: c.relations_list ?? [] }))
        .filter((c) => c.name && !existing.has(c.name.trim()));
      if (!list.length) {
        void fetch(`/api/characters/story/${storyId}/suggest`, { method: "DELETE" }).catch(() => {});
        return;
      }
      setSuggestions(list);
      setSuggestNote(`按剧情概述与卷纲推演出 ${list.length} 个角色（点击卡片加入）`);
      const suspects = pending.suspects ?? [];
      if (suspects.length) {
        setError(`⚠️ 疑似与已有角色同一人：${suspects.map((x) => `${x.name}≈${x.maybe_same_as}`).join("、")}（不会自动合并，若要合并请改卡名）`);
      }
    } catch {
      /* 忽略：不阻断角色管理 */
    }
  }, [storyId]);

  useEffect(() => {
    if (loading) return;
    void loadPendingSuggestions();
  }, [loading, loadPendingSuggestions]);

  useJobEndRefresh(suggestJobRunning && !suggesting, loadPendingSuggestions);

  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of chars) m.set(c.id, c.name || "未命名");
    return m;
  }, [chars]);

  /** 谁的卡指向 c（只读镜像） */
  const incomingOf = useCallback((cid: string) =>
    chars.filter((o) => o.relations_list.some((r) => r.id === cid)),
  [chars]);

  const startNew = () => {
    setForm({ ...EMPTY_CHAR });
    setRelList([]);
    setNewRelTarget("");
    setNewRelNote("");
    setError("");
    setEditState({ mode: "new" });
  };
  const startEdit = (c: Char) => {
    setForm({ name: c.name ?? "", role: c.role ?? "", profile: c.profile ?? "", notes: c.notes ?? "", dna: c.dna ?? "" });
    setRelList((c.relations_list ?? []).map((r) => ({ ...r })));
    setNewRelTarget("");
    setNewRelNote("");
    setError("");
    setEditState({ mode: "edit", id: c.id });
  };
  const cancel = () => {
    setEditState(null);
    setSuggestions([]);
    setEvEdit(null);
    setSuggestNote("");
    setRelList([]);
    setNewRelTarget("");
    setNewRelNote("");
    void fetch(`/api/characters/story/${storyId}/suggest`, { method: "DELETE" }).catch(() => {});
  };

  const dismissSuggestions = () => {
    setSuggestions([]);
    setSuggestNote("");
    void fetch(`/api/characters/story/${storyId}/suggest`, { method: "DELETE" }).catch(() => {});
  };

  const saveOrder = async (next: Char[]) => {
    try {
      const res = await fetch(`/api/characters/story/${storyId}/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: next.map((c) => c.id) })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "排序保存失败");
      setChars(d.characters ?? next);
    } catch (e) {
      setError((e as Error).message);
      await load();
    }
  };

  const handleDrop = (toIdx: number) => {
    const from = dragIdx;
    setDragIdx(null);
    setOverIdx(null);
    if (from === null || from === toIdx || from === toIdx) return;
    const next = [...chars];
    const [moved] = next.splice(from, 1);
    next.splice(toIdx, 0, moved);
    setChars(next);
    void saveOrder(next);
  };

  const currentChar = editState?.mode === "edit" ? (chars.find((c) => c.id === editState.id) ?? null) : null;
  const events = (currentChar?.story_events ?? []).slice().sort((a, b) => a.chapter_no - b.chapter_no);
  const editingSelfId = editState?.mode === "edit" ? editState.id : null;
  const relCandidates = chars.filter((c) => c.id !== editingSelfId && !relList.some((r) => r.id === c.id));
  const addRelRow = () => {
    const id = newRelTarget;
    if (!id || !newRelNote.trim()) return;
    setRelList((list) => [...list.filter((r) => r.id !== id), { id, note: newRelNote.trim() }]);
    setNewRelTarget("");
    setNewRelNote("");
  };

  const saveEvent = async () => {
    if (!editState || editState.mode !== "edit" || !evEdit) return;
    setEvBusy(true);
    try {
      const res = await fetch(`/api/characters/${editState.id}/events/${evEdit.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ summary: evEdit.draft })
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "保存失败");
      setEvEdit(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEvBusy(false);
    }
  };

  const delEvent = async (ev: CharEvent) => {
    if (!editState || editState.mode !== "edit") return;
    if (!window.confirm("删除这条人物经历记录？")) return;
    try {
      const res = await fetch(`/api/characters/${editState.id}/events/${ev.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error ?? "删除失败");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      if (!form.name.trim()) throw new Error("姓名不能为空");
      const payload = {
        name: form.name.trim(),
        role: form.role.trim(),
        profile: form.profile.trim(),
        notes: form.notes.trim(),
        dna: form.dna.trim(),
        relations_list: relList
          .filter((r) => r.id && r.note.trim())
          .map((r) => ({ ...r, note: r.note.trim() }))
      };
      if (editState?.mode === "new") {
        const res = await fetch(`/api/characters/story/${storyId}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error((await res.json()).error ?? "创建失败");
      } else if (editState?.mode === "edit") {
        const res = await fetch(`/api/characters/${editState.id}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error((await res.json()).error ?? "保存失败");
      }
      cancel();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm("删除这个角色？其他角色卡上指向它的关系会一并清除。")) return;
    await fetch(`/api/characters/${id}`, { method: "DELETE" });
    await load();
  };

  const suggest = async () => {
    setSuggesting(true);
    setError("");
    setSuggestNote("");
    setSuggestions([]);
    try {
      const res = await fetch(`/api/characters/story/${storyId}/suggest`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ count: 6 })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "生成失败");
      setSuggestions((data.characters ?? []).map((c: Char) => ({ ...c, relations_list: c.relations_list ?? [] })));
      const chars = data.characters ?? [];
      if (chars.length === 0) {
        setSuggestNote("按剧情概述与卷纲没有生成可用的角色建议，请检查剧情概述/卷纲是否已填写后重试。");
      } else {
        let note = `按剧情概述与卷纲推演出 ${chars.length} 个角色（点击卡片加入）`;
        if ((data.skipped ?? []).length) note += `；跳过已有：${data.skipped.join("、")}`;
        setSuggestNote(note);
      }
      if ((data.suspects ?? []).length) {
        setError(`⚠️ 疑似与已有角色同一人：${data.suspects.map((x: { name: string; maybe_same_as: string }) => `${x.name}≈${x.maybe_same_as}`).join("、")}（不会自动合并，若要合并请改卡名）`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSuggesting(false);
    }
  };

  const addSuggestion = async (c: Char) => {
    // 关系解析：已有卡按 id 直连；按名字匹配到已有卡则转 id；指向未加入的暂跳过（可入卡后手动补）
    const idByName = new Map<string, string>();
    for (const ch of chars) idByName.set((ch.name || "").trim(), ch.id);
    const rels: { id: string; note: string }[] = [];
    for (const r of c.relations_list ?? []) {
      const note = (r.note || "").trim();
      if (!note) continue;
      if (r.id && chars.some((x) => x.id === r.id)) { rels.push({ id: r.id, note }); continue; }
      const tid = idByName.get((r.name || "").trim());
      if (tid) rels.push({ id: tid, note });
    }
    const res = await fetch(`/api/characters/story/${storyId}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: c.name, role: c.role, profile: c.profile, notes: c.notes, dna: c.dna, relations_list: rels
      })
    });
    if (res.ok) {
      const next = suggestions.filter((x) => x.id !== c.id);
      setSuggestions(next);
      if (!next.length) void fetch(`/api/characters/story/${storyId}/suggest`, { method: "DELETE" }).catch(() => {});
      await load();
    }
  };

  const [closedSections, setClosedSections] = useState<Record<string, boolean>>({});
  const moveWithin = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const by = new Map(chars.map((c) => [c.id, c]));
    const from = by.get(fromId);
    const to = by.get(toId);
    if (!from || !to) return;
    const fromKey = roleKeyOf(from.role);
    if (fromKey !== roleKeyOf(to.role)) return; // 禁止跨栏拖动（跨栏请改定位）
    const ids = chars.map((c) => c.id);
    const members = chars.filter((c) => roleKeyOf(c.role) === fromKey).map((c) => c.id);
    const fi = members.indexOf(fromId);
    const ti = members.indexOf(toId);
    if (fi < 0 || ti < 0) return;
    members.splice(ti, 0, members.splice(fi, 1)[0]);
    const repl = new Map<string, string>();
    let k = 0;
    for (const id of ids) {
      const cc = by.get(id);
      if (cc && roleKeyOf(cc.role) === fromKey) repl.set(id, members[k++]);
    }
    const next = ids.map((id) => by.get(repl.get(id) ?? id)!).filter(Boolean);
    setChars(next);
    void saveOrder(next);
  };

  if (loading) return <div className="empty"><span className="spinner" />加载中…</div>;

  return (
    <div className="chars-panel">
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
        <span className="ed-stat">{chars.length} 个角色</span>
        <div style={{ flex: 1 }} />
        <button className="btn sm" disabled={suggesting || suggestJobRunning} onClick={() => void suggest()}>
          {suggesting || suggestJobRunning ? "生成中…" : "🤖 AI 建议角色"}
        </button>
        <button className="btn sm primary" onClick={startNew}>＋ 新增角色</button>
      </div>
      {suggestJobRunning && !suggesting && (
        <div className="notice info" style={{ marginBottom: 10 }}>AI 建议角色正在后台生成，完成后会自动显示。</div>
      )}
      {error && <div className="notice error" style={{ marginBottom: 10 }}>{error}</div>}
      {chars.length > 0 && !chars.some((c) => Boolean(c.dna)) && (
        <div className="card-sub" style={{ marginBottom: 10 }}>
          🧬 还没有角色填写「角色 DNA」（可选）。点角色卡「编辑」可写一段自由小传：来历、执念、秘密、底线、会怎么变，或任何你想让 AI 记住的东西；不写也能正常使用。规划与成章会读取同一份档案。
        </div>
      )}

      {/* 点击卡片或编辑按钮，弹窗修改 */}
      {editState && (
        <div className="modal-mask">
          <div className="sticker-modal" style={{ width: 680, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">{editState.mode === "new" ? "＋ 新增角色" : `✏️ 编辑角色 · ${currentChar?.name || "未命名"}`}</div>
            <div className="card-sub" style={{ fontSize: 12 }}>
              姓名 / 定位（主角、常驻、反派、功能角色、背景，也可自由描述）/ 一句话（是谁 + 当下最想要或最怕什么）/ 人物特点与声线（性格、说话方式、压力下的小动作）分别编辑；角色 DNA 可选，只给主角、常驻或关键反派写，来历、执念、秘密、底线、变化自由写，不限格式，不写也能用。关系选择已建角色卡后填写关系说明。
            </div>
            {error && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{error}</div>}
            <div className="row">
              <label className="field">
                <span className="label">姓名</span>
                <input className="ed-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="姓名" />
              </label>
              <label className="field">
                <span className="label">定位</span>
                <input className="ed-input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="主角 / 配角 / 反派…" />
              </label>
            </div>
            <label className="field">
              <span className="label">一句话（是谁 + 当下最想要或最怕什么）</span>
              <textarea className="ed-input" rows={3} value={form.profile} onChange={(e) => setForm({ ...form, profile: e.target.value })} placeholder="一句话身份设定，含动机…" />
            </label>
            <label className="field">
              <span className="label">人物特点与声线</span>
              <textarea className="ed-input" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="性格 / 说话方式 / 压力下的小动作…" />
            </label>
            <label className="field">
              <span className="label">角色 DNA（可选，自由文本）</span>
              <textarea className="ed-input" rows={4} value={form.dna} onChange={(e) => setForm({ ...form, dna: e.target.value })} placeholder="来历、执念、秘密、底线、变化…，不写也能用" />
            </label>

            <div style={{ fontSize: 13, fontWeight: 600, margin: "12px 0 6px" }}>人物关系（选择已生成的角色卡）</div>
            <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8 }}>
              {relList.length === 0 && <div className="ed-stat" style={{ padding: "4px 2px" }}>暂无结构化关系。</div>}
              {relList.map((r) => (
                <div key={r.id} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                  <span className="tag function">{nameOf.get(r.id ?? "") ?? "未知角色"}</span>
                  <input
                    className="ed-input"
                    value={r.note}
                    placeholder="关系描述（死敌 / 兄妹…）"
                    onChange={(e) => setRelList((list) => list.map((x) => x.id === r.id ? { ...x, note: e.target.value } : x))}
                  />
                  <button className="btn sm" title="移除这条关系" onClick={() => setRelList((list) => list.filter((x) => x.id !== r.id))}>✕</button>
                </div>
              ))}
              {relCandidates.length > 0 && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
                  <select className="ed-input" value={newRelTarget} onChange={(e) => setNewRelTarget(e.target.value)}>
                    <option value="">选择角色…</option>
                    {relCandidates.map((c) => <option key={c.id} value={c.id}>{c.name || "未命名"}{c.role ? `（${c.role}）` : ""}</option>)}
                  </select>
                  <input className="ed-input" value={newRelNote} onChange={(e) => setNewRelNote(e.target.value)} placeholder="与 TA 的关系…" onKeyDown={(e) => { if (e.key === "Enter") addRelRow(); }} />
                  <button className="btn sm primary" disabled={!newRelTarget || !newRelNote.trim()} onClick={addRelRow}>＋ 添加</button>
                </div>
              )}
              {relCandidates.length === 0 && <div className="ed-stat" style={{ marginTop: 4 }}>没有可选角色（先新增其它角色卡，再来关联）。</div>}
            </div>
            {currentChar?.relations && (
              <div className="ed-stat" style={{ marginTop: 8, fontSize: 12 }}>
                原关系文本（历史数据，保留显示）：{currentChar.relations}
              </div>
            )}

            {currentChar && (
              <>
                <div className="ed-section-title" style={{ marginTop: 12 }}>📖 故事经历{events.length ? `（${events.length}）` : "（暂无）"}</div>
                <div className="ed-stat" style={{ fontSize: 12, marginBottom: 6 }}>
                  每章正文写完后，在全屏编辑器点「📋 更新本章人物经历」自动按章记录；每条可编辑/删除。
                </div>
                {events.length === 0 && <div className="ed-stat" style={{ padding: "4px 2px" }}>还没有经历记录。</div>}
                {events.map((ev) => (
                  <div key={ev.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "6px 8px", marginBottom: 6, fontSize: 13 }}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <span className="tag function">{ev.vol_no ? `第${ev.vol_no}卷·` : ""}第{ev.chapter_no}章{ev.chapter_title ? `《${ev.chapter_title}》` : ""}</span>
                      <span style={{ flex: 1 }} />
                      {evEdit?.id === ev.id ? (
                        <>
                          <button className="btn sm primary" disabled={evBusy} onClick={() => void saveEvent()}>保存</button>
                          <button className="btn sm" onClick={() => setEvEdit(null)}>取消</button>
                        </>
                      ) : (
                        <>
                          <button className="btn sm" title="编辑这条摘要" onClick={() => setEvEdit({ id: ev.id, draft: ev.summary })}>✏️</button>
                          <button className="btn sm" title="删除这条记录（需确认）" onClick={() => void delEvent(ev)}>🗑</button>
                        </>
                      )}
                    </div>
                    {evEdit?.id === ev.id ? (
                      <textarea className="ed-input" rows={2} value={evEdit.draft} onChange={(e) => setEvEdit({ ...evEdit, draft: e.target.value })} style={{ marginTop: 6, fontSize: 13 }} />
                    ) : (
                      <div style={{ marginTop: 4 }}>{ev.summary}</div>
                    )}
                  </div>
                ))}
              </>
            )}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn sm" onClick={cancel}>取消</button>
              <button className="btn sm primary" disabled={saving} onClick={() => void save()}>
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI 建议预览 */}
      {(suggestions.length > 0 || suggestNote) && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span>✨ AI 建议</span>
            <span style={{ flex: 1 }} />
            <button className="btn sm ghost" onClick={dismissSuggestions}>关闭建议</button>
          </div>
          {suggestNote && <div className="ed-stat" style={{ marginBottom: 8 }}>{suggestNote}</div>}
          {suggestions.length > 0 && (
          <div className="char-grid">
            {suggestions.map((c) => (
              <div key={c.id} className="char-card" onClick={() => void addSuggestion(c)}>
                <div className="char-head">
                  <span className="char-avatar">{c.name?.slice(0, 1) || "?"}</span>
                  <span className="char-name">{c.name || "未命名"}</span>
                  {c.role && <span className="sticker-tag">{c.role}</span>}
                  {Boolean(c.dna) && <span className="tag mode">🧬 DNA</span>}
                </div>
                {c.profile && <div className="ed-snippet">{c.profile}</div>}
                {c.relations_list.length > 0 && (
                  <div className="char-rels">
                    {c.relations_list.map((r) => (
                      <div key={r.id ?? r.name} className="rel-line">→ {nameOf.get(r.id ?? "") ?? r.name ?? "同批角色"}：{r.note}</div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          )}
        </div>
      )}

      {chars.length === 0 && !editState && suggestions.length === 0 ? (
        <div className="empty">还没有角色。点「＋ 新增角色」手动添加，或让 AI 根据故事信息建议一批。</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {ROLE_SECTIONS.map((sec) => {
            const members = chars.filter((c) => roleKeyOf(c.role) === sec.key);
            if (!members.length) return null;
            const closed = !!closedSections[sec.key];
            return (
              <section key={sec.key}>
                <div className="char-sec-head" onClick={() => setClosedSections((m) => ({ ...m, [sec.key]: !closed }))} title={closed ? "点击展开" : "点击收起"}>
                  <span style={{ fontWeight: 600 }}>{sec.icon} {sec.title}</span>
                  <span className="ed-stat" style={{ marginLeft: 8 }}>{members.length}</span>
                  <span style={{ flex: 1 }} />
                  <span className="ed-stat">{closed ? "▸" : "▾"}</span>
                </div>
                {!closed && (
                  <CharacterSection
                    members={members}
                    nameOf={nameOf}
                    incomingOf={incomingOf}
                    onMove={moveWithin}
                    onEdit={(c) => startEdit(c)}
                    onRemove={(id) => void remove(id)}
                  />
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
