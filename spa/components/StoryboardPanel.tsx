"use client";

import { useEffect, useState } from "react";
import { storyboardApi, storylineApi, foreshadowsApi } from "../api/client";
import type { Chapter, Foreshadow, Story, Storyboard, StoryboardEndBeatType, StoryboardHighlightCriterion, StoryboardHighlightRole, StoryboardMethodConfig, StoryboardShot, Storyline } from "../types";
import { useJobs, jobBusy, useJobEndRefresh } from "../hooks/useJobs";

const DEFAULT_METHOD_CONFIG: StoryboardMethodConfig = {
  shots_min: 4,
  shots_max: 6,
  tags: ["悬念", "反转", "危机", "反讽", "情感", "转场", "收束"],
  strong_tags: ["悬念", "反转", "危机", "反讽", "情感"],
  budget_tolerance: 0.1
};

const HIGHLIGHT_CRITERIA: { id: StoryboardHighlightCriterion; label: string }[] = [
  { id: "irreversible", label: "不可逆变化" },
  { id: "inescapable", label: "逃不掉的现场" },
  { id: "stakes", label: "筹码/代价" }
];

function highlightRoleLabel(role: StoryboardHighlightRole | ""): string {
  return role === "main" ? "主重头戏" : role === "secondary" ? "副重头戏" : "";
}

function criterionLabel(id: string): string {
  return HIGHLIGHT_CRITERIA.find((x) => x.id === id)?.label || id;
}

interface RevealForm {
  fact: string;
  readerKnows: boolean;
  knownBy: string;
  misledBy: string;
}

interface SupplementForm {
  text: string;
  confirmed: boolean;
}

interface ShotForm {
  title: string;
  where: string;
  time: string;
  transitionFromPrev: string;
  castText: string;
  pov: string;
  conflictAction: string;
  textureGoal: string;
  reveals: RevealForm[];
  valueFrom: string;
  valueTo: string;
  endType: StoryboardEndBeatType;
  wordBudget: string;
  forbidden: string;
  supplements: SupplementForm[];
  lines: string[];
  foreshadowSetup: string;
  foreshadowNote: string;
  resolves: string[];
  carriesToNext: boolean;
  highlightRole: StoryboardHighlightRole;
  highlightReason: string;
  highlightCriteria: StoryboardHighlightCriterion[];
}

function splitList(s: string): string[] {
  return s.split(/[、,，\n;；]+/).map((x) => x.trim()).filter(Boolean);
}

function splitLines(s: string): string[] {
  return s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
}

function parseCast(text: string): { name: string; purpose?: string }[] {
  return text.split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const parts = line.split(/[｜|]/);
    const name = (parts[0] || "").trim();
    const purpose = parts.slice(1).join("｜").trim();
    return purpose ? { name, purpose } : { name };
  }).filter((c) => c.name);
}

function shotToForm(s: StoryboardShot): ShotForm {
  return {
    title: s.title,
    where: s.where,
    time: s.time,
    transitionFromPrev: s.transition_from_prev || "",
    castText: s.cast.map((c) => (c.purpose ? `${c.name}｜${c.purpose}` : c.name)).join("\n"),
    pov: s.pov,
    conflictAction: s.conflict_action,
    textureGoal: s.texture_goal || "",
    reveals: s.reveals.map((r) => ({
      fact: r.fact,
      readerKnows: r.reader_knows,
      knownBy: r.known_by.join("、"),
      misledBy: r.misled_by.join("、")
    })),
    valueFrom: s.value.from,
    valueTo: s.value.to,
    endType: s.end_beat.type,
    wordBudget: s.word_budget ? String(s.word_budget) : "",
    forbidden: s.forbidden.join("\n"),
    supplements: s.supplements.map((x) => ({ text: x.text, confirmed: x.confirmed })),
    lines: [...(s.lines || [])],
    foreshadowSetup: s.foreshadow?.setup || "",
    foreshadowNote: s.foreshadow?.note || "",
    resolves: [...(s.foreshadow?.resolves || [])],
    carriesToNext: Boolean(s.carries_to_next),
    highlightRole: s.highlight_role || "",
    highlightReason: s.highlight_reason || "",
    highlightCriteria: [...(s.highlight_criteria || [])]
  };
}

function formToShot(f: ShotForm, base: StoryboardShot): StoryboardShot {
  return {
    ...base,
    title: f.title.trim(),
    where: f.where.trim(),
    time: f.time.trim(),
    transition_from_prev: f.transitionFromPrev.trim() || undefined,
    cast: parseCast(f.castText).slice(0, 8),
    pov: f.pov.trim(),
    conflict_action: f.conflictAction.trim(),
    texture_goal: f.textureGoal.trim(),
    reveals: f.reveals
      .filter((r) => r.fact.trim())
      .slice(0, 4)
      .map((r) => ({
        fact: r.fact.trim(),
        reader_knows: r.readerKnows,
        known_by: splitList(r.knownBy),
        misled_by: splitList(r.misledBy)
      })),
    value: { from: f.valueFrom.trim(), to: f.valueTo.trim() },
    end_beat: { ...base.end_beat, type: f.endType },
    word_budget: Math.max(0, Math.round(Number(f.wordBudget) || 0)),
    forbidden: splitLines(f.forbidden).slice(0, 4),
    supplements: f.supplements
      .filter((x) => x.text.trim())
      .slice(0, 6)
      .map((x) => ({ text: x.text.trim(), kind: "plot" as const, confirmed: x.confirmed })),
    lines: [...f.lines],
    foreshadow: {
      setup: f.foreshadowSetup.trim(),
      note: f.foreshadowNote.trim(),
      resolves: [...f.resolves]
    },
    carries_to_next: f.carriesToNext,
    highlight_role: f.highlightRole,
    highlight_reason: f.highlightRole ? f.highlightReason.trim() : "",
    highlight_criteria: f.highlightRole
      ? f.highlightCriteria.filter((c) => HIGHLIGHT_CRITERIA.some((x) => x.id === c))
      : []
  };
}

