import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";

/**
 * 细纲方法论库：一套 = 一份完整 md（章内共性 + 10 型章型法则等，自包含）。
 * 文件：data/detail-methods/<套名>.md（数据卷，可编辑热加载）；种子 seeds/detail-methods/。
 * 用法：故事级选一套作默认（story.detail_method）；生成单章细纲时可在按钮旁临时换。
 * 与故事模板（genres）不同：题材模板按题材自动命中；方法论套是用户显式选择的"细纲规划风格"。
 */

export const DEFAULT_METHOD = "默认细纲模版";

const SEED_DIR = path.resolve(process.cwd(), "seeds/detail-methods");

function methodsDir(): string {
  return path.join(dataRoot, "detail-methods");
}

/** 确保数据卷 detail-methods 存在（首次从种子拷贝） */
export function ensureMethods(): void {
  const dir = methodsDir();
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
  return c || DEFAULT_METHOD;
}

export function listMethods(): string[] {
  ensureMethods();
  const names = fs
    .readdirSync(methodsDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
  const rest = names.filter((n) => n !== DEFAULT_METHOD).sort();
  return names.includes(DEFAULT_METHOD) ? [DEFAULT_METHOD, ...rest] : rest;
}

export function getMethodContent(name: string): string {
  ensureMethods();
  const f = path.join(methodsDir(), `${sanitizeName(name)}.md`);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf-8");
  return "";
}

export function saveMethod(name: string, content: string): void {
  ensureMethods();
  fs.writeFileSync(path.join(methodsDir(), `${sanitizeName(name)}.md`), content, "utf-8");
}

/** 新建一套：可指定以某套为底（默认以 DEFAULT_METHOD 为底） */
export function createMethod(name: string, baseName?: string): string {
  ensureMethods();
  const n = sanitizeName(name);
  const target = path.join(methodsDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`细纲方法论「${n}」已存在`);
  const base = baseName && baseName !== n ? getMethodContent(baseName) : getMethodContent(DEFAULT_METHOD);
  fs.writeFileSync(target, base || `# 细纲方法论 · ${n}\n\n（内容待编辑）\n`, "utf-8");
  return n;
}

export function deleteMethod(name: string): void {
  ensureMethods();
  const n = sanitizeName(name);
  if (n === DEFAULT_METHOD) throw new Error("「默认细纲模版」为内置默认方法论，不能删除");
  const f = path.join(methodsDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

/** 取细纲方法论内容：显式选择的套 → 回落内置默认套 */
export function methodGuideFor(chosen?: string): string {
  if (chosen) {
    const c = getMethodContent(chosen);
    if (c) return c;
  }
  return getMethodContent(DEFAULT_METHOD);
}

/**
 * 解析方法论套声明的 mode 链（供前端编辑下拉、AI 不校验值域但下拉需要枚举）：
 * 约定格式：内容中含一行「【mode 链】撩拨 / 进入 / 递进 / 临界 / 峰值 / 余韵」
 * 分隔符支持 / 、 空格 →；未声明返回空数组（编辑下拉隐藏，保持向后兼容）。
 */
export function parseModeChain(content: string): string[] {
  if (!content) return [];
  const m = content.match(/【mode\s*链】\s*([^\n]+)/);
  if (!m) return [];
  return m[1]
    .split(/[\/、，,→\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 取某套（回落默认）的 mode 链枚举 */
export function methodModeChain(name?: string): string[] {
  return parseModeChain(methodGuideFor(name));
}
