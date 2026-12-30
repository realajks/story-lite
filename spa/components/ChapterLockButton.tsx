"use client";

import { useState } from "react";
import { outlineApi } from "../api/client";
import {
  CHAPTER_LOCK_META,
  LockGlyph,
  chapterLockKind,
  chapterLockTip,
  nextChapterLockState
} from "./ChapterLockIcon";

/**
 * 可点击的章节锁按钮：无锁（灰）→ 黄锁（章设定）→ 绿锁（正文）→ 红锁（两者）→ 无锁，循环。
 * compact=true 时只显示图标（左侧卷章树用）。
 */
export default function ChapterLockButton({
  chapterId,
  locked,
  settingsLocked,
  onChanged,
  onStateChange,
  compact = false,
  showLabel = true
}: {
  chapterId: string;
  locked?: boolean;
  settingsLocked?: boolean;
  onChanged?: () => Promise<void> | void;
  onStateChange?: (next: { locked: boolean; settings_locked: boolean }) => void;
  compact?: boolean;
  showLabel?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const kind = chapterLockKind({ locked, settings_locked: settingsLocked });
  const next = nextChapterLockState({ locked, settings_locked: settingsLocked });
  const nextKind = chapterLockKind(next);
  const meta = kind === "none" ? null : CHAPTER_LOCK_META[kind];
  const nextMeta = nextKind === "none" ? null : CHAPTER_LOCK_META[nextKind];
  const color = meta ? meta.color : "var(--text-faint)";
  const currentLabel = meta ? meta.label : "未锁定";
  const nextLabel = nextMeta ? nextMeta.label : "未锁定";
  const tip = chapterLockTip({ locked, settings_locked: settingsLocked });
  const label = meta ? meta.badge : "锁定";
  const title = `${tip} 点击切换为：${nextLabel}。`;

  const cycle = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await outlineApi.updateChapter(chapterId, next);
      if (!res?.chapter) throw new Error("保存失败");
      onStateChange?.(next);
      try { await onChanged?.(); } catch { /* 保存已成功，刷新失败不打断 */ }
    } catch (e) {
      window.alert((e as Error).message || "锁定状态保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (compact) {
    return (
      <button
        type="button"
        title={title}
        aria-label={`锁定状态：${currentLabel}，点击切换`}
        disabled={saving}
        onClick={(e) => { e.stopPropagation(); void cycle(); }}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          marginLeft: 2,
          padding: 2,
          border: "none",
          background: "transparent",
          cursor: saving ? "default" : "pointer",
          opacity: saving ? 0.55 : 1
        }}
      >
        <LockGlyph color={color} size={18} open={kind === "none"} />
      </button>
    );
  }

  return (
    <button
      type="button"
      className="btn sm"
      title={title}
      aria-label={`锁定状态：${currentLabel}，点击切换`}
      disabled={saving}
      onClick={(e) => { e.stopPropagation(); void cycle(); }}
    >
      <LockGlyph color={color} size={13} open={kind === "none"} />
      {showLabel && <span style={{ marginLeft: 3 }}>{label}</span>}
    </button>
  );
}
