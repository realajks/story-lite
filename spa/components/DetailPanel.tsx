import { useEffect, useState } from "react";
import { PLOT_TAG_LIST, isStablePlotTag } from "../../lib/services/plotTags";
import { detailApi, foreshadowsApi, outlineApi, settingsApi, storylineApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import { useJobs, jobBusy } from "../hooks/useJobs";
import type { Chapter, Foreshadow, PlotPoint, Story, Storyline } from "../types";

export default function DetailPanel({
  story,
  chapter,
  chapterId,
  showSummaryCard = true
}: {
  story: Story;
  chapter: Chapter | null;
  chapterId: string;
  showSummaryCard?: boolean; // 章节页嵌入时隐藏自带的概要头（由外层提供顶部概要）
}) {
  const [detail, setDetail] = useState<{ chapter: Chapter | null; plot_points: PlotPoint[]; detail_generated_at?: number | null }>({
    chapter: null,
    plot_points: []
  });
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState<{ kind: string; text: string } | null>(null);
  const [editing, setEditing] = useState<PlotPoint | null>(null);
  const [editForm, setEditForm] = useState<{ function: string; summary: string; word_estimate: number; crosses_chapter: boolean; foreshadow: boolean; resolves: string[]; mode: string; lines: string[] }>({ function: "", summary: "", word_estimate: 300, crosses_chapter: false, foreshadow: false, resolves: [], mode: "", lines: [] });
  // 伏笔（本故事全部，用于剧情点徽标与"呼应已有伏笔"选择）
  const [fsAll, setFsAll] = useState<Foreshadow[]>([]);
  // 故事线（本故事全部，剧情点 lines 徽标与编辑选择）
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  useEffect(() => {
    void storylineApi.list(story.id).then((r) => setStorylines(r.storylines)).catch(() => setStorylines([]));
  }, [story.id]);
  // 章节概要编辑
  const [editingChapter, setEditingChapter] = useState(false);
  const [chForm, setChForm] = useState({ title: "", attributes: "", summary: "", word_target: 3000 });
  // 细纲规划（章级：剧情点数范围 / 单点参考字数）
  const [planModal, setPlanModal] = useState(false);
  const [planForm, setPlanForm] = useState({ min: 6, max: 8, word: 300 });
  const [savingCh, setSavingCh] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<string | undefined>(undefined);
  // 细纲方法论：默认=故事级 story.detail_method；可临时切换（仅本次生成）
  const [methods, setMethods] = useState<string[]>([]);
  const [defaultMethod, setDefaultMethod] = useState("");
  const [methodSel, setMethodSel] = useState<string>(story?.detail_method ?? "");
  // 当前方法论套声明的 mode 链（编辑剧情点下拉选项）
  const [modeChain, setModeChain] = useState<string[]>([]);
  // 生成前问答总开关（默认开）
  const [planAsk, setPlanAsk] = useState(true);
  useEffect(() => { void settingsApi.get().then((s) => setPlanAsk(s.planAsk !== false)).catch(() => { /* ignore */ }); }, []);

  /** 按方法论套名拉取 mode 链（methodSel 空=用内置默认套） */
  const loadModeChain = async (m: string) => {
    try {
      const name = m || defaultMethod;
      const r = await fetch(name ? `/api/detail-methods/${encodeURIComponent(name)}` : "/api/detail-methods");
      const d = await r.json();
      setModeChain(Array.isArray(d.modeChain) ? d.modeChain : (Array.isArray(d.methods) ? [] : []));
    } catch { setModeChain([]); }
  };
  useEffect(() => { void loadModeChain(methodSel); /* eslint-disable-next-line */ }, [methodSel, defaultMethod]);
  /** 点「生成细纲」：问答开着 → 弹问答；关着 → 直接生成（等价跳过） */
  const clickGenerate = async () => {
    // 本章已有旧细纲：重生成会作废旧剧情点（挂在旧点上的伏笔删除；便签/角色经历属章级不受影响）
    if ((detail.plot_points ?? []).length > 0 && !window.confirm(
      "重新生成细纲会把本章现有剧情点全部作废。\n\n" +
      "· 挂在旧剧情点上的伏笔将删除（随旧细纲作废）\n" +
      "· 旧细纲仍留档可回滚\n\n" +
      "确定重新生成本章细纲？"
    )) return;
    let ask = true;
    try { const s = await settingsApi.get(); ask = s.planAsk !== false; setPlanAsk(ask); } catch { /* 保持现状 */ }
    if (ask) setAskOpen(true);
    else { setPendingIntent(undefined); void generate(); }
  };
  const jobs = useJobs();
  // 规划类任务：本故事任一规划任务在跑 或 本细纲生成任务在跑
  const busyPlan = jobBusy(jobs, { storyId: story.id });
  const busyDetail = jobBusy(jobs, { storyId: story.id, chapterId });

  const load = async () => {
    setLoading(true);
    try {
      const d = await detailApi.get(chapterId);
      setDetail(d);
      if (d.chapter?.story_id) {
        try {
          const r = await foreshadowsApi.story(d.chapter.story_id);
          setFsAll(r.foreshadows);
        } catch { /* 伏笔列表加载失败不阻塞 */ }
      }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetch("/api/detail-methods").then((r) => r.json()).then((d) => {
      setMethods(d.methods ?? []);
      setDefaultMethod(d.defaultMethod ?? "");
    }).catch(() => { /* ignore */ });
  }, []);

  useEffect(() => { void load(); }, [chapterId]);

  const generate = async () => {
    setGenerating(true);
    setMsg(null);
    try {
      const r = await detailApi.generate(chapterId, pendingIntent, methodSel);
      setMsg({ kind: "success", text: "细纲生成完成（草稿）。可修改，未改视为默认同意。" });
      setDetail(r.detail);
      if (r.result && typeof (r.result as { cross_chapter_note?: string }).cross_chapter_note === "string") {
        const note = (r.result as { cross_chapter_note?: string }).cross_chapter_note;
        if (note) setMsg({ kind: "warn", text: `细纲生成完成。⚠️ 跨章提示：${note}` });
      }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  };

  const confirm = async () => {
    try {
      const r = await detailApi.confirm(chapterId);
      setDetail(r.detail);
      setMsg({ kind: "success", text: "本章细纲已确认 ✓" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const openEdit = (pp: PlotPoint) => {
    setEditing(pp);
    const entry = fsAll.find((e) => e.plot_point_id === pp.id);
    setEditForm({
      function: pp.function,
      summary: pp.summary,
      word_estimate: pp.word_estimate,
      crosses_chapter: Boolean(pp.crosses_chapter),
      foreshadow: Boolean(entry),
      resolves: [],
      mode: pp.mode ?? "",
      lines: pp.lines ?? []
    });
    // 每次打开编辑弹窗实时拉最新 mode 链（方法论文件被改后立即反映，无需刷新页面）
    void loadModeChain(methodSel);
  };

  const saveEdit = async () => {
    if (!editing) return;
    try {
      await detailApi.updatePlotPoint(editing.id, {
        function: editForm.function,
        summary: editForm.summary,
        word_estimate: Number(editForm.word_estimate) || 300,
        crosses_chapter: editForm.crosses_chapter ? 1 : 0,
        foreshadow: editForm.foreshadow,
        resolves_foreshadow: editForm.resolves,
        mode: editForm.mode.trim() || undefined,
        lines: (editForm.lines ?? []).length ? editForm.lines : undefined
      });
      setEditing(null);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const addPoint = async (beforePlotPointId?: string) => {
    try {
      await detailApi.addPlotPoint(chapterId, beforePlotPointId);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const movePoint = async (id: string, dir: 1 | -1) => {
    try {
      await detailApi.movePlotPoint(id, dir);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const removePoint = async (id: string) => {
    if (!window.confirm("删除该剧情点？")) return;
    try {
      await detailApi.removePlotPoint(id);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  // ===== 章节概要编辑（细纲页直接改章节概要并保存）=====
  const openChapterEdit = () => {
    const c = detail.chapter ?? chapter;
    if (!c) return;
    setChForm({
      title: c.title,
      attributes: c.attributes.join("、"),
      summary: c.summary,
      word_target: c.word_target
    });
    setEditingChapter(true);
    setMsg(null);
  };

  const saveChapter = async () => {
    const c = detail.chapter ?? chapter;
    if (!c) return;
    setSavingCh(true);
    setMsg(null);
    try {
      await outlineApi.updateChapter(c.id, {
        title: chForm.title,
        attributes: chForm.attributes.split(/[、,，\s]+/).filter(Boolean),
        summary: chForm.summary,
        word_target: Number(chForm.word_target) || 3000
      });
      setEditingChapter(false);
      setMsg({ kind: "success", text: "章节概要已保存 ✓" });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setSavingCh(false);
    }
  };

  const openPlanModal = () => {
    const p = (detail.chapter ?? chapter)?.detail_plan;
    setPlanForm({
      min: p?.min && p.min > 0 ? p.min : 6,
      max: p?.max && p.max > 0 ? p.max : 8,
      word: p?.word && p.word > 0 ? p.word : 300
    });
    setPlanModal(true);
  };

  const savePlan = async () => {
    const c = detail.chapter ?? chapter;
    if (!c) return;
    try {
      await outlineApi.updateChapter(c.id, {
        detail_plan: { min: Number(planForm.min) || 6, max: Number(planForm.max) || 8, word: Number(planForm.word) || 300 }
      });
      setPlanModal(false);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const carried = (detail.plot_points ?? []).filter((p) => p.carried_from);
  const crosses = (detail.plot_points ?? []).filter((p) => p.crosses_chapter);
  const totalWords = detail.plot_points.reduce((s, p) => s + p.word_estimate, 0);
  const entryByPoint = new Map(fsAll.map((e) => [e.plot_point_id, e] as const));
  const openOptions = fsAll.filter((e) => !e.closed).sort((a, b) => (a.vol_no - b.vol_no) || (a.chapter_no - b.chapter_no));
  // 过时提示：本章概要（含章名/属性/概括）在上次细纲生成后被改过
  const ch = detail.chapter ?? chapter;
  const detailStale = Boolean(
    detail.detail_generated_at && ch?.updated_at && ch.updated_at > detail.detail_generated_at
  );

  if (loading) return <div className="empty"><span className="spinner" />加载中…</div>;

  return (
    <div>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      {askOpen && (
        <PlanAskModal
          storyId={story.id}
          kind="detail"
          chapterId={chapterId}
          title="本章细纲"
          onDone={(intent) => {
            setAskOpen(false);
            setPendingIntent(intent ?? undefined);
            void generate();
          }}
          onClose={() => setAskOpen(false)}
        />
      )}

      <div className="card">
        {showSummaryCard && (
          <>
            <div className="card-title">
              细纲 · 第 {ch?.chapter_no ?? "?"} 章 {ch?.title && `《${ch.title}》`}
              <span style={{ flex: 1 }} />
              <span className="badge faint">
                共 {detail.plot_points.length} 个剧情点 · 约 {totalWords} 字
                {ch?.word_target ? ` / 目标 ${ch.word_target}` : ""}
              </span>
            </div>
            {ch && (
              <div className="card-sub">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ flex: 1 }}>
                    章节属性：{ch.attributes.length ? ch.attributes.map((a) => <span key={a} className="tag">{a}</span>) : "（未标注）"}
                  </span>
                  <button className="btn sm" onClick={openChapterEdit} title="修改本章概要（章名/属性/概括/字数），保存后生效">
                    ✏️ 编辑章节概要
                  </button>
                </div>
                <div style={{ marginTop: 4 }}>{ch.summary || "（无章级概括）"}</div>
              </div>
            )}
          </>
        )}
        <div className="card-sub" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ flex: 1 }}>
            细纲规划：每章 {(detail.chapter ?? chapter)?.detail_plan?.min || 6}–{(detail.chapter ?? chapter)?.detail_plan?.max || 8} 个剧情点 · 单点参考约 {(detail.chapter ?? chapter)?.detail_plan?.word || 300} 字
            （仅节奏参考：可为 100 多字速写，也可 600+ 字重点，不机械平均）。
          </span>
          <button className="btn sm" title="调整本章细纲的剧情点数量范围与单点参考字数" onClick={openPlanModal}>⚙️ 细纲规划</button>
        </div>
        {detailStale && (
          <div className="notice warn" style={{ marginBottom: 10 }}>
            ⚠️ 本章概要在该细纲生成之后被修改过。重新生成细纲将按最新概要展开（旧细纲会自动留档可回滚）。
          </div>
        )}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label className="field" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className="label" style={{ margin: 0, fontSize: 12, whiteSpace: "nowrap" }}>📋 方法论</span>
            <select className="ed-input" style={{ maxWidth: 190, padding: "4px 8px", fontSize: 12 }} value={methodSel}
              onChange={(e) => setMethodSel(e.target.value)}
              title="细纲方法论套（默认=故事信息里设定的细纲方法论；临时切换只影响本次生成）">
              <option value="">默认（细纲通用模版）</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <button className="btn primary" onClick={() => void clickGenerate()} disabled={generating || busyPlan || busyDetail}
            title={busyPlan || busyDetail ? "有 AI 任务正在进行中，请等待完成后再生成" : planAsk ? "先问你对本章的想法（可跳过），再按章节概要生成细纲" : "问答已关闭：直接按章节概要生成细纲"}>
            {generating || busyDetail ? "AI 生成中…" : planAsk ? "⚡ 生成本章细纲（先问我的想法）" : "⚡ 直接生成本章细纲"}
          </button>
          {detail.plot_points.length > 0 && (detail.plot_points[0]?.status === "draft" || detail.plot_points.some((p) => p.status === "draft")) && (
            <button className="btn green" onClick={confirm}>✓ 确认细纲</button>
          )}
          <button className="btn" onClick={() => void addPoint()} title="在末尾追加一个剧情点；想插到某点之间，点该剧情点行上的 ＋">＋ 手动加剧情点</button>
        </div>
      </div>

      {carried.length > 0 && (
        <div className="notice success">
          🔗 本章承接了上一章的跨章剧情点：
          {carried.map((p) => `【${p.function}】${p.summary}`).join("；")}
        </div>
      )}

      {detail.plot_points.length === 0 && (
        <div className="empty">
          还没有剧情点。点「生成本章细纲」，AI 按章节属性与上一章衔接产出 6–8 个剧情点。
        </div>
      )}

      {detail.plot_points.map((pp, pi) => (
        <div key={pp.id} className="pp-item">
          <div className="seq">{pp.seq}</div>
          <div className="body">
            <div className="meta">
              <span className="tag function">{pp.function || "推进"}</span>
              {pp.mode ? <span className="tag mode" title="写法模式：成章时按细纲方法论套中该模式的规程写（句长/露藏/感官/节奏）">🎚 {pp.mode}</span> : null}
              {(pp.lines?.length ?? 0) > 0 && pp.lines!.map((id) => {
                const sl = storylines.find((x) => x.id === id);
                if (!sl) return null;
                return <span key={id} className={`tag ${sl.kind === "主线" ? "" : "carry"}`} title={`${sl.kind} · 本点推进`}>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>;
              })}
              {pp.carried_from ? <span className="tag carry">承接上一章</span> : null}
              {pp.crosses_chapter ? <span className="tag cross">⚠️ 可能跨章</span> : null}
              {(() => {
                const fs = entryByPoint.get(pp.id);
                if (!fs) return null;
                return fs.closed
                  ? <span className="tag carry" title="该剧情点埋设的伏笔已有呼应记录">📌 已收</span>
                  : <span className="tag function" title="该剧情点埋设了伏笔（未收）">📌 未收</span>;
              })()}
              <span>≈ {pp.word_estimate} 字</span>
              <span className={`badge ${pp.status === "confirmed" ? "confirmed" : "draft"}`}>
                {pp.status === "confirmed" ? "已确认" : "草稿"}
              </span>
            </div>
            <div className="summary">{pp.summary || "（空）"}</div>
          </div>
          <div className="actions">
            <button className="btn sm ghost" title="在此剧情点之前插入一个新剧情点（内容稍后编辑）" onClick={() => void addPoint(pp.id)}>＋</button>
            <button className="btn sm ghost" title="上移（向前一位）" disabled={pi === 0} onClick={() => void movePoint(pp.id, -1)}>↑</button>
            <button className="btn sm ghost" title="下移（向后一位）" disabled={pi === detail.plot_points.length - 1} onClick={() => void movePoint(pp.id, 1)}>↓</button>
            <button className="btn sm ghost" onClick={() => openEdit(pp)}>编辑</button>
            <button className="btn sm danger" onClick={() => void removePoint(pp.id)}>删除</button>
          </div>
        </div>
      ))}

      {crosses.length > 0 && (
        <div className="notice warn">
          ⚠️ 本章有 {crosses.length} 个剧情点标记「可能跨章」。下一章生成细纲时会自动承接，保证连续性。
        </div>
      )}

      {/* 编辑剧情点弹层 */}
      {editing && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 560, maxWidth: "92vw" }}>
            <div className="card-title">编辑剧情点 · #{editing.seq}</div>
            <div className="row">
              <label className="field">
                <span className="label">功能标注（稳定词）</span>
                <select
                  className="ed-input"
                  value={isStablePlotTag(editForm.function) ? editForm.function : (editForm.function ? "__custom__" : "")}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEditForm({ ...editForm, function: v === "__custom__" ? "" : v });
                  }}
                >
                  <option value="">（未选择）</option>
                  {PLOT_TAG_LIST.map((t) => <option key={t} value={t}>{t}</option>)}
                  {editForm.function && !isStablePlotTag(editForm.function) && <option value="__custom__">自定义：{editForm.function}</option>}
                </select>
                {editForm.function && !isStablePlotTag(editForm.function) && (
                  <input type="text" value={editForm.function} onChange={(e) => setEditForm({ ...editForm, function: e.target.value })} placeholder="历史自定义标签（保留原文，或改为上面的稳定词）" style={{ marginTop: 6 }} />
                )}
              </label>
              <label className="field">
                <span className="label">写法模式 mode（可选）</span>
                {modeChain.length > 0 ? (
                  <>
                    <select
                      className="ed-input"
                      value={modeChain.includes(editForm.mode) ? editForm.mode : (editForm.mode ? "__custom__" : "")}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEditForm({ ...editForm, mode: v === "__custom__" ? "" : v });
                      }}
                    >
                      <option value="">（无 = 正常写法）</option>
                      {modeChain.map((m) => <option key={m} value={m}>{m}</option>)}
                      {editForm.mode && !modeChain.includes(editForm.mode) && <option value="__custom__">自定义：{editForm.mode}</option>}
                    </select>
                    {editForm.mode && !modeChain.includes(editForm.mode) && (
                      <input type="text" value={editForm.mode} onChange={(e) => setEditForm({ ...editForm, mode: e.target.value })} placeholder="历史自定义 mode（保留原文，或改为链上阶段）" style={{ marginTop: 6 }} />
                    )}
                    <div className="ed-stat" style={{ fontSize: 11 }}>方法论声明链：{modeChain.join(" → ")}（肉戏须按链完整推进，不跳环节）</div>
                  </>
                ) : (
                  <input type="text" value={editForm.mode} onChange={(e) => setEditForm({ ...editForm, mode: e.target.value })} placeholder="留空 = 正常写法（当前方法论未声明 mode 链，可自由填）" />
                )}
              </label>
              <label className="field">
                <span className="label">预计字数</span>
                <input type="number" value={editForm.word_estimate} onChange={(e) => setEditForm({ ...editForm, word_estimate: Number(e.target.value) })} />
              </label>
            </div>
            {storylines.length > 0 && (
              <label className="field" style={{ marginTop: 8 }}>
                <span className="label">🧵 推进的故事线（可多选；单点推进多线 = 交汇点设计；过渡/铺垫可留空）</span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                  {storylines.map((sl) => (
                    <label key={sl.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                      <input type="checkbox" style={{ width: "auto" }} checked={(editForm.lines ?? []).includes(sl.id)}
                        onChange={() => setEditForm((f) => {
                          const cur = f.lines ?? [];
                          return { ...f, lines: cur.includes(sl.id) ? cur.filter((x) => x !== sl.id) : [...cur, sl.id] };
                        })}
                      />
                      <span>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>
                    </label>
                  ))}
                </div>
              </label>
            )}
            <label className="field">
              <span className="label">情节概述（两三句话）</span>
              <textarea value={editForm.summary} onChange={(e) => setEditForm({ ...editForm, summary: e.target.value })} />
            </label>
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={editForm.crosses_chapter}
                onChange={(e) => setEditForm({ ...editForm, crosses_chapter: e.target.checked })}
                style={{ width: "auto" }}
              />
              <span className="label" style={{ margin: 0 }}>该剧情点可能跨章（下一章细纲将自动承接）</span>
            </label>
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={editForm.foreshadow}
                onChange={(e) => setEditForm({ ...editForm, foreshadow: e.target.checked })}
                style={{ width: "auto" }}
              />
              <span className="label" style={{ margin: 0 }}>
                📌 该剧情点埋设了一个伏笔
                {editForm.foreshadow && <span style={{ color: "var(--text-faint)" }}>（保存后出现在侧栏「伏笔」里，内容 = 本概述）</span>}
              </span>
            </label>
            {!editForm.foreshadow && openOptions.length > 0 && (
              <div className="field">
                <span className="label">回收已有伏笔（可多选；保存后在该伏笔便签追加呼应记录）</span>
                <div style={{ maxHeight: 130, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8, padding: 6 }}>
                  {openOptions.map((fs) => (
                    <label key={fs.id} style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12, padding: "3px 4px", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        style={{ width: "auto", marginTop: 2 }}
                        checked={editForm.resolves.includes(fs.id)}
                        onChange={(e) => setEditForm((f) => ({
                          ...f,
                          resolves: e.target.checked
                            ? [...f.resolves, fs.id]
                            : f.resolves.filter((x) => x !== fs.id)
                        }))}
                      />
                      <span style={{ flex: 1 }}>
                        第{fs.vol_no}卷·第{fs.chapter_no}章：{fs.content.slice(0, 60)}{fs.content.length > 60 ? "…" : ""}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setEditing(null)}>取消</button>
              <button className="btn primary" onClick={saveEdit}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 细纲规划弹层 */}
      {planModal && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 420, maxWidth: "92vw" }}>
            <div className="card-title">⚙️ 细纲规划 · 第 {ch?.chapter_no} 章</div>
            <div className="card-sub">单点字数只是参考：AI 会按剧情需要自由浮动（100 多字速写 / 600+ 字重点），不机械平均。</div>
            <div className="row">
              <label className="field">
                <span className="label">最少剧情点</span>
                <input type="number" min={1} max={30} value={planForm.min} onChange={(e) => setPlanForm((f) => ({ ...f, min: Number(e.target.value) }))} />
              </label>
              <label className="field">
                <span className="label">最多剧情点</span>
                <input type="number" min={1} max={40} value={planForm.max} onChange={(e) => setPlanForm((f) => ({ ...f, max: Number(e.target.value) }))} />
              </label>
            </div>
            <label className="field">
              <span className="label">单点参考字数</span>
              <input type="number" min={50} step={50} value={planForm.word} onChange={(e) => setPlanForm((f) => ({ ...f, word: Number(e.target.value) }))} />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setPlanModal(false)}>取消</button>
              <button className="btn primary" onClick={() => void savePlan()}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑章节概要弹层 */}
      {editingChapter && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 560, maxWidth: "92vw" }}>
            <div className="card-title">编辑章节概要 · 第 {ch?.chapter_no} 章</div>
            <div className="card-sub">修改后保存即生效；重新生成细纲时，AI 会按新的章节概要展开。</div>
            <label className="field">
              <span className="label">章名</span>
              <input type="text" value={chForm.title} onChange={(e) => setChForm({ ...chForm, title: e.target.value })} placeholder="如：风起云涌" />
            </label>
            <label className="field">
              <span className="label">属性标签（顿号分隔，可多个：开端、铺垫、高潮…）</span>
              <input type="text" value={chForm.attributes} onChange={(e) => setChForm({ ...chForm, attributes: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">本章剧情概要（AI 据此生成细纲）</span>
              <textarea value={chForm.summary} onChange={(e) => setChForm({ ...chForm, summary: e.target.value })} style={{ minHeight: 100 }} />
            </label>
            <label className="field">
              <span className="label">目标字数</span>
              <input type="number" value={chForm.word_target} onChange={(e) => setChForm({ ...chForm, word_target: Number(e.target.value) })} />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setEditingChapter(false)}>取消</button>
              <button className="btn primary" onClick={saveChapter} disabled={savingCh}>
                {savingCh ? "保存中…" : "保存概要"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
