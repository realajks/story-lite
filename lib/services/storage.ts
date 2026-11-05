import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

/**
 * 数据卷文件存储核心。
 *
 * 布局（DATA_DIR 挂载卷）：
 *   <DATA_DIR>/
 *     config.json          全局配置（AI 提供方等）
 *     stories/
 *       <项目文件夹>/       一个故事一个文件夹（中文名也可）
 *         story.json       故事主档
 *         outline.json     大纲（卷+章）
 *         details.json     细纲（章→剧情点）
 *         questions.json   引导提问记录
 */

export const dataRoot = config.dataDir;
export const storiesRoot = path.join(dataRoot, "stories");
export const configFile = path.join(dataRoot, "config.json");

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** 原子写 JSON：先写临时文件再 rename，避免写一半损坏 */
export function writeJSON(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, file);
  // 数据文件含 API Key（config.json）等敏感信息：仅属主可读写
  fs.chmodSync(file, 0o600);
}

export function readJSON<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

/** 清洗为合法文件夹名：保留中文/字母/数字，替换路径非法字符；空则给占位 */
export function sanitizeFolderName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+$/, "_")
    .trim();
  return cleaned || "未命名故事";
}

/**
 * 为故事分配项目文件夹：优先用标题（中文可用）；若该名字已被其他故事占用，
 * 追加短 id 后缀保证唯一。
 */
export function resolveStoryFolder(title: string, storyId: string): string {
  const base = sanitizeFolderName(title);
  const target = path.join(storiesRoot, base);
  if (!fs.existsSync(target)) return base;
  // 已存在同名：检查是否属于同一故事（story.json 的 id）
  const existing = readJSON<{ id?: string }>(path.join(target, "story.json"), {});
  if (existing.id === storyId) return base;
  const suffixed = `${base}-${storyId.slice(-4)}`;
  if (!fs.existsSync(path.join(storiesRoot, suffixed))) return suffixed;
  return `${base}-${storyId.slice(-4)}-${Date.now().toString(36).slice(-3)}`;
}

/** 列出所有故事文件夹（完整路径） */
export function listStoryDirs(): string[] {
  ensureDir(storiesRoot);
  return fs
    .readdirSync(storiesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(storiesRoot, d.name));
}

/** 故事文件夹的绝对路径；找不到返回 null */
export function storyDir(storyId: string): string | null {
  for (const dir of listStoryDirs()) {
    const meta = readJSON<{ id?: string }>(path.join(dir, "story.json"), {});
    if (meta.id === storyId) return dir;
  }
  return null;
}

export function storyFile(dir: string, name: "story" | "outline" | "details" | "questions" | "notes" | "content" | "reviews" | "characters" | "foreshadows" | "storylines" | "pending_foreshadows"): string {
  return path.join(dir, `${name}.json`);
}

/** 简单的进程内写锁（串行化关键写操作，防止并发写坏文件） */
let lockChain: Promise<void> = Promise.resolve();
export function withWriteLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = lockChain.then(async () => fn());
  // 即使 fn 抛错也要让链继续
  lockChain = run.then(() => undefined, () => undefined);
  return run;
}

export { ensureDir };

// ===== 卷/章 子目录布局（v0.1 存储改造，见 story-lite-storage-redesign.md）=====
//   stories/<故事>/卷N/volume.json
//   stories/<故事>/卷N/第M章/{chapter,detail,content,review}.json
//   卷/章 id 不变；目录按 卷N/第M章 命名，扫描 + 读元数据 id 校验寻址。

export const VOLUME_META_FILE = "volume.json";
export const CHAPTER_META_FILE = "chapter.json";

export function volumeDirName(volNo: number): string {
  return `卷${volNo}`;
}
export function chapterDirName(chapterNo: number): string {
  return `第${chapterNo}章`;
}

/** 只匹配纯 卷N / 第M章（带 .legacy 后缀的不算，保证留档目录不被扫描） */
const VOL_DIR_RE = /^卷(\d+)$/;
const CH_DIR_RE = /^第(\d+)章$/;

export function volumeNoOfDirName(name: string): number | null {
  const m = VOL_DIR_RE.exec(name);
  return m ? Number(m[1]) : null;
}
export function chapterNoOfDirName(name: string): number | null {
  const m = CH_DIR_RE.exec(name);
  return m ? Number(m[1]) : null;
}

/** 列出故事目录下的卷目录（按卷号升序） */
export function listVolumeDirs(storyDirPath: string): { dir: string; vol_no: number }[] {
  try {
    return fs
      .readdirSync(storyDirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const no = volumeNoOfDirName(d.name);
        return no === null ? null : { dir: path.join(storyDirPath, d.name), vol_no: no };
      })
      .filter((x): x is { dir: string; vol_no: number } => x !== null)
      .sort((a, b) => a.vol_no - b.vol_no);
  } catch {
    return [];
  }
}

/** 列出卷目录下的章目录（按章号升序） */
export function listChapterDirs(volumeDirPath: string): { dir: string; chapter_no: number }[] {
  try {
    return fs
      .readdirSync(volumeDirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const no = chapterNoOfDirName(d.name);
        return no === null ? null : { dir: path.join(volumeDirPath, d.name), chapter_no: no };
      })
      .filter((x): x is { dir: string; chapter_no: number } => x !== null)
      .sort((a, b) => a.chapter_no - b.chapter_no);
  } catch {
    return [];
  }
}

export function volumeDirPath(storyDirPath: string, volNo: number): string {
  return path.join(storyDirPath, volumeDirName(volNo));
}
export function chapterDirPath(volumeDirPathStr: string, chapterNo: number): string {
  return path.join(volumeDirPathStr, chapterDirName(chapterNo));
}

/** 故事目录内按 volume.json 的 id 定位卷目录 */
export function volumeDirById(storyDirPath: string, volumeId: string): string | null {
  for (const v of listVolumeDirs(storyDirPath)) {
    const meta = readJSON<{ id?: string }>(path.join(v.dir, VOLUME_META_FILE), {});
    if (meta.id === volumeId) return v.dir;
  }
  return null;
}

/** 故事目录内按 chapter.json 的 id 定位章目录 */
export function chapterDirById(storyDirPath: string, chapterId: string): string | null {
  for (const v of listVolumeDirs(storyDirPath)) {
    for (const c of listChapterDirs(v.dir)) {
      const meta = readJSON<{ id?: string }>(path.join(c.dir, CHAPTER_META_FILE), {});
      if (meta.id === chapterId) return c.dir;
    }
  }
  return null;
}
