import { useEffect, useMemo, useState } from "react";
import { foreshadowsApi, outlineApi, pendingForeshadowApi } from "../api/client";
import type { PendingForeshadow } from "../types";
import type { Foreshadow } from "../types";

interface Group {
  volNo: number; chapterNo: number; chapterTitle: string; chapterId: string;
  items: Foreshadow[];
}

/**
 * 📌 伏笔管理（只读展示，按 卷 → 章 归类，按状态分区）。
 * 内容/呼应只能经细纲修改；这里可切「搁置/待回收」状态，并可永久清理搁置项。
 */
export default function ForeshadowPanel({
  storyId,
  onOpenChapter
}: {
  storyId: string;
  onOpenChapter?: (chapterId: string) => void;
}) {
  const [all, setAll] = useState<Foreshadow[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [viewing, setViewing] = useState<Foreshadow | null>(null);
  const [shelvedOpen, setShelvedOpen] = useState(false); // 搁置区默认折叠
  const [closedOpen, setClosedOpen] = useState(false);   // 已收区默认折叠
  const [chapterExists, setChapterExists] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingForeshadow[]>([]);

  const load = async () => {
    setLoading(true);
    setMsg("");
    try {
      const r = await foreshadowsApi.story(storyId);
      setAll(r.foreshadows);
      try {
        const t = await outlineApi.tree(storyId);
        setChapterExists(new Set(t.volumes.flatMap((v) => v.chapters).map((c) => c.id)));
      } catch { setChapterExists(new Set()); }
      try {
        const p = await pendingForeshadowApi.story(storyId);
        setPending(p.candidates ?? []);
      } catch { setPending([]); }
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [storyId]);

  const actPending = async (p: PendingForeshadow, confirm: boolean) => {
    try {
      if (confirm) await pendingForeshadowApi.confirm(p.id);
      else await pendingForeshadowApi.ignore(p.id);
      setMsg(confirm ? `已确认建档伏笔：${p.hint.slice(0, 40)}…（将按普通伏笔跟踪回收）` : "已忽略该候选。");
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const openList = useMemo(() => all.filter((e) => !e.closed && !e.shelved), [all]);
  const shelvedList = useMemo(() => all.filter((e) => !e.closed && e.shelved), [all]);
  const closedList = useMemo(() => all.filter((e) => e.closed), [all]);

  const groupOf = (list: Foreshadow[]): Group[] => {
    const map = new Map<string, Group>();
    for (const e of list) {
      const key = `${e.vol_no}-${e.chapter_no}`;
      if (!map.has(key)) {
        map.set(key, { volNo: e.vol_no, chapterNo: e.chapter_no, chapterTitle: e.chapter_title, chapterId: e.chapter_id, items: [] });
      }
      map.get(key)!.items.push(e);
    }
    return [...map.values()];
  };

  const openGroups = useMemo(() => groupOf(openList), [openList]);
  const shelvedGroups = useMemo(() => groupOf(shelvedList), [shelvedList]);
  const closedGroups = useMemo(() => groupOf(closedList), [closedList]);

  const stateOf = (e: Foreshadow): { label: string; cls: string } =>
    e.closed ? { label: "已收", cls: "confirmed" } : e.shelved ? { label: "搁置", cls: "faint" } : { label: "未收", cls: "draft" };

  const fmt = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const toggleShelved = async (e: Foreshadow) => {
    try {
      await foreshadowsApi.setShelved(e.id, !e.shelved);
      await load();
      setViewing(null);
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  const deleteOne = async (e: Foreshadow) => {
    if (!window.confirm(`永久删除这条搁置伏笔？\n「${e.content.slice(0, 50)}${e.content.length > 50 ? "…" : ""}」\n删除后不可恢复。`)) return;
    try {
      await foreshadowsApi.remove(e.id);
      await load();
      setViewing(null);
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  const purgeAll = async () => {
    if (shelvedList.length === 0) return;
    if (!window.confirm(`永久清理全部 ${shelvedList.length} 条搁置伏笔？\n（已收历史不受影响）删除后不可恢复。`)) return;
    try {
      const r = await foreshadowsApi.purgeShelved(storyId);
      setMsg(r.purged > 0 ? `已清理 ${r.purged} 条搁置伏笔。` : "没有可清理的搁置伏笔。");
      await load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  const renderGroup = (g: Group) => (
    <div key={`${g.volNo}-${g.chapterNo}`} className="card">
      <div className="card-title" style={{ fontSize: 14 }}>
        第 {g.volNo} 卷 · 第 {g.chapterNo} 章《{g.chapterTitle || "未命名章"}》
        <span style={{ flex: 1 }} />
        {chapterExists.has(g.chapterId)
          ? onOpenChapter && <button className="btn sm" onClick={() => onOpenChapter(g.chapterId)}>去该章细纲 →</button>
          : <span style={{ fontSize: 12, color: "var(--text-faint)" }}>（该章已删除）</span>}
      </div>
      {g.items.map((e) => (
        <div key={e.id} className="fs-note" onClick={() => setViewing(e)} title="点开看详情（只读）">
          <span className="fs-pin">📌</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="fs-content">{e.content}</div>
            <div className="fs-meta">
              {(() => { const st = stateOf(e); return <span className={`badge ${st.cls}`}>{st.label}</span>; })()}
              <span style={{ color: "var(--text-faint)", fontSize: 12 }}>
                {e.source === "ai" ? "AI 标注" : "手动标注"} · {e.replies.length} 条呼应 · 埋于 {fmt(e.created_at)}
              </span>
              <span style={{ flex: 1 }} />
              {!e.closed && e.shelved && (
                <>
                  <button className="fs-act" title="恢复待回收" onClick={(ev) => { ev.stopPropagation(); void toggleShelved(e); }}>↩ 恢复</button>
                  <button className="fs-act danger" title="永久删除（不可恢复）" onClick={(ev) => { ev.stopPropagation(); void deleteOne(e); }}>🗑 删除</button>
                </>
              )}
              {!e.closed && !e.shelved && (
                <button className="fs-act" title="标记搁置（不再进待回收清单）" onClick={(ev) => { ev.stopPropagation(); void toggleShelved(e); }}>📦 搁置</button>
              )}
              {e.closed && <span style={{ fontSize: 11, color: "var(--text-faint)" }}>🔒 历史</span>}
            </div>
          </div>
          <span style={{ color: "var(--text-faint)" }}>›</span>
        </div>
      ))}
    </div>
  );

  const SectionHead = ({ label, count, cls, open, onToggle }: { label: string; count: number; cls: string; open: boolean; onToggle: () => void }) => (
    <div className="fs-section" onClick={onToggle}>
      <span className="fs-caret">{open ? "▾" : "▸"}</span>
      <span style={{ fontWeight: 700 }}>{label}</span>
      <span className={`badge ${cls}`}>{count}</span>
      <span style={{ flex: 1 }} />
      {label === "未收" && count === 0 && <span className="ed-stat" style={{ fontSize: 12 }}>（干净）</span>}
      {label === "搁置" && count > 0 && (
        <button
          className="btn sm danger"
          onClick={(ev) => { ev.stopPropagation(); void purgeAll(); }}
          title="永久删除全部搁置伏笔（已收历史不动）"
        >🗑 清理全部搁置</button>
      )}
    </div>
  );

  if (loading) return <div className="empty"><span className="spinner" />加载伏笔中…</div>;

  return (
    <div>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>📌 伏笔管理</h2>
      <div className="card-sub" style={{ fontSize: 12 }}>
        伏笔在「细纲」环节声明与回收。这里按状态分区、卷章归类展示；内容只读（要改去对应章细纲）。
        删除章节时，埋设于该章的伏笔会整条删除；其他伏笔中「呼应于该章」的呼应记录会一并删除（伏笔可能因此退回未收）。「搁置」用于手动暂存，可恢复或永久清理。
      </div>
      {msg && <div className="notice error">{msg}</div>}

      {pending.length > 0 && (
        <div className="card" style={{ border: "1px solid var(--accent)", marginBottom: 12 }}>
          <div className="card-title" style={{ fontSize: 14 }}>🧩 正文伏笔待确认（{pending.length}）</div>
          <div className="card-sub" style={{ fontSize: 12, marginBottom: 6 }}>
            「📋 定稿归纳」从已写正文里识别出的疑似伏笔。确认 = 建档进下方伏笔系统（此后按普通伏笔跟踪回收）；忽略 = 移出。
            没有候选请先对某章运行「定稿归纳」。
          </div>
          {pending.map((p) => (
            <div key={p.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 0", borderBottom: "1px dashed var(--border)" }}>
              <span style={{ flex: 1, fontSize: 13 }}>
                <b style={{ color: "var(--accent)" }}>《{p.chapter_title || "未命名章"}》</b>（正文识别 · 待确认）
                <span style={{ marginLeft: 8 }}>{p.hint}</span>
              </span>
              <button className="btn sm primary" onClick={() => void actPending(p, true)}>✓ 确认建档</button>
              <button className="btn sm" onClick={() => void actPending(p, false)}>忽略</button>
            </div>
          ))}
        </div>
      )}

      {all.length === 0 && (
        <div className="empty">
          还没有伏笔。给某章生成细纲、或在细纲剧情点上勾选「伏笔」后，会出现在这里。
        </div>
      )}

      {all.length > 0 && (
        <>
          <SectionHead label="未收" count={openList.length} cls="draft" open onToggle={() => { /* 未收常开 */ }} />
          <div style={{ marginBottom: 10 }}>
            {openGroups.length === 0 && <div className="ed-stat" style={{ padding: "6px 4px" }}>无未收伏笔。</div>}
            {openGroups.map(renderGroup)}
          </div>

          <SectionHead label="搁置" count={shelvedList.length} cls="faint" open={shelvedOpen} onToggle={() => setShelvedOpen((v) => !v)} />
          {shelvedOpen && (
            <div style={{ marginBottom: 10 }}>
              {shelvedGroups.length === 0 && <div className="ed-stat" style={{ padding: "6px 4px" }}>无搁置伏笔。</div>}
              {shelvedGroups.map(renderGroup)}
            </div>
          )}

          <SectionHead label="已收" count={closedList.length} cls="confirmed" open={closedOpen} onToggle={() => setClosedOpen((v) => !v)} />
          {closedOpen && (
            <div>
              {closedGroups.length === 0 && <div className="ed-stat" style={{ padding: "6px 4px" }}>无已收伏笔。</div>}
              {closedGroups.map(renderGroup)}
            </div>
          )}
        </>
      )}

      {viewing && (
        <div
          style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}
        >
          <div
            className="sticker-modal"
            onClick={(ev) => ev.stopPropagation()}
            style={{ maxWidth: 520 }}
          >
            <div className="sticker-modal-head">
              📌 伏笔详情 {(() => { const st = stateOf(viewing); return <span className={`badge ${st.cls}`}>{st.label}</span>; })()}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}>
              埋设：第 {viewing.vol_no} 卷 · 第 {viewing.chapter_no} 章《{viewing.chapter_title}》
              {!chapterExists.has(viewing.chapter_id) && <span>（该章已删除）</span>} · {viewing.source === "ai" ? "AI 标注" : "手动标注"} · 埋于 {fmt(viewing.created_at)}
            </div>
            <div style={{ padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg)", marginBottom: 12, fontSize: 14, lineHeight: 1.7 }}>
              {viewing.content}
            </div>
            <div className="ed-section-title">呼应记录（{viewing.replies.length} 条）</div>
            {viewing.replies.length === 0 && (
              <div style={{ fontSize: 13, color: "var(--text-faint)" }}>尚未呼应。后续章节细纲若回收此伏笔，会自动追加到这里。</div>
            )}
            {viewing.replies.map((r, i) => (
              <div key={i} className="fs-reply">
                <div style={{ fontWeight: 600, fontSize: 12, color: "var(--text-dim)" }}>
                  第 {r.vol_no} 卷 · 第 {r.chapter_no} 章《{r.chapter_title}》 · {fmt(r.at)}
                </div>
                <div style={{ fontSize: 13, marginTop: 2 }}>{r.text}</div>
              </div>
            ))}
            <div style={{ marginTop: 14, display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
              {!viewing.closed ? (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button
                    className="btn sm"
                    title={viewing.shelved ? "恢复为待回收（重新进入未来细纲的待回收清单）" : "搁置：不再进待回收清单（内容保留）"}
                    onClick={() => void toggleShelved(viewing)}
                  >
                    {viewing.shelved ? "↩ 恢复待回收" : "📦 标记搁置"}
                  </button>
                  {viewing.shelved && (
                    <button className="btn sm danger" title="永久删除（不可恢复）" onClick={() => void deleteOne(viewing)}>🗑 永久删除</button>
                  )}
                </div>
              ) : (
                <span className="ed-stat" style={{ fontSize: 12 }}>已有呼应（已收），不可搁置或删除</span>
              )}
              <button className="btn sm" onClick={() => setViewing(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