function blankShot(targetWords: number, count: number, id: string, defaultTag = "转场"): StoryboardShot {
  return {
    id,
    seq: count + 1,
    title: "新分镜",
    where: "",
    time: "",
    transition_from_prev: "",
    cast: [],
    pov: "",
    conflict_action: "",
    texture_goal: "",
    reveals: [],
    value: { from: "", to: "" },
    end_beat: { type: defaultTag, is_chapter_hook: false },
    word_budget: Math.max(350, Math.round(targetWords / Math.max(1, count + 1))),
    forbidden: [],
    supplements: [],
    lines: [],
    foreshadow: { setup: "", note: "", resolves: [] },
    carries_to_next: false,
    highlight_role: "",
    highlight_reason: "",
    highlight_criteria: []
  };
}

/**
 * 修改某一镜的重头戏角色时，自动处理与既有主/副重头戏的冲突。
 * 规则：保留编辑镜的新角色；旧主降副/降普通；新主顶掉旧主；新副顶掉旧副。
 * 若编辑的是唯一主且改成非主、又没有可递补的副，则拒绝，避免出现“没有主”。
 */
function resolveHighlightRoles(
  before: StoryboardShot[],
  next: StoryboardShot[],
  editedIndex: number,
  newRole: StoryboardHighlightRole
): StoryboardShot[] {
  const roles = before.map((s) => s.highlight_role || "");
  if (editedIndex >= roles.length) roles.push("");
  const oldRole = roles[editedIndex] || "";
  roles[editedIndex] = newRole;

  if (oldRole === "main" && newRole !== "main") {
    const replacement = roles.findIndex((r, i) => i !== editedIndex && r === "secondary");
    if (replacement < 0) {
      throw new Error("每章必须有且只能有 1 个主重头戏；请先把另一镜设为主重头戏，再调整这个。");
    }
    roles[replacement] = "main";
  }

  if (newRole === "main") {
    const otherMains = roles
      .map((r, i) => (i !== editedIndex && r === "main" ? i : -1))
      .filter((i) => i >= 0);
    for (const i of otherMains) {
      const hasOtherSecondary = roles.some((r, j) => j !== editedIndex && r === "secondary");
      roles[i] = hasOtherSecondary ? "" : "secondary";
    }
  } else if (newRole === "secondary") {
    roles.forEach((r, i) => {
      if (i !== editedIndex && r === "secondary") roles[i] = "";
    });
  }

  const mainCount = roles.filter((r) => r === "main").length;
  if (mainCount !== 1) {
    throw new Error(`每章必须有且只能有 1 个主重头戏（当前 ${mainCount} 个）。`);
  }

  return next.map((s, i) => {
    const role = roles[i] || "";
    const old = before[i]?.highlight_role || "";
    const changed = old !== role;
    return {
      ...s,
      highlight_role: role,
      highlight_reason: changed && role === "" ? "" : s.highlight_reason,
      highlight_criteria: changed && role === "" ? [] : s.highlight_criteria
    };
  });
}

/**
 * 章节分镜细纲（事件分镜）：
 * 一章 = 章级框架 + 方法头定义数量的分镜；每个分镜写死场景/人物/冲突动作/信息揭露/价值变化/落点/预算/禁写。
 * 有分镜时，旧版剧情点/规格不参与成章、写前检查和复核；无分镜章节仍保留旧版兼容回退。
 */
