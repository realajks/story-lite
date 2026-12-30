import { useState } from "react";
import type { Chapter } from "../types";
import { chapterAnalyzeApi, type ChapterAnalyzeSuggestion } from "../api/client";
import { LOCK_COLORS, LockGlyph } from "./ChapterLockIcon";

export interface ChapterFormValues {
  settingsLocked: boolean;
  title: string;
  attributes: string;
  summary: string;
  wordTarget: string;
  readerEmotion: string;
  emotionLevel: string;
  emotionArc: string;
  // ===== 章级结构（高级，可折叠）=====
  beatRole: string;
  intensity: string;
  valueFrom: string;
  valueTo: string;
  turn: string;
  cost: string;
  conflictForm: string;
  hook: string;
}

export function chapterFormFrom(c?: Partial<Chapter>): ChapterFormValues {
  return {
    settingsLocked: Boolean(c?.settings_locked),
    title: c?.title ?? "",
    attributes: (c?.attributes ?? []).join("、"),
    summary: c?.summary ?? "",
    wordTarget: String(c?.word_target || 3000),
    readerEmotion: c?.reader_emotion ?? "",
    emotionLevel: c?.emotion_level ? String(c.emotion_level) : "",
    emotionArc: c?.emotion_arc ?? "",
    beatRole: c?.beat_role ?? "",
    intensity: c?.intensity ? String(c.intensity) : "",
    valueFrom: c?.value_from ?? "",
    valueTo: c?.value_to ?? "",
    turn: c?.turn ?? "",
    cost: c?.cost ?? "",
    conflictForm: c?.conflict_form ?? "",
    hook: c?.hook ?? ""
  };
}

function numIn(s: string, min: number, max: number): number | undefined {
  if (!s.trim()) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function chapterFormPayload(v: ChapterFormValues): {
  title: string;
  attributes: string[];
  summary: string;
  word_target: number;
  reader_emotion: string;
  emotion_level?: number;
  emotion_arc: string;
  beat_role?: string;
  intensity?: number;
  value_from?: string;
  value_to?: string;
  turn?: string;
  cost?: string;
  conflict_form?: string;
  hook?: string;
} {
  const opt = (s: string) => (s.trim() ? s.trim() : undefined);
  return {
    title: v.title.trim(),
    attributes: v.attributes.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean),
    summary: v.summary,
    word_target: Math.max(100, Number(v.wordTarget) || 3000),
    reader_emotion: v.readerEmotion,
    emotion_level: numIn(v.emotionLevel, 1, 10),
    emotion_arc: v.emotionArc,
    beat_role: opt(v.beatRole),
    intensity: numIn(v.intensity, 1, 5),
    value_from: opt(v.valueFrom),
    value_to: opt(v.valueTo),
    turn: opt(v.turn),
    cost: opt(v.cost),
    conflict_form: opt(v.conflictForm),
    hook: opt(v.hook)
  };
}

/** 把 AI 分析建议合并进表单（覆盖已有值；建议里没有的字段不动） */
export function applyAnalyzeSuggestion(v: ChapterFormValues, s: ChapterAnalyzeSuggestion): { next: ChapterFormValues; changed: string[] } {
  const next: ChapterFormValues = { ...v };
  const changed: string[] = [];
  if (s.attributes?.length) { next.attributes = s.attributes.join("、"); changed.push("属性标签"); }
  if (s.reader_emotion !== undefined) { next.readerEmotion = s.reader_emotion; changed.push("读者情绪"); }
  if (s.emotion_level !== undefined) { next.emotionLevel = String(s.emotion_level); changed.push("情绪强度"); }
  if (s.emotion_arc !== undefined) { next.emotionArc = s.emotion_arc; changed.push("情绪走向"); }
  if (s.beat_role !== undefined) { next.beatRole = s.beat_role; changed.push("章级功能"); }
  if (s.intensity !== undefined) { next.intensity = String(s.intensity); changed.push("冲突强度"); }
  if (s.value_from !== undefined) { next.valueFrom = s.value_from; changed.push("价值轴起点"); }
  if (s.value_to !== undefined) { next.valueTo = s.value_to; changed.push("价值轴终点"); }
  if (s.turn !== undefined) { next.turn = s.turn; changed.push("局面变化"); }
  if (s.cost !== undefined) { next.cost = s.cost; changed.push("代价"); }
  if (s.conflict_form !== undefined) { next.conflictForm = s.conflict_form; changed.push("冲突形式"); }
  if (s.hook !== undefined) { next.hook = s.hook; changed.push("章末钩子"); }
  return { next, changed };
}

