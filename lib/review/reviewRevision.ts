import type { AIClient } from "../ai/client.js";
import { getChapter } from "../services/outline.js";
import { countWords, getChapterContent, htmlFromPlain } from "../services/content.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "../services/settings.js";
import { readActivePolishRules, readActiveRules } from "./styles.js";
import { extractStyleTagRules, filterTagRules } from "./styleTags.js";
import { reviewRevisionSystemPrompt, reviewRevisionUserPrompt } from "../prompts/reviewRevision.js";
import { getStoryReview } from "./storyReview.js";
import { readSkillSection } from "../skills/skills.js";
import { getStoryboard } from "../services/storyboard.js";

export interface ReviewRevisionResult {
  original: string;
  revised: string;
  note: string;
  content_updated_at: number;
  word_count: number;
  review_reviewed_at: number;
}

/**
 * 按当前（未过期）复核报告生成修订稿；只返回对照稿，不直接写正文。
 * 写入由 apply 路由在作者确认后执行，旧稿由 content 备份机制留档。
 */
export async function reviseChapterFromReview(
  client: AIClient,
  chapterId: string,
  opts?: { signal?: AbortSignal; style?: string }
): Promise<ReviewRevisionResult> {
  const { signal, style } = opts ?? {};
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const view = getChapterContent(chapterId);
  const original = (view?.user_version || view?.ai_draft || "") ?? "";
  if (!original.trim()) throw new Error("本章还没有正文，无法生成修订稿");

  const review = getStoryReview(chapterId);
  if (!review.report || review.report.status !== "completed") {
    throw new Error("请先完成文字与剧情复核，再按报告修改正文");
  }
  if (review.stale) {
    throw new Error("复核报告已过期；请先重新复核，再按最新报告修改正文");
  }

  const storyRulesRaw = readActiveRules(style, 200000);
  const tagInfo = extractStyleTagRules(storyRulesRaw);
  const usedTags = new Set((getStoryboard(chapterId)?.shots ?? []).map((shot) => shot.end_beat.type));
  const tagRules = filterTagRules(tagInfo.rules, usedTags);
  const storyRules = tagInfo.cleanText.slice(0, 8000);
  const polishRules = readActivePolishRules(style, 8000);
  const rules = [
    storyRules ? `【写作要求（故事相关）】\n${storyRules}` : "",
    polishRules ? `【文风润色要求（文字质量）】\n${polishRules}` : ""
  ].filter(Boolean).join("\n\n");
  const revisionRequirements = readSkillSection("review", "复核修订");

  const raw = await client.chatJSON<{ revised?: unknown; note?: unknown }>(
    [
      { role: "system", content: reviewRevisionSystemPrompt(revisionRequirements) },
      {
        role: "user",
        content: reviewRevisionUserPrompt({
          chapterNo: ch.chapter_no,
          title: ch.title || "未命名",
          content: original,
          report: review.report,
          rules,
          tagRules
        })
      }
    ],
    {
      temperature: getFeatureTemperature("polisher"),
      maxTokens: getFeatureMaxTokens("polisher"),
      signal
    }
  );

  const revised = htmlFromPlain(typeof raw.revised === "string" ? raw.revised : "").trim();
  if (!revised) throw new Error("模型未返回修订后的正文，请重试或换模型");
  const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 500) : "";

  return {
    original,
    revised,
    note,
    content_updated_at: view?.updated_at ?? 0,
    word_count: countWords(revised),
    review_reviewed_at: review.report.reviewed_at
  };
}
