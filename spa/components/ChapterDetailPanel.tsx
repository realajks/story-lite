"use client";

import { useEffect, useState } from "react";
import { detailApi, storylineApi, plotPointAnalyzeApi, foreshadowsApi, type PlotPointAnalyzeSuggestion } from "../api/client";
import type { Chapter, ChapterDetail, Foreshadow, PlotPoint, Story, Storyline } from "../types";
import { PLOT_TAG_LIST } from "../textDocs";

interface PointEditForm {
  function: string;
  summary: string;
  goal: string;
  obstacle: string;
  cost: string;
  intensity: string;
  pov: string;
  wordEstimate: string;
  act: string;
  mode: string;
  crossesChapter: boolean;
  hook: string;
  payoff: string;
  props: string;
  where: string;
  midpoint: boolean;
  lines: string[];
  foreshadow: boolean;
  foreshadowNote: string;
  resolves: string[];
}

function pointEditFormFrom(p: Partial<PlotPoint>): PointEditForm {
  return {
    function: p.function ?? "推进",
    summary: p.summary ?? "",
    goal: p.goal ?? "",
    obstacle: p.obstacle ?? "",
    cost: p.cost ?? "",
    intensity: p.intensity != null ? String(p.intensity) : "",
    pov: p.pov ?? "",
    wordEstimate: String(p.word_estimate || 300),
    act: p.act != null ? String(p.act) : "",
    mode: p.mode ?? "",
    crossesChapter: Boolean(p.crosses_chapter),
    hook: p.hook ?? "",
    payoff: p.payoff ?? "",
    props: (p.props ?? []).join("、"),
    where: p.where ?? "",
    midpoint: Boolean(p.midpoint),
    lines: [...(p.lines ?? [])],
    foreshadow: false,
    foreshadowNote: "",
    resolves: []
  };
}

/**
 * 章节细纲：按“章设定（本章剧情概要）+ 细纲方法模板”生成剧情点。
 * 一个剧情点就是一条细纲（功能属性 + 情节概述 + 目标/阻挡/代价/强度/钩子等），
 * 整章可重新生成，单个剧情点可分字段编辑、增删、换序。
 * 成章优先读取这里的剧情点；旧版章纲/事件只作为未有细纲时的后台兼容回退。
 */