/** 章节设定的多字段编辑（卷页新建/编辑、章节页章设定共用） */
export default function ChapterFormFields({
  value,
  onChange,
  titleRequired = false,
  chapterId,
  showSettingsLock = true
}: {
  value: ChapterFormValues;
  onChange: (patch: Partial<ChapterFormValues>) => void;
  titleRequired?: boolean;
  /** 有 chapterId 时显示「🔎 AI 分析」按钮（用本章剧情概要推算各设定字段） */
  chapterId?: string;
  /** 是否显示章设定锁勾选（章页已改用标题栏锁定按钮，卷页编辑仍保留） */
  showSettingsLock?: boolean;
}) {
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeErr, setAnalyzeErr] = useState("");
  const [reason, setReason] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);

  const runAnalyze = async () => {
    if (!chapterId) return;
    if (value.settingsLocked) {
      setAnalyzeErr("本章章设定已锁定：先解除锁定并保存，再做 AI 分析。");
      return;
    }
    if (!value.summary.trim()) {
      setAnalyzeErr("请先填写「本章剧情概要」，再点 AI 分析。");
      return;
    }
    setAnalyzing(true);
    setAnalyzeErr("");
    setReason("");
    setWarnings([]);
    try {
      const r = await chapterAnalyzeApi.run(chapterId);
      const { next, changed } = applyAnalyzeSuggestion(value, r.suggestion);
      onChange(next);
      setReason(r.suggestion.reason ?? "");
      setWarnings(r.warnings ?? []);
      if (changed.length === 0) setAnalyzeErr("AI 没有给出可填写的字段，请重试或手动填写。");
    } catch (e) {
      setAnalyzeErr((e as Error).message);
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <>
      {chapterId && showSettingsLock && (
        <div style={{ marginBottom: 12, padding: "8px 10px", border: "1px dashed var(--border)", borderRadius: 8 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
            <input
              type="checkbox"
              style={{ width: "auto" }}
              checked={value.settingsLocked}
              onChange={(e) => onChange({ settingsLocked: e.target.checked })}
            />
            <LockGlyph color={LOCK_COLORS.settings} size={14} />
            <span>章设定锁（黄锁）</span>
          </label>
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 4, lineHeight: 1.6 }}>
            锁定后：批量成章不改写章设定、不做章设定 AI 分析（分镜与正文照常生成）；重生成卷章目时保留本章；单章 AI 分析停用。
            手动修改不受影响。<b>保存后生效</b>；要再用 AI 分析需先解锁并保存。
          </div>
        </div>
      )}
      <label className="field">
        <span className="label">{titleRequired ? "章名（必填）" : "章名"}</span>
        <input className="ed-input" type="text" value={value.title} onChange={(e) => onChange({ title: e.target.value })} placeholder="如：风起云涌" />
      </label>
      <label className="field">
        <span className="label">属性标签（可选，顿号分隔：开端、铺垫、高潮…）</span>
        <input className="ed-input" type="text" value={value.attributes} onChange={(e) => onChange({ attributes: e.target.value })} placeholder="如：开端、重逢、冲突" />
      </label>
      <label className="field">
        <span className="label">本章剧情概要</span>
        <textarea className="ed-input" rows={4} value={value.summary} onChange={(e) => onChange({ summary: e.target.value })} />
      </label>
      {chapterId && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn sm primary"
              onClick={() => void runAnalyze()}
              disabled={analyzing || !value.summary.trim() || value.settingsLocked}
              title={value.settingsLocked ? "章设定已锁定：先解除锁定并保存，再做 AI 分析" : !value.summary.trim() ? "先填写本章剧情概要" : "AI 联系前后章、卷总纲、故事线、伏笔与人物，分析本章设定（会覆盖已有字段）"}
            >
              {analyzing ? "分析中…" : "🔎 AI 分析"}
            </button>
            <span style={{ fontSize: 12, color: "var(--text-faint)" }}>
              {analyzing ? "正在联系前后章与卷总纲分析…" : value.settingsLocked ? "章设定已锁定，AI 分析已停用" : "按本章剧情概要分析；结果直接填入下方字段（覆盖已有值），可再手动改"}
            </span>
          </div>
          {analyzeErr && <div className="notice error" style={{ marginTop: 6, fontSize: 12 }}>{analyzeErr}</div>}
          {reason && <div className="notice info" style={{ marginTop: 6, fontSize: 12, whiteSpace: "pre-wrap" }}>🧠 {reason}</div>}
          {warnings.length > 0 && (
            <div className="notice warn" style={{ marginTop: 6, fontSize: 12, whiteSpace: "pre-wrap" }}>
              提醒：{warnings.join("；")}
            </div>
          )}
        </div>
      )}
      <label className="field">
        <span className="label">目标字数</span>
        <input className="ed-input" type="number" min={100} step={100} value={value.wordTarget} onChange={(e) => onChange({ wordTarget: e.target.value })} />
      </label>
      <div className="row">
        <label className="field">
          <span className="label">读者情绪（可选）</span>
          <input className="ed-input" type="text" value={value.readerEmotion} onChange={(e) => onChange({ readerEmotion: e.target.value })} placeholder="如：不安、期待、心疼" />
        </label>
        <label className="field">
          <span className="label">情绪强度（1–10，可选）</span>
          <input className="ed-input" type="number" min={1} max={10} value={value.emotionLevel} onChange={(e) => onChange({ emotionLevel: e.target.value })} />
        </label>
      </div>
      <label className="field">
        <span className="label">情绪走向（可选）</span>
        <input className="ed-input" type="text" value={value.emotionArc} onChange={(e) => onChange({ emotionArc: e.target.value })} placeholder="如：不安→紧张→松一口气" />
      </label>

      <details style={{ marginTop: 4, marginBottom: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--text-dim)" }}>
          章级结构（高级；AI 分析也会填这些字段，可折叠）
        </summary>
        <div style={{ marginTop: 8 }}>
          <div className="row">
            <label className="field">
              <span className="label">章级功能 beat_role</span>
              <select className="ed-input" value={value.beatRole} onChange={(e) => onChange({ beatRole: e.target.value })}>
                <option value="">（未填）</option>
                {["建置", "发展", "转折", "中点", "高潮", "收束"].map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="label">冲突强度 intensity（1–5）</span>
              <input className="ed-input" type="number" min={1} max={5} value={value.intensity} onChange={(e) => onChange({ intensity: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span className="label">价值轴起点 value_from</span>
              <input className="ed-input" type="text" value={value.valueFrom} onChange={(e) => onChange({ valueFrom: e.target.value })} placeholder="如：信任" />
            </label>
            <label className="field">
              <span className="label">价值轴终点 value_to</span>
              <input className="ed-input" type="text" value={value.valueTo} onChange={(e) => onChange({ valueTo: e.target.value })} placeholder="如：怀疑" />
            </label>
          </div>
          <label className="field">
            <span className="label">局面变化 turn（这一章从什么变成什么）</span>
            <input className="ed-input" type="text" value={value.turn} onChange={(e) => onChange({ turn: e.target.value })} />
          </label>
          <label className="field">
            <span className="label">代价 cost（谁付出了什么）</span>
            <input className="ed-input" type="text" value={value.cost} onChange={(e) => onChange({ cost: e.target.value })} />
          </label>
          <div className="row">
            <label className="field">
              <span className="label">主冲突形式 conflict_form</span>
              <input className="ed-input" type="text" value={value.conflictForm} onChange={(e) => onChange({ conflictForm: e.target.value })} placeholder="会议/文件/传话/审讯/交易/对峙…" />
            </label>
            <label className="field">
              <span className="label">章末钩子 hook</span>
              <input className="ed-input" type="text" value={value.hook} onChange={(e) => onChange({ hook: e.target.value })} />
            </label>
          </div>
        </div>
      </details>
    </>
  );
}
