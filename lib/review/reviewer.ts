import path from "node:path";
import { getChapterContent } from "../services/content.js";
import { getChapter } from "../services/outline.js";
import { getStory } from "../services/story.js";
import { storyDir, writeJSON, readJSON, chapterDirById } from "../services/storage.js";
import { computeStats, checkBaseline, pickBaseline, splitParagraphs, type Deviation, type TextStats } from "./stats.js";
import { readActiveRules } from "./styles.js";
import { getFeatureTemperature, getFeatureMaxTokens } from "../services/settings.js";
import { reviewerPrompt } from "../prompts/reviewer.js";
import type { AIClient } from "../ai/client.js";

export interface ReviewHit {
  paragraph: number;   // 1-based 段号
  snippet: string;
  rule: string;
  problem: string;
  suggestion: string;
}

export interface ReviewRecord {
  chapter_id: string;
  story_id: string;
  genre: string;
  checked_at: number;
  stats: TextStats;
  deviations: Deviation[];
  hits: ReviewHit[];
  verified: number[];   // 无命中段号
  note?: string;
}

// 卷/章子目录布局：审查记录落 卷N/第M章/review.json，单章单条。

function reviewFileForChapter(chapterId: string): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  return cDir ? path.join(cDir, "review.json") : null;
}

export function getReview(chapterId: string): ReviewRecord | null {
  const file = reviewFileForChapter(chapterId);
  if (!file) return null;
  return readJSON<ReviewRecord | null>(file, null);
}

/** 运行文风审查：量化自检（无需 AI）+ LLM 逐段判定（需要 AI Key） */
export async function runReview(client: AIClient, chapterId: string, style?: string): Promise<ReviewRecord> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");

  const view = getChapterContent(chapterId);
  const content = (view?.user_version || view?.ai_draft || "") ?? "";
  if (!content.trim()) throw new Error("本章还没有正文，先去写一点再来审查");

  // 1) 量化自检（机械判据，不依赖 AI）
  const stats = computeStats(content);
  const deviations = checkBaseline(stats, pickBaseline(story.genre ?? ""));

  // 2) LLM 逐段判定（低温，保确定性）；未配置 Key 或调用失败时降级为仅量化自检
  const paragraphs = splitParagraphs(content);
  let hits: ReviewHit[] = [];
  let note: string | undefined;
  const ready = client.ready();
  if (!ready.ok) {
    note = `AI 未配置（${ready.reason}），本次仅量化自检，未做逐段判定`;
  } else {
    try {
      const rules = readActiveRules(ch.story_id, style);
      const result = await client.chatJSON<{
        hits?: ReviewHit[];
        note?: string;
      }>(
        [
          { role: "system", content: "你是一位严格的小说文风审查员。" },
          { role: "user", content: reviewerPrompt(paragraphs, rules, story.genre ?? "") }
        ],
        { temperature: getFeatureTemperature("reviewer"), maxTokens: getFeatureMaxTokens("reviewer") }
      );

      hits = (result.hits ?? [])
        .filter((h) => Number.isFinite(h?.paragraph) && h.paragraph >= 1 && h.paragraph <= paragraphs.length)
        .map((h) => ({ ...h, snippet: paragraphs[h.paragraph - 1].slice(0, 80) }));
      note = result.note;
    } catch (e) {
      note = `LLM 逐段判定失败：${(e as Error).message.slice(0, 200)}；本次仅量化自检`;
    }
  }
  const hitSet = new Set(hits.map((h) => h.paragraph));
  const verified = paragraphs.map((_, i) => i + 1).filter((n) => !hitSet.has(n));

  const record: ReviewRecord = {
    chapter_id: chapterId,
    story_id: ch.story_id,
    genre: story.genre ?? "",
    checked_at: Date.now(),
    stats,
    deviations,
    hits,
    verified,
    note
  };

  const file = reviewFileForChapter(chapterId);
  if (file) writeJSON(file, record);
  return record;
}
