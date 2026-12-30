import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";

/**
 * 去AI味提示词库（总库）：
 * - 独立于润色 / 文字与剧情复核的规则库，供「去AI味」工作流读取；
 * - 默认模板来自 op7418/humanizer-zh 的 31 条检查点，放在 seeds/deai/templates；
 * - 数据卷路径 data/deai/templates/<名>.md；默认模板不可删除，其余可新建（以某模板为底）、编辑、删除。
 */

export const DEFAULT_DEAI_TEMPLATE = "默认去AI味提示词";

const SEED_DIR = path.resolve(process.cwd(), "seeds/deai/templates");

function templatesDir(): string {
  return path.join(dataRoot, "deai", "templates");
}

function sanitizeName(name: string): string {
  const cleaned = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\s]/g, "").trim();
  return cleaned || DEFAULT_DEAI_TEMPLATE;
}

function seedContent(name: string): string {
  const f = path.join(SEED_DIR, `${sanitizeName(name)}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

function defaultFirst(names: string[], defaultName: string): string[] {
  const rest = names.filter((n) => n !== defaultName).sort();
  return names.includes(defaultName) ? [defaultName, ...rest] : rest;
}

/** 首次使用/升级后补齐：只复制缺失文件，不覆盖已有编辑。 */
export function ensureDeAITemplates(): void {
  const dir = templatesDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(SEED_DIR)) {
    for (const f of fs.readdirSync(SEED_DIR)) {
      if (!f.endsWith(".md")) continue;
      const target = path.join(dir, f);
      if (!fs.existsSync(target)) fs.copyFileSync(path.join(SEED_DIR, f), target);
    }
  }
}

export function listDeAITemplates(): string[] {
  ensureDeAITemplates();
  const names = fs
    .readdirSync(templatesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
  return defaultFirst(names, DEFAULT_DEAI_TEMPLATE);
}

export function getDeAITemplateContent(name: string): string {
  ensureDeAITemplates();
  const n = sanitizeName(name);
  const f = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf-8");
  return seedContent(n);
}

export function saveDeAITemplate(name: string, content: string): void {
  ensureDeAITemplates();
  fs.writeFileSync(path.join(templatesDir(), `${sanitizeName(name)}.md`), content, "utf-8");
}

export function createDeAITemplate(name: string, baseName?: string): string {
  ensureDeAITemplates();
  const raw = String(name || "").trim();
  if (!raw) throw new Error("模板名不能为空");
  const n = sanitizeName(raw);
  const target = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`模板「${n}」已存在`);
  const base = baseName ? baseName.trim() : "";
  let content = "";
  if (base) {
    const b = path.join(templatesDir(), `${sanitizeName(base)}.md`);
    if (fs.existsSync(b)) content = fs.readFileSync(b, "utf-8");
  }
  if (!content) content = getDeAITemplateContent(DEFAULT_DEAI_TEMPLATE);
  fs.writeFileSync(target, content, "utf-8");
  return n;
}

export function deleteDeAITemplate(name: string): void {
  ensureDeAITemplates();
  const n = sanitizeName(name);
  if (n === DEFAULT_DEAI_TEMPLATE) throw new Error("默认去AI味提示词是基础模板，不能删除");
  const f = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

/** 去AI味工作流读取模板：未知名称回落默认；截断保护。 */
export function readActiveDeAITemplate(name?: string, maxChars = 20000): string {
  ensureDeAITemplates();
  const available = listDeAITemplates();
  const picked = name && available.includes(sanitizeName(name)) ? sanitizeName(name) : DEFAULT_DEAI_TEMPLATE;
  return getDeAITemplateContent(picked).slice(0, maxChars);
}

/** 解析本次要用的模板名（未知名称回落默认），供报告记录与过期判断。 */
export function resolveDeAITemplateName(name?: string): string {
  const available = listDeAITemplates();
  return name && available.includes(sanitizeName(name)) ? sanitizeName(name) : DEFAULT_DEAI_TEMPLATE;
}
