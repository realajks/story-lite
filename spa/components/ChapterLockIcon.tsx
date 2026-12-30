import type { CSSProperties } from "react";
import { BODY_LOCKED_MESSAGE } from "../lib/chapterLockMessage";

/** 章节锁状态：green=锁正文，yellow=锁章设定，red=两者都锁 */
export type ChapterLockKind = "none" | "body" | "settings" | "both";

export const LOCK_COLORS = {
  body: "#3DA46A",
  settings: "#F2B90D",
  both: "#E5484D"
} as const;

export const CHAPTER_LOCK_META: Record<Exclude<ChapterLockKind, "none">, {
  color: string;
  label: string;
  badge: string;
  tip: string;
}> = {
  body: {
    color: LOCK_COLORS.body,
    label: "正文已锁定（定稿）",
    badge: "正文锁",
    tip: `绿锁：${BODY_LOCKED_MESSAGE} 禁止手动修改正文与所有会改写正文的工作流；批量成章跳过本章（含章设定），重生成卷章目时保留本章。`
  },
  settings: {
    color: LOCK_COLORS.settings,
    label: "章设定已锁定",
    badge: "章设定锁",
    tip: "黄锁：章设定已锁定——批量成章不改写章设定、不做 AI 分析；分镜与正文照常，重生成卷章目时保留本章。"
  },
  both: {
    color: LOCK_COLORS.both,
    label: "正文与章设定均已锁定",
    badge: "双锁",
    tip: `红锁：${BODY_LOCKED_MESSAGE} 正文与章设定均已锁定，禁止手动修改正文与所有会改写正文的工作流；批量成章跳过本章，重生成卷章目时保留本章。`
  }
};

export function chapterLockKind(c: { locked?: boolean; settings_locked?: boolean }): ChapterLockKind {
  if (c.locked && c.settings_locked) return "both";
  if (c.locked) return "body";
  if (c.settings_locked) return "settings";
  return "none";
}

export function chapterLockTip(c: { locked?: boolean; settings_locked?: boolean }): string {
  const kind = chapterLockKind(c);
  if (kind === "none") return "未锁定。";
  return CHAPTER_LOCK_META[kind].tip;
}

/** 锁定循环：无锁（灰）→ 黄锁（章设定）→ 绿锁（正文）→ 红锁（两者）→ 无锁（灰） */
export function nextChapterLockState(c: { locked?: boolean; settings_locked?: boolean }): {
  locked: boolean;
  settings_locked: boolean;
} {
  const kind = chapterLockKind(c);
  if (kind === "none") return { locked: false, settings_locked: true };
  if (kind === "settings") return { locked: true, settings_locked: false };
  if (kind === "body") return { locked: true, settings_locked: true };
  return { locked: false, settings_locked: false };
}

/** 带描边的锁图标：深色主题下靠描边保持可见 */
export function LockGlyph({ color, size = 14, open = false }: { color: string; size?: number; open?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ display: "inline-block", flexShrink: 0, verticalAlign: "-2px" }}
    >
      <path
        d={open ? "M7.5 10.2V7.6a4.5 4.5 0 0 1 9 0" : "M7.5 10.2V7.6a4.5 4.5 0 0 1 9 0v2.6"}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <rect x="4.6" y="10" width="14.8" height="11" rx="2.6" fill={color} stroke="rgba(255,255,255,0.85)" strokeWidth="1.1" />
      <circle cx="12" cy="14.7" r="1.7" fill="rgba(255,255,255,0.94)" />
      <rect x="11.15" y="14.7" width="1.7" height="3.6" rx="0.85" fill="rgba(255,255,255,0.94)" />
    </svg>
  );
}

export function ChapterLockIcon({
  kind,
  size = 13,
  title,
  style
}: {
  kind: ChapterLockKind;
  size?: number;
  title?: string;
  style?: CSSProperties;
}) {
  if (kind === "none") return null;
  const meta = CHAPTER_LOCK_META[kind];
  return (
    <span title={title ?? meta.tip} style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, marginLeft: 2, ...style }}>
      <LockGlyph color={meta.color} size={size} />
    </span>
  );
}

export function ChapterLockBadge({ chapter }: { chapter: { locked?: boolean; settings_locked?: boolean } }) {
  const kind = chapterLockKind(chapter);
  if (kind === "none") return null;
  const meta = CHAPTER_LOCK_META[kind];
  return (
    <span
      className="badge faint"
      title={meta.tip}
      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
    >
      <LockGlyph color={meta.color} size={11} />
      {meta.badge}
    </span>
  );
}
