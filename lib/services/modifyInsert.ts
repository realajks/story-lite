import type { AIClient } from "../ai/client.js";
import { getChapter, getVolumes, type ChapterRow } from "./outline.js";
import { getChapterContent } from "./content.js";
import { stripHtml } from "../review/stats.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { CHAPTER_LOCKED_MESSAGE } from "./content.js";
import {
  modifyInsertSystemPrompt,
  modifyInsertUserPrompt,
  type ModifyInsertLength
} from "../prompts/modifyInsert.js";

/** 插入点前后各保留的最大字数；服务端会再按段落边界收一次 */
const MAX_SIDE_CHARS = 2000;
/** 靠近章首时补上一章结尾的最大字数 */
const MAX_PREV_TAIL_CHARS = 600;

export interface ModifyInsertInput {
  idea: string;
  before?: string;
  after?: string;
  length?: ModifyInsertLength;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface ModifyInsertResult {
  text: string;
}

function tailByParagraph(text: string, limit: number): string {
  const t = text.trim();
  if (t.length <= limit) return t;
  let s = t.slice(-limit);
  const nl = s.indexOf("\n");
  if (nl >= 0 && nl < 200) s = s.slice(nl + 1);
  return s.trim();
}

function headByParagraph(text: string, limit: number): string {
  const t = text.trim();
  if (t.length <= limit) return t;
  let s = t.slice(0, limit);
  const nl = s.lastIndexOf("\n");
  if (nl > s.length * 0.6) s = s.slice(0, nl);
  return s.trim();
}

/** 插入点在章首附近时，补上一章结尾作为衔接参考（只取上一章，不注入全书大纲/故事线） */
function previousTail(chapter: ChapterRow): string {
  const volumes = getVolumes(chapter.story_id);
  const ordered = volumes
    .slice()
    .sort((a, b) => a.vol_no - b.vol_no)
    .flatMap((v) => v.chapters.slice().sort((a, b) => a.chapter_no - b.chapter_no));
  const idx = ordered.findIndex((c) => c.id === chapter.id);
  if (idx <= 0) return "";
  const prev = ordered[idx - 1];
  const content = getChapterContent(prev.id);
  const text = stripHtml(content?.user_version || content?.ai_draft || "");
  return tailByParagraph(text, MAX_PREV_TAIL_CHARS);
}

/** 清理模型输出：去掉可能的代码围栏/开头标签，保留正文段落 */
export function cleanInsertionText(raw: string): string {
  let t = raw.replace(/\r\n?/g, "\n").trim();
  t = t.replace(/^```[^\n]*\n?/, "").replace(/\n```$/, "").trim();
  // 常见的开头说明，仅在明确带有标签时清理
  t = t.replace(/^(?:以下是)?(?:插入(?:内容|正文)|正文内容)[：:]\s*\n?/u, "").trim();
  return t;
}

export async function generateModifyInsertion(
  client: AIClient,
  chapterId: string,
  input: ModifyInsertInput
): Promise<ModifyInsertResult> {
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  if (chapter.locked) throw new Error(CHAPTER_LOCKED_MESSAGE);
  const idea = (input.idea ?? "").trim();
  if (!idea) throw new Error("请先填写要插入的剧情思路。");

  const before = tailByParagraph(input.before ?? "", MAX_SIDE_CHARS);
  const after = headByParagraph(input.after ?? "", MAX_SIDE_CHARS);
  const previous = before.length < 300 ? previousTail(chapter) : "";
  const length: ModifyInsertLength = input.length ?? "auto";

  const messages = [
    { role: "system" as const, content: modifyInsertSystemPrompt() },
    {
      role: "user" as const,
      content: modifyInsertUserPrompt({
        chapterNo: chapter.chapter_no,
        title: chapter.title || "",
        summary: chapter.summary,
        before,
        after,
        previousTail: previous,
        idea,
        length
      })
    }
  ];

  const raw = await client.chatStream(messages, (delta) => input.onDelta?.(delta), {
    signal: input.signal,
    temperature: getFeatureTemperature("modify"),
    maxTokens: getFeatureMaxTokens("modify")
  });
  const text = cleanInsertionText(raw);
  if (!text) throw new Error("AI 未返回可插入的正文，请重试或换一个模型。");
  return { text };
}
