import { useEffect, useState } from "react";
import { outlineApi, settingsApi, storylineApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import StorylineMini from "./StorylineMini";
import { useJobs, jobBusy } from "../hooks/useJobs";
import type { Chapter, OutlineTree, Story, Storyline, SynopsisBeat, Volume } from "../types";
import ChapterFormFields, { chapterFormFrom, chapterFormPayload, type ChapterFormValues } from "./ChapterFormFields";

interface VolumeFormValues {
  title: string;
  theme: string;
  summary: string;
  chapterWord: string;
  volumeWord: string;
  chapterCount: string;
}

interface BatchPreflightChapter {
  chapter_id: string;
  volume_no: number;
  chapter_no: number;
  title: string;
  source: string;
  blocked: boolean;
  blocking: { code: string; field: string; message: string }[];
  warnings: { code: string; field: string; message: string }[];
}

interface BatchPreflightResult {
  chapters: BatchPreflightChapter[];
  blocking_count: number;
  warning_count: number;
}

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
  /** 批量生成正文弹层/表单 */
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchForm, setBatchForm] = useState({ startId: "", count: "3", skipExisting: true, withDetail: true, instruction: "", style: "", provider: "" });
  const [batchStyles, setBatchStyles] = useState<string[]>([]);
  const [batchProviders, setBatchProviders] = useState<{ name: string; label: string }[]>([]);
  const [batchErr, setBatchErr] = useState("");
  const [batchPreflight, setBatchPreflight] = useState<BatchPreflightResult | null>(null);
  const [batchPreflightBusy, setBatchPreflightBusy] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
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
  const busyPlan = jobBusy(jobs, { storyId: story.id }); // 同故事规划类任务在跑
  const busyThisVol = jobBusy(jobs, { storyId: story.id, volumeId: vol?.id ?? "" }); // 本卷任务在跑
  const [msg, setMsg] = useState<{ kind: "info" | "error" | "success" | "warn"; text: string } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [regenIntent, setRegenIntent] = useState<string | undefined>(undefined);
  // 生成前问答总开关（默认开）
  const [planAsk, setPlanAsk] = useState(true);
  useEffect(() => { void settingsApi.get().then((s) => setPlanAsk(s.planAsk !== false)).catch(() => { /* ignore */ }); }, []);
  /** 点「重生成卷章目」：本卷已有旧章先确认作废 → 问答开着弹问答、关着直接重生成 */
  const clickRegen = async () => {
    const hasOldChapters = (vol?.chapters.length ?? 0) > 0;
    if (hasOldChapters && !window.confirm(
      "重新生成卷章目会把本卷现有章节全部作废。\n\n" +
      "· 章级便签（灵感）将提升到故事级，不会丢失（卷级便签保留）\n" +
      "· 旧章伏笔、角色经历将删除（随旧章剧情作废）\n" +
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

  /** 打开批量成章弹层：起始章默认本卷第一章 */
  const openBatch = () => {
    setBatchForm((f) => ({ ...f, startId: chapters[0]?.id ?? "", style: story.default_style ?? "" }));
    setBatchPreflight(null);
    setBatchOpen(true);
    // 文风与成章模型：与单章编辑器同一套数据源
    void fetch("/api/styles/templates").then((r) => r.json())
      .then((d) => setBatchStyles(d.templates ?? []))
      .catch(() => setBatchStyles([]));
    void fetch("/api/settings").then((r) => r.json())
      .then((d) => {
        setBatchProviders(
          Object.keys(d.providers ?? {})
            .filter((n) => d.providers[n]?.key_set || ((n === "local" || n === "custom") && Boolean(d.providers[n]?.baseUrl)))
            .map((n) => ({ name: n, label: d.labels?.[n] ?? n }))
        );
      })
      .catch(() => setBatchProviders([]));
  };

  /** 批量生成正文：请求会等到整批结束；期间顶部指示条显示「正在生成第 X 章正文（i/N）」 */
  const startBatch = async () => {
    const n = Math.round(Number(batchForm.count));
    if (!batchForm.startId) { setMsg({ kind: "error", text: "请选择起始章。" }); return; }
    if (!Number.isFinite(n) || n < 1 || n > 50) { setMsg({ kind: "error", text: "生成章数需为 1–50 的整数。" }); return; }
    setBatchBusy(true);
    setBatchErr("");
    setStopRequested(false);
    setMsg(null);
    try {
      const res = await fetch("/api/writer/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyId: story.id,
          startChapterId: batchForm.startId,
          count: n,
          instruction: batchForm.instruction,
          style: batchForm.style || undefined,
          provider: batchForm.provider || undefined,
          skipExisting: batchForm.skipExisting,
          withDetail: batchForm.withDetail
        })
      });
      const d = await res.json().catch(() => ({})) as {
        error?: string;
        result?: {
          generated: { chapter_no: number; title: string; word_count: number }[];
          skipped: { chapter_no: number; title: string }[];
          failed?: { chapter_no: number; title: string; error: string };
          warnings: string[];
          total_words: number;
          stopped_reason?: string;
        };
      };
      if (!res.ok || !d.result) throw new Error(d.error ?? "批量生成失败");
      const r = d.result;
      const lines = [
        `批量成章完成：生成 ${r.generated.length} 章${r.skipped.length ? `，跳过 ${r.skipped.length} 章（已有正文）` : ""}，合计约 ${r.total_words} 字。`
      ];
      if (r.generated.length) lines.push("已生成：" + r.generated.map((c) => `第 ${c.chapter_no} 章《${c.title}》${c.word_count} 字`).join("；"));
      if (r.failed) lines.push(`第 ${r.failed.chapter_no} 章《${r.failed.title}》生成失败：${r.failed.error}。已停止；修好后可从该章继续。`);
      if (r.stopped_reason === "no_more_chapters") lines.push("已到全书最后一章，未达到设定章数。");
      if (r.stopped_reason === "all_skipped") lines.push("范围内可用的章都已有正文，已全部跳过；如需重写请取消勾选「跳过已有正文」。");
      if (r.stopped_reason === "cancelled") lines.push("已按请求停止：当前章写完后停止，未继续下一章。");
      if (r.warnings?.length) lines.push("提醒：" + r.warnings.join("；"));
      setBatchOpen(false);
      setMsg({ kind: r.failed || r.warnings?.length ? "warn" : "success", text: lines.join("\n") });
      await onChanged();
    } catch (e) {
      const msg = (e as Error).message || "批量生成失败";
      // 连接中断 ≠ 任务失败：服务端会在后台继续写完（进度看顶部指示灯 / 本页进度条）
      let stillRunning = false;
      try {
        const jr = await fetch("/api/jobs").then((r) => r.json()) as { jobs?: { kind?: string; storyId?: string }[] };
        stillRunning = Boolean(jr.jobs?.some((j) => j.kind === "batch_writer" && j.storyId === story.id));
      } catch { /* 连 /api/jobs 都拿不到就按失败处理 */ }
      setBatchErr(msg);
      setBatchOpen(false); // 不再把人卡在弹层里
      setMsg({
        kind: stillRunning ? "warn" : "error",
        text: stillRunning
          ? `与服务器的连接中断了，但批量任务仍在后台继续（进度见下方提示条或顶部指示灯）。\n断开原因：${msg}\n已生成的章节都已保存，不受影响。`
          : msg
      });
    } finally {
      setBatchBusy(false);
    }
  };

  /** 批量前规则检查；有阻断/提醒时先展示，再由作者决定继续 */
  const runBatch = async () => {
    const n = Math.round(Number(batchForm.count));
    if (!batchForm.startId) { setMsg({ kind: "error", text: "请选择起始章。" }); return; }
    if (!Number.isFinite(n) || n < 1 || n > 50) { setMsg({ kind: "error", text: "生成章数需为 1–50 的整数。" }); return; }
    setBatchPreflightBusy(true);
    setBatchErr("");
    try {
      const res = await fetch("/api/writer/batch/preflight", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyId: story.id,
          startChapterId: batchForm.startId,
          count: n,
          skipExisting: batchForm.skipExisting
        })
      });
      const data = await res.json().catch(() => ({})) as BatchPreflightResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "批量写前检查失败");
      if ((data.blocking_count ?? 0) > 0 || (data.warning_count ?? 0) > 0) {
        setBatchPreflight(data);
        return;
      }
      await startBatch();
    } catch (e) {
      setBatchErr((e as Error).message);
    } finally {
      setBatchPreflightBusy(false);
    }
  };

  /** 请求停止批量：当前章写完后停止 */
  const stopBatch = async () => {
    try {
      const res = await fetch("/api/writer/batch/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storyId: story.id })
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})) as { error?: string }).error ?? "请求失败");
      setStopRequested(true);
      setMsg({ kind: "info", text: "已请求停止：当前章写完后停止（不会留下半章）。" });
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
    const lockedOnes = sel.filter((c) => c.locked);
    if (lockedOnes.length > 0 && !window.confirm(
      `选中的章节里有 ${lockedOnes.length} 章是「🔒 锁定定稿」：${lockedOnes.slice(0, 5).map((c) => `第${c.chapter_no}章《${c.title || "未命名"}》`).join("、")}${lockedOnes.length > 5 ? "…" : ""}。\n\n锁定章通常是不该动的定稿；确定连同它们一起删除？`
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
    if (ch.locked && !window.confirm(`${label} 是「🔒 锁定定稿」。\n\n锁定章通常是不该动的定稿；确定删除？`)) return;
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
            {batchProgressText ?? "批量生成正文启动中…"}
            <div style={{ fontSize: 12, marginTop: 4 }}>
              任务在服务端串行执行，完成后自动刷新；中途可关闭页面，回来仍可在顶部看到进度。
            </div>
          </div>
          <button className="btn sm" onClick={() => void stopBatch()} disabled={stopRequested}>
            {stopRequested ? "已请求停止…" : "⏹ 停止"}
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
              title="从起始章开始，按卷→章顺序连续生成 N 章正文；已有正文的章默认跳过，缺细纲的章可先自动补细纲"
            >🖊 批量生成正文</button>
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
                {ch.locked && <span className="badge confirmed" title="已锁定定稿：重生成章目时本章保留，后续规划以已写内容为准">🔒 定稿</span>}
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

      {/* 批量生成正文弹层 */}
      {batchOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 640, maxWidth: "94vw", maxHeight: "90vh", overflowY: "auto" }}>
            <div className="card-title">🖊 批量生成正文 · 第 {vol.vol_no} 卷</div>
            <div className="card-sub">
              从起始章开始，按「卷→章」顺序连续生成 N 章正文（本卷不够会续到下一卷）。每章约 1–3 分钟；顶部指示条会显示「正在生成第 X 章正文（i/N）」。
              已有正文的章默认跳过且不计入章数；缺细纲的章可先自动补细纲（质量更稳，但更慢）。
              <br />
              <b>运行中可以随时关闭本窗口</b>：任务在服务端继续，进度看卷视图的提示条或顶部指示灯。
            </div>
            <div className="row">
              <label className="field">
                <span className="label">起始章</span>
                <select className="ed-input" value={batchForm.startId} onChange={(e) => setBatchForm((f) => ({ ...f, startId: e.target.value }))}>
                  {chapters.map((c) => (
                    <option key={c.id} value={c.id}>第 {c.chapter_no} 章《{c.title || "未命名"}》</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">生成章数（1–50）</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={batchForm.count}
                  onChange={(e) => setBatchForm((f) => ({ ...f, count: e.target.value }))}
                />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span className="label">写作要求（整批统一）</span>
                <select className="ed-input" value={batchForm.style} onChange={(e) => setBatchForm((f) => ({ ...f, style: e.target.value }))}>
                  <option value="">故事默认（{story.default_style || "默认写作要求"}）</option>
                  {batchStyles.filter((x) => x !== "默认写作要求").map((x) => <option key={x} value={x}>{x}</option>)}
                  <option value="默认写作要求">默认写作要求</option>
                </select>
              </label>
              <label className="field">
                <span className="label">成章模型（整批统一）</span>
                <select className="ed-input" value={batchForm.provider} onChange={(e) => setBatchForm((f) => ({ ...f, provider: e.target.value }))}>
                  <option value="">按设置（默认）</option>
                  {batchProviders.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
                </select>
              </label>
            </div>
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: "auto" }}
                checked={batchForm.skipExisting}
                onChange={(e) => setBatchForm((f) => ({ ...f, skipExisting: e.target.checked }))}
              />
              <span className="label" style={{ margin: 0 }}>跳过已有正文的章（推荐；跳过的不计入章数）</span>
            </label>
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: "auto" }}
                checked={batchForm.withDetail}
                onChange={(e) => setBatchForm((f) => ({ ...f, withDetail: e.target.checked }))}
              />
              <span className="label" style={{ margin: 0 }}>缺细纲剧情点的章先生成细纲（推荐；失败会降级为按章概要写）</span>
            </label>
            <label className="field">
              <span className="label">每章附加要求（可选，会原样传给成章提示词）</span>
              <textarea
                className="ed-input"
                rows={3}
                value={batchForm.instruction}
                onChange={(e) => setBatchForm((f) => ({ ...f, instruction: e.target.value }))}
                placeholder="例：保持冷峻克制的叙述；每章结尾留一个具体钩子；不要写大段内心独白。"
              />
            </label>
            {batchErr && <div className="notice error" style={{ whiteSpace: "pre-line" }}>{batchErr}</div>}
            {batchBusy && (
              <div className="notice info">
                <span className="spinner" /> 正在生成中…可关闭此窗口，任务会在后台继续。
              </div>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setBatchOpen(false)}>{batchBusy ? "关闭（后台继续）" : "取消"}</button>
              <button className="btn primary" onClick={() => void runBatch()} disabled={batchBusy || batchRunning || batchPreflightBusy}>
                {batchBusy ? "批量生成中…" : batchPreflightBusy ? "写前检查中…" : `开始生成 ${batchForm.count || 0} 章`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 批量写前检查结果 */}
      {batchPreflight && (
        <div className="modal-mask">
          <div className="sticker-modal pp-edit-modal" style={{ width: 780, maxWidth: "96vw" }}>
            <div className="sticker-modal-head">🧭 批量写前检查 · {batchPreflight.chapters.length} 章</div>
            <div className="pp-edit-body">
              {batchPreflight.blocking_count > 0 ? (
                <div className="notice error" style={{ marginBottom: 10 }}>
                  有 {batchPreflight.blocking_count} 章缺少可用正文依据，不能开始。请先补对应章节的概要/分镜/细纲后重试。
                </div>
              ) : (
                <div className="notice warn" style={{ marginBottom: 10 }}>
                  共 {batchPreflight.warning_count} 条提醒。可以返回修改，也可以确认继续（仍会按章节顺序生成）。
                </div>
              )}
              {batchPreflight.chapters.map((c) => (
                <div key={c.chapter_id} className="card" style={{ padding: "8px 10px", marginBottom: 8, background: "transparent" }}>
                  <div style={{ fontWeight: 600 }}>
                    第 {c.chapter_no} 章《{c.title}》 · {c.source}
                    {c.blocked && <span style={{ color: "var(--danger, #c33)", marginLeft: 8 }}>阻断</span>}
                    {!c.blocked && c.warnings.length > 0 && <span style={{ color: "var(--warning, #a66a00)", marginLeft: 8 }}>{c.warnings.length} 条提醒</span>}
                  </div>
                  {c.blocking.map((x, i) => (
                    <div key={`b-${i}`} style={{ color: "var(--danger, #c33)", fontSize: 13, marginTop: 4 }}>阻断 · {x.field}：{x.message}</div>
                  ))}
                  {c.warnings.slice(0, 6).map((x, i) => (
                    <div key={`w-${i}`} style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 3 }}>提醒 · {x.field}：{x.message}</div>
                  ))}
                  {c.warnings.length > 6 && <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 2 }}>另有 {c.warnings.length - 6} 条提醒，建议先返回修改或在单章写前检查中查看。</div>}
                </div>
              ))}
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setBatchPreflight(null)}>返回修改</button>
              {batchPreflight.blocking_count === 0 && (
                <button className="btn sm primary" onClick={() => { setBatchPreflight(null); void startBatch(); }}>仍然继续</button>
              )}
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
