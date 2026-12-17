import { getStory } from "./story.js";
import { getVolumes, getChaptersByVolume } from "./outline.js";
import { getChapterContent, countWords } from "./content.js";
import { splitParagraphs } from "../review/stats.js";

/**
 * 正文导出（成稿整本导出，给人读的排版，不是备份 zip）
 *
 * 数据源：每章 content.json 的当前正文（user_version 优先，没有则用 ai_draft）。
 * 只导出「有正文」的章节；默认全部有正文的章，也可只导「🔒 锁定定稿」的章。
 * 输出按卷→章的顺序，卷名/章名单独成行，段落之间空一行（TXT 段首缩进两个全角空格）。
 */

export type ManuscriptScope = "written" | "locked";
export type ManuscriptFormat = "txt" | "md";

export interface ManuscriptStats {
  /** 全书章数（含未写的空章） */
  totalChapters: number;
  /** 有正文的章数 */
  written: number;
  /** 其中有正文且已锁定定稿的章数 */
  locked: number;
  /** 有正文章节的总字数（不含空白） */
  words: number;
}

interface ChapterText {
  no: number;
  title: string;
  locked: boolean;
  paragraphs: string[];
  words: number;
}

interface VolumeText {
  no: number;
  title: string;
  chapters: ChapterText[];
}

export interface ManuscriptData {
  story: { title: string; folder: string };
  volumes: VolumeText[];
  stats: ManuscriptStats;
}

function chapterHeading(ch: { title: string; no: number }): string {
  return (ch.title || "").trim() || `第 ${ch.no} 章`;
}

function volumeHeading(vol: { title: string; no: number }): string {
  return (vol.title || "").trim() || `第 ${vol.no} 卷`;
}

/** 读取整本正文（含统计），不做筛选 */
export function readManuscriptData(storyId: string): ManuscriptData {
  const story = getStory(storyId);
  if (!story) throw new Error("项目不存在");

  const volumes: VolumeText[] = [];
  const stats: ManuscriptStats = { totalChapters: 0, written: 0, locked: 0, words: 0 };

  for (const vol of getVolumes(storyId)) {
    const chapters: ChapterText[] = [];
    for (const ch of getChaptersByVolume(vol.id)) {
      stats.totalChapters += 1;
      const view = getChapterContent(ch.id);
      const html = (view?.user_version || view?.ai_draft || "").trim();
      if (!html) continue;
      const paragraphs = splitParagraphs(html);
      if (!paragraphs.length) continue;
      const words = countWords(paragraphs.join(""));
      stats.written += 1;
      stats.words += words;
      if (ch.locked) stats.locked += 1;
      chapters.push({
        no: ch.chapter_no,
        title: chapterHeading({ title: ch.title, no: ch.chapter_no }),
        locked: Boolean(ch.locked),
        paragraphs,
        words
      });
    }
    volumes.push({ no: vol.vol_no, title: volumeHeading({ title: vol.title, no: vol.vol_no }), chapters });
  }

  return { story: { title: story.title || "未命名故事", folder: story.folder }, volumes, stats };
}

export interface ManuscriptResult {
  content: string;
  /** 导出的章数 */
  chapters: number;
  words: number;
  filename: string;
}

/**
 * 生成整本正文文本。
 * @param scope written=所有有正文的章；locked=其中有正文且锁定定稿的章
 */
export function buildManuscript(
  storyId: string,
  scope: ManuscriptScope = "written",
  format: ManuscriptFormat = "txt"
): ManuscriptResult {
  const data = readManuscriptData(storyId);
  const selected = data.volumes
    .map((v) => ({
      ...v,
      chapters: v.chapters.filter((c) => (scope === "locked" ? c.locked : true))
    }))
    .filter((v) => v.chapters.length > 0);

  let chapters = 0;
  let words = 0;
  for (const v of selected) {
    for (const c of v.chapters) {
      chapters += 1;
      words += c.words;
    }
  }
  if (!chapters) {
    throw new Error(
      scope === "locked"
        ? "没有已锁定的定稿章节可导出（先在编辑器里点 🔒 锁定定稿，或改选「全部已写章节」）"
        : "这本书还没有任何正文可导出（章节都还是空的）"
    );
  }

  const title = data.story.title;
  const out: string[] = [];

  if (format === "md") {
    out.push(`# ${title}`);
    out.push("");
    for (const v of selected) {
      out.push(`## ${v.title}`);
      out.push("");
      for (const c of v.chapters) {
        out.push(`### ${c.title}`);
        out.push("");
        for (const p of c.paragraphs) {
          out.push(p);
          out.push("");
        }
      }
    }
  } else {
    out.push(title);
    out.push("");
    for (const v of selected) {
      out.push(v.title);
      out.push("");
      for (const c of v.chapters) {
        out.push(c.title);
        out.push("");
        for (const p of c.paragraphs) {
          out.push(`　　${p}`);
          out.push("");
        }
      }
      out.push("");
    }
  }

  const content = out.join("\n").replace(/\n{4,}/g, "\n\n\n").trimEnd() + "\n";
  const ext = format === "md" ? "md" : "txt";
  return { content, chapters, words, filename: `${title}-正文.${ext}` };
}
