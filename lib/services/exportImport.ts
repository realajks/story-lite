import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import AdmZip from "adm-zip";
import * as archiverNS from "archiver";
import { storiesRoot, storyDir, sanitizeFolderName, ensureDir } from "./storage.js";
import { listStories, getStory } from "./story.js";

interface ArchiverInstance {
  on(event: string, cb: (chunk?: unknown) => void): unknown;
  append(content: Buffer, opts: { name: string }): void;
  finalize(): void;
}
interface ZipArchiveCtor {
  new (opts?: { zlib?: { level?: number } }): ArchiverInstance;
}

/** archiver 8 的 ESM 命名导出是 { Archiver, ZipArchive }；用 ZipArchive（自带 zip 格式模块） */
function createArchive(): ArchiverInstance {
  const ns = archiverNS as unknown as { ZipArchive?: ZipArchiveCtor };
  if (typeof ns.ZipArchive !== "function") throw new Error("archiver 模块形态不兼容");
  return new ns.ZipArchive({ zlib: { level: 9 } });
}

function buildZip(entries: { folder: string; files: { name: string; content: Buffer }[] }[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const archive = createArchive();
    archive.on("data", (c) => chunks.push(c as Buffer));
    archive.on("end", () => resolve(Buffer.concat(chunks)));
    archive.on("error", reject);

    for (const entry of entries) {
      for (const f of entry.files) {
        archive.append(f.content, { name: `stories/${entry.folder}/${f.name}` });
      }
    }
    archive.finalize();
  });
}
/**
 * 导出 / 导入 服务。
 *
 * 压缩包与数据卷布局一致（v0.1 存储改造：故事目录整体打包，含卷/章子目录与 styles/）：
 *   stories/<项目文件夹>/story.json
 *   stories/<项目文件夹>/characters.json / notes.json / questions.json
 *   stories/<项目文件夹>/styles/…
 *   stories/<项目文件夹>/卷1/volume.json
 *   stories/<项目文件夹>/卷1/第1章/{chapter,detail,content,review}.json
 *
 * 兼容导入：既接受上述新结构，也接受老布局（顶层 outline/details/content/reviews.json）；
 * 老布局 zip 落地后由 story 读取入口自动迁移为卷/章目录。
 * 导入流程：上传 zip → preview（解析 + 冲突检测）→ apply（确认后落盘）。
 */

/** 递归收集故事目录下全部数据文件（跳过 .legacy-* / .tmp-* 留档与临时文件） */
function collectProjectFiles(storyId: string): { folder: string; files: { name: string; content: Buffer }[] } {
  const story = getStory(storyId);
  if (!story) throw new Error("项目不存在");
  const dir = storyDir(storyId);
  if (!dir) throw new Error("项目文件夹不存在");

  const files: { name: string; content: Buffer }[] = [];
  const walk = (base: string, rel: string): void => {
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      const full = path.join(base, ent.name);
      const relName = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        // 跳过隐藏目录与留档目录（.legacy 后缀、备份等不入导出包）
        if (ent.name.startsWith(".") || /\.legacy-\d+$/.test(ent.name)) continue;
        walk(full, relName);
      } else if (ent.isFile()) {
        if (/\.legacy-|\.tmp-/.test(ent.name)) continue;
        files.push({ name: relName, content: fs.readFileSync(full) });
      }
    }
  };
  walk(dir, "");

  if (files.length === 0) throw new Error("项目没有可导出的数据文件");
  return { folder: story.folder, files };
}

/** 全量导出：所有项目 → zip buffer */
export async function exportAllZip(): Promise<Buffer> {
  const stories = listStories();
  if (stories.length === 0) throw new Error("没有可导出的项目");
  const entries = stories.map((s) => collectProjectFiles(s.id));
  return buildZip(entries);
}

/** 单项目导出 → zip buffer */
export async function exportStoryZip(storyId: string): Promise<Buffer> {
  const entry = collectProjectFiles(storyId);
  return buildZip([entry]);
}

// ===== 导入（解析 + 冲突检测）=====

export interface ImportProject {
  folder: string; // 压缩包里的文件夹名
  title: string; // story.json 里的标题
  files: { name: string; content: Buffer }[]; // name 可为相对子路径（含 /）
}

export interface ImportPreview {
  id: string; // preview 会话 id（apply 时使用）
  newProjects: { folder: string; title: string }[]; // 全新项目（不会覆盖）
  conflicts: { folder: string; title: string }[]; // 同名已存在，将被覆盖
}

