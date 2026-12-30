import { useEffect, useState } from "react";
import { jobsApi, outlineApi, settingsApi, storylineApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import StorylineMini from "./StorylineMini";
import { useJobs, jobBusy, refreshJobs, useJobEndRefresh } from "../hooks/useJobs";
import type { Chapter, OutlineTree, Story, Storyline, SynopsisBeat, Volume } from "../types";
import ChapterFormFields, { chapterFormFrom, chapterFormPayload, type ChapterFormValues } from "./ChapterFormFields";
import { ChapterLockBadge } from "./ChapterLockIcon";

interface VolumeFormValues {
  title: string;
  theme: string;
  summary: string;
  chapterWord: string;
  volumeWord: string;
  chapterCount: string;
}

interface BatchPipelinePreview {
  volume: { id: string; vol_no: number; title: string };
  selected: { id: string; chapter_no: number; title: string; has_content: boolean; settings_locked?: boolean }[];
  skippedLocked: { id: string; chapter_no: number; title: string }[];
}

const BATCH_STAGE_OPTIONS = [
  { value: "outline", label: "章纲" },
  { value: "storyboard", label: "分镜" },
  { value: "prose", label: "正文" },
  { value: "audit", label: "审计" }
] as const;
type BatchStopStage = typeof BATCH_STAGE_OPTIONS[number]["value"];
const BATCH_STAGE_SCOPE: Record<BatchStopStage, string> = {
  outline: "只生成章设定并逐章做 AI 分析（章设定已锁定的章自动跳过）；旧正文、旧分镜保持不动。",
  storyboard: "生成章设定、分析并逐章生成分镜细纲（章设定已锁定的章直接从分镜开始）；旧正文会清理留档，不生成新正文。",
  prose: "生成章纲、分镜并逐章成章（章设定已锁定的章跳过章纲），最后逐章定稿归纳；不开启评分修订。",
  audit: "生成章纲、分镜、逐章成章（章设定已锁定的章跳过章纲），再逐章评分修订（未达标继续），最后逐章定稿归纳。"
};
const BATCH_STAGE_LABEL: Record<BatchStopStage, string> = {
  outline: "章纲", storyboard: "分镜", prose: "正文", audit: "审计"
};

function volumeFormFrom(v: Volume | undefined, includeRange: boolean): VolumeFormValues {
  return {
    title: v?.title ?? "",
    theme: v?.theme ?? "",
    summary: v?.summary ?? "",
    chapterWord: v?.chapter_word_target ? String(v.chapter_word_target) : "3000",
    volumeWord: includeRange && v?.word_target ? String(v.word_target) : "",
    chapterCount: includeRange && v?.chapter_count ? String(v.chapter_count) : ""
  };
}

export default function VolumePanel({
  story,
  tree,
  volumeId,
  onChanged,
  onOpenChapter,
  onOpenEdit
}: {
  story: Story;
  tree: OutlineTree;
  volumeId: string;
  onChanged: () => Promise<void>;
  onOpenChapter: (chapterId: string) => void;
  onOpenEdit?: (chapterId: string) => void;
}) {
  const volumes = tree.volumes ?? [];
  const vol = volumes.find((v) => v.id === volumeId);

  const includeVolumeRange = story.architecture !== "chapters";
  const [form, setForm] = useState<VolumeFormValues>(() => volumeFormFrom(vol, includeVolumeRange));
  /** 卷总纲关键节点（AI 生成后暂存，随「仅保存总纲」写入） */
  const [beats, setBeats] = useState<SynopsisBeat[]>(vol?.synopsis_beats ?? []);
  /** 总纲生成弹层（可填本次想法） */
  const [synthOpen, setSynthOpen] = useState(false);
  const [synthIntent, setSynthIntent] = useState("");
  const [synthBusy, setSynthBusy] = useState(false);
  /** 批量成章弹层/表单 */
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchForm, setBatchForm] = useState<{
    startId: string;
    count: string;
    style: string;
    targetPlot: string;
    specifiedPlot: string;
    stopStage: BatchStopStage;
    instruction: string;
  }>({
    startId: "",
    count: "3",
    style: "",
    targetPlot: "",
    specifiedPlot: "",
    stopStage: "prose",
    instruction: ""
  });
  const [batchStyles, setBatchStyles] = useState<string[]>([]);
  const [batchErr, setBatchErr] = useState("");
  const [batchPreview, setBatchPreview] = useState<BatchPipelinePreview | null>(null);
  const [batchPreviewBusy, setBatchPreviewBusy] = useState(false);
  const [saving, setSaving] = useState<"save" | "regen" | null>(null);
  /** 故事线（本卷聚焦线候选；null=未加载） */
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  useEffect(() => {
    void storylineApi.list(story.id).then((r) => setStorylines(r.storylines)).catch(() => setStorylines([]));
  }, [story.id]);
  // 切卷时重置表单
  useEffect(() => {
    setForm(volumeFormFrom(vol, includeVolumeRange));
    setBeats(vol?.synopsis_beats ?? []);
    setSelectedChapterIds(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol?.id]);
  const jobs = useJobs();
  // 批量弹层内实时预检：显示将重写哪些未锁定章、哪些锁定章会跳过
  useEffect(() => {
    if (!batchOpen || !vol || !batchForm.startId) { setBatchPreview(null); return; }
    const n = Math.round(Number(batchForm.count));
    if (!Number.isFinite(n) || n < 1 || n > 50) { setBatchPreview(null); return; }
    let cancelled = false;
    setBatchPreviewBusy(true);
    setBatchErr("");
    fetch("/api/writer/batch/pipeline/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storyId: story.id, volumeId: vol.id, startChapterId: batchForm.startId, count: n })
    })
      .then(async (res) => {
        const d = await res.json().catch(() => ({})) as BatchPipelinePreview & { error?: string };
        if (!res.ok) throw new Error(d.error ?? "预检失败");
        if (!cancelled) setBatchPreview({ volume: d.volume, selected: d.selected, skippedLocked: d.skippedLocked });
      })
      .catch((e) => {
        if (!cancelled) { setBatchPreview(null); setBatchErr((e as Error).message || "预检失败"); }
      })
      .finally(() => { if (!cancelled) setBatchPreviewBusy(false); });
    return () => { cancelled = true; };
  }, [batchOpen, vol?.id, batchForm.startId, batchForm.count, story.id]);
  // 本批所选章节章设定全部锁定时，章纲阶段无事可做：切到分镜（服务端另有拦截兜底）
  useEffect(() => {
    if (!batchOpen) return;
    if (batchForm.stopStage !== "outline") return;
    if (batchPreview && batchPreview.selected.length > 0 && batchPreview.selected.every((c) => c.settings_locked)) {
      setBatchForm((f) => ({ ...f, stopStage: "storyboard" }));
    }
  }, [batchOpen, batchForm.stopStage, batchPreview]);
  const busyPlan = jobBusy(jobs, { storyId: story.id }); // 同故事规划类任务在跑
  const busyThisVol = jobBusy(jobs, { storyId: story.id, volumeId: vol?.id ?? "" }); // 本卷任务在跑
  const [msg, setMsg] = useState<{ kind: "info" | "error" | "success" | "warn"; text: string } | null>(null);
  useJobEndRefresh(
    jobs.some((j) => j.kind === "batch_writer" && j.storyId === story.id && (!j.volumeId || j.volumeId === vol?.id)),
    async () => {
      await onChanged();
      setMsg({ kind: "info", text: "批量成章任务已结束，本卷已刷新；过程与结果可在顶部工作状态栏查看。" });
    }
  );
  const [askOpen, setAskOpen] = useState(false);
  const [regenIntent, setRegenIntent] = useState<string | undefined>(undefined);
  // 生成前问答总开关（默认开）
  const [planAsk, setPlanAsk] = useState(true);
  useEffect(() => { void settingsApi.get().then((s) => setPlanAsk(s.planAsk !== false)).catch(() => { /* ignore */ }); }, []);
  /** 点「重生成卷章目」：本卷已有旧章先确认作废 → 问答开着弹问答、关着直接重生成 */
  const clickRegen = async () => {
    const hasOldChapters = (vol?.chapters.length ?? 0) > 0;
    const preservedChapters = (vol?.chapters ?? []).filter((c) => c.locked || c.settings_locked).length;
    if (hasOldChapters && !window.confirm(
      "重新生成卷章目会把本卷未锁定的现有章节作废" +
      (preservedChapters > 0 ? `（${preservedChapters} 章为 🔒 正文锁 / 🔒 章设定锁，会保留、不重写）` : "") + "。\n\n" +
      "· 章级便签（灵感）将提升到故事级，不会丢失（卷级便签保留）\n" +
      "· 被作废旧章的伏笔、角色经历将删除（随旧章剧情作废）\n" +
      "· 旧正文/细纲仍留档可回滚\n\n" +
      "确定重新生成本卷章目？"
    )) return;
    let ask = true;
    try { const s = await settingsApi.get(); ask = s.planAsk !== false; setPlanAsk(ask); } catch { /* 保持现状 */ }
    if (ask) setAskOpen(true);
    else { setRegenIntent(undefined); void save("regen"); }
  };
  /** 批量删除勾选：当前卷勾选的章 id */
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [editingChapter, setEditingChapter] = useState<Chapter | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<ChapterFormValues & { goEdit: boolean; insertBefore: string }>({
    ...chapterFormFrom(),
    goEdit: false,
    insertBefore: ""
  });
  const [editForm, setEditForm] = useState<ChapterFormValues>(chapterFormFrom());

  if (!vol) return <div className="empty">卷不存在，请返回大纲总览。</div>;

  const chapters = vol.chapters ?? [];
  const isFirstVol = vol.vol_no === 1;
  const summaryChars = form.summary.trim().length;
  const batchStage = batchForm.stopStage;
  const batchStageLabel = BATCH_STAGE_LABEL[batchStage];
  const batchStageScope = BATCH_STAGE_SCOPE[batchStage];
  const batchStageIndex = BATCH_STAGE_OPTIONS.findIndex((o) => o.value === batchStage);
  const batchWritesProse = batchStage === "prose" || batchStage === "audit";
  const batchContentCount = batchPreview?.selected.filter((c) => c.has_content).length ?? 0;
  const batchSettingsLocked = batchPreview?.selected.filter((c) => c.settings_locked) ?? [];
  const batchAllSettingsLocked = Boolean(batchPreview && batchPreview.selected.length > 0 && batchSettingsLocked.length === batchPreview.selected.length);
  const batchJob = jobs.find((j) => j.storyId === story.id && j.kind === "batch_writer");
  const batchRunning = batchBusy || Boolean(batchJob);
  const batchProgressText = batchJob?.progress
    ? `${batchJob.label}（${batchJob.progress.current}/${batchJob.progress.total}）`
    : batchJob?.label;
  const chaptersUpdatedAt = chapters.reduce((m, c) => Math.max(m, c.updated_at ?? 0), 0);
  /** 总纲保存时间晚于章节 → 章节概要可能没跟上 */
  const synopsisNewer = !!vol.updated_at && chapters.length > 0 && vol.updated_at > chaptersUpdatedAt;

  const save = async (mode: "save" | "regen") => {
    setSaving(mode);
    setMsg(null);
    try {
      const cw = Number(form.chapterWord);
      const vw = Math.round(Number(form.volumeWord));
      const cc = Math.round(Number(form.chapterCount));
      await outlineApi.updateVolume(vol.id, {
        title: form.title,
        theme: form.theme,
        summary: form.summary,
        chapter_word_target: Number.isFinite(cw) && cw > 0 ? cw : undefined,
        word_target: includeVolumeRange && form.volumeWord.trim() && Number.isFinite(vw) && vw > 0 ? vw : undefined,
        chapter_count: includeVolumeRange && form.chapterCount.trim() && Number.isFinite(cc) && cc > 0 ? cc : undefined,
        synopsis_beats: beats.length ? beats : undefined
      });
      if (mode === "regen") {
        const r = await outlineApi.regenerateVolume(vol.id, regenIntent);
        setMsg({
          kind: "success",
          text: `第 ${r.result.vol_no} 卷章目已按你的想法与修改后的卷总纲生成（${r.result.chapters_count} 章）。当前为草稿：可直接修改单章；到章节页按章设定生成剧情点细纲。`
        });
      } else {
        setMsg({ kind: "success", text: "卷总纲已保存。" });
      }
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setSaving(null);
    }
  };

  /** 生成详细卷总纲：只填入编辑框，不自动保存 */
  const runSynopsis = async () => {
    setSynthBusy(true);
    setMsg(null);
    try {
      const r = await outlineApi.generateVolumeSynopsis(vol.id, synthIntent, "detailed");
      setForm((f) => ({ ...f, theme: r.result.theme || f.theme, summary: r.result.synopsis }));
      setBeats(r.result.beats ?? []);
      setSynthOpen(false);
      setSynthIntent("");
      setMsg({
        kind: "info",
        text: `已生成 ${r.result.chars} 字详细总纲、${r.result.beats.length} 个关键节点。内容只填入编辑框、尚未保存——确认后点「仅保存总纲」；要按新总纲展开章节请点「重生成卷章目」。`
      });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setSynthBusy(false);
    }
  };

  /** 打开批量成章弹层：起始章默认本卷第一个未锁定章 */
  const openBatch = () => {
    const firstUnlocked = chapters.find((c) => !c.locked)?.id ?? chapters[0]?.id ?? "";
    setBatchForm((f) => ({ ...f, startId: firstUnlocked, style: story.default_style ?? "", stopStage: "prose" }));
    setBatchErr("");
    setBatchPreview(null);
    setBatchOpen(true);
    // 文风：与单章编辑器同一套数据源
    void fetch("/api/styles/templates").then((r) => r.json())
      .then((d) => setBatchStyles(d.templates ?? []))
      .catch(() => setBatchStyles([]));
  };

  /** 启动批量流水线（后台运行，过程看顶部工作过程全屏弹窗） */
  const startBatch = async () => {
    const n = Math.round(Number(batchForm.count));
    if (!batchForm.startId) { setMsg({ kind: "error", text: "请选择起始章。" }); return; }
    if (!Number.isFinite(n) || n < 1 || n > 50) { setMsg({ kind: "error", text: "生成章数需为 1–50 的整数。" }); return; }
    const selected = batchPreview?.selected.length ?? n;
    const skip = batchPreview?.skippedLocked.length ?? 0;
    const settingsLockedCount = batchSettingsLocked.length;
    const names = batchPreview?.selected.slice(0, 10).map((c) => "第 " + c.chapter_no + " 章").join("、") || "本批未锁定章节";
    const chosen = names + (selected > 10 ? " 等" : "");
    const stage = batchForm.stopStage;
    const stageLabel = BATCH_STAGE_LABEL[stage];
    const scope = BATCH_STAGE_SCOPE[stage];
    if (!window.confirm(
      "将执行到「" + stageLabel + "」阶段：" + scope + "\n\n"
      + "本批处理 " + selected + " 个未锁定章节；"
      + (skip ? "正文锁章节 " + skip + " 个将跳过且不修改；" : "")
      + (settingsLockedCount ? "其中 " + settingsLockedCount + " 章章设定已锁定（不改写章设定、不做 AI 分析）；" : "")
      + "目标章节：" + chosen + "。"
      + "\n旧内容按所选阶段自动留档。"
      + "\n\n确定开始批量成章？"
    )) return;
    setBatchBusy(true);
    setBatchErr("");
    setMsg(null);
    try {
      const res = await fetch("/api/writer/batch/pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyId: story.id,
          volumeId: vol.id,
          startChapterId: batchForm.startId,
          count: n,
          targetPlot: batchForm.targetPlot,
          specifiedPlot: batchForm.specifiedPlot,
          stopStage: stage,
          style: batchForm.style || undefined,
          instruction: batchForm.instruction
        })
      });
      const d = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(d.error ?? "启动批量成章失败");
      setBatchOpen(false);
      setMsg({ kind: "info", text: "批量成章已启动（后台运行，执行到「" + stageLabel + "」阶段，正文锁章节已跳过）。过程与每章结果见顶部工作状态栏；完成后会自动刷新本卷。" });
      refreshJobs();
    } catch (e) {
      setBatchErr((e as Error).message || "启动批量成章失败");
    } finally {
      setBatchBusy(false);
    }
  };

  /** 请求中断批量（立即取消当前 AI 请求，已生成内容按步骤保留） */
  const stopBatch = async () => {
    if (!batchJob) return;
    try {
      await jobsApi.abort(batchJob.id);
      refreshJobs();
      setMsg({ kind: "info", text: "已请求中断批量成章；当前进行中的 AI 请求会立即取消。" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const openChapterEdit = (ch: Chapter) => {
    setEditingChapter(ch);
    setEditForm(chapterFormFrom(ch));
  };

  const openCreateChapter = () => {
    setCreateForm({
      ...chapterFormFrom({ word_target: vol?.chapter_word_target || 3000 }),
      goEdit: false,
      insertBefore: ""
    });
    setCreateOpen(true);
  };

  const saveChapter = async () => {
    if (!editingChapter) return;
    try {
      const p = chapterFormPayload(editForm);
      await outlineApi.updateChapter(editingChapter.id, {
        settings_locked: editForm.settingsLocked,
        title: p.title || editingChapter.title,
        summary: p.summary,
        attributes: p.attributes,
        word_target: p.word_target || 3000,
        reader_emotion: p.reader_emotion,
        emotion_level: p.emotion_level,
        emotion_arc: p.emotion_arc,
        beat_role: p.beat_role,
        intensity: p.intensity,
        value_from: p.value_from,
        value_to: p.value_to,
        turn: p.turn,
        cost: p.cost,
        conflict_form: p.conflict_form,
        hook: p.hook
      });
      setEditingChapter(null);
      setMsg({ kind: "success", text: "章节已保存。" });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const toggleChapterSelect = (id: string) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const selectAllChapters = () => {
    setSelectedChapterIds(new Set(chapters.map((c) => c.id)));
  };
  const clearChapterSelect = () => setSelectedChapterIds(new Set());

  /** 批量删除选中章节：同单章语义（目录留档、便签提升、伏笔搁置） */
  const removeSelectedChapters = async () => {
    const sel = chapters.filter((c) => selectedChapterIds.has(c.id));
    if (sel.length === 0) return;
    const preview = sel.slice(0, 8).map((c) => `第${c.chapter_no}章${c.title ? "《" + c.title + "》" : ""}`).join("、");
    const more = sel.length > 8 ? `…等 ${sel.length} 章` : "";
    const lockedOnes = sel.filter((c) => c.locked || c.settings_locked);
    if (lockedOnes.length > 0 && !window.confirm(
      `选中的章节里有 ${lockedOnes.length} 章已加锁（🔒 正文锁 / 🔒 章设定锁）：${lockedOnes.slice(0, 5).map((c) => `第${c.chapter_no}章《${c.title || "未命名"}》`).join("、")}${lockedOnes.length > 5 ? "…" : ""}。\n\n锁定章通常是不该动的；确定连同它们一起删除？`
    )) return;
    if (!window.confirm(
      `确定删除选中的 ${sel.length} 章？\n\n${preview}${more}\n\n将一并删除这些章的相关数据：\n· 章目录整体留档（正文/细纲可找回）\n· 埋设于这些章的伏笔整条删除；其他伏笔中「呼应于这些章」的记录删除\n· 这些章的角色经历、故事线节点、待确认伏笔候选清除\n· 章下便签移到故事级（保留）\n· 删除前会自动快照故事级数据（archive/chapter-delete-时间）\n\n之后卷内章号会按顺序显示。`
    )) return;
    setBatchDeleting(true);
    setMsg(null);
    try {
      const r = await outlineApi.batchDeleteChapters(story.id, sel.map((c) => c.id));
      const extras = [
        r.notesMoved > 0 ? `${r.notesMoved} 张便签移至故事级` : "",
        r.foreshadowsRemoved > 0 ? `${r.foreshadowsRemoved} 个伏笔已删除` : "",
        r.foreshadowRepliesRemoved > 0 ? `${r.foreshadowRepliesRemoved} 条呼应及时清理` : "",
        r.characterEventsRemoved > 0 ? `${r.characterEventsRemoved} 条角色经历已删` : "",
        r.storylineEventsRemoved > 0 ? `${r.storylineEventsRemoved} 个故事线节点已删` : "",
        r.pendingRemoved > 0 ? `${r.pendingRemoved} 条待确认候选已删` : "",
        r.failed.length ? `${r.failed.length} 章失败` : ""
      ].filter(Boolean).join("；");
      const emptyLine = r.storylinesNowEmpty?.length
        ? `\n提示：${r.storylinesNowEmpty.length} 条故事线删除后已无事件节点（线定义保留，可在「故事线」里手动删除）。`
        : "";
      setMsg({
        kind: r.failed.length ? "warn" : "success",
        text: `已删除 ${r.deleted.length} 章（目录已留档）${extras ? "。" + extras : ""}` + emptyLine +
          (r.failed.length ? `\n失败：${r.failed.map((f) => f.id).join("、")}` : "")
      });
      setSelectedChapterIds(new Set());
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBatchDeleting(false);
    }
  };

  const removeChapter = async (ch: Chapter) => {
    const label = `第${ch.chapter_no}章${ch.title ? "《" + ch.title + "》" : ""}`;
    if ((ch.locked || ch.settings_locked) && !window.confirm(`${label} 已加锁（🔒 正文锁 / 🔒 章设定锁）。\n\n锁定章通常是不该动的；确定删除？`)) return;
    if (!window.confirm(`删除章节 ${label}？\n\n章目录会整体留档（正文/细纲可找回）；\n该章埋设的伏笔将整条删除，其他伏笔中「呼应于该章」的记录删除；\n该章的角色经历、故事线节点、待确认伏笔候选清除；章下便签移到故事级；\n删除前自动快照故事级数据（archive/chapter-delete-时间）。`)) return;
    try {
      const r = await outlineApi.deleteChapter(ch.id);
      const extras = [
        r.notesMoved > 0 ? `${r.notesMoved} 张便签移至故事级` : "",
        r.foreshadowsRemoved > 0 ? `${r.foreshadowsRemoved} 个伏笔已删除` : "",
        r.foreshadowRepliesRemoved > 0 ? `${r.foreshadowRepliesRemoved} 条呼应及时清理` : "",
        r.characterEventsRemoved > 0 ? `${r.characterEventsRemoved} 条角色经历已删` : "",
        r.storylineEventsRemoved > 0 ? `${r.storylineEventsRemoved} 个故事线节点已删` : "",
        r.pendingRemoved > 0 ? `${r.pendingRemoved} 条待确认候选已删` : ""
      ].filter(Boolean).join("；");
      setMsg({ kind: "success", text: `已删除 ${label}（目录已留档）${extras ? "。" + extras : ""}` });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const createChapter = async () => {
    const p = chapterFormPayload(createForm);
    if (!p.title.trim()) { setMsg({ kind: "error", text: "请填写章名" }); return; }
    try {
      const r = await outlineApi.addChapter(story.id, {
        volumeId: vol.id,
        title: p.title,
        attributes: p.attributes,
        summary: p.summary,
        word_target: p.word_target || vol.chapter_word_target || undefined,
        reader_emotion: p.reader_emotion,
        emotion_level: p.emotion_level,
        emotion_arc: p.emotion_arc,
        beat_role: p.beat_role,
        intensity: p.intensity,
        value_from: p.value_from,
        value_to: p.value_to,
        turn: p.turn,
        cost: p.cost,
        conflict_form: p.conflict_form,
        hook: p.hook,
        before_chapter_no: createForm.insertBefore ? Number(createForm.insertBefore) : undefined
      });
      setCreateOpen(false);
      setCreateForm({ ...chapterFormFrom(), goEdit: false, insertBefore: "" });
      setMsg({ kind: "success", text: `已新建章节：${p.title}（第 ${r.chapter.chapter_no} 章）` });
      await onChanged();
      if (createForm.goEdit && onOpenEdit) onOpenEdit(r.chapter.id);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const removeVolume = async () => {
    const label = `第 ${vol.vol_no} 卷${vol.title ? "《" + vol.title + "》" : ""}`;
    const chapterCount = vol.chapters.length;
    const lastNote = chapterCount === 0 ? "" : `（含 ${chapterCount} 章）`;
    if (!window.confirm(`删除 ${label} 整卷${lastNote}？\n\n整卷目录会留档（各章正文/细纲可找回）；卷级与卷内章便签将移到故事级；未回收的伏笔标记为「搁置」；若这是最后一卷，故事将回到「可生成大纲」状态。`)) return;
    try {
      const r = await outlineApi.deleteVolume(vol.id);
      const extras = [
        typeof r.notesMoved === "number" && r.notesMoved > 0 ? `${r.notesMoved} 张便签移至故事级` : "",
        typeof r.foreshadowsShelved === "number" && r.foreshadowsShelved > 0 ? `${r.foreshadowsShelved} 个伏笔已搁置` : ""
      ].filter(Boolean).join("；");
      setMsg({ kind: "success", text: `已删除 ${label}（目录已留档）${extras ? "。" + extras : ""}` });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  return (
    <div>
      {msg && <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line" }}>{msg.text}</div>}

      {synthOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 640, maxWidth: "94vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">🧠 AI 生成卷总纲 · 第 {vol.vol_no} 卷《{vol.title || "未命名"}》</div>
            <div className="card-sub">
              会按故事设定、上一卷既成事实、本卷主题与故事线，写一版 2000–3500 字的详细剧情梗概（含 8–15 个关键节点）。
              {chapters.length > 0 ? "本卷已有章节：AI 会以既成事实为准整理，不改动章节本身。" : ""}
              结果只填入编辑框，不会自动保存，可先看再改。
            </div>
            <label className="field">
              <span className="label">本次想法（可选：本卷必须发生 / 必须避免 / 想突出谁）</span>
              <textarea
                value={synthIntent}
                onChange={(e) => setSynthIntent(e.target.value)}
                placeholder="例：本卷要让长孙主动查到酒驾报告，但绝不能公开；李泰不能降智；卷末必须落在李治接班的那一刻。"
                style={{ minHeight: 90 }}
              />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setSynthOpen(false)} disabled={synthBusy}>取消</button>
              <button className="btn primary" onClick={() => void runSynopsis()} disabled={synthBusy}>
                {synthBusy ? "AI 写作中（约 1–2 分钟）…" : "开始生成"}
              </button>
            </div>
          </div>
        </div>
      )}

      {askOpen && (
        <PlanAskModal
          storyId={story.id}
          kind="volume"
          volumeId={vol.id}
          title="本卷章目"
          onDone={(intent) => {
            setAskOpen(false);
            setRegenIntent(intent ?? undefined);
            void save("regen");
          }}
          onClose={() => setAskOpen(false)}
        />
      )}

      <div className="card">
        <div className="card-title">
          <span>第 {vol.vol_no} 卷 · 卷总纲</span>
          {chapters.length > 0 && (
            <span className={`badge ${vol.status === "confirmed" ? "confirmed" : "draft"}`}>
              {vol.status === "confirmed" ? "已确认" : "草稿"}
            </span>
          )}
          <span style={{ flex: 1 }} />
          <button
            className="btn sm danger"
            title="删除整卷（目录留档可回滚；便签提升故事级；未收伏笔搁置）"
            onClick={() => void removeVolume()}
          >🗑 删除本卷</button>
        </div>
        <div className="card-sub">
          {isFirstVol
            ? "本卷是全书第一卷：第一章开篇紧凑、信息量大；最后一章收尾迅速、不拖泥带水。"
            : "本卷是后续卷：开篇承接上一卷，卷内完成一个完整故事（起承转合闭环），卷末给下一卷留钩子。"}
          <br />
          编辑卷名 / 卷主题 / 卷总纲（本卷剧情梗概）：新卷先点「重生成卷章目」展开章节，再到章节页按章设定生成剧情点细纲。
          <br />
          可选填「本卷总目标字数」「本卷计划章数」（留空=AI 按卷规模自定）；每卷章号独立，本卷从第 1 章起。
        </div>

        <label className="field">
          <span className="label">卷名</span>
          <input className="ed-input" type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：风起云涌" />
        </label>
        <details style={{ marginBottom: 6 }}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>
            高级：篇幅与章数（可选；不填则按现有章/默认 3000 字）
          </summary>
          <label className="field" style={{ marginTop: 8 }}>
            <span className="label">本卷章节默认字数（每章目标）</span>
            <input className="ed-input" type="number" min={500} step={100} value={form.chapterWord} onChange={(e) => setForm({ ...form, chapterWord: e.target.value })} placeholder="3000" />
          </label>
          {includeVolumeRange && (
            <div className="row">
              <label className="field">
                <span className="label">本卷总目标字数（可选）</span>
                <input className="ed-input" type="number" min={1000} step={1000} value={form.volumeWord} onChange={(e) => setForm({ ...form, volumeWord: e.target.value })} placeholder="留空 = 不设" />
              </label>
              <label className="field">
                <span className="label">本卷计划章数（可选）</span>
                <input className="ed-input" type="number" min={1} max={80} value={form.chapterCount} onChange={(e) => setForm({ ...form, chapterCount: e.target.value })} placeholder="留空 = AI 按卷规模自定" />
              </label>
            </div>
          )}
        </details>
        <label className="field">
          <span className="label">卷主题（完成哪个故事阶段）</span>
          <input className="ed-input" type="text" value={form.theme} onChange={(e) => setForm({ ...form, theme: e.target.value })} placeholder="例如：主角入世历练，结识伙伴" />
        </label>
        <label className="field">
          <span className="label">📖 卷总纲（本卷剧情梗概，AI 以此为据展开章节）</span>
          <textarea
            className="ed-input"
            rows={16}
            value={form.summary}
            onChange={(e) => setForm({ ...form, summary: e.target.value })}
            style={{ minHeight: 260, lineHeight: 1.7 }}
          />
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 4, fontSize: 12, color: summaryChars > 0 && summaryChars < 800 ? "var(--accent)" : "var(--text-faint)" }}>
            <span>
              {summaryChars ? `当前 ${summaryChars} 字` : "尚未填写"} · 建议 2000–3500 字
            </span>
            {summaryChars > 0 && summaryChars < 800 ? <span>（偏薄：后续章节容易写空）</span> : null}
            <span style={{ flex: 1 }} />
            {synopsisNewer ? <span style={{ color: "var(--accent)" }}>⚠ 总纲已更新，章节概要可能未跟上</span> : null}
          </div>
        </label>
        {story.mode !== "simple" && (
          <div className="card" style={{ background: "transparent", border: "1px dashed var(--border)", boxShadow: "none", padding: "10px 12px", marginBottom: 4 }}>
            <div className="card-title" style={{ fontSize: 13, marginBottom: 6 }}>🧵 本卷故事线（剧情点细纲按线推演；贯穿主线默认覆盖本卷）</div>
            <StorylineMini storyId={story.id} volumeNo={vol.vol_no} />
          </div>
        )}
        {beats.length > 0 && (
          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--text-dim)" }}>
              🧩 本卷关键节点（{beats.length} 个 · 后续章节将逐条覆盖）
            </summary>
            <ol style={{ margin: "8px 0 0 20px", padding: 0, fontSize: 13, lineHeight: 1.7, color: "var(--text-dim)" }}>
              {beats.map((b) => (
                <li key={`${b.seq}-${b.title}`}>
                  <b>{b.title}</b>：{b.event}
                  {b.turn ? `　→ ${b.turn}` : ""}
                  {b.cost ? `　（代价：${b.cost}）` : ""}
                  {b.chapter_hint ? `　· 约第 ${b.chapter_hint} 章` : ""}
                </li>
              ))}
            </ol>
          </details>
        )}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => save("save")} disabled={saving !== null || synthBusy}>
            {saving === "save" ? "保存中…" : "仅保存总纲"}
          </button>
          <button
            className="btn"
            onClick={() => setSynthOpen(true)}
            disabled={saving !== null || synthBusy || busyPlan || busyThisVol}
            title={busyPlan || busyThisVol ? "有 AI 任务正在进行中，请等待完成后再生成" : "AI 按故事设定、上一卷既成事实与本卷方向，写一版 2000–3500 字的详细卷总纲；只填入编辑框，不自动保存"}
          >
            {synthBusy ? "AI 正在写总纲…" : "🧠 AI 生成卷总纲"}
          </button>
          <button className="btn" onClick={() => void clickRegen()} disabled={saving !== null || synthBusy || busyPlan || busyThisVol} title="按本卷总纲重生成章目（会作废旧章节/剧情点，留档可回滚）">
            {saving === "regen" || busyThisVol ? "AI 生成中…" : "⚡ 重生成卷章目"}
          </button>
        </div>
      </div>

      {batchRunning && (
        <div className="notice info" style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          <span className="spinner" />
          <div style={{ flex: 1 }}>
            {batchProgressText ?? "批量成章启动中…"}
            <div style={{ fontSize: 12, marginTop: 4 }}>
              任务在服务端串行执行；点击顶部工作状态栏可展开全部步骤、等待/完成/失败状态与思考/正文过程。完成后自动刷新本卷。
            </div>
          </div>
          <button className="btn sm" onClick={() => void stopBatch()} disabled={Boolean(batchJob?.aborting)}>
            {batchJob?.aborting ? "中断中…" : "⏹ 中断"}
          </button>
        </div>
      )}

      {chapters.length === 0 ? (
        <div className="card">
          <div className="card-title">
            本卷章节
            <span style={{ flex: 1 }} />
            <button className="btn sm primary" onClick={openCreateChapter}>＋ 手动新建章节</button>
          </div>
          <div className="empty">
            本卷尚未展开章节。先点「⚡ 重生成卷章目」按总纲展开章节；每章的剧情点细纲请进章节页按章设定生成，也可手动新建章节。
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-title">
            本卷章节（第 {vol.chapter_from}–{vol.chapter_to} 章 · {chapters.length} 章）
            <span style={{ flex: 1 }} />
            <button
              className="btn sm"
              onClick={openBatch}
              disabled={batchRunning || busyPlan || busyThisVol}
              title="按严格顺序批量生成：章设定 → 章设定分析 → 分镜细纲 → 成章；可逐章评分修订与定稿归纳；正文锁章节跳过，章设定锁章节跳过章纲"
            >🖊 批量成章</button>
            <button className="btn sm primary" onClick={openCreateChapter}>＋ 手动新建章节</button>
          </div>
          {chapters.length > 0 && (
            <div className="batch-del-bar" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }} title="勾选 / 取消本卷全部章节">
                <input
                  type="checkbox"
                  checked={selectedChapterIds.size > 0 && selectedChapterIds.size >= chapters.length}
                  ref={(el) => { if (el) el.indeterminate = selectedChapterIds.size > 0 && selectedChapterIds.size < chapters.length; }}
                  onChange={(e) => { if (e.target.checked) selectAllChapters(); else clearChapterSelect(); }}
                />
                全选（已选 {selectedChapterIds.size}/{chapters.length}）
              </label>
              <button
                className="btn sm danger"
                disabled={selectedChapterIds.size === 0 || batchDeleting || batchRunning || busyPlan || busyThisVol}
                onClick={() => void removeSelectedChapters()}
                title="删除选中的章节（目录留档可回滚）"
              >{batchDeleting ? "删除中…" : `🗑 删除选中${selectedChapterIds.size ? `（${selectedChapterIds.size}）` : ""}`}</button>
              {selectedChapterIds.size > 0 && (
                <button className="btn sm ghost" disabled={batchDeleting} onClick={clearChapterSelect}>取消选择</button>
              )}
            </div>
          )}
          {chapters.some((c) => c.reader_emotion || c.emotion_level || c.emotion_arc) && (
            <div style={{ marginBottom: 10, padding: "8px 10px", border: "1px dashed var(--border)", borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>📈 本卷读者情绪节拍（1–10）</div>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-end", overflowX: "auto", paddingBottom: 2 }}>
                {chapters.map((c) => {
                  const lvl = Math.max(0, Math.min(10, Number(c.emotion_level) || 0));
                  return (
                    <div
                      key={c.id}
                      style={{ minWidth: 42, textAlign: "center", flex: "0 0 auto" }}
                      title={`第${c.chapter_no}章${c.title ? `《${c.title}》` : ""}：${c.reader_emotion || "未填情绪"}${lvl ? `（${lvl}/10）` : ""}${c.emotion_arc ? `｜${c.emotion_arc}` : ""}`}
                    >
                      <div style={{ height: 76, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                        <div style={{ width: 18, height: lvl ? `${lvl * 7}px` : 4, background: lvl ? "var(--accent)" : "var(--border)", opacity: lvl ? 0.8 : 0.6, borderRadius: 4 }} />
                      </div>
                      <div style={{ fontSize: 10, color: "var(--text-faint)" }}>{c.chapter_no}</div>
                      <div style={{ fontSize: 10, color: "var(--text-dim)", whiteSpace: "nowrap" }}>{c.reader_emotion || "—"}</div>
                    </div>
                  );
                })}
              </div>
              <div className="card-sub" style={{ marginTop: 4, fontSize: 11 }}>柱高 = 情绪强度；悬停看情绪走向。点章节「编辑」修改读者情绪 / 强度 / 走向。</div>
            </div>
          )}
          {chapters.length > 0 && !chapters.some((c) => c.reader_emotion || c.emotion_level || c.emotion_arc) && (
            <div className="card-sub" style={{ marginBottom: 8 }}>
              📈 还没有章节填写读者情绪。点章节「编辑」可填读者情绪 / 情绪强度（1–10）/ 情绪走向；新生成的卷章目会由 AI 自动带上。
            </div>
          )}
          {chapters.map((ch) => (
            <div
              key={ch.id}
              className="chapter-card card"
              style={{ marginBottom: 10, cursor: "pointer", ...(selectedChapterIds.has(ch.id) ? { borderColor: "var(--red)", background: "var(--red-soft)" } : {}) }}
              onClick={() => onOpenChapter(ch.id)}
            >
              <div className="head">
                <input
                  type="checkbox"
                  checked={selectedChapterIds.has(ch.id)}
                  onChange={(e) => { e.stopPropagation(); toggleChapterSelect(ch.id); }}
                  onClick={(e) => e.stopPropagation()}
                  title="勾选后可批量删除"
                  style={{ flexShrink: 0 }}
                />
                <span className="ch-no">第 {ch.chapter_no} 章</span>
                <span className="ch-title">{ch.title || "未命名章"}</span>
                <span className={`badge ${ch.status}`}>{ch.status === "confirmed" ? "已确认" : "草稿"}</span>
                <ChapterLockBadge chapter={ch} />
                <button
                  className="btn sm ghost"
                  onClick={(e) => { e.stopPropagation(); openChapterEdit(ch); }}
                >编辑</button>
                <button
                  className="btn sm danger"
                  title="删除本章（目录留档可回滚）"
                  onClick={(e) => { e.stopPropagation(); void removeChapter(ch); }}
                >删除</button>
              </div>
              <div className="summary">{ch.summary || "（AI 未生成概括，点击编辑补充）"}</div>
              {ch.attributes.length > 0 && (
                <div className="attrs">
                  {ch.attributes.map((a) => <span key={a} className="tag">{a}</span>)}
                </div>
              )}
              {(ch.reader_emotion || ch.emotion_level || ch.emotion_arc) && (
                <div className="attrs" style={{ marginTop: 4 }}>
                  <span className="tag mode" title={ch.emotion_arc ? `情绪走向：${ch.emotion_arc}` : "读者情绪目标"}>
                    📈 {ch.reader_emotion || "未定"}{ch.emotion_level ? `（${ch.emotion_level}/10）` : ""}
                  </span>
                </div>
              )}
              {(ch.beat_role || ch.value_from || ch.intensity || ch.conflict_form) && (
                <div className="attrs" style={{ marginTop: 4 }}>
                  {ch.beat_role ? <span className="tag" title="本章在卷结构中的功能">{ch.beat_role}</span> : null}
                  {ch.value_from && ch.value_to ? <span className="tag" title="本章价值变化">{ch.value_from} → {ch.value_to}</span> : null}
                  {ch.intensity ? <span className="tag" title="章级强度 1–5">🔥{ch.intensity}</span> : null}
                  {ch.conflict_form ? <span className="tag" title="本章主冲突形式（相邻章不重复）">{ch.conflict_form}</span> : null}
                </div>
              )}
              {(ch.lines?.length ?? 0) > 0 && (
                <div className="attrs" style={{ marginTop: 4 }}>
                  {ch.lines!.map((id) => {
                    const sl = storylines.find((x) => x.id === id);
                    if (!sl) return null;
                    return <span key={id} className={`tag ${sl.kind === "主线" ? "" : "draft"}`} title={sl.kind === "主线" ? "主线 · 本章推进" : "支线 · 本章推进"}>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>;
                  })}
                </div>
              )}
              <div className="meta" style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
                目标字数 ≈ {ch.word_target} 字 · 点击进入细纲
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 批量成章弹层 */}
      {batchOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 720, maxWidth: "94vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">🖊 批量成章 · 第 {vol.vol_no} 卷</div>
            <div className="card-sub">
              严格按顺序执行：章纲（批量章设定 + 逐章 AI 分析）→ 分镜细纲 → 正文成章（含逐章定稿归纳）→ 审计（逐章评分修订到 85 分）。
              <br />
              用下面的滑块选择<b>执行到哪个阶段</b>；未选到的后续阶段不会执行。<b>正文锁章节只作参考、不修改、不计数</b>；<b>章设定锁章节会跳过章纲（不改写章设定、不做 AI 分析），直接从分镜开始</b>。运行中可关闭此窗口，全部步骤与等待/完成/失败状态在顶部工作状态栏展开查看。
              <br />
              批量成章读取<b>已保存</b>的卷总纲与关键节点；如果刚才修改了卷总纲，请先点「仅保存总纲」再启动。
            </div>
            <div className="row">
              <label className="field">
                <span className="label">起始章</span>
                <select className="ed-input" value={batchForm.startId} onChange={(e) => setBatchForm((f) => ({ ...f, startId: e.target.value }))}>
                  {chapters.map((c) => (
                    <option key={c.id} value={c.id}>第 {c.chapter_no} 章《{c.title || "未命名"}》{c.locked ? "（正文锁，跳过）" : ""}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">生成章数（1–50，正文锁章节跳过不计）</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={batchForm.count}
                  onChange={(e) => setBatchForm((f) => ({ ...f, count: e.target.value }))}
                />
              </label>
            </div>
            <div className="field" style={{ marginTop: 2 }}>
              <span className="label">执行到哪个阶段（拖动滑块）</span>
              <input
                type="range"
                min={batchAllSettingsLocked ? 1 : 0}
                max={BATCH_STAGE_OPTIONS.length - 1}
                step={1}
                value={batchStageIndex < 0 ? 0 : batchStageIndex}
                onChange={(e) => {
                  const option = BATCH_STAGE_OPTIONS[Number(e.target.value)];
                  if (option) setBatchForm((f) => ({ ...f, stopStage: option.value }));
                }}
                style={{ width: "100%", accentColor: "var(--accent)", cursor: "pointer" }}
              />
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                {BATCH_STAGE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`btn sm ${batchStage === option.value ? "primary" : ""}`}
                    style={{ flex: 1, fontSize: 12, padding: "2px 6px" }}
                    disabled={option.value === "outline" && batchAllSettingsLocked}
                    title={option.value === "outline" && batchAllSettingsLocked ? "本批所选章节的章设定均已锁定，章纲阶段无事可做" : undefined}
                    onClick={() => setBatchForm((f) => ({ ...f, stopStage: option.value }))}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="ed-stat" style={{ marginTop: 6, whiteSpace: "normal", lineHeight: 1.7 }}>
                当前：<b>{batchStageLabel}</b> 阶段 — {batchStageScope}
                <br />
                写作要求与写作附加要求只在「正文 / 审计」阶段生效。
                {batchAllSettingsLocked && (
                  <>
                    <br />
                    本批所选章节章设定均已锁定：不重写章设定、不做 AI 分析，直接从分镜开始；「写到哪个剧情 / 指定剧情」已停用。
                  </>
                )}
              </div>
            </div>
            <label className="field">
              <span className="label">写到哪个剧情（本批收束目标）</span>
              <textarea
                className="ed-input"
                rows={3}
                disabled={batchAllSettingsLocked}
                value={batchForm.targetPlot}
                onChange={(e) => setBatchForm((f) => ({ ...f, targetPlot: e.target.value }))}
                placeholder="例：写到主角进入内门、发现师父秘密为止。不填则按卷总纲和本批章数自然推进。"
              />
            </label>
            {(vol.synopsis_beats ?? []).length > 0 && (
              <details style={{ marginBottom: 10 }}>
                <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>参考本卷已保存总纲关键节点（{(vol.synopsis_beats ?? []).length} 条）</summary>
                <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)", whiteSpace: "pre-wrap", maxHeight: 160, overflowY: "auto" }}>
                  {(vol.synopsis_beats ?? []).map((b) => b.seq + ". " + b.title + "：" + b.event).join("\n")}
                </div>
              </details>
            )}
            <label className="field">
              <span className="label">指定剧情内容（可选；AI 会拆分进本批各章并补充衔接，不会整段照抄）</span>
              <textarea
                className="ed-input"
                rows={3}
                disabled={batchAllSettingsLocked}
                value={batchForm.specifiedPlot}
                onChange={(e) => setBatchForm((f) => ({ ...f, specifiedPlot: e.target.value }))}
                placeholder="例：第 3 章发现密信；第 4 章与师长对峙；第 5 章逃出山门。可自由补充事件、转折、对白或必须落实的要求。"
              />
            </label>
            <div className="row">
              <label className="field">
                <span className="label">写作要求（正文 / 审计阶段使用）</span>
                <select className="ed-input" value={batchForm.style} disabled={!batchWritesProse}
                  title={!batchWritesProse ? "停在章纲/分镜阶段时不会使用写作要求" : undefined}
                  onChange={(e) => setBatchForm((f) => ({ ...f, style: e.target.value }))}>
                  <option value="">故事默认（{story.default_style || "默认写作要求"}）</option>
                  {batchStyles.filter((x) => x !== "默认写作要求").map((x) => <option key={x} value={x}>{x}</option>)}
                  <option value="默认写作要求">默认写作要求</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span className="label">写作附加要求（可选，正文 / 审计阶段传给成章步骤）</span>
              <textarea
                className="ed-input"
                rows={3}
                value={batchForm.instruction}
                disabled={!batchWritesProse}
                onChange={(e) => setBatchForm((f) => ({ ...f, instruction: e.target.value }))}
                placeholder="例：保持冷峻克制的叙述；每章结尾留一个具体钩子；不要写大段内心独白。"
              />
            </label>
            {batchPreviewBusy && <div className="ed-stat" style={{ marginBottom: 8 }}>正在预检本批章节…</div>}
            {batchPreview && (
              <div className="notice info" style={{ whiteSpace: "pre-line", fontSize: 12 }}>
                {"执行到「" + batchStageLabel + "」阶段：" + batchStageScope}
                {"\n本批处理 " + batchPreview.selected.length + " 章：" + batchPreview.selected.map((c) => "第 " + c.chapter_no + " 章《" + (c.title || "未命名") + "》").join("、")}
                {"\n" + (batchPreview.skippedLocked.length
                  ? "正文锁跳过（仅作参考）：" + batchPreview.skippedLocked.map((c) => "第 " + c.chapter_no + " 章").join("、")
                  : "本批范围内没有正文锁章节。")}
                {batchSettingsLocked.length > 0
                  ? "\n章设定已锁定（跳过章设定重写与 AI 分析，按现有设定生成分镜/正文）：" + batchSettingsLocked.map((c) => "第 " + c.chapter_no + " 章").join("、")
                  : ""}
                {batchContentCount > 0
                  ? "\n其中 " + batchContentCount + " 章已有正文；"
                    + (batchStage === "outline"
                      ? "停在章纲阶段不会清空。"
                      : batchStage === "storyboard"
                        ? "走到分镜阶段会清理留档，不生成新正文。"
                        : "将重写，旧稿自动留档。")
                  : ""}
              </div>
            )}
            {batchErr && <div className="notice error" style={{ whiteSpace: "pre-line" }}>{batchErr}</div>}
            {batchBusy && (
              <div className="notice info">
                <span className="spinner" /> 正在启动批量成章…
              </div>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setBatchOpen(false)}>取消</button>
              <button
                className="btn primary"
                onClick={() => void startBatch()}
                disabled={batchBusy || batchRunning || batchPreviewBusy || !batchPreview || batchPreview.selected.length === 0}
              >
                {batchBusy ? "正在启动…" : batchPreviewBusy ? "预检中…" : "开始执行 " + (batchPreview?.selected.length ?? batchForm.count ?? 0) + " 章（到" + batchStageLabel + "）"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建章节弹层 */}
      {createOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 680, maxWidth: "92vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">＋ 手动新建章节 · 第 {vol.vol_no} 卷</div>
            <div className="card-sub">章号将自动接在当前最大章号之后；创建后可立即进入正文编辑。</div>
            <ChapterFormFields
              value={createForm}
              titleRequired
              onChange={(patch) => setCreateForm((f) => ({ ...f, ...patch }))}
            />
            {chapters.length > 0 && (
              <label className="field">
                <span className="label">插入位置（可选）</span>
                <select className="ed-input" value={createForm.insertBefore} onChange={(e) => setCreateForm((f) => ({ ...f, insertBefore: e.target.value }))}>
                  <option value="">卷末（追加到末尾）</option>
                  {chapters.map((c) => (
                    <option key={c.id} value={String(c.chapter_no)}>第 {c.chapter_no} 章《{c.title || "未命名章"}》之前</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={createForm.goEdit} onChange={(e) => setCreateForm((f) => ({ ...f, goEdit: e.target.checked }))} />
              <span className="label" style={{ margin: 0 }}>创建后立即进入正文编辑</span>
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button className="btn primary" onClick={() => void createChapter()}>创建</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑章弹层 */}
      {editingChapter && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 680, maxWidth: "92vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">编辑章节 · 第 {editingChapter.chapter_no} 章</div>
            <ChapterFormFields
              value={editForm}
              onChange={(patch) => setEditForm((f) => ({ ...f, ...patch }))}
              chapterId={editingChapter.id}
            />
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setEditingChapter(null)}>取消</button>
              <button className="btn primary" onClick={saveChapter}>保存</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
