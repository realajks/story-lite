import { getVolumes } from "./outline.js";
import { promoteVolumeNotesToStory, promoteChapterNotesToStory } from "./notes.js";
import { purgeForeshadowsOfChapters, purgeAllForeshadows, purgeForeshadowsOfPlotPoints } from "./foreshadow.js";
import { removeChapterEvents } from "./characters.js";
import { removeChapterStorylineEventsMany } from "./storylines.js";

/**
 * 重规划作废清理（route 层调用，配合前端确认弹窗）。
 * 语义（用户约定 2026-09-08）：
 * - 便签 = 灵感资产 → 不删，所属卷/章被作废时提升到故事级；
 * - 伏笔、角色经历 = 跟剧情走 → 被作废卷/章/剧情点上的彻底删除；
 * - 旧正文/细纲由 generate/persist 内部 .legacy 留档（可回滚），此处不动目录。
 * 本模块不被 outline/notes/foreshadow/characters import，无循环依赖。
 */

export interface CleanupReport {
  notesMoved: number;         // 便签提升到故事级数量
  foreshadowsRemoved: number; // 删除的伏笔数量
  eventsRemoved: number;      // 清除的角色经历数量
}

/** 旧卷章快照：必须在 generateOutline/regenerate 之前调用（之后 getVolumes 已返回新树） */
export function buildOldSnapshot(storyId: string): { volumeIds: string[]; chapterIds: string[] } {
  const volumeIds: string[] = [];
  const chapterIds: string[] = [];
  for (const vol of getVolumes(storyId)) {
    volumeIds.push(vol.id);
    for (const c of vol.chapters) chapterIds.push(c.id);
  }
  return { volumeIds, chapterIds };
}

const EMPTY: CleanupReport = { notesMoved: 0, foreshadowsRemoved: 0, eventsRemoved: 0 };

/** 整书大纲重生成成功后的作废清理：按旧快照清（旧卷章已 archive，顶层 notes/foreshadows/characters 仍按 id 关联） */
export function cleanupForOutlineRegen(storyId: string, snapshot: { volumeIds: string[]; chapterIds: string[] }): CleanupReport {
  if (!snapshot.volumeIds.length && !snapshot.chapterIds.length) return EMPTY;
  let notesMoved = 0;
  // 卷级便签（按旧卷 id）+ 章级便签（按旧章 id）→ 提升故事级（promoteVolumeNotesToStory 同时覆盖卷级与章级）
  for (const vid of snapshot.volumeIds) {
    notesMoved += promoteVolumeNotesToStory(storyId, vid, snapshot.chapterIds);
  }
  // 异常兜底：无卷只有章时逐章提升
  if (!snapshot.volumeIds.length) {
    for (const cid of snapshot.chapterIds) {
      notesMoved += promoteChapterNotesToStory(storyId, cid);
    }
  }
  let eventsRemoved = 0;
  for (const cid of snapshot.chapterIds) eventsRemoved += removeChapterEvents(storyId, cid);
  const foreshadowsRemoved = purgeForeshadowsOfChapters(storyId, snapshot.chapterIds);
  // 故事线推进记录按章批量清理
  removeChapterStorylineEventsMany(storyId, snapshot.chapterIds);
  return { notesMoved, foreshadowsRemoved, eventsRemoved };
}

/** 卷章纲重生成成功后的作废清理：本卷旧章（卷级便签保留——卷仍在；章级便签提升、旧章伏笔删、经历清） */
export function cleanupForVolumeRegen(storyId: string, oldChapterIds: string[]): CleanupReport {
  if (!oldChapterIds.length) return EMPTY;
  let notesMoved = 0;
  for (const cid of oldChapterIds) notesMoved += promoteChapterNotesToStory(storyId, cid);
  let eventsRemoved = 0;
  for (const cid of oldChapterIds) eventsRemoved += removeChapterEvents(storyId, cid);
  const foreshadowsRemoved = purgeForeshadowsOfChapters(storyId, oldChapterIds);
  removeChapterStorylineEventsMany(storyId, oldChapterIds);
  return { notesMoved, foreshadowsRemoved, eventsRemoved };
}

/** 细纲重生成成功后的作废清理：挂在旧剧情点上的伏笔删除（便签/经历属章级不动） */
export function cleanupForDetailRegen(storyId: string, chapterId: string, oldPlotPointIds: string[]): CleanupReport {
  if (!oldPlotPointIds.length) return EMPTY;
  const foreshadowsRemoved = purgeForeshadowsOfPlotPoints(storyId, chapterId, oldPlotPointIds);
  return { notesMoved: 0, foreshadowsRemoved, eventsRemoved: 0 };
}
