import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON } from "./storage.js";
import { getChapters, deleteChapter, outlineTree } from "./outline.js";
import { promoteChapterNotesToStory } from "./notes.js";
import { cascadeDeleteForeshadowsOfChapters } from "./foreshadow.js";
import { cascadeDeleteStorylinesOfChapters } from "./storylines.js";
import { removeChapterEvents } from "./characters.js";
import { purgePendingForeshadowsOfChapter } from "./foreshadow.js";

/**
 * 章节删除的级联清理（单章 / 批量共用，语义统一「章内容删了，相关数据一起删」）：
 *   1. 故事级快照（foreshadows / storylines / characters / pending_foreshadows / notes / story）→
 *      stories/<folder>/archive/chapter-delete-<ts>/，人工可恢复（章目录本身仍是 .legacy 留档）
 *   2. 埋设于被删章的伏笔整条删；其他伏笔中「呼应于被删章」的呼应记录删掉
 *   3. 角色经历（story_events）删该章
 *   4. 故事线节点删该章（线定义保留）
 *   5. 待确认伏笔候选删该章
 *   6. 章下便签 → 提升故事级（灵感资产不丢）
 *   7. 章目录改名 .legacy-<ts> 留档（deleteChapter 内）
 */

export interface ChapterCascadeReport {
  deleted: number;
  foreshadowsRemoved: number;
  foreshadowRepliesRemoved: number;
  storylineEventsRemoved: number;
  characterEventsRemoved: number;
  pendingRemoved: number;
  notesMoved: number;
  snapshotDir?: string;
  /** 删后没有任何事件的故事线 id（定义保留，提示可手动删除） */
  storylinesNowEmpty: string[];
}

const SNAPSHOT_FILES = [
  "foreshadows.json",
  "storylines.json",
  "characters.json",
  "pending_foreshadows.json",
  "notes.json"
] as const;

/** 故事级快照：删章前把会被级联改动到的顶层数据文件复制一份到 archive/chapter-delete-<ts>/ */
export function snapshotStoryForChapterDelete(storyId: string, chapterIds: string[]): string | null {
  const dir = storyDir(storyId);
  if (!dir) return null;
  const ts = Date.now();
  const snapDir = path.join(dir, "archive", `chapter-delete-${ts}`);
  try {
    fs.mkdirSync(snapDir, { recursive: true });
    for (const f of SNAPSHOT_FILES) {
      const src = path.join(dir, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(snapDir, f));
    }
    writeJSON(path.join(snapDir, "meta.json"), { createdAt: ts, chapterIds, source: "chapter-delete" });
    return snapDir;
  } catch (e) {
    console.error("[chapter-cascade] 快照失败:", (e as Error).message);
    return null;
  }
}

/** 批量删章（唯一入口）：先快照，再逐章级联清理；任何一步失败都尽量继续，结果记入报告 */
export function cascadeDeleteChapters(storyId: string, chapterIds: string[]): ChapterCascadeReport {
  const ids = [...new Set(chapterIds)];
  const own = new Map(getChapters(storyId).map((c) => [c.id, c]));
  const realIds = ids.filter((id) => own.has(id));
  const report: ChapterCascadeReport = {
    deleted: 0,
    foreshadowsRemoved: 0,
    foreshadowRepliesRemoved: 0,
    storylineEventsRemoved: 0,
    characterEventsRemoved: 0,
    pendingRemoved: 0,
    notesMoved: 0,
    storylinesNowEmpty: []
  };
  if (realIds.length === 0) return report;

  // 1) 故事级快照（失败不阻断，但记日志）
  const snap = snapshotStoryForChapterDelete(storyId, realIds);
  if (snap) report.snapshotDir = snap;

  // 2) 伏笔级联（埋设章→整条删；呼应章→删呼应记录）——在章目录改名前做，不依赖 getChapter 可用
  const fsRes = cascadeDeleteForeshadowsOfChapters(storyId, realIds);
  report.foreshadowsRemoved += fsRes.entriesRemoved;
  report.foreshadowRepliesRemoved += fsRes.repliesRemoved;
  // 3) 角色经历
  for (const id of realIds) {
    try { report.characterEventsRemoved += removeChapterEvents(storyId, id); } catch { /* 尽力而为 */ }
  }
  // 4) 故事线节点
  const slRes = cascadeDeleteStorylinesOfChapters(storyId, realIds);
  report.storylineEventsRemoved += slRes.eventsRemoved;
  report.storylinesNowEmpty.push(...slRes.linesNowEmpty);
  // 5) 待确认候选
  for (const id of realIds) {
    try { report.pendingRemoved += purgePendingForeshadowsOfChapter(storyId, id); } catch { /* 尽力而为 */ }
  }
  // 6) 便签提升（先于章目录改名，promote 按 target_id 匹配不受影响，但保持顺序清晰）
  for (const id of realIds) {
    try { report.notesMoved += promoteChapterNotesToStory(storyId, id); } catch { /* 尽力而为 */ }
  }
  // 7) 章目录留档（deleteChapter 内还做：卷 metadata、events/storyline/pending 的旧调用会重复，但幂等）
  for (const id of realIds) {
    const sid = deleteChapter(id);
    if (sid) report.deleted += 1;
  }
  return report;
}
