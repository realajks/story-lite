import { useEffect, useState } from "react";
import { PLOT_TAG_LIST, isStablePlotTag } from "../../lib/services/plotTags";
import { chapterPlanApi, detailApi, foreshadowsApi, outlineApi, settingsApi, storylineApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import PlanEditor from "./PlanEditor";
import { useJobs, jobBusy } from "../hooks/useJobs";
import type { Chapter, ChapterBrief, ChapterBriefScene, ChapterCard, Foreshadow, PlotPoint, Story, Storyline } from "../types";

/**
 * 旧细纲页（策划卡/规格/场次/剧情点）：2026-12-15 P0 起已从主工作台退场，
 * 章页改用 ChapterPlanPanel（新章纲/事件）。此文件保留用于旧数据兼容/参考，
 * 不要在新流程里重新引用。
 */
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
  const [detail, setDetail] = useState<{ chapter: Chapter | null; plot_points: PlotPoint[]; brief?: ChapterBrief | null; detail_generated_at?: number | null }>({
    chapter: null,
    plot_points: [],
    brief: null
  });
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [msg, setMsg] = useState<{ kind: string; text: string } | null>(null);
  const [editing, setEditing] = useState<PlotPoint | null>(null);
  const [editForm, setEditForm] = useState<{ function: string; summary: string; word_estimate: number; crosses_chapter: boolean; foreshadow: boolean; resolves: string[]; mode: string; lines: string[]; goal: string; obstacle: string; cost: string; intensity: number; hook: string; pov: string; props: string; where: string }>({ function: "", summary: "", word_estimate: 300, crosses_chapter: false, foreshadow: false, resolves: [], mode: "", lines: [], goal: "", obstacle: "", cost: "", intensity: 3, hook: "", pov: "", props: "", where: "" });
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
  /** 本章规格：编辑 */
  const [briefEditOpen, setBriefEditOpen] = useState(false);
  const [briefSaving, setBriefSaving] = useState(false);
  const [briefErr, setBriefErr] = useState("");
  const [briefForm, setBriefForm] = useState<ChapterBrief | null>(null);
  const [cardForm, setCardForm] = useState<ChapterCard | null>(null);
  const [mustText, setMustText] = useState("");
  const [forbiddenText, setForbiddenText] = useState("");
  /** 实验章纲：生成/并入/编辑 */
  const [planBusy, setPlanBusy] = useState(false);
  const [planEditorOpen, setPlanEditorOpen] = useState(false);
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

  /** 实验管线：按卷纲推演本章章纲 + 事件（1 次调用） */
  const genPlan = async () => {
    setPlanBusy(true);
    setMsg(null);
    try {
      const r = await chapterPlanApi.generateChapter(chapterId);
      setMsg({ kind: "success", text: `章纲/事件已生成：${r.result.plan.summary.slice(0, 50)}…${r.result.warnings.length ? `（${r.result.warnings.slice(0, 2).join("；")}）` : ""}` });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setPlanBusy(false);
    }
  };

  /** 把旧策划卡骨架 + 场次锚点并进本章章纲 */
  const mergePlan = async () => {
    setPlanBusy(true);
    setMsg(null);
    try {
      const r = await chapterPlanApi.mergeCard(chapterId);
      const s = r.result.summary;
      setMsg({
        kind: "success",
        text: `已并入：赌注${s.stakes ? "✓" : "—"}、章级物件 ${s.chapterProps.length} 个、事件物件 ${s.eventProps} 个、读者回报 ${s.payoffs} 条${s.midpoint ? "、中点✓" : ""}`
      });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setPlanBusy(false);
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
      const warnings = (r.result as { audit_warnings?: string[] } | null)?.audit_warnings;
      if (Array.isArray(warnings) && warnings.length > 0) {
        setMsg({ kind: "warn", text: `细纲已生成，但强度校验未通过：${warnings.join("；")}。建议重生成或手动调高强峰拍。` });
        return;
      }
      const cardWarnings = (r.result as { card_warnings?: string[] } | null)?.card_warnings;
      if (Array.isArray(cardWarnings) && cardWarnings.length > 0) {
        setMsg({ kind: "warn", text: `细纲已生成，但策划卡有待完善：${cardWarnings.join("；")}。可点「编辑策划卡」手改。` });
        return;
      }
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

  /** 重出策划卡（不动剧情点，作者改完卡再重排） */
  const regenerateCard = async () => {
    setGenerating(true);
    setMsg(null);
    try {
      const r = await detailApi.generate(chapterId, pendingIntent, methodSel, { cardOnly: true });
      setDetail(r.detail);
      const warnings = (r.result as { warnings?: string[] } | null)?.warnings;
      setMsg(Array.isArray(warnings) && warnings.length
        ? { kind: "warn", text: `策划卡已更新，仍有待完善：${warnings.join("；")}` }
        : { kind: "success", text: "策划卡已更新。确认后点「生成本章细纲」按卡拆拍。" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  };

  const openCardEdit = () => {
    const c = detail.brief?.card;
    setCardForm(c ? { ...c, stakes: { ...c.stakes }, value: { ...c.value }, opening_hook: { ...c.opening_hook }, ending: { ...c.ending }, payoff: [...c.payoff], opposition: [...c.opposition] } : {
      role: "推进主线",
      goal: "",
      stakes: { personal: "", relational: "", mainline: "" },
      value: { from: "", to: "" },
      opening_hook: { type: "反常现象", text: "" },
      payoff: [""],
      ending: { type: "信息悬崖", text: "" },
      opposition: ["他人"],
      info_mode: "equal",
      midpoint: ""
    });
  };

  const saveCard = async () => {
    if (!cardForm) return;
    setBriefSaving(true);
    try {
      await detailApi.updateBrief(chapterId, { card: cardForm });
      setCardForm(null);
      await load();
      setMsg({ kind: "success", text: "策划卡已保存。点「生成本章细纲」会按新卡拆拍。" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBriefSaving(false);
    }
  };

  /** 新建/编辑用的空白规格（字数区间按章目标字数算，与后端一致） */
  const defaultBrief = (): ChapterBrief => {
    const t = Math.max(800, Math.round(Number((detail.chapter ?? chapter)?.word_target) || 3000));
    const min = t;
    const max = Math.max(t + 300, Math.round((t * 1.17) / 50) * 50);
    const emptyScene = (i: number): ChapterBriefScene => ({
      seq: i + 1, name: "", location: "", time: "", cast: [], pov: "",
      spine: "", entrance: "", anchors: [], emotion: "", exit: "", transition_from_prev: "", mode: "dramatize"
    });
    return {
      logline: "",
      pov: "",
      tone: "",
      emotional_task: "",
      entry: "",
      word_range: { min, max },
      scenes: [emptyScene(0), emptyScene(1), emptyScene(2)],
      acts: [],
      cast: [],
      must_include: [],
      forbidden: [],
      expansion: "",
      ending_image: ""
    };
  };

  /** 旧分幕 → 场次（前端兜底；后端读时也会补） */
  const actsToScenes = (acts: ChapterBrief["acts"]): ChapterBriefScene[] =>
    (acts ?? []).map((a, i) => ({
      seq: i + 1, name: a.name, location: "", time: "", cast: [], pov: "",
      spine: a.purpose, entrance: a.scenes, anchors: [], emotion: "", exit: "",
      transition_from_prev: "", mode: "dramatize", words: a.target_words || undefined
    }));

  /** 打开规格编辑器（无规格时用空白模板，手填也能生效） */
  const openBriefEdit = () => {
    const base: ChapterBrief = detail.brief
      ? JSON.parse(JSON.stringify(detail.brief)) as ChapterBrief
      : defaultBrief();
    const fallback = defaultBrief();
    base.scenes = base.scenes?.length ? base.scenes : actsToScenes(base.acts ?? []);
    if (!base.scenes.length) base.scenes = fallback.scenes;
    base.acts = base.acts?.length ? base.acts : [];
    base.cast = base.cast ?? [];
    base.must_include = base.must_include ?? [];
    base.forbidden = base.forbidden ?? [];
    base.expansion = base.expansion ?? "";
    base.word_range = base.word_range?.min ? base.word_range : fallback.word_range;
    setBriefForm(base);
    setMustText((base.must_include ?? []).join("\n"));
    setForbiddenText((base.forbidden ?? []).join("\n"));
    setBriefErr("");
    setBriefEditOpen(true);
  };

  const updateScene = (idx: number, patch: Partial<ChapterBriefScene>) => {
    setBriefForm((f) => f ? { ...f, scenes: (f.scenes ?? []).map((s, i) => (i === idx ? { ...s, ...patch } : s)) } : f);
  };
  const updateCast = (idx: number, patch: Partial<ChapterBrief["cast"][number]>) => {
    setBriefForm((f) => f ? { ...f, cast: f.cast.map((c, i) => (i === idx ? { ...c, ...patch } : c)) } : f);
  };

  const saveBrief = async () => {
    if (!briefForm) return;
    setBriefSaving(true);
    setBriefErr("");
    try {
      const payload: ChapterBrief = {
        ...briefForm,
        // 场次为主载体；acts 清空后由服务端按场次反推，避免旧分幕残留
        acts: [],
        must_include: mustText.split("\n").map((x) => x.trim()).filter(Boolean),
        forbidden: forbiddenText.split("\n").map((x) => x.trim()).filter(Boolean)
      };
      const r = await detailApi.updateBrief(chapterId, payload);
      setDetail((d) => ({ ...d, brief: r.brief }));
      setBriefEditOpen(false);
      setMsg({ kind: "success", text: "本章规格已保存（未重新生成剧情点）。" });
    } catch (e) {
      setBriefErr((e as Error).message);
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBriefSaving(false);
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
      lines: pp.lines ?? [],
      goal: pp.goal ?? "",
      obstacle: pp.obstacle ?? "",
      cost: pp.cost ?? "",
      intensity: pp.intensity ?? 3,
      hook: pp.hook ?? "",
      pov: pp.pov ?? "",
      props: (pp.props ?? []).join("、"),
      where: pp.where ?? ""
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
        lines: (editForm.lines ?? []).length ? editForm.lines : undefined,
        goal: editForm.goal.trim() || undefined,
        obstacle: editForm.obstacle.trim() || undefined,
        cost: editForm.cost.trim() || undefined,
        intensity: Number(editForm.intensity) || undefined,
        hook: editForm.hook.trim() || undefined,
        pov: editForm.pov.trim() || undefined,
        props: editForm.props.split(/[、,，]/).map((x) => x.trim()).filter(Boolean),
        where: editForm.where.trim() || undefined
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
        {ch?.plan && (ch.plan.turn || ch.plan.stakes || ch.plan.hook || ch.plan.info_gap) && (
          <div className="card-sub" style={{ fontSize: 12, lineHeight: 1.7, color: "var(--text-dim)", borderLeft: "2px solid var(--accent)", paddingLeft: 8 }}>
            <div><b style={{ color: "var(--text)" }}>章级骨架</b></div>
            {ch.plan.turn ? <div>局面：{ch.plan.turn}</div> : null}
            {ch.plan.stakes ? (
              <div>
                赌注：
                {ch.plan.stakes.personal ? `个人·${ch.plan.stakes.personal}　` : ""}
                {ch.plan.stakes.relational ? `关系·${ch.plan.stakes.relational}　` : ""}
                {ch.plan.stakes.mainline ? `主线·${ch.plan.stakes.mainline}` : ""}
              </div>
            ) : null}
            {ch.plan.hook ? <div>章末落点：{ch.plan.hook}</div> : null}
            {ch.plan.info_gap ? <div>信息差：{ch.plan.info_gap}</div> : null}
          </div>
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
              <option value="">默认（默认细纲模版）</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <button className="btn" onClick={() => void clickGenerate()} disabled={generating || busyPlan || busyDetail}
            style={{ display: ch?.plan ? "none" : undefined }}
            title="旧版链路：生成策划卡 + 场次 + 剧情点，仅供旧「🤖 成章」使用；新流程请用上方「🧭 章纲与事件」">
            {generating || busyDetail ? "AI 生成中…" : "⚡ 生成旧版细纲（兼容）"}
          </button>
          {detail.plot_points.length > 0 && (detail.plot_points[0]?.status === "draft" || detail.plot_points.some((p) => p.status === "draft")) && (
            <button className="btn green" onClick={confirm} style={{ display: ch?.plan ? "none" : undefined }}>✓ 确认细纲</button>
          )}
          <button className="btn" onClick={() => void addPoint()} style={{ display: ch?.plan ? "none" : undefined }} title="在末尾追加一个剧情点；想插到某点之间，点该剧情点行上的 ＋">＋ 手动加剧情点</button>
          <button className="btn" onClick={openBriefEdit} disabled={generating || busyPlan || busyDetail} style={{ display: ch?.plan ? "none" : undefined }} title="手动编辑本章规格（字数区间/视角/基调/场次/人物/必须写到/禁止）">
            ✏️ 编辑规格
          </button>
          <button className="btn" onClick={openCardEdit} disabled={generating || busyPlan || busyDetail} style={{ display: ch?.plan ? "none" : undefined }} title="编辑本章策划卡（目标/赌注/价值轴/回报/结尾类型/信息差/中点）">
            🧭 编辑策划卡
          </button>
          <button className="btn" onClick={() => void regenerateCard()} disabled={generating || busyPlan || busyDetail} style={{ display: ch?.plan ? "none" : undefined }} title="只重出策划卡，不动剧情点；改完卡再重生成细纲">
            ♻️ 重出策划卡
          </button>
        </div>
      </div>

      {/* 旧策划卡/场次：字段已拆进章级骨架与剧情点，这里不再展示（数据保留给旧成章） */}
      <div style={{ display: "none" }}>

      {detail.brief?.card ? (
        <div className="card">
          <div className="card-title">
            🧭 本章策划卡
            <span style={{ flex: 1 }} />
            <span className="badge faint">{detail.brief.card.value.from} → {detail.brief.card.value.to}</span>
            <button className="btn sm" onClick={openCardEdit} disabled={generating}>✏️ 编辑</button>
          </div>
          <div style={{ display: "grid", gap: 6, fontSize: 13, lineHeight: 1.65 }}>
            <div><b>功能</b>：{detail.brief.card.role || "—"}　<b>即时目标</b>：{detail.brief.card.goal || "—"}</div>
            <div><b>赌注</b>：{[detail.brief.card.stakes.personal, detail.brief.card.stakes.relational, detail.brief.card.stakes.mainline].filter(Boolean).join("；") || "—"}</div>
            <div><b>价值轴</b>：{detail.brief.card.value.from || "?"} → {detail.brief.card.value.to || "?"}</div>
            <div><b>章首钩子</b>：{detail.brief.card.opening_hook.type}｜{detail.brief.card.opening_hook.text || "—"}</div>
            <div><b>读者回报</b>：{detail.brief.card.payoff.length ? detail.brief.card.payoff.join("；") : "—"}</div>
            <div><b>章尾落点</b>：{detail.brief.card.ending.type}｜{detail.brief.card.ending.text || "—"}</div>
            <div><b>对抗力量</b>：{detail.brief.card.opposition.join("、") || "—"}　<b>信息差</b>：{detail.brief.card.info_mode || "—"}</div>
            {detail.brief.card.midpoint ? <div><b>中点反转</b>：{detail.brief.card.midpoint}</div> : null}
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-sub">
            🧭 还没有本章策划卡。生成细纲时会先出一张卡（价值轴/目标/赌注/读者回报/结尾类型/信息差/中点），再按卡拆拍。
            <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => void regenerateCard()} disabled={generating}>现在生成</button>
          </div>
        </div>
      )}

      {detail.brief && (
        <div className="card">
          <div className="card-title">
            📐 本章硬性规格 · 场次
            <span style={{ flex: 1 }} />
            <span className="badge faint">{detail.brief.word_range?.min ?? "?"}–{detail.brief.word_range?.max ?? "?"} 字</span>
            <button className="btn sm" onClick={openBriefEdit} disabled={generating || busyPlan || busyDetail} title="手动编辑本章规格（不影响剧情点）">✏️ 编辑</button>
          </div>
          <div className="card-sub" style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12 }}>
            <span><b>叙事视角</b>：{detail.brief.pov || "（AI 未提供）"}</span>
            <span><b>核心基调</b>：{detail.brief.tone || "（AI 未提供）"}</span>
            {detail.brief.emotional_task ? <span><b>情绪任务</b>：{detail.brief.emotional_task}</span> : null}
            {detail.brief.entry ? <span><b>叙事切口</b>：{detail.brief.entry}</span> : null}
            {detail.brief.ending_image ? <span><b>结尾定格</b>：{detail.brief.ending_image}</span> : null}
          </div>
          {detail.brief.logline ? <div style={{ fontSize: 13, marginBottom: 8 }}>{detail.brief.logline}</div> : null}
          <div style={{ display: "grid", gap: 8, marginBottom: 10 }}>
            {(detail.brief.scenes ?? []).map((s, i) => (
              <div key={i} style={{ fontSize: 13, lineHeight: 1.65, borderLeft: "2px solid var(--border)", paddingLeft: 8 }}>
                <b>第{s.seq}场《{s.name || "未命名"}》</b>
                <span className="badge faint" style={{ marginLeft: 6 }}>{s.mode === "summary" ? "虚写" : "实写"}</span>
                {s.location || s.time ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>地点/时间：{[s.location, s.time].filter(Boolean).join(" · ")}</div> : null}
                {s.cast?.length || s.pov ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>在场/视角：{s.cast?.join("、") || "—"}{s.pov ? `｜跟${s.pov}` : ""}</div> : null}
                {s.spine ? <div>戏眼：{s.spine}</div> : null}
                {s.entrance ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>入场：{s.entrance}</div> : null}
                {s.anchors?.length ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>锚点：{s.anchors.join(" / ")}</div> : null}
                {s.emotion ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>情绪：{s.emotion}</div> : null}
                {s.exit ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>出场：{s.exit}</div> : null}
              </div>
            ))}
            {!(detail.brief.scenes ?? []).length && (detail.brief.acts ?? []).map((a, i) => (
              <div key={`act-${i}`} style={{ fontSize: 13, lineHeight: 1.65, borderLeft: "2px solid var(--border)", paddingLeft: 8 }}>
                <b>{a.name}</b>
                {a.purpose ? <span>：{a.purpose}</span> : null}
                {a.scenes ? <div style={{ color: "var(--text-dim)", fontSize: 12 }}>{a.scenes}</div> : null}
              </div>
            ))}
          </div>
          {(detail.brief.cast ?? []).length > 0 && (
            <div style={{ fontSize: 12, marginBottom: 8 }}>
              <b>出场人物与当前状态</b>
              <div style={{ color: "var(--text-dim)", lineHeight: 1.7 }}>
                {(detail.brief.cast ?? []).map((c, i) => (
                  <span key={i}>
                    {i > 0 ? "；" : ""}
                    <b style={{ color: "var(--text)" }}>{c.name}</b>：{c.state}
                    {c.want ? `（想要：${c.want}）` : ""}
                    {c.style ? `〔${c.style}〕` : ""}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, fontSize: 12 }}>
            <div>
              <b>必须写到</b>
              {(detail.brief.must_include ?? []).length
                ? <ul style={{ margin: "4px 0 0 18px", padding: 0, color: "var(--text-dim)", lineHeight: 1.7 }}>{(detail.brief.must_include ?? []).map((x, i) => <li key={i}>{x}</li>)}</ul>
                : <div style={{ color: "var(--text-faint)" }}>（无）</div>}
            </div>
            <div>
              <b>绝对禁止</b>
              {(detail.brief.forbidden ?? []).length
                ? <ul style={{ margin: "4px 0 0 18px", padding: 0, color: "var(--text-dim)", lineHeight: 1.7 }}>{(detail.brief.forbidden ?? []).map((x, i) => <li key={i}>{x}</li>)}</ul>
                : <div style={{ color: "var(--text-faint)" }}>（无）</div>}
            </div>
          </div>
          {detail.brief.expansion ? (
            <div style={{ fontSize: 12, marginTop: 8, color: "var(--text-dim)" }}><b style={{ color: "var(--text)" }}>扩写策略</b>：{detail.brief.expansion}</div>
          ) : null}
        </div>
      )}

      </div>

      {carried.length > 0 && (
        <div className="notice success">
          🔗 本章承接了上一章的跨章剧情点：
          {carried.map((p) => `【${p.function}】${p.summary}`).join("；")}
        </div>
      )}

      {detail.plot_points.length > 0 && !detail.brief && (
        <div className="notice warn">
          本章细纲是旧版（没有「硬性规格 / 场次」）。可点「✏️ 编辑规格」手工补一套（不影响剧情点），或重新生成本章细纲；规格会自动注入成章提示词。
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
              {pp.act ? <span className="tag mode" title={`属第 ${pp.act} 场（场次表）`}>第{pp.act}场</span> : null}
              {pp.intensity ? <span className="tag mode" title="强度 1–5：4–5 = 强峰（有人被逼到做选择、局面不可逆）">🔥{pp.intensity}</span> : null}
              {pp.mode ? <span className="tag mode" title="写法模式：成章时按细纲方法论套中该模式的规程写（句长/露藏/感官/节奏）">🎚 {pp.mode}</span> : null}
              {(pp.lines?.length ?? 0) > 0 && pp.lines!.map((id) => {
                const sl = storylines.find((x) => x.id === id);
                if (!sl) return null;
                return <span key={id} className={`tag ${sl.kind === "主线" ? "" : "carry"}`} title={`${sl.kind} · 本点推进`}>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>;
              })}
              {pp.carried_from ? <span className="tag carry">承接上一章</span> : null}
              {pp.midpoint ? <span className="tag mode" title="本章中点反转">⏱ 中点</span> : null}
              {pp.payoff ? <span className="tag function" title={`本点兑现的读者回报：${pp.payoff}`}>🎁 回报</span> : null}
              {pp.pov ? <span className="tag carry" title="这一拍跟随的视角人物">👁 {pp.pov}</span> : null}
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
            {(pp.where || (pp.props?.length ?? 0) > 0) && (
              <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                {pp.where ? <div>📍 {pp.where}</div> : null}
                {pp.props?.length ? <div>🧰 {pp.props.join("、")}</div> : null}
              </div>
            )}
            {(pp.goal || pp.obstacle || pp.cost || pp.hook || pp.payoff) && (
              <div className="clash" style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, opacity: 0.75 }}>
                {pp.goal ? <div>🎯 目标：{pp.goal}</div> : null}
                {pp.obstacle ? <div>🛡 阻挡：{pp.obstacle}</div> : null}
                {pp.cost ? <div>💧 代价：{pp.cost}</div> : null}
                {pp.payoff ? <div>🎁 回报：{pp.payoff}</div> : null}
                {pp.hook ? <div>🪝 钩子：{pp.hook}</div> : null}
              </div>
            )}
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
              <span className="label">情节概述（交锋句：谁要什么 → 谁用什么挡 → 谁退谁进 → 局面变成什么；≤100 字）</span>
              <textarea value={editForm.summary} onChange={(e) => setEditForm({ ...editForm, summary: e.target.value })} />
            </label>
            <div className="row">
              <label className="field">
                <span className="label">强度（1–5）</span>
                <input type="number" min={1} max={5} value={editForm.intensity} onChange={(e) => setEditForm({ ...editForm, intensity: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span className="label">这一拍跟谁的视角（群像用；空=主 POV）</span>
                <input type="text" value={editForm.pov} onChange={(e) => setEditForm({ ...editForm, pov: e.target.value })} placeholder="例：卫子夫" />
              </label>
              <label className="field">
                <span className="label">章末钩子（仅最后一拍；威胁/损失/承诺）</span>
                <input type="text" value={editForm.hook} onChange={(e) => setEditForm({ ...editForm, hook: e.target.value })} placeholder="例：她签了字，等于亲手把父亲的旧案翻了出来" />
              </label>
            </div>
            <label className="field">
              <span className="label">目标 goal（这一拍谁的什么诉求）</span>
              <input type="text" value={editForm.goal} onChange={(e) => setEditForm({ ...editForm, goal: e.target.value })} placeholder="例：卫子夫要拖到会签前，逼法务先出书面意见" />
            </label>
            <label className="field">
              <span className="label">阻挡 obstacle（人的主动施压或制度硬约束，不能写"局势复杂"）</span>
              <input type="text" value={editForm.obstacle} onChange={(e) => setEditForm({ ...editForm, obstacle: e.target.value })} placeholder="例：桑弘羊当场把审批流改成「今日不签视为同意」" />
            </label>
            <label className="field">
              <span className="label">代价 cost（这一拍谁付出了什么）</span>
              <input type="text" value={editForm.cost} onChange={(e) => setEditForm({ ...editForm, cost: e.target.value })} placeholder="例：刘据当众丢了代理总裁的面子，三家小厂当晚停产" />
            </label>
            <label className="field">
              <span className="label">地点 where（最小锚点，可空）</span>
              <input type="text" value={editForm.where} onChange={(e) => setEditForm({ ...editForm, where: e.target.value })} placeholder="例：发布会记者区 / 盘山路 / 车内" />
            </label>
            <label className="field">
              <span className="label">物件 props（顿号分隔，0–2 个；必须出现并被使用或改变）</span>
              <input type="text" value={editForm.props} onChange={(e) => setEditForm({ ...editForm, props: e.target.value })} placeholder="例：红绸、话筒、签字页" />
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

      {/* 策划卡编辑弹层 */}
      {cardForm && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 760, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">🧭 编辑本章策划卡</div>
            <div className="row">
              <label className="field">
                <span className="label">本章功能</span>
                <input type="text" value={cardForm.role} placeholder="推进主线 / 人物弧光 / 过渡关系"
                  onChange={(e) => setCardForm({ ...cardForm, role: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">即时目标（可失败的具体一件事）</span>
                <input type="text" value={cardForm.goal}
                  onChange={(e) => setCardForm({ ...cardForm, goal: e.target.value })} />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">价值轴 · 起始</span>
                <input type="text" value={cardForm.value.from} placeholder="信任"
                  onChange={(e) => setCardForm({ ...cardForm, value: { ...cardForm.value, from: e.target.value } })} />
              </label>
              <label className="field">
                <span className="label">价值轴 · 结尾（必须不同）</span>
                <input type="text" value={cardForm.value.to} placeholder="怀疑"
                  onChange={(e) => setCardForm({ ...cardForm, value: { ...cardForm.value, to: e.target.value } })} />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">个人赌注</span>
                <input type="text" value={cardForm.stakes.personal ?? ""}
                  onChange={(e) => setCardForm({ ...cardForm, stakes: { ...cardForm.stakes, personal: e.target.value } })} />
              </label>
              <label className="field">
                <span className="label">关系赌注</span>
                <input type="text" value={cardForm.stakes.relational ?? ""}
                  onChange={(e) => setCardForm({ ...cardForm, stakes: { ...cardForm.stakes, relational: e.target.value } })} />
              </label>
              <label className="field">
                <span className="label">主线赌注</span>
                <input type="text" value={cardForm.stakes.mainline ?? ""}
                  onChange={(e) => setCardForm({ ...cardForm, stakes: { ...cardForm.stakes, mainline: e.target.value } })} />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">章首钩子类型</span>
                <select className="ed-input" value={cardForm.opening_hook.type}
                  onChange={(e) => setCardForm({ ...cardForm, opening_hook: { ...cardForm.opening_hook, type: e.target.value } })}>
                  {["行动中途", "反常现象", "冲突对话", "情绪冲击", "信息悬念"].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="label">章首钩子内容</span>
                <input type="text" value={cardForm.opening_hook.text}
                  onChange={(e) => setCardForm({ ...cardForm, opening_hook: { ...cardForm.opening_hook, text: e.target.value } })} />
              </label>
            </div>
            <label className="field">
              <span className="label">读者回报（每行一条，格式「类型：内容」；类型限 悬念/情绪/认知/关系/人物）</span>
              <textarea value={cardForm.payoff.join("\n")}
                onChange={(e) => setCardForm({ ...cardForm, payoff: e.target.value.split("\n") })} />
            </label>
            <div className="row">
              <label className="field">
                <span className="label">章尾落点类型</span>
                <select className="ed-input" value={cardForm.ending.type}
                  onChange={(e) => setCardForm({ ...cardForm, ending: { ...cardForm.ending, type: e.target.value } })}>
                  {["行动悬崖", "信息悬崖", "平稳收束"].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="label">章尾落点内容</span>
                <input type="text" value={cardForm.ending.text}
                  onChange={(e) => setCardForm({ ...cardForm, ending: { ...cardForm.ending, text: e.target.value } })} />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">信息差模式</span>
                <select className="ed-input" value={cardForm.info_mode}
                  onChange={(e) => setCardForm({ ...cardForm, info_mode: e.target.value })}>
                  <option value="reader_above">reader_above（读者先知）</option>
                  <option value="equal">equal（一起查）</option>
                  <option value="reader_below">reader_below（主角藏着事）</option>
                </select>
              </label>
              <label className="field">
                <span className="label">中点反转（以为 A，结果 B）</span>
                <input type="text" value={cardForm.midpoint}
                  onChange={(e) => setCardForm({ ...cardForm, midpoint: e.target.value })} />
              </label>
            </div>
            <label className="field">
              <span className="label">对抗力量（可多选）</span>
              <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
                {["他人", "环境", "自身", "信息差"].map((t) => (
                  <label key={t} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13 }}>
                    <input type="checkbox" style={{ width: "auto" }} checked={cardForm.opposition.includes(t)}
                      onChange={() => setCardForm((f) => {
                        if (!f) return f;
                        const cur = f.opposition;
                        return { ...f, opposition: cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t] };
                      })} />
                    <span>{t}</span>
                  </label>
                ))}
              </div>
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn" onClick={() => setCardForm(null)}>取消</button>
              <button className="btn primary" onClick={() => void saveCard()} disabled={briefSaving}>{briefSaving ? "保存中…" : "保存策划卡"}</button>
            </div>
          </div>
        </div>
      )}

      {/* 本章规格编辑弹层 */}
      {briefEditOpen && briefForm && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 820, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">✏️ 编辑本章规格 · 第 {ch?.chapter_no} 章</div>
            <div className="card-sub">
              修改只影响本章规格与成章约束，<b>不会重新生成剧情点</b>。字数区间、视角、必须写到/禁止会注入成章提示词。
            </div>
            {briefErr && <div className="notice error" style={{ whiteSpace: "pre-line" }}>{briefErr}</div>}
            <div className="row">
              <label className="field">
                <span className="label">目标字数下限</span>
                <input type="number" min={200} value={briefForm.word_range.min}
                  onChange={(e) => setBriefForm((f) => f ? { ...f, word_range: { ...f.word_range, min: Number(e.target.value) } } : f)} />
              </label>
              <label className="field">
                <span className="label">目标字数上限</span>
                <input type="number" min={300} value={briefForm.word_range.max}
                  onChange={(e) => setBriefForm((f) => f ? { ...f, word_range: { ...f.word_range, max: Number(e.target.value) } } : f)} />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">叙事视角</span>
                <input type="text" value={briefForm.pov} placeholder="如：第三人称有限视角，紧贴主角的感官与心理"
                  onChange={(e) => setBriefForm((f) => f ? { ...f, pov: e.target.value } : f)} />
              </label>
              <label className="field">
                <span className="label">核心基调</span>
                <input type="text" value={briefForm.tone} placeholder="如：压抑、步步紧逼的悬疑感"
                  onChange={(e) => setBriefForm((f) => f ? { ...f, tone: e.target.value } : f)} />
              </label>
            </div>
            <label className="field">
              <span className="label">本章一句话（可选）</span>
              <input type="text" value={briefForm.logline ?? ""}
                onChange={(e) => setBriefForm((f) => f ? { ...f, logline: e.target.value } : f)} />
            </label>
            <label className="field">
              <span className="label">强度曲线（3–8 个 1–5 的整数，逗号分隔；作者自检用，成章不按它分配篇幅）</span>
              <input type="text" value={(briefForm.intensity_curve ?? []).join(",")}
                placeholder="例：2,3,4,3,5"
                onChange={(e) => {
                  const curve = e.target.value.split(/[,，\s]+/).map((x) => Number(x)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 5).slice(0, 8);
                  setBriefForm((f) => f ? { ...f, intensity_curve: curve.length ? curve : undefined } : f);
                }} />
            </label>

            <div className="card-title" style={{ fontSize: 13, marginTop: 8 }}>
              场次（2–4 场；实写/虚写决定篇幅）
              <span style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setBriefForm((f) => f ? { ...f, scenes: [...(f.scenes ?? []), { seq: (f.scenes?.length ?? 0) + 1, name: "", location: "", time: "", cast: [], pov: "", spine: "", entrance: "", anchors: [], emotion: "", exit: "", transition_from_prev: "", mode: "dramatize" }] } : f)}>＋ 场</button>
            </div>
            {(briefForm.scenes ?? []).map((s, i) => (
              <div key={i} className="card" style={{ background: "transparent", border: "1px dashed var(--border)", boxShadow: "none", padding: "8px 10px", marginBottom: 8 }}>
                <div className="row">
                  <label className="field">
                    <span className="label">场名</span>
                    <input type="text" value={s.name} onChange={(e) => updateScene(i, { name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="label">实写 / 虚写</span>
                    <select value={s.mode} onChange={(e) => updateScene(i, { mode: e.target.value as "dramatize" | "summary" })}>
                      <option value="dramatize">实写（展开）</option>
                      <option value="summary">虚写（带过）</option>
                    </select>
                  </label>
                </div>
                <div className="row">
                  <label className="field">
                    <span className="label">地点</span>
                    <input type="text" value={s.location} onChange={(e) => updateScene(i, { location: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="label">时间</span>
                    <input type="text" value={s.time} onChange={(e) => updateScene(i, { time: e.target.value })} />
                  </label>
                </div>
                <div className="row">
                  <label className="field">
                    <span className="label">在场人（顿号/逗号分隔）</span>
                    <input type="text" value={(s.cast ?? []).join("、")}
                      onChange={(e) => updateScene(i, { cast: e.target.value.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean) })} />
                  </label>
                  <label className="field">
                    <span className="label">视角人物</span>
                    <input type="text" value={s.pov} onChange={(e) => updateScene(i, { pov: e.target.value })} />
                  </label>
                </div>
                <label className="field">
                  <span className="label">戏眼（谁要什么 → 谁挡 → 什么变了）</span>
                  <textarea rows={2} value={s.spine} onChange={(e) => updateScene(i, { spine: e.target.value })} />
                </label>
                <label className="field">
                  <span className="label">入场画面（空间里的一个东西/声音 + 站位）</span>
                  <textarea rows={2} value={s.entrance} onChange={(e) => updateScene(i, { entrance: e.target.value })} />
                </label>
                <label className="field">
                  <span className="label">三个锚点（道具/动作/声音，用 / 分隔）</span>
                  <input type="text" value={(s.anchors ?? []).join(" / ")}
                    onChange={(e) => updateScene(i, { anchors: e.target.value.split(/[\/、,，]+/).map((x) => x.trim()).filter(Boolean).slice(0, 4) })} />
                </label>
                <div className="row">
                  <label className="field">
                    <span className="label">情绪轨迹（从什么到什么，靠什么完成）</span>
                    <input type="text" value={s.emotion} onChange={(e) => updateScene(i, { emotion: e.target.value })} />
                  </label>
                <label className="field">
                  <span className="label">出场画面/停在</span>
                  <input type="text" value={s.exit} onChange={(e) => updateScene(i, { exit: e.target.value })} />
                </label>
                </div>
                <label className="field" style={{ marginTop: 6 }}>
                  <span className="label">承接上一场（第 2 场起：上一场留下什么 → 什么触发进入本场 → 如何落入本场；有意突变可注明）</span>
                  <textarea rows={2} value={s.transition_from_prev ?? ""} onChange={(e) => updateScene(i, { transition_from_prev: e.target.value })} />
                </label>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="btn sm danger" onClick={() => setBriefForm((f) => f ? { ...f, scenes: (f.scenes ?? []).filter((_, x) => x !== i) } : f)}>删除该场</button>
                </div>
              </div>
            ))}
            {!(briefForm.scenes ?? []).length && (
              <div className="notice" style={{ fontSize: 12 }}>还没有场次：可点「＋ 场」手工补，或重新生成本章细纲。</div>
            )}

            <div className="card-title" style={{ fontSize: 13, marginTop: 8 }}>
              出场人物与当前状态
              <span style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setBriefForm((f) => f ? { ...f, cast: [...f.cast, { name: "", state: "", want: "", style: "" }] } : f)}>＋ 人物</button>
            </div>
            {briefForm.cast.map((c, i) => (
              <div key={i} className="card" style={{ background: "transparent", border: "1px dashed var(--border)", boxShadow: "none", padding: "8px 10px", marginBottom: 8 }}>
                <div className="row">
                  <label className="field">
                    <span className="label">姓名</span>
                    <input type="text" value={c.name} onChange={(e) => updateCast(i, { name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="label">说话/行为风格</span>
                    <input type="text" value={c.style ?? ""} onChange={(e) => updateCast(i, { style: e.target.value })} />
                  </label>
                </div>
                <label className="field">
                  <span className="label">此刻处境/伤势/隐藏目的</span>
                  <input type="text" value={c.state} onChange={(e) => updateCast(i, { state: e.target.value })} />
                </label>
                <label className="field">
                  <span className="label">本章诉求（可选）</span>
                  <input type="text" value={c.want ?? ""} onChange={(e) => updateCast(i, { want: e.target.value })} />
                </label>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="btn sm danger" onClick={() => setBriefForm((f) => f ? { ...f, cast: f.cast.filter((_, x) => x !== i) } : f)}>删除该人物</button>
                </div>
              </div>
            ))}

            <div className="row">
              <label className="field">
                <span className="label">必须写到（每行一条，2–4 条）</span>
                <textarea rows={4} value={mustText} onChange={(e) => setMustText(e.target.value)}
                  placeholder="例：老鳌的第一句话是问林向北的艇徽还在不在；结尾摄像头红灯亮着" />
              </label>
              <label className="field">
                <span className="label">绝对禁止（每行一条，1–3 条）</span>
                <textarea rows={4} value={forbiddenText} onChange={(e) => setForbiddenText(e.target.value)}
                  placeholder="例：不得透露第二艘船的身份；不得让主角在本章想明白摄像头含义" />
              </label>
            </div>
            <label className="field">
              <span className="label">扩写策略</span>
              <textarea rows={2} value={briefForm.expansion} onChange={(e) => setBriefForm((f) => f ? { ...f, expansion: e.target.value } : f)} />
            </label>
            <label className="field">
              <span className="label">结尾定格画面/悬念</span>
              <input type="text" value={briefForm.ending_image ?? ""} onChange={(e) => setBriefForm((f) => f ? { ...f, ending_image: e.target.value } : f)} />
            </label>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setBriefEditOpen(false)} disabled={briefSaving}>取消</button>
              <button className="btn primary" onClick={() => void saveBrief()} disabled={briefSaving}>
                {briefSaving ? "保存中…" : "保存规格"}
              </button>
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

      {planEditorOpen && ch?.plan && (
        <PlanEditor
          chapter={ch}
          onClose={() => setPlanEditorOpen(false)}
          onSaved={(plan, warnings) => {
            setPlanEditorOpen(false);
            setMsg({ kind: warnings.length ? "warn" : "success", text: `章纲已保存${warnings.length ? `；${warnings.slice(0, 3).join("；")}` : ""}` });
            void load();
          }}
        />
      )}
    </div>
  );
}