export default function ChapterDetailPanel({
  story,
  chapter,
  chapterId,
  onPointsChange
}: {
  story: Story;
  chapter: Chapter | null;
  chapterId: string;
  onPointsChange?: (has: boolean) => void;
}) {
  const [detail, setDetail] = useState<ChapterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "warn" | "error" | "info"; text: string } | null>(null);
  const [methods, setMethods] = useState<string[]>([]);
  const [defaultMethod, setDefaultMethod] = useState("");
  const [methodSel, setMethodSel] = useState(story.detail_method ?? "");
  const [intent, setIntent] = useState("");
  const [editing, setEditing] = useState<PlotPoint | null>(null);
  const [editForm, setEditForm] = useState<PointEditForm>(() => pointEditFormFrom({}));
  // 剧情点「AI 分析」状态（根据情节概述推算本拍其他字段）
  const [analyzingPoint, setAnalyzingPoint] = useState(false);
  const [analyzeErr, setAnalyzeErr] = useState("");
  const [analyzeReason, setAnalyzeReason] = useState("");
  const [analyzeWarnings, setAnalyzeWarnings] = useState<string[]>([]);
  const [editErr, setEditErr] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [pointBusy, setPointBusy] = useState(false);
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  /** 本章伏笔（判断本点是否已建档 + 待回收伏笔选项） */
  const [fsAll, setFsAll] = useState<Foreshadow[]>([]);

  const points = detail?.plot_points ?? [];
  /** 可回收的伏笔选项（未收、未搁置；排除本点自己已建档的那条） */
  const openResolveOptions = fsAll.filter((f) => !f.closed && !f.shelved && f.plot_point_id !== editing?.id);

  const load = async () => {
    setLoading(true);
    try {
      const d = await detailApi.get(chapterId);
      setDetail(d);
      onPointsChange?.((d.plot_points ?? []).length > 0);
      // 本章伏笔（本点是否已建档 -> 伏笔勾选；待回收伏笔选项）
      try {
        if (d.chapter?.story_id) {
          const r = await foreshadowsApi.story(d.chapter.story_id);
          setFsAll(r.foreshadows);
        }
      } catch { /* ignore */ }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDetail(null);
    setMsg(null);
    setEditing(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  useEffect(() => {
    fetch("/api/detail-methods").then((r) => r.json()).then((d) => {
      setMethods(Array.isArray(d.methods) ? d.methods : []);
      setDefaultMethod(typeof d.defaultMethod === "string" ? d.defaultMethod : "");
    }).catch(() => { /* 方法列表加载失败不阻塞思路，仍可用故事默认 */ });
  }, []);

  useEffect(() => {
    void storylineApi.list(story.id).then((r) => setStorylines(r.storylines)).catch(() => setStorylines([]));
  }, [story.id]);

  useEffect(() => {
    setMethodSel(story.detail_method ?? "");
    // 故事默认方法可能是后来在故事信息里改的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story.id]);

  const stale = Boolean(
    chapter?.updated_at &&
    detail?.detail_generated_at &&
    Number(chapter.updated_at) > Number(detail.detail_generated_at)
  );

  const generate = async () => {
    if (generating) return;
    if (points.length > 0 && !window.confirm(
      "重新生成细纲会用新剧情点覆盖本章现有剧情点（正文不动）。\n\n" +
      "· 旧细纲文件会自动留档可回滚\n" +
      "· 手工改过的剧情点也会被新生成覆盖\n\n" +
      "确定重新生成本章细纲？"
    )) return;
    setGenerating(true);
    setMsg(null);
    try {
      const r = await detailApi.generate(chapterId, intent.trim() || undefined, methodSel || undefined, { regenerateCard: true });
      setDetail(r.detail);
      onPointsChange?.((r.detail.plot_points ?? []).length > 0);
      const result = r.result as { audit_warnings?: string[]; card_warnings?: string[] } | null;
      const warnings = [...(result?.audit_warnings ?? []), ...(result?.card_warnings ?? [])];
      setMsg(warnings.length
        ? { kind: "warn", text: `细纲已生成，有 ${warnings.length} 条提示：${warnings.slice(0, 4).join("；")}` }
        : { kind: "success", text: "细纲已生成。每个剧情点下方都有编辑入口，不满意可重新生成或逐点修改。" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  };

  /** 把剧情点 AI 分析建议覆盖进编辑表单（不改情节概述、不自动保存） */
  const applyPointSuggestion = (sug: PlotPointAnalyzeSuggestion) => {
    const next: PointEditForm = { ...editForm };
    if (sug.function !== undefined) next.function = sug.function;
    if (sug.goal !== undefined) next.goal = sug.goal;
    if (sug.obstacle !== undefined) next.obstacle = sug.obstacle;
    if (sug.cost !== undefined) next.cost = sug.cost;
    if (sug.intensity !== undefined) next.intensity = String(sug.intensity);
    if (sug.pov !== undefined) next.pov = sug.pov;
    if (sug.where !== undefined) next.where = sug.where;
    if (sug.props !== undefined) next.props = sug.props.join("、");
    if (sug.midpoint !== undefined) next.midpoint = sug.midpoint;
    if (sug.crosses_chapter !== undefined) next.crossesChapter = sug.crosses_chapter;
    if (sug.hook !== undefined) next.hook = sug.hook;
    if (sug.payoff !== undefined) next.payoff = sug.payoff;
    if (sug.word_estimate !== undefined) next.wordEstimate = String(sug.word_estimate);
    if (sug.lines !== undefined) next.lines = sug.lines;
    if (sug.foreshadow !== undefined) next.foreshadow = sug.foreshadow;
    if (sug.foreshadow_note !== undefined) next.foreshadowNote = sug.foreshadow_note;
    if (sug.resolves_foreshadow !== undefined) next.resolves = sug.resolves_foreshadow;
    setEditForm(next);
  };

  const runAnalyzePoint = async () => {
    if (!editing) return;
    if (!editForm.summary.trim()) { setAnalyzeErr("请先填写「情节概述」，再点 AI 分析。"); return; }
    setAnalyzingPoint(true);
    setAnalyzeErr("");
    setAnalyzeReason("");
    setAnalyzeWarnings([]);
    try {
      const r = await plotPointAnalyzeApi.run(editing.id);
      applyPointSuggestion(r.suggestion);
      setAnalyzeReason(r.suggestion.reason ?? "");
      setAnalyzeWarnings(r.warnings ?? []);
    } catch (e) {
      setAnalyzeErr((e as Error).message);
    } finally {
      setAnalyzingPoint(false);
    }
  };

  const openEdit = (pp: PlotPoint) => {
    setEditing(pp);
    const entry = fsAll.find((e) => e.plot_point_id === pp.id);
    setEditForm({ ...pointEditFormFrom(pp), foreshadow: Boolean(entry) });
    setEditErr("");
    setAnalyzeErr("");
    setAnalyzeReason("");
    setAnalyzeWarnings([]);
  };

  const savePoint = async () => {
    if (!editing || savingEdit) return;
    const fn = editForm.function.trim();
    const summary = editForm.summary.trim();
    if (!fn) { setEditErr("功能不能为空（过渡/冲突/反转等属性标签）"); return; }
    if (!summary) { setEditErr("情节概述不能为空"); return; }
    let intensity: number | undefined;
    if (editForm.intensity.trim()) {
      const n = Number(editForm.intensity);
      if (!Number.isFinite(n) || n < 1 || n > 5) { setEditErr("强度必须是 1–5 的整数"); return; }
      intensity = Math.round(n);
    }
    let act: number | undefined;
    if (editForm.act.trim()) {
      const n = Number(editForm.act);
      if (!Number.isFinite(n) || n < 1 || n > 4) { setEditErr("所属幕必须是 1–4 的整数"); return; }
      act = Math.round(n);
    }
    const wordEstimate = Math.max(0, Number(editForm.wordEstimate) || 300) || 300;
    setSavingEdit(true);
    setEditErr("");
    try {
      await detailApi.updatePlotPoint(editing.id, {
        function: fn,
        summary,
        goal: editForm.goal.trim(),
        obstacle: editForm.obstacle.trim(),
        cost: editForm.cost.trim(),
        intensity,
        pov: editForm.pov.trim(),
        word_estimate: wordEstimate,
        act,
        mode: editForm.mode.trim() || undefined,
        crosses_chapter: editForm.crossesChapter ? 1 : 0,
        hook: editForm.hook.trim(),
        payoff: editForm.payoff.trim(),
        midpoint: editForm.midpoint ? 1 : 0,
        props: editForm.props.split(/[、,，]+/).map((x) => x.trim()).filter(Boolean),
        where: editForm.where.trim(),
        lines: editForm.lines,
        foreshadow: editForm.foreshadow,
        foreshadow_note: editForm.foreshadowNote.trim(),
        resolves_foreshadow: editForm.resolves
      });
      setEditing(null);
      setMsg({ kind: "success", text: `剧情点 #${editing.seq} 已保存。` });
      await load();
    } catch (e) {
      setEditErr((e as Error).message);
    } finally {
      setSavingEdit(false);
    }
  };

  const addPoint = async (beforeId?: string) => {
    setPointBusy(true);
    setMsg(null);
    try {
      const r = await detailApi.addPlotPoint(chapterId, beforeId);
      await load();
      setEditing(r.plot_point);
      setEditForm(pointEditFormFrom(r.plot_point));
      setEditErr("");
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setPointBusy(false);
    }
  };

  const removePoint = async (pp: PlotPoint) => {
    if (!window.confirm(`删除剧情点 #${pp.seq}「${pp.summary.slice(0, 30)}${pp.summary.length > 30 ? "…" : ""}」？`)) return;
    setPointBusy(true);
    setMsg(null);
    try {
      await detailApi.removePlotPoint(pp.id);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setPointBusy(false);
    }
  };

  const movePoint = async (id: string, dir: 1 | -1) => {
    setPointBusy(true);
    try {
      await detailApi.movePlotPoint(id, dir);
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setPointBusy(false);
    }
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          📋 章节细纲
          <span className="badge faint">{points.length ? `${points.length} 个剧情点` : "未生成"}</span>
          <span style={{ flex: 1 }} />
          {points.length > 0 && (
            <button className="btn sm" onClick={() => void generate()} disabled={generating || pointBusy}
              title="以顶部「章设定」里的本章剧情概要 + 细纲方法模板重新推敲全部剧情点">
              {generating ? "生成中…" : "♻️ 重新生成"}
            </button>
          )}
          {points.length === 0 && (
            <button className="btn sm primary" onClick={() => void generate()} disabled={generating}
              title="以顶部「章设定」里的本章剧情概要 + 细纲方法模板生成剧情点">
              {generating ? "生成中…" : "⚡ 生成细纲"}
            </button>
          )}
        </div>
        <div className="card-sub">
          按顶部「章设定」里的<b>本章剧情概要</b>和下方<b>细纲方法模板</b>推敲剧情点；每个剧情点带功能属性（过渡/冲突/反转…）与细纲内容。
          一个剧情点就是一条细纲，可重新生成，也可逐点分字段修改。
        </div>
        {(chapter?.reader_emotion || chapter?.emotion_level || chapter?.emotion_arc) && (
          <div className="card-sub" style={{ marginTop: 0 }}>
            📈 本章读者情绪目标：{chapter?.reader_emotion || "未定"}{chapter?.emotion_level ? `（${chapter.emotion_level}/10）` : ""}
            {chapter?.emotion_arc ? ` · ${chapter.emotion_arc}` : ""}。剧情点序列要服务这条情绪曲线；成章会按它控制读者感受。
          </div>
        )}

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <label className="field" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className="label" style={{ margin: 0, fontSize: 12, whiteSpace: "nowrap" }}>📋 细纲方法模板</span>
            <select className="ed-input" style={{ maxWidth: 220, padding: "4px 8px", fontSize: 12 }} value={methodSel}
              onChange={(e) => setMethodSel(e.target.value)}
              title="本次生成使用的细纲方法论模板；临时切换只会影响本章本次生成">
              <option value="">跟随故事默认{story.detail_method ? `（${story.detail_method}）` : defaultMethod ? `（${defaultMethod}）` : ""}</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <input
            className="ed-input"
            style={{ flex: 1, minWidth: 220, maxWidth: 420, padding: "4px 8px", fontSize: 12 }}
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
            placeholder="本次生成要求（可选，如：中段加强一次反转）"
            title="只在点「生成/重新生成」时作为本次想法传给 AI，不保存"
          />
        </div>

        {stale && (
          <div className="notice warn" style={{ marginBottom: 10 }}>
            ⚠️ 本章概要在细纲生成之后被修改过。重新生成细纲会按最新概要展开（旧细纲自动留档）。
          </div>
        )}
        {msg && <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line", marginBottom: 10 }}>{msg.text}</div>}

        {loading ? (
          <div className="empty"><span className="spinner" />加载中…</div>
        ) : points.length === 0 ? (
          <div className="empty" style={{ padding: "24px 0" }}>
            本章还没有剧情点细纲。点上方「⚡ 生成细纲」：按本章剧情概要与细纲方法模板，生成带功能属性的 5–8 个剧情点。
          </div>
        ) : (
          <div>
            {points.map((pp, pi) => (
              <div key={pp.id} className="pp-item">
                <div className="seq">{pp.seq}</div>
                <div className="body">
                  <div className="meta">
                    <span className="tag function">{pp.function || "推进"}</span>
                    {pp.act ? <span className="tag mode" title={`属第 ${pp.act} 幕`}>第{pp.act}幕</span> : null}
                    {pp.intensity ? <span className="tag mode" title="强度 1–5：4–5 = 强峰">🔥{pp.intensity}</span> : null}
                    {pp.mode ? <span className="tag mode" title="写法模式">🎚 {pp.mode}</span> : null}
                    {pp.carried_from ? <span className="tag carry">承接上一章</span> : null}
                    {pp.midpoint ? <span className="tag mode" title="本章中点反转">⏱ 中点</span> : null}
                    {pp.payoff ? <span className="tag function" title={`读者回报：${pp.payoff}`}>🎁 回报</span> : null}
                    {pp.pov ? <span className="tag carry" title="这一拍跟随的视角人物">👁 {pp.pov}</span> : null}
                    {pp.crosses_chapter ? <span className="tag cross">⚠️ 可能跨章</span> : null}
                    <span>≈ {pp.word_estimate} 字</span>
                    <span className={`badge ${pp.status === "confirmed" ? "confirmed" : "draft"}`}>
                      {pp.status === "confirmed" ? "已确认" : "草稿"}
                    </span>
                  </div>
                  <div className="summary">{pp.summary || "（空）"}</div>
                  {(pp.where || (pp.props?.length ?? 0) > 0) && (
                    <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                      {pp.where ? <div>📍 {pp.where}</div> : null}
                      {pp.props?.length ? <div>🧰 {pp.props.join("、")}</div> : null}
                    </div>
                  )}
                  {(pp.goal || pp.obstacle || pp.cost || pp.hook || pp.payoff) && (
                    <div className="clash" style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, opacity: 0.78 }}>
                      {pp.goal ? <div>🎯 目标：{pp.goal}</div> : null}
                      {pp.obstacle ? <div>🛡 阻挡：{pp.obstacle}</div> : null}
                      {pp.cost ? <div>💧 代价：{pp.cost}</div> : null}
                      {pp.payoff ? <div>🎁 回报：{pp.payoff}</div> : null}
                      {pp.hook ? <div>🪝 钩子：{pp.hook}</div> : null}
                    </div>
                  )}
                </div>
                <div className="actions">
                  <button className="btn sm ghost" title="在此剧情点之前插入一个新剧情点" onClick={() => void addPoint(pp.id)} disabled={pointBusy}>＋</button>
                  <button className="btn sm ghost" title="上移" disabled={pi === 0 || pointBusy} onClick={() => void movePoint(pp.id, -1)}>↑</button>
                  <button className="btn sm ghost" title="下移" disabled={pi === points.length - 1 || pointBusy} onClick={() => void movePoint(pp.id, 1)}>↓</button>
                  <button className="btn sm ghost" title="编辑这条剧情点细纲" onClick={() => openEdit(pp)} disabled={pointBusy}>编辑</button>
                  <button className="btn sm danger" onClick={() => void removePoint(pp)} disabled={pointBusy}>删除</button>
                </div>
              </div>
            ))}
            <div style={{ marginTop: 10 }}>
              <button className="btn sm" onClick={() => void addPoint()} disabled={pointBusy}>＋ 末尾加剧情点</button>
            </div>
          </div>
        )}
      </div>

      {editing && (
        <div className="modal-mask">
          <div className="sticker-modal pp-edit-modal" style={{ width: 760, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">✏️ 编辑剧情点 #{editing.seq}{editing.function ? ` · ${editing.function}` : ""}</div>
            <div className="pp-edit-body">
            <div className="card-sub" style={{ fontSize: 12 }}>
              一个剧情点就是一条细纲，分字段修改。功能属性标签可用：{PLOT_TAG_LIST.join("、")}（也可填自定义）。
            </div>
            {editErr && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{editErr}</div>}
            <datalist id="plot-function-tags">
              {PLOT_TAG_LIST.map((t) => <option key={t} value={t} />)}
            </datalist>
            <div className="row">
              <label className="field">
                <span className="label">功能属性</span>
                <input className="ed-input" list="plot-function-tags" value={editForm.function} onChange={(e) => setEditForm({ ...editForm, function: e.target.value })} placeholder="推进 / 冲突 / 反转…" />
              </label>
              <label className="field">
                <span className="label">写法模式 mode（可选）</span>
                <input className="ed-input" value={editForm.mode} onChange={(e) => setEditForm({ ...editForm, mode: e.target.value })} placeholder="留空 = 正常写法" />
              </label>
              <label className="field">
                <span className="label">所属幕（1–4，可选）</span>
                <input className="ed-input" type="number" min={1} max={4} value={editForm.act} onChange={(e) => setEditForm({ ...editForm, act: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">预计字数</span>
                <input className="ed-input" type="number" value={editForm.wordEstimate} onChange={(e) => setEditForm({ ...editForm, wordEstimate: e.target.value })} />
              </label>
            </div>
            <label className="field">
              <span className="label">情节概述（交锋句：谁要什么 → 谁用什么挡 → 谁退谁进 → 局面变成什么）</span>
              <textarea className="ed-input" rows={3} value={editForm.summary} onChange={(e) => setEditForm({ ...editForm, summary: e.target.value })} />
            </label>
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => void runAnalyzePoint()}
                  disabled={analyzingPoint || !editForm.summary.trim()}
                  title={!editForm.summary.trim() ? "先填写情节概述" : "AI 联系本章设定、策划卡、卷总纲、前后拍、伏笔与人物，推算这一拍的其他字段（会覆盖已有字段）"}
                >
                  {analyzingPoint ? "分析中…" : "🔎 AI 分析"}
                </button>
                <span style={{ fontSize: 12, color: "var(--text-faint)" }}>
                  {analyzingPoint ? "正在联系前后拍与本章设定分析…" : "按情节概述分析本拍其他字段；结果直接填入下方（覆盖已有值），可再手动改"}
                </span>
              </div>
              {analyzeErr && <div className="notice error" style={{ marginTop: 6, fontSize: 12 }}>{analyzeErr}</div>}
              {analyzeReason && <div className="notice info" style={{ marginTop: 6, fontSize: 12, whiteSpace: "pre-wrap" }}>🧠 {analyzeReason}</div>}
              {analyzeWarnings.length > 0 && (
                <div className="notice warn" style={{ marginTop: 6, fontSize: 12, whiteSpace: "pre-wrap" }}>提醒：{analyzeWarnings.join("；")}</div>
              )}
            </div>
            <div className="row">
              <label className="field">
                <span className="label">强度（1–5，可选）</span>
                <input className="ed-input" type="number" min={1} max={5} value={editForm.intensity} onChange={(e) => setEditForm({ ...editForm, intensity: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">这一拍跟谁的视角（可选）</span>
                <input className="ed-input" type="text" value={editForm.pov} onChange={(e) => setEditForm({ ...editForm, pov: e.target.value })} placeholder="空 = 主 POV" />
              </label>
            </div>
            <label className="field">
              <span className="label">目标 goal（这一拍谁的什么诉求）</span>
              <input className="ed-input" type="text" value={editForm.goal} onChange={(e) => setEditForm({ ...editForm, goal: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">阻挡 obstacle（人的主动施压或制度硬约束）</span>
              <input className="ed-input" type="text" value={editForm.obstacle} onChange={(e) => setEditForm({ ...editForm, obstacle: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">代价 cost（这一拍谁付出了什么）</span>
              <input className="ed-input" type="text" value={editForm.cost} onChange={(e) => setEditForm({ ...editForm, cost: e.target.value })} />
            </label>
            <div className="row">
              <label className="field">
                <span className="label">地点 where（最小锚点，可空）</span>
                <input className="ed-input" type="text" value={editForm.where} onChange={(e) => setEditForm({ ...editForm, where: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">物件 props（顿号分隔，0–2 个）</span>
                <input className="ed-input" type="text" value={editForm.props} onChange={(e) => setEditForm({ ...editForm, props: e.target.value })} placeholder="例：红绸、话筒、签字页" />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">章末钩子（仅最后一拍；威胁/损失/承诺）</span>
                <input className="ed-input" type="text" value={editForm.hook} onChange={(e) => setEditForm({ ...editForm, hook: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">读者回报 payoff（可选）</span>
                <input className="ed-input" type="text" value={editForm.payoff} onChange={(e) => setEditForm({ ...editForm, payoff: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 8 }}>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={editForm.crossesChapter} onChange={(e) => setEditForm({ ...editForm, crossesChapter: e.target.checked })} />
                该剧情点可能跨章
              </label>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={editForm.midpoint} onChange={(e) => setEditForm({ ...editForm, midpoint: e.target.checked })} />
                本章中点反转落在这一点
              </label>
            </div>
            {storylines.length > 0 && (
              <div className="field">
                <span className="label">🧵 推进的故事线（可多选；单点推进多线 = 交汇点设计）</span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                  {storylines.map((sl) => (
                    <label key={sl.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        style={{ width: "auto" }}
                        checked={editForm.lines.includes(sl.id)}
                        onChange={(e) => setEditForm((f) => ({
                          ...f,
                          lines: e.target.checked ? [...f.lines, sl.id] : f.lines.filter((x) => x !== sl.id)
                        }))}
                      />
                      <span>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }} title="该剧情点埋设了一个伏笔：保存后出现在「伏笔」里，内容 = 情节概述或下方说明">
                <input type="checkbox" style={{ width: "auto" }} checked={editForm.foreshadow} onChange={(e) => setEditForm({ ...editForm, foreshadow: e.target.checked })} />
                📌 该剧情点埋设了一个伏笔
              </label>
              {editForm.foreshadow && (
                <input
                  className="ed-input"
                  style={{ flex: 1, minWidth: 200, padding: "4px 8px", fontSize: 12 }}
                  value={editForm.foreshadowNote}
                  onChange={(e) => setEditForm({ ...editForm, foreshadowNote: e.target.value })}
                  placeholder="伏笔说明（留空 = 用情节概述）"
                />
              )}
            </div>
            {!editForm.foreshadow && openResolveOptions.length > 0 && (
              <div className="field">
                <span className="label">回收已有伏笔（可多选；保存后在该伏笔便签追加呼应记录）</span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                  {openResolveOptions.map((fs) => (
                    <label key={fs.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        style={{ width: "auto" }}
                        checked={editForm.resolves.includes(fs.id)}
                        onChange={(e) => setEditForm((f) => ({
                          ...f,
                          resolves: e.target.checked ? [...f.resolves, fs.id] : f.resolves.filter((x) => x !== fs.id)
                        }))}
                      />
                      <span>📌 {fs.content.slice(0, 30)}{fs.content.length > 30 ? "…" : ""}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => { setEditing(null); setEditErr(""); }}>取消</button>
              <button className="btn sm primary" onClick={() => void savePoint()} disabled={savingEdit}>
                {savingEdit ? "保存中…" : "保存细纲"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