/** 单个路径段是否安全（拒绝 .. / 绝对路径 / 隐藏段） */
function isSafeSegment(seg: string): boolean {
  return seg.length > 0 && seg !== "." && seg !== ".." && !seg.includes("\\") && !seg.startsWith("/") && !seg.startsWith(".");
}

/** 从 zip buffer 解析出项目列表（安全：路径穿越/非法文件过滤；新旧两种布局都接受） */
export function parseImportZip(buffer: Buffer): ImportProject[] {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  const projects = new Map<string, ImportProject>();

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const rawName = entry.entryName.replace(/\\/g, "/");
    if (rawName.includes("__MACOSX")) continue;

    // 形如 stories/<folder>/<rest…> 或 <folder>/<rest…>
    const m = rawName.match(/^(?:stories\/)?([^/]+)\/(.+)$/);
    if (!m) continue;
    const [, folderRaw, restRaw] = m;
    if (!isSafeSegment(folderRaw)) continue;
    const segments = restRaw.split("/");
    if (!segments.every(isSafeSegment)) continue;
    if (segments.length === 0) continue;

    const folder = sanitizeFolderName(folderRaw);
    if (!folder || folder === "未命名故事") continue;

    if (!projects.has(folder)) projects.set(folder, { folder, title: "", files: [] });
    projects.get(folder)!.files.push({ name: segments.join("/"), content: entry.getData() });
  }

  // 读取每个项目的标题
  for (const p of projects.values()) {
    const sf = p.files.find((f) => f.name === "story.json");
    if (sf) {
      try {
        const parsed = JSON.parse(sf.content.toString("utf-8")) as { title?: string };
        p.title = parsed.title ?? "";
      } catch { /* 忽略坏 JSON，标题留空 */ }
    }
  }

  const result = [...projects.values()].filter((p) => p.files.length > 0);
  if (result.length === 0) throw new Error("压缩包里没有找到有效的项目数据（需要 stories/<项目名>/… 结构）");
  return result;
}

/** 生成 preview：解析 + 与现有项目对比冲突 */
export function makeImportPreview(buffer: Buffer): ImportPreview {
  const projects = parseImportZip(buffer);
  const existing = new Set(listStories().map((s) => s.folder));

  const preview: ImportPreview = {
    id: crypto.randomBytes(8).toString("hex"),
    newProjects: [],
    conflicts: []
  };
  for (const p of projects) {
    const item = { folder: p.folder, title: p.title || p.folder };
    if (existing.has(p.folder)) preview.conflicts.push(item);
    else preview.newProjects.push(item);
  }
  return preview;
}

/** 把 preview 的 zip 数据暂存到临时文件，apply 时读取（避免跨请求传大 buffer） */
export function storePreviewZip(buffer: Buffer): { id: string; file: string } {
  const id = crypto.randomBytes(8).toString("hex");
  const file = path.join(os.tmpdir(), `outliner-import-${id}.zip`);
  fs.writeFileSync(file, buffer);
  return { id, file };
}

export function loadPreviewZip(id: string): Buffer | null {
  const file = path.join(os.tmpdir(), `outliner-import-${id}.zip`);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file);
}

export function cleanupPreviewZip(id: string): void {
  const file = path.join(os.tmpdir(), `outliner-import-${id}.zip`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

function rmRecursive(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) rmRecursive(full);
    else fs.unlinkSync(full);
  }
  fs.rmdirSync(dir);
}

/** 应用导入：overwrite=true 时同名项目整体覆盖为压缩包内容；false 时跳过同名 */
export function applyImport(zipBuffer: Buffer, overwrite: boolean): {
  imported: { folder: string; title: string }[];
  skipped: { folder: string; title: string }[];
} {
  const projects = parseImportZip(zipBuffer);
  const existing = new Set(listStories().map((s) => s.folder));

  const imported: { folder: string; title: string }[] = [];
  const skipped: { folder: string; title: string }[] = [];

  for (const p of projects) {
    const willOverwrite = existing.has(p.folder);
    if (willOverwrite && !overwrite) {
      skipped.push({ folder: p.folder, title: p.title || p.folder });
      continue;
    }

    const dir = path.join(storiesRoot, p.folder);
    if (willOverwrite) {
      // 覆盖：整体清空再写（保证删掉旧结构里多出来的文件/目录）
      rmRecursive(dir);
    }
    ensureDir(dir);
    for (const f of p.files) {
      const full = path.join(dir, ...f.name.split("/"));
      ensureDir(path.dirname(full));
      fs.writeFileSync(full, f.content);
    }
    imported.push({ folder: p.folder, title: p.title || p.folder });
  }

  return { imported, skipped };
}
