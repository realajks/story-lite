import type { StoryReviewCategory, StoryReviewSeverity } from "../types";

export const STORY_REVIEW_CATEGORY_LABEL: Record<StoryReviewCategory, string> = {
  event_coverage: "事件覆盖",
  causality: "因果衔接",
  motivation: "人物动机",
  pov: "POV 连续",
  emotion_arc: "情绪弧线",
  scene_transition: "场景转场",
  scene_pacing: "场景与节奏",
  ending: "结尾落点（本章承诺）",
  ex_post_emotion: "事后旁白总结情绪",
  ai_flavor: "AI味/套路化表达",
  weak_hook: "章尾钩子软弱（追读牵引）",
  other: "其他"
};

export const STORY_REVIEW_SEVERITY_LABEL: Record<StoryReviewSeverity, string> = {
  critical: "严重",
  major: "重要",
  minor: "一般",
  suggestion: "建议"
};

/** 正文标注色：全部走主题变量，深色/明亮模式都能看清。 */
export const STORY_REVIEW_SEVERITY_STYLE: Record<StoryReviewSeverity, { bg: string; border: string; fg: string }> = {
  critical: { bg: "var(--red-soft)", border: "var(--red)", fg: "var(--red)" },
  major: { bg: "var(--accent-soft)", border: "var(--accent)", fg: "var(--accent)" },
  minor: { bg: "var(--blue-soft)", border: "var(--blue)", fg: "var(--blue)" },
  suggestion: { bg: "var(--bg-elev2)", border: "var(--border)", fg: "var(--text-dim)" }
};