export default function StoryboardPanel({
  story,
  chapter,
  chapterId,
  onStoryboardChange
}: {
  story: Story;
  chapter: Chapter | null;
  chapterId: string;
  onStoryboardChange?: (has: boolean) => void;
}) {
  const [sb, setSb] = useState<Storyboard | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [targetWords, setTargetWords] = useState(chapter?.word_target || 3000);
  const [methodList, setMethodList] = useState<string[]>([]);
  const [methodConfigs, setMethodConfigs] = useState<Record<string, StoryboardMethodConfig>>({});
  const [methodSel, setMethodSel] = useState(story.storyboard_method || "");
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "warn" | "error" | "info"; text: string } | null>(null);
  const [intent, setIntent] = useState("");
  const [editing, setEditing] = useState<{ index: number | null; form: ShotForm } | null>(null);
  const [editErr, setEditErr] = useState("");
  const [frameEdit, setFrameEdit] = useState<{ povPlan: string; fromPrev: string; toNext: boolean; note: string } | null>(null);
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  const [allForeshadows, setAllForeshadows] = useState<Foreshadow[]>([]);
  const jobs = useJobs();
  const busyJob = jobBusy(jobs, { storyId: story.id, chapterId, kind: "storyboard" });
  const storyboardJobRunning = jobs.some((j) => j.kind === "storyboard" && j.storyId === story.id && j.chapterId === chapterId);
  const busy = generating || reanalyzing || saving || busyJob;
  const openForeshadows = allForeshadows.filter((f) => !f.closed && !f.shelved);
  const storylineName = (id: string) => storylines.find((s) => s.id === id)?.name || id;
  const methodConfig = methodConfigs[methodSel] || methodConfigs[sb?.method || ""] || methodConfigs[story.storyboard_method || ""] || DEFAULT_METHOD_CONFIG;
  const tagOptions = [...new Set([...(methodConfig.tags || []), ...(sb?.shots.map((s) => s.end_beat.type) || [])])];
  const strongTags = new Set(methodConfig.strong_tags || []);
  const load = async () => {
    setLoading(true);
    try {
      const r = await storyboardApi.get(chapterId);
      setSb(r.storyboard);
      if (r.method?.name) setMethodSel(r.method.name);
      else if (!methodSel) setMethodSel(story.storyboard_method || "");
      onStoryboardChange?.(Boolean(r.storyboard));
      setWarnings(r.warnings || []);
      setTargetWords(r.target_words || chapter?.word_target || 3000);
    } catch (e) {
      onStoryboardChange?.(false);
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setLoading(false);
    }
  };

  useJobEndRefresh(storyboardJobRunning && !generating && !reanalyzing, load);

  useEffect(() => {
    setSb(null);
    setEditing(null);
    setFrameEdit(null);
    setMsg(null);
    setIntent("");
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  useEffect(() => {
    let alive = true;
    void storylineApi.list(story.id).then((r) => { if (alive) setStorylines(r.storylines || []); }).catch(() => {});
    void foreshadowsApi.story(story.id).then((r) => { if (alive) setAllForeshadows(r.foreshadows || []); }).catch(() => {});
    return () => { alive = false; };
  }, [story.id]);

  useEffect(() => {
    let alive = true;
    void fetch("/api/detail-methods").then((r) => r.json()).then((d) => {
      if (!alive) return;
      setMethodList(Array.isArray(d.methods) ? d.methods : []);
      setMethodConfigs(d.configs && typeof d.configs === "object" ? d.configs : {});
      setMethodSel((prev) => prev || story.storyboard_method || d.defaultMethod || "");
    }).catch(() => {});
    return () => { alive = false; };
  }, [story.id, story.storyboard_method]);

  const generate = async () => {
    if (busy) return;
    if (sb && !window.confirm(
      "重新生成分镜会用新的分镜覆盖本章现有分镜细纲（正文和旧剧情点细纲不动）。\n\n" +
      "· 旧分镜文件会自动留档\n· 手工改过的分镜也会被覆盖\n\n确定重新生成？"
    )) return;
    setGenerating(true);
    setMsg(null);
    try {
      const r = await storyboardApi.generate(chapterId, intent.trim() || undefined, methodSel || undefined);
      setSb(r.storyboard);
      if (r.storyboard.method) setMethodSel(r.storyboard.method);
      onStoryboardChange?.(true);
      setWarnings(r.warnings || []);
      setTargetWords(r.storyboard.target_words || targetWords);
      setMsg({
        kind: (r.warnings?.length ?? 0) > 0 ? "warn" : "success",
        text: (r.warnings?.length ?? 0) > 0
          ? `分镜已生成，有 ${r.warnings?.length} 条提示：${(r.warnings || []).slice(0, 4).join("；")}`
          : "分镜已生成。可逐镜编辑、增删、换序；确认后生效。"
      });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  };

  const runReanalysis = async () => {
    if (!sb || busy) return;
    setReanalyzing(true);
    setMsg({ kind: "info", text: "正在按当前主/副重头戏重新校准全章分镜……" });
    try {
      const r = await storyboardApi.reanalyze(chapterId);
      setSb(r.storyboard);
      onStoryboardChange?.(true);
      setWarnings(r.warnings || []);
      setTargetWords(r.storyboard.target_words || targetWords);
      setMsg({
        kind: (r.warnings?.length ?? 0) > 0 ? "warn" : "success",
        text: (r.warnings?.length ?? 0) > 0
          ? `全章校准完成，有 ${r.warnings?.length} 条提示：${(r.warnings || []).slice(0, 4).join("；")}`
          : "全章校准完成。分镜已按新的主/副重头戏重排；请检查后确认。"
      });
    } catch (e) {
      setMsg({ kind: "error", text: `全章校准失败：${(e as Error).message}` });
    } finally {
      setReanalyzing(false);
    }
  };

  const persist = async (next: Storyboard, status: "draft" | "confirmed" = "draft"): Promise<Storyboard | null> => {
    if (saving || generating || reanalyzing) return null;
    setSaving(true);
    setMsg(null);
    try {
      const r = await storyboardApi.save(chapterId, next, status);
      setSb(r.storyboard);
      onStoryboardChange?.(true);
      setWarnings(r.warnings || []);
      setTargetWords(r.storyboard.target_words || targetWords);
      return r.storyboard;
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const confirmStoryboard = async () => {
    if (!sb || busy) return;
    const issues = [...new Set([...warnings, ...sb.self_check.issues])];
    if (issues.length > 0 && !window.confirm(`当前还有 ${issues.length} 条提示，仍要确认本章分镜吗？`)) return;
    const saved = await persist({ ...sb, status: "confirmed" }, "confirmed");
    if (saved) setMsg({ kind: "success", text: "本章分镜已确认。" });
  };

  const openShotEdit = (s: StoryboardShot, index: number) => {
    setEditing({ index, form: shotToForm(s) });
    setEditErr("");
  };

  const openNewShot = () => {
    if (!sb) return;
    setEditing({ index: null, form: shotToForm(blankShot(targetWords, sb.shots.length, `sh_new_${Date.now().toString(36)}`, tagOptions[0] || "转场")) });
    setEditErr("");
  };

  const saveShot = async () => {
    if (!sb || !editing) return;
    const f = editing.form;
    if (!f.title.trim()) { setEditErr("请填写分镜标题"); return; }
    if (!f.where.trim()) { setEditErr("请填写场景地点"); return; }
    if (!f.time.trim()) { setEditErr("请填写时间/衔接"); return; }
    if (!f.pov.trim()) { setEditErr("请填写本镜视角人物"); return; }
    if (!f.conflictAction.trim()) { setEditErr("请填写事件链"); return; }
    if (!f.valueFrom.trim() || !f.valueTo.trim()) { setEditErr("请填写本镜入场与离场状态"); return; }
    if (!f.castText.trim()) { setEditErr("请填写出场人物（每行一个：姓名｜为何在场）"); return; }
    const budget = Number(f.wordBudget);
    if (!Number.isFinite(budget) || budget <= 0) { setEditErr("请填写有效的字数预算"); return; }

    const base = editing.index == null
      ? blankShot(targetWords, sb.shots.length, `sh_new_${Date.now().toString(36)}`)
      : sb.shots[editing.index];
    const shot = formToShot(f, base);
    const nextShots = editing.index == null
      ? [...sb.shots, shot]
      : sb.shots.map((s, i) => (i === editing.index ? shot : s));
    const editedIndex = editing.index == null ? nextShots.length - 1 : editing.index;
    let resolvedShots: StoryboardShot[];
    try {
      resolvedShots = resolveHighlightRoles(sb.shots, nextShots, editedIndex, f.highlightRole);
    } catch (e) {
      setEditErr((e as Error).message);
      return;
    }
    const beforeRoles = sb.shots.map((s) => s.highlight_role || "");
    const roleChanged = resolvedShots.some((s, i) => (beforeRoles[i] ?? "") !== s.highlight_role);
    const saved = await persist({ ...sb, shots: resolvedShots }, "draft");
    if (saved) {
      setEditing(null);
      setMsg({ kind: "success", text: `分镜「${shot.title}」已保存。` });
      if (roleChanged) await runReanalysis();
    }
  };

  const removeShot = async (index: number) => {
    if (!sb || busy) return;
    const s = sb.shots[index];
    if (!window.confirm(`删除分镜 ${index + 1}「${s.title}」？`)) return;
    const next = { ...sb, shots: sb.shots.filter((_, i) => i !== index) };
    const saved = await persist(next, "draft");
    if (saved) {
      if (editing?.index === index) setEditing(null);
      setMsg({ kind: "success", text: `分镜 ${index + 1} 已删除。` });
    }
  };

  const moveShot = async (index: number, dir: 1 | -1) => {
    if (!sb || busy) return;
    const target = index + dir;
    if (target < 0 || target >= sb.shots.length) return;
    const shots = [...sb.shots];
    const tmp = shots[index];
    shots[index] = shots[target];
    shots[target] = tmp;
    const saved = await persist({ ...sb, shots }, "draft");
    if (saved) setMsg({ kind: "success", text: `分镜已${dir < 0 ? "上移" : "下移"}。` });
  };

  const saveFrame = async () => {
    if (!sb || !frameEdit || busy) return;
    const saved = await persist({
      ...sb,
      frame: {
        ...sb.frame,
        pov_plan: frameEdit.povPlan.trim(),
        cross_chapter: {
          ...(frameEdit.fromPrev.trim() ? { from_prev: frameEdit.fromPrev.trim() } : {}),
          to_next: frameEdit.toNext,
          ...(frameEdit.note.trim() ? { note: frameEdit.note.trim() } : {})
        }
      }
    }, "draft");
    if (saved) {
      setFrameEdit(null);
      setMsg({ kind: "success", text: "章级框架已保存。" });
    }
  };

  const openFrameEdit = () => {
    if (!sb) return;
    setFrameEdit({
      povPlan: sb.frame.pov_plan || "",
      fromPrev: sb.frame.cross_chapter?.from_prev || "",
      toNext: Boolean(sb.frame.cross_chapter?.to_next),
      note: sb.frame.cross_chapter?.note || ""
    });
  };

  const warningsAll = sb ? [...new Set([...warnings, ...sb.self_check.issues])] : warnings;
  const budgetTotal = sb ? sb.shots.reduce((a, s) => a + (Number(s.word_budget) || 0), 0) : 0;
  const budgetDelta = targetWords > 0 ? Math.round((budgetTotal / targetWords - 1) * 100) : 0;
  const infoLedger = sb
    ? sb.shots.flatMap((s) => s.reveals.map((r) => ({ ...r, shot: s.seq, title: s.title })))
    : [];
  const valueArc = sb ? sb.shots.map((s) => `${s.value.from}→${s.value.to}`).join("｜") : "";
  const hookArc = sb ? sb.shots.map((s) => s.end_beat.type).join(" → ") : "";
  const stale = Boolean(sb && chapter?.updated_at && sb.generated_at && Number(chapter.updated_at) > Number(sb.generated_at));

  return (
    <>
      <div className="card">
        <div className="card-title">
          🎬 分镜细纲
          <span className="badge faint">{sb ? `${sb.shots.length} 个分镜` : "未生成"}</span>
          {sb && (
            <span className={`badge ${sb.status === "confirmed" ? "confirmed" : "draft"}`}>
              {sb.status === "confirmed" ? "已确认" : "草稿"}
            </span>
          )}
          {sb && (
            <span className="badge faint" title="每章必须有 1 个主重头戏；副重头戏可选 1 个">
              ★ 主 {sb.shots.filter((s) => s.highlight_role === "main").length}/1 · 副 {sb.shots.filter((s) => s.highlight_role === "secondary").length}/1
            </span>
          )}
          <span style={{ flex: 1 }} />
          {sb && (
            <button className="btn sm" onClick={() => void runReanalysis()} disabled={busy || !sb.shots.some((s) => s.highlight_role === "main")}
              title="按当前主/副重头戏重新校准全章分镜（保留镜头数/顺序与锁定角色，重排全部字段；旧稿自动留档）">
              {reanalyzing ? "校准中…" : "🧠 全章校准"}
            </button>
          )}
          {sb && (
            <button className="btn sm" onClick={openFrameEdit} disabled={busy}>✏️ 框架</button>
          )}
          <button className="btn sm primary" onClick={() => void generate()} disabled={busy}
            title={sb ? "按最新章设定重新生成整章分镜（旧分镜自动留档）" : `按本章剧情概要生成 ${methodConfig.shots_min}–${methodConfig.shots_max} 个分镜`}>
            {generating ? "生成中…" : sb ? "♻️ 重新生成" : "⚡ 生成分镜细纲"}
          </button>
        </div>
        <div className="card-sub">
          按所选「分镜细纲方法论」把本章剧情概要拆成 <b>{methodConfig.shots_min}–{methodConfig.shots_max} 个分镜</b>：每镜写死场景/人物/冲突动作/信息揭露/价值变化/落点/字数预算/禁写。
          每个分镜可编辑、增删、换序；<b>成章已接入分镜细纲</b>（分镜优先，旧版剧情点/章纲兼容；写前会先做规则检查）。
          <b> 修改主/副重头戏并保存后，会自动按新的重头戏位置做全章校准</b>（保留镜头数、顺序和锁定角色，重排其余字段；旧稿自动留档）。
        </div>
        {(chapter?.reader_emotion || chapter?.emotion_level || chapter?.emotion_arc) && (
          <div className="card-sub" style={{ marginTop: 0 }}>
            📈 本章读者情绪目标：{chapter?.reader_emotion || "未定"}
            {chapter?.emotion_level ? `（${chapter.emotion_level}/10）` : ""}
            {chapter?.emotion_arc ? ` · ${chapter.emotion_arc}` : ""}
          </div>
        )}

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <label className="field" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className="label" style={{ margin: 0, fontSize: 12, whiteSpace: "nowrap" }}>🎬 分镜方法论</span>
            <select className="ed-input" style={{ maxWidth: 220, padding: "4px 8px", fontSize: 12 }} value={methodSel}
              onChange={(e) => setMethodSel(e.target.value)}
              title="本次生成使用的分镜细纲方法论；故事默认在「故事信息」里设置">
              <option value="">跟随故事默认{story.storyboard_method ? `（${story.storyboard_method}）` : ""}</option>
              {methodList.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <input
            className="ed-input"
            style={{ flex: 1, minWidth: 220, maxWidth: 520, padding: "4px 8px", fontSize: 12 }}
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
            placeholder="本次生成要求（可选）"
            title="只在点「生成/重新生成」时传给 AI，不保存"
          />
        </div>
        <div className="card-sub" style={{ marginTop: 0, fontSize: 12 }}>
          当前标签：{tagOptions.length ? tagOptions.join("、") : "（未定义）"}；强标签（最后一镜）：{strongTags.size ? [...strongTags].join("、") : "（不强制）"}。
          重头戏：每章必须有 1 个主，副重头戏可选 1 个；主/副预算标准分别为目标字数的 40%/25% 以上，主+副不超过 70%，普通分镜每镜至少 350 字。
          写作要求里可在「## 分镜标签写作要求」（或带序号的「## 四、分镜写作要求：」）按 `### 标签名` 配置每个标签的写法；另可用「## 重头戏写作要求」配置重头戏镜头的额外写法（独立于 11 个标签，与该镜标签写法叠加）。
        </div>

        {stale && (
          <div className="notice warn" style={{ marginBottom: 10 }}>
            ⚠️ 本章设定在分镜生成之后有改动。可点「重新生成」按最新设定重做分镜（旧分镜自动留档）。
          </div>
        )}
        {msg && <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line", marginBottom: 10 }}>{msg.text}</div>}

        {loading ? (
          <div className="empty"><span className="spinner" />加载中…</div>
        ) : !sb ? (
          <div className="empty" style={{ padding: "24px 0" }}>
            本章还没有分镜细纲。点上方「⚡ 生成分镜细纲」：按本章剧情概要与所选方法论拆成 {methodConfig.shots_min}–{methodConfig.shots_max} 个事件分镜。
          </div>
        ) : (
          <div>
            {warningsAll.length > 0 && (
              <div className="notice warn" style={{ marginBottom: 10, whiteSpace: "pre-line" }}>
                自检/校验提示（{warningsAll.length}）：
                {"\n"}{warningsAll.map((x, i) => `${i + 1}. ${x}`).join("\n")}
              </div>
            )}

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}>
              <span>🎯 目标 {targetWords} 字</span>
              <span style={{ color: Math.abs(budgetDelta) > 10 ? "var(--danger, #c33)" : undefined }}>
                📊 分镜预算合计 {budgetTotal} 字（{budgetDelta >= 0 ? "+" : ""}{budgetDelta}%）
              </span>
              <span>🧩 {sb.shots.length} 镜</span>
            </div>

            <div className="card-sub" style={{ marginTop: 0, paddingBottom: 8 }}>
              <div><b>🎥 POV 方案：</b>{sb.frame.pov_plan || "（未写）"}</div>
              {sb.frame.storylines_progress?.length > 0 && (
                <div>
                  <b>🧵 故事线进展：</b>
                  {sb.frame.storylines_progress.map((x) => `${storylineName(x.line_id)}：${x.summary}`).join("；")}
                </div>
              )}
              {(sb.frame.cross_chapter?.from_prev || sb.frame.cross_chapter?.note || sb.frame.cross_chapter?.to_next) && (
                <div>
                  <b>🔗 跨章：</b>
                  {sb.frame.cross_chapter.from_prev ? `承接上一章：${sb.frame.cross_chapter.from_prev}；` : ""}
                  {sb.frame.cross_chapter.to_next ? "本章跨到下一章；" : ""}
                  {sb.frame.cross_chapter.note || ""}
                </div>
              )}
              <div><b>📈 价值弧：</b>{valueArc || "（无）"}</div>
              <div><b>🪝 标签序列：</b>{hookArc || "（无）"}</div>
            </div>

            <details style={{ marginTop: 8, marginBottom: 8 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>
                📒 本章信息账本（{infoLedger.length} 条，派生自分镜）
              </summary>
              <div style={{ fontSize: 12, lineHeight: 1.7, marginTop: 6 }}>
                {infoLedger.length === 0 ? "（无）" : infoLedger.map((r, i) => (
                  <div key={`${r.shot}-${i}`} style={{ marginBottom: 4 }}>
                    <b>镜{r.shot}·{r.title}</b>：{r.fact}
                    <span style={{ color: "var(--text-dim)" }}>
                      （{r.reader_knows ? "读者知" : "读者未知"}
                      {r.known_by.length ? `；角色知：${r.known_by.join("、")}` : ""}
                      {r.misled_by.length ? `；误信：${r.misled_by.join("、")}` : ""}）
                    </span>
                  </div>
                ))}
              </div>
            </details>

            <div>
              {sb.shots.map((s, i) => (
                <div key={`${s.id}-${s.seq}`} className="pp-item">
                  <div className="seq">{s.seq}</div>
                  <div className="body">
                    <div className="meta">
                      <b>{s.title}</b>
                      <span className="tag function" title="本镜落点类型">{s.end_beat.type}</span>
                      {s.highlight_role === "main" && <span className="tag highlight" title="本章主重头戏（独立于 11 个标签，不是落点标签）">★ 主重头戏</span>}
                      {s.highlight_role === "secondary" && <span className="tag highlight secondary" title="本章副重头戏（主重头戏的导火索/连锁反应）">★ 副重头戏</span>}
                      {s.end_beat.is_chapter_hook && <span className="tag mode" title="本章章末断章">章末钩子</span>}
                      {s.carries_to_next && <span className="tag cross" title="跨到下一章">跨章</span>}
                      <span className="tag carry" title="视角人物">👁 {s.pov || "—"}</span>
                      <span>📍 {s.where || "—"}{s.time ? ` · ${s.time}` : ""}</span>
                      <span>≈ {s.word_budget} 字</span>
                      {s.supplements.some((x) => !x.confirmed) && (
                        <span className="tag mode" title="有剧情走向类补丁待确认">补待确认</span>
                      )}
                    </div>
                    <div className="summary">{s.conflict_action || "（未填事件链）"}</div>
                    {s.texture_goal && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4 }}>
                        🎨 质感目标：{s.texture_goal}
                      </div>
                    )}
                    {s.highlight_role && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4 }}>
                        ★ {highlightRoleLabel(s.highlight_role)}理由 / 写透点：{s.highlight_reason || "（未填）"}
                        {s.highlight_criteria?.length ? ` 〔${s.highlight_criteria.map(criterionLabel).join("、")}〕` : ""}
                      </div>
                    )}
                    {s.cast.length > 0 && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                        🧑 {s.cast.map((c) => `${c.name}${c.purpose ? `（${c.purpose}）` : ""}`).join("、")}
                      </div>
                    )}
                    {s.transition_from_prev?.trim() && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                        ↪️ 承接上一镜：{s.transition_from_prev}
                      </div>
                    )}
                    {s.reveals.length > 0 && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4 }}>
                        {s.reveals.map((r, ri) => (
                          <div key={ri}>
                            👁 {r.fact}
                            <span style={{ color: "var(--text-dim)" }}>
                              （{r.reader_knows ? "读者知" : "读者未知"}
                              {r.known_by.length ? `；角色知：${r.known_by.join("、")}` : ""}
                              {r.misled_by.length ? `；误信：${r.misled_by.join("、")}` : ""}）
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4 }}>
                      📈 {s.value.from || "?"} → {s.value.to || "?"}
                      <span style={{ marginLeft: 12 }}>🧵 {s.lines.length ? s.lines.map(storylineName).join("、") : "—"}</span>
                    </div>
                    {s.forbidden.length > 0 && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                        🚫 禁写：{s.forbidden.join("；")}
                      </div>
                    )}
                    {(s.foreshadow?.setup || s.foreshadow?.resolves?.length > 0) && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                        📌 伏笔：{s.foreshadow.setup ? `埋设「${s.foreshadow.setup}」` : ""}
                        {s.foreshadow.resolves?.length ? ` 回收 ${s.foreshadow.resolves.length} 条（${s.foreshadow.resolves.join("、")}）` : ""}
                      </div>
                    )}
                    {s.supplements.length > 0 && (
                      <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4, color: "var(--text-dim)" }}>
                        {s.supplements.map((x, si) => (
                          <div key={si}>
                            🧩【补·剧情】{x.text}
                            {x.confirmed ? "（已确认）" : "（待确认）"}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="actions">
                    <button className="btn sm ghost" title="上移" disabled={i === 0 || busy} onClick={() => void moveShot(i, -1)}>↑</button>
                    <button className="btn sm ghost" title="下移" disabled={i === sb.shots.length - 1 || busy} onClick={() => void moveShot(i, 1)}>↓</button>
                    <button className="btn sm ghost" title="编辑本镜" disabled={busy} onClick={() => openShotEdit(s, i)}>编辑</button>
                    <button className="btn sm danger" disabled={busy} onClick={() => void removeShot(i)}>删除</button>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
              <button className="btn sm" onClick={openNewShot} disabled={busy || sb.shots.length >= 12}>＋ 添加分镜</button>
              {sb.status !== "confirmed" && (
                <button className="btn sm primary" onClick={() => void confirmStoryboard()} disabled={busy}>
                  ✅ 确认本章分镜
                </button>
              )}
              {sb.status === "confirmed" && (
                <span style={{ fontSize: 12, color: "var(--text-dim)" }}>已确认。编辑任意字段后会自动回到草稿。</span>
              )}
            </div>
          </div>
        )}
      </div>

      {editing && (
        <div className="modal-mask">
          <div className="sticker-modal pp-edit-modal" style={{ width: 820, maxWidth: "96vw" }} onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">
              ✏️ {editing.index == null ? "新增分镜" : `编辑分镜 #${editing.index + 1}`}
            </div>
            <div className="pp-edit-body">
              {editErr && <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>{editErr}</div>}
              <div className="row">
                <label className="field">
                  <span className="label">分镜标题</span>
                  <input className="ed-input" value={editing.form.title} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, title: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">字数预算</span>
                  <input className="ed-input" type="number" min={100} value={editing.form.wordBudget}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, wordBudget: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">落点类型</span>
                  <select className="ed-input" value={editing.form.endType}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, endType: e.target.value } })}>
                    {tagOptions.map((t) => <option key={t} value={t}>{t}{strongTags.has(t) ? "" : "（收束型/非强标签）"}</option>)}
                  </select>
                </label>
              </div>
              <label className="field">
                <span className="label">本章重头戏角色（每章必须有 1 个主；副重头戏可选 1 个；变更保存后自动全章校准）</span>
                <select className="ed-input" value={editing.form.highlightRole}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, highlightRole: e.target.value as StoryboardHighlightRole } })}>
                  <option value="">不是重头戏</option>
                  <option value="main">主重头戏（旧主会自动降为副/普通）</option>
                  <option value="secondary">副重头戏（旧副会自动降为普通）</option>
                </select>
              </label>
              {editing.form.highlightRole && (
                <>
                  <label className="field">
                    <span className="label">重头戏理由 / 本镜必须写透的点（建议填写）</span>
                    <input className="ed-input" value={editing.form.highlightReason}
                      onChange={(e) => setEditing({ ...editing, form: { ...editing.form, highlightReason: e.target.value } })}
                      placeholder="例：主角当众失去最后退路，本镜要写透这次选择" />
                  </label>
                  <div className="field">
                    <span className="label">命中的重头戏标准（只勾实际命中的）</span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                      {HIGHLIGHT_CRITERIA.map((c) => (
                        <label key={c.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                          <input type="checkbox" style={{ width: "auto" }} checked={editing.form.highlightCriteria.includes(c.id)}
                            onChange={(e) => setEditing({
                              ...editing,
                              form: {
                                ...editing.form,
                                highlightCriteria: e.target.checked
                                  ? [...editing.form.highlightCriteria, c.id]
                                  : editing.form.highlightCriteria.filter((x) => x !== c.id)
                              }
                            })} />
                          {c.label}
                        </label>
                      ))}
                    </div>
                  </div>
                </>
              )}
              <div className="row">
                <label className="field">
                  <span className="label">场景地点 where</span>
                  <input className="ed-input" value={editing.form.where}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, where: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">时间/衔接 time</span>
                  <input className="ed-input" value={editing.form.time}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, time: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">视角 pov</span>
                  <input className="ed-input" value={editing.form.pov}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, pov: e.target.value } })} />
                </label>
              </div>
              <label className="field">
                <span className="label">承接上一镜（第 2 镜起：上一镜留下什么 → 什么触发进入本镜 → 如何落入本场；有意突变可注明）</span>
                <textarea className="ed-input" rows={2} value={editing.form.transitionFromPrev}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, transitionFromPrev: e.target.value } })}
                  placeholder="例：上一镜刘据把话筒放下，记者会散场；他收到父亲短信，动作由此转入车内。" />
              </label>
              <label className="field">
                <span className="label">出场人物（每行一个：姓名｜本镜为何在场）</span>
                <textarea className="ed-input" rows={3} value={editing.form.castText}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, castText: e.target.value } })}
                  placeholder={"刘据｜替父亲挡下镜头\n卫子夫｜在场观察"} />
              </label>
              <label className="field">
                <span className="label">事件链（谁/为什么 → 做了什么 → 谁或局面如何反应；允许链式；不写具体动作、表情、语气、台词）</span>
                <textarea className="ed-input" rows={3} value={editing.form.conflictAction}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, conflictAction: e.target.value } })} />
              </label>
              <div className="row">
                <label className="field">
                  <span className="label">价值变化·入场 from</span>
                  <input className="ed-input" value={editing.form.valueFrom}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, valueFrom: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">价值变化·离场 to</span>
                  <input className="ed-input" value={editing.form.valueTo}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, valueTo: e.target.value } })} />
                </label>
              </div>
              <label className="field">
                <span className="label">质感目标（只写要什么效果/潜台词；不写具体动作、表情、语气或台词）</span>
                <textarea className="ed-input" rows={2} value={editing.form.textureGoal}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, textureGoal: e.target.value } })} />
              </label>
              <label className="field">
                <span className="label">禁写（每行一条，0–3 条；本镜不得提前/写出的内容）</span>
                <textarea className="ed-input" rows={2} value={editing.form.forbidden}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, forbidden: e.target.value } })} />
              </label>

              <div className="field">
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <span className="label" style={{ margin: 0 }}>信息揭露 reveals（0–2 条，不重复）</span>
                  <button type="button" className="btn sm" onClick={() => setEditing({ ...editing, form: { ...editing.form, reveals: [...editing.form.reveals, { fact: "", readerKnows: false, knownBy: "", misledBy: "" }] } })}>＋ 添加</button>
                </div>
                {editing.form.reveals.map((r, ri) => (
                  <div key={ri} style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", marginBottom: 6 }}>
                    <input className="ed-input" style={{ flex: "1 1 240px", minWidth: 180, padding: "4px 8px", fontSize: 12 }} placeholder="事实/信息状态"
                      value={r.fact}
                      onChange={(e) => setEditing({ ...editing, form: { ...editing.form, reveals: editing.form.reveals.map((x, j) => j === ri ? { ...x, fact: e.target.value } : x) } })} />
                    <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
                      <input type="checkbox" style={{ width: "auto" }} checked={r.readerKnows}
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, reveals: editing.form.reveals.map((x, j) => j === ri ? { ...x, readerKnows: e.target.checked } : x) } })} />
                      读者知
                    </label>
                    <input className="ed-input" style={{ width: 130, padding: "4px 8px", fontSize: 12 }} placeholder="角色知（顿号）"
                      value={r.knownBy}
                      onChange={(e) => setEditing({ ...editing, form: { ...editing.form, reveals: editing.form.reveals.map((x, j) => j === ri ? { ...x, knownBy: e.target.value } : x) } })} />
                    <input className="ed-input" style={{ width: 130, padding: "4px 8px", fontSize: 12 }} placeholder="误信（顿号）"
                      value={r.misledBy}
                      onChange={(e) => setEditing({ ...editing, form: { ...editing.form, reveals: editing.form.reveals.map((x, j) => j === ri ? { ...x, misledBy: e.target.value } : x) } })} />
                    <button type="button" className="btn sm danger" onClick={() => setEditing({ ...editing, form: { ...editing.form, reveals: editing.form.reveals.filter((_, j) => j !== ri) } })}>删除</button>
                  </div>
                ))}
              </div>

              <div className="field">
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <span className="label" style={{ margin: 0 }}>剧情补充（只写新增且会影响后文的事实；需确认）</span>
                  <button type="button" className="btn sm" onClick={() => setEditing({ ...editing, form: { ...editing.form, supplements: [...editing.form.supplements, { text: "", confirmed: false }] } })}>＋ 添加</button>
                </div>
                {editing.form.supplements.map((x, si) => (
                  <div key={si} style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", marginBottom: 6 }}>
                    <input className="ed-input" style={{ flex: "1 1 260px", minWidth: 180, padding: "4px 8px", fontSize: 12 }} placeholder="新增且会影响后文的剧情事实"
                      value={x.text}
                      onChange={(e) => setEditing({ ...editing, form: { ...editing.form, supplements: editing.form.supplements.map((v, j) => j === si ? { ...v, text: e.target.value } : v) } })} />
                    <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
                      <input type="checkbox" style={{ width: "auto" }} checked={x.confirmed}
                        onChange={(e) => setEditing({ ...editing, form: { ...editing.form, supplements: editing.form.supplements.map((v, j) => j === si ? { ...v, confirmed: e.target.checked } : v) } })} />
                      已确认
                    </label>
                    <button type="button" className="btn sm danger" onClick={() => setEditing({ ...editing, form: { ...editing.form, supplements: editing.form.supplements.filter((_, j) => j !== si) } })}>删除</button>
                  </div>
                ))}
              </div>

              {storylines.length > 0 && (
                <div className="field">
                  <span className="label">🧵 本镜推进的故事线</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                    {storylines.map((sl) => (
                      <label key={sl.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={editing.form.lines.includes(sl.id)}
                          onChange={(e) => setEditing({ ...editing, form: { ...editing.form, lines: e.target.checked ? [...editing.form.lines, sl.id] : editing.form.lines.filter((x) => x !== sl.id) } })} />
                        <span>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {openForeshadows.length > 0 && (
                <div className="field">
                  <span className="label">📌 回收已有伏笔</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                    {openForeshadows.map((f) => (
                      <label key={f.id} style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 12, cursor: "pointer" }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={editing.form.resolves.includes(f.id)}
                          onChange={(e) => setEditing({ ...editing, form: { ...editing.form, resolves: e.target.checked ? [...editing.form.resolves, f.id] : editing.form.resolves.filter((x) => x !== f.id) } })} />
                        <span>{f.content.slice(0, 30)}{f.content.length > 30 ? "…" : ""}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="row">
                <label className="field">
                  <span className="label">本镜新埋伏笔（可选）</span>
                  <input className="ed-input" value={editing.form.foreshadowSetup}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, foreshadowSetup: e.target.value } })} />
                </label>
                <label className="field">
                  <span className="label">伏笔说明（可选）</span>
                  <input className="ed-input" value={editing.form.foreshadowNote}
                    onChange={(e) => setEditing({ ...editing, form: { ...editing.form, foreshadowNote: e.target.value } })} />
                </label>
              </div>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 8 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={editing.form.carriesToNext}
                  onChange={(e) => setEditing({ ...editing, form: { ...editing.form, carriesToNext: e.target.checked } })} />
                本镜把动作/悬念延续到下一章
              </label>
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setEditing(null)} disabled={saving}>取消</button>
              <button className="btn sm primary" onClick={() => void saveShot()} disabled={saving || busyJob}>
                {saving ? "保存中…" : "保存本镜"}
              </button>
            </div>
          </div>
        </div>
      )}

      {frameEdit && (
        <div className="modal-mask">
          <div className="sticker-modal pp-edit-modal" style={{ width: 680, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">🎥 编辑章级框架</div>
            <div className="pp-edit-body">
              <label className="field">
                <span className="label">POV 方案（谁在哪些镜；切换点在哪镜末）</span>
                <textarea className="ed-input" rows={3} value={frameEdit.povPlan}
                  onChange={(e) => setFrameEdit({ ...frameEdit, povPlan: e.target.value })} />
              </label>
              <div className="row">
                <label className="field">
                  <span className="label">承接上一章</span>
                  <input className="ed-input" value={frameEdit.fromPrev}
                    onChange={(e) => setFrameEdit({ ...frameEdit, fromPrev: e.target.value })} />
                </label>
                <label className="field">
                  <span className="label">跨章说明</span>
                  <input className="ed-input" value={frameEdit.note}
                    onChange={(e) => setFrameEdit({ ...frameEdit, note: e.target.value })} />
                </label>
              </div>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 8 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={frameEdit.toNext}
                  onChange={(e) => setFrameEdit({ ...frameEdit, toNext: e.target.checked })} />
                本章有内容跨到下一章
              </label>
            </div>
            <div className="pp-edit-foot" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setFrameEdit(null)} disabled={saving}>取消</button>
              <button className="btn sm primary" onClick={() => void saveFrame()} disabled={saving || busyJob}>
                {saving ? "保存中…" : "保存框架"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
