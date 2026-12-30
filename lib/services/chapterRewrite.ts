import { assertChapterUnlocked, clearChapterContent } from "./content.js";
import { removeChapterEvents } from "./characters.js";
import { removeChapterStorylineEventsMany } from "./storylines.js";
import { purgePendingForeshadowsOfChapter } from "./foreshadow.js";
import { getChapter, updateChapter } from "./outline.js";
import { clearAllPendingAI } from "./pendingAI.js";

/**
 * 成章重写前的统一清理（与 /api/chapters/[id]/content/clear 同语义）：
 * 旧稿改名 .legacy 留档 → 清空正文 → 清人物经历/故事线推进/待确认伏笔/定稿归纳摘要。
 * 单章成章与批量成章都走这里，避免两处行为漂移。
 */
export function clearChapterForRewrite(chapterId: string): { cleared: boolean; chapter: ReturnType<typeof getChapter> } {
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  assertChapterUnlocked(chapterId);
  try { clearAllPendingAI(chapterId); } catch { /* 尽力而为 */ }
  const r = clearChapterContent(chapterId);
  try { removeChapterEvents(chapter.story_id, chapterId); } catch { /* 尽力而为 */ }
  try { removeChapterStorylineEventsMany(chapter.story_id, [chapterId]); } catch { /* 尽力而为 */ }
  try { purgePendingForeshadowsOfChapter(chapter.story_id, chapterId); } catch { /* 尽力而为 */ }
  try {
    updateChapter(chapterId, { prose_summary: "", digested_at: 0 });
  } catch { /* 尽力而为 */ }
  return { cleared: r.cleared, chapter: getChapter(chapterId) };
}
