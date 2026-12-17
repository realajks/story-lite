import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";

/**
 * 故事模板库（指导 AI 创建不同类型的故事大纲/细纲的结构与节奏）。
 * 参考 InkOS projects/genres。文件：data/genres/<题材名>.md（首行可用 # 故事模板 · X）
 * 命中规则：story.genre 文本包含模板名（子串）→ 用该模板；无命中回落到「默认」。
 */

export const DEFAULT_GENRE = "默认";

const SEED_DIR = path.resolve(process.cwd(), "seeds/genres");

function genresDir(): string {
  return path.join(dataRoot, "genres");
}

export function ensureGenres(): void {
  const dir = genresDir();
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(SEED_DIR)) {
    for (const f of fs.readdirSync(SEED_DIR)) {
      if (f.endsWith(".md")) fs.copyFileSync(path.join(SEED_DIR, f), path.join(dir, f));
    }
  }
}

function sanitizeName(name: string): string {
  const c = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\s]/g, "").trim();
  return c || DEFAULT_GENRE;
}

function defaultFirst(names: string[], defaultName: string): string[] {
  const rest = names.filter((n) => n !== defaultName).sort();
  return names.includes(defaultName) ? [defaultName, ...rest] : rest;
}

export function listGenres(): string[] {
  ensureGenres();
  const names = fs
    .readdirSync(genresDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
  return defaultFirst(names, DEFAULT_GENRE);
}

export function getGenreContent(name: string): string {
  ensureGenres();
  const f = path.join(genresDir(), `${sanitizeName(name)}.md`);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf-8");
  return "";
}

export function saveGenre(name: string, content: string): void {
  ensureGenres();
  fs.writeFileSync(path.join(genresDir(), `${sanitizeName(name)}.md`), content, "utf-8");
}

export function createGenre(name: string, baseName?: string): string {
  ensureGenres();
  const n = sanitizeName(name);
  const target = path.join(genresDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`故事模板「${n}」已存在`);
  const base = baseName && baseName !== n ? getGenreContent(baseName) : getGenreContent(DEFAULT_GENRE);
  fs.writeFileSync(target, base || `# 故事模板 · ${n}\n\n（内容待编辑）\n`, "utf-8");
  return n;
}

export function deleteGenre(name: string): void {
  ensureGenres();
  const n = sanitizeName(name);
  if (n === DEFAULT_GENRE) throw new Error("默认故事模板为基础模板，不能删除");
  const f = path.join(genresDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

/** 按故事题材取指导内容：显式选择(chosen)优先；否则题材文本包含模板名则命中（取最长），再回落默认 */
export function genreGuideFor(genre: string | undefined, chosen?: string): string {
  if (chosen) {
    const c = getGenreContent(chosen);
    if (c) return c;
  }
  const names = listGenres();
  const g = genre || "";
  let hit: string | null = null;
  for (const n of names) {
    if (n !== DEFAULT_GENRE && n.length > 0 && g.includes(n)) {
      if (!hit || n.length > hit.length) hit = n;
    }
  }
  return getGenreContent(hit || DEFAULT_GENRE);
}
