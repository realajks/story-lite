import path from "node:path";
import { getChapterContent, type PlotSegment } from "../services/content.js";
import { getChapter } from "../services/outline.js";
import { getPlotPoints } from "../services/detail.js";
import { getStory } from "../services/story.js";
import { dataRoot, writeJSON, readJSON } from "../services/storage.js";
import { readActiveRules, backupStoryStyle, appendToStoryStyle, formatLearningSection, storyStyleVersion } from "./styles.js";
import { getFeatureTemperature, getFeatureMaxTokens } from "../services/settings.js";
import { learnerPrompt, type LearnItem } from "../prompts/learner.js";
import { stripHtml, splitParagraphs } from "./stats.js";
import type { AIClient } from "../ai/client.js";

export interface LearnDiffItem {
  label: string;
  original: string;
  modified: string;
  changed: boolean;
}

export interface LearnedRule {
  rule_id: string;
  category?: string;
  applies_genre?: string;
  description: string;
  example?: string;
  density?: string;
}

export interface LearnResult {
  chapter_id: string;
  story_id: string;
  genre: string;
  at: number;
  diff: LearnDiffItem[];
  diff_summary: string;
  added: LearnedRule[];
  modified: LearnedRule[];
  reinforced: LearnedRule[];
  version: number;
}

interface LearnRecord {
  chapter_id: string;
  story_id: string;
  at: number;
  version: number;
  added: number;
  modified: number;
  reinforced: number;
  diff_summary: string;
}

const LEARNINGS_FILE = () => path.join(dataRoot, "learnings.json");

// ===== diff 构建（不改动文件，可预览） =====

/** 段级对齐：LCS 匹配段落（相同文本视为未改） */
function alignParagraphs(original: string, modified: string): LearnDiffItem[] {
  const a = splitParagraphs(original).map((p) => p.trim());
  const b = splitParagraphs(modified).map((p) => p.trim());
  const same = (x: string, y: string) => x === y;
  // 简单 LCS 对齐
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = same(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: LearnDiffItem[] = [];
  let i = 0, j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && same(a[i], b[j])) {
      i++; j++;
    } else if (j < n && (i >= m || dp[i][j + 1] >= dp[i + 1][j])) {
      out.push({ label: `插入段落 ${j + 1}`, original: "", modified: b[j], changed: true });
      j++;
    } else if (i < m) {
      out.push({ label: `段落 ${i + 1}`, original: a[i], modified: b[j] ?? "", changed: true });
      i++;
      if (j < n) j++;
    }
  }
  return out;
}

/** 构建 diff：有 segments 按剧情点，否则按段级对齐 */
export function buildDiff(chapterId: string): { diff: LearnDiffItem[]; hasAi: boolean; hasUser: boolean; unchanged: boolean } {
  const view = getChapterContent(chapterId);
  if (!view) return { diff: [], hasAi: false, hasUser: false, unchanged: true };
  const hasAi = Boolean(view.ai_draft);
  const hasUser = Boolean(view.user_version);
  let diff: LearnDiffItem[] = [];
  if (view.segments.length > 0) {
    const points = getPlotPoints(chapterId);
    diff = view.segments
      .map((s: PlotSegment) => {
        const p = points.find((x) => x.id === s.plot_point_id);
        const o = stripHtml(s.ai).trim();
        const m = stripHtml(s.user).trim();
        return { label: `剧情点${s.seq}${p?.function ? `（${p.function}）` : ""}`, original: o, modified: m, changed: o !== m };
      })
      .filter((d) => d.changed);
  } else if (view.user_version && view.ai_draft) {
    diff = alignParagraphs(view.ai_draft, view.user_version);
  } else if (view.user_version && !view.ai_draft) {
    // 无 AI 原稿：用户直接写的正文，段落全视为"新增"（初始学习）
    diff = splitParagraphs(view.user_version).map((p, idx) => ({
      label: `段落 ${idx + 1}`, original: "", modified: p.trim(), changed: true
    }));
  }
  return { diff, hasAi, hasUser, unchanged: diff.length === 0 };
}

// ===== 学习执行 =====

export function listLearnings(): LearnRecord[] {
  return readJSON<LearnRecord[]>(LEARNINGS_FILE(), []);
}

export async function runLearning(client: AIClient, chapterId: string, style?: string): Promise<LearnResult> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");

  const { diff, hasAi, hasUser, unchanged } = buildDiff(chapterId);
  if (!hasUser) throw new Error("本章还没有正文");
  if (!hasAi) throw new Error("本章没有 AI 原稿（ai_draft）。请先「🤖 成章」生成一稿，再修改后学习");
  if (unchanged) throw new Error("你的修改稿和 AI 原稿没有实质差异，暂无可学习的内容");

  const items: LearnItem[] = diff
    .filter((d) => d.changed)
    .map((d) => ({ seq: null, label: d.label, original: d.original, modified: d.modified }))
    .slice(0, 30); // 单次学习样本上限，防止超长

  const rules = readActiveRules(ch.story_id, style, 12000);
  const result = await client.chatJSON<{
    diff_summary?: string;
    added?: LearnedRule[];
    modified?: LearnedRule[];
    reinforced?: LearnedRule[];
  }>(
    [
      { role: "system", content: "你是「写作风格解剖师」，负责从用户修改中提炼写作习惯。" },
      { role: "user", content: learnerPrompt(story.genre ?? "", rules, items) }
    ],
    { temperature: getFeatureTemperature("learner"), maxTokens: getFeatureMaxTokens("learner") }
  );

  const added = result.added ?? [];
  const modified = result.modified ?? [];
  const reinforced = result.reinforced ?? [];

  // 写回故事活动模板：先备份旧版 → 追加增量 → 版本 = 备份数
  const styleName = style || "默认文风";
  backupStoryStyle(ch.story_id, styleName);
  const atLabel = new Date().toISOString().slice(0, 10);
  appendToStoryStyle(ch.story_id, styleName, formatLearningSection(atLabel, { added, modified, reinforced }));
  const styleVersion = storyStyleVersion(ch.story_id, styleName);

  const record: LearnRecord = {
    chapter_id: chapterId,
    story_id: ch.story_id,
    at: Date.now(),
    version: styleVersion,
    added: added.length,
    modified: modified.length,
    reinforced: reinforced.length,
    diff_summary: result.diff_summary ?? ""
  };
  const history = listLearnings();
  history.push(record);
  writeJSON(LEARNINGS_FILE(), history);

  return {
    chapter_id: chapterId,
    story_id: ch.story_id,
    genre: story.genre ?? "",
    at: record.at,
    diff,
    diff_summary: record.diff_summary,
    added,
    modified,
    reinforced,
    version: styleVersion
  };
}
