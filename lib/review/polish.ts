import { getChapterContent } from "../services/content.js";
import { getChapter } from "../services/outline.js";
import { getStory } from "../services/story.js";
import { readActiveRules } from "./styles.js";
import { getFeatureTemperature, getFeatureMaxTokens } from "../services/settings.js";
import { polisherPrompt } from "../prompts/reviewer.js";
import type { AIClient } from "../ai/client.js";

export interface PolishResult {
  original: string;
  polished: string;
  note: string;
}

/** AI 润色（执行型，低温；只按指令/风格改，不做越权重写） */
export async function polishChapter(
  client: AIClient,
  chapterId: string,
  instruction: string,
  style?: string
): Promise<PolishResult> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const story = getStory(ch.story_id);
  if (!story) throw new Error("故事不存在");

  const view = getChapterContent(chapterId);
  const original = (view?.user_version || view?.ai_draft || "") ?? "";
  if (!original.trim()) throw new Error("本章还没有正文");

  const rules = readActiveRules(ch.story_id, style, 12000);
  const result = await client.chatJSON<{ polished?: string; note?: string }>(
    [
      { role: "system", content: "你是一位小说润色师。" },
      { role: "user", content: polisherPrompt(original, instruction, rules, story.genre ?? "") }
    ],
    { temperature: getFeatureTemperature("polisher"), maxTokens: getFeatureMaxTokens("polisher") }
  );

  return {
    original,
    polished: result.polished ?? "",
    note: result.note ?? ""
  };
}
