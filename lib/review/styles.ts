import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";
import { extractStyleTagRules } from "./styleTags.js";

/**
 * 写作要求总库（唯一提示词来源）：data/styles/templates/<名>.md + archive/
 * 各故事统一读取总库中选定的写作要求，不再维护故事级副本。
 * 文风润色要求：按写作要求名配对（XX写作要求 → XX润色要求），独立保存在 data/styles/polish/<名>.md，供润色流程使用。
 */

export const DEFAULT_STYLE = "默认写作要求";
export const DEFAULT_POLISH_STYLE = "默认润色要求";

const SEED_DIR = path.resolve(process.cwd(), "seeds/styles");
const POLISH_SEED_DIR = path.resolve(process.cwd(), "seeds/styles/polish");

// ===== 基础路径 =====

function stylesRoot(): string {
  return path.join(dataRoot, "styles");
}
function templatesDir(): string {
  return path.join(stylesRoot(), "templates");
}
function templatesArchiveDir(): string {
  return path.join(templatesDir(), "archive");
}
function polishTemplatesDir(): string {
  return path.join(stylesRoot(), "polish");
}
function sanitizeName(name: string): string {
  const cleaned = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\s]/g, "").trim();
  return cleaned || DEFAULT_STYLE;
}

function defaultFirst(names: string[], defaultName: string): string[] {
  const rest = names.filter((n) => n !== defaultName).sort();
  return names.includes(defaultName) ? [defaultName, ...rest] : rest;
}

/** 写作要求 `XX写作要求` 对应的润色要求名 `XX润色要求` */
export function polishNameForStyle(styleName: string): string {
  const name = sanitizeName(styleName || DEFAULT_STYLE);
  if (name.endsWith("润色要求")) return name;
  const base = name.endsWith("写作要求") ? name.slice(0, -4) : name;
  return `${base}润色要求`;
}

function seedContent(name: string): string {
  const f = path.join(SEED_DIR, `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

function polishSeedContent(name: string): string {
  const f = path.join(POLISH_SEED_DIR, `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

// ===== ① 总文风库 =====

/** 初始化总库：迁移旧布局（styles/写作基线.md → templates/默认文风.md），无则从种子复制 */
export function ensureTemplates(): void {
  const root = stylesRoot();
  const tdir = templatesDir();
  if (fs.existsSync(tdir)) return;
  fs.mkdirSync(tdir, { recursive: true });
  // 旧布局迁移（v0.1 之前：data/styles/写作基线.md + archive/ + version.json）
  const legacy = path.join(root, "写作基线.md");
  if (fs.existsSync(legacy)) {
    fs.renameSync(legacy, path.join(tdir, `${DEFAULT_STYLE}.md`));
    const oldArchive = path.join(root, "archive");
    if (fs.existsSync(oldArchive)) {
      fs.mkdirSync(templatesArchiveDir(), { recursive: true });
      for (const f of fs.readdirSync(oldArchive)) {
        const src = path.join(oldArchive, f);
        if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(templatesArchiveDir(), f));
      }
    }
    const oldVer = path.join(root, "version.json");
    if (fs.existsSync(oldVer)) {
      try { fs.copyFileSync(oldVer, path.join(templatesArchiveDir(), "legacy-version.json")); } catch { /* ignore */ }
    }
    return;
  }
  // 全新：从种子复制默认文风（及 seeds 下其他模板）
  if (fs.existsSync(SEED_DIR)) {
    for (const f of fs.readdirSync(SEED_DIR)) {
      if (f.endsWith(".md")) fs.copyFileSync(path.join(SEED_DIR, f), path.join(tdir, f));
    }
  }
}

export function listTemplates(): string[] {
  ensureTemplates();
  const names = fs
    .readdirSync(templatesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
  return defaultFirst(names, DEFAULT_STYLE);
}

export function getTemplateContent(name: string): string {
  ensureTemplates();
  const f = path.join(templatesDir(), `${sanitizeName(name)}.md`);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf-8");
  return seedContent(sanitizeName(name));
}

export function saveTemplate(name: string, content: string): void {
  ensureTemplates();
  const n = sanitizeName(name);
  fs.writeFileSync(path.join(templatesDir(), `${n}.md`), content, "utf-8");
}

export function createTemplate(name: string, baseName?: string): string {
  ensureTemplates();
  const n = sanitizeName(name);
  const target = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`模板「${n}」已存在`);
  const src = baseName && baseName !== n ? path.join(templatesDir(), `${sanitizeName(baseName)}.md`) : null;
  const content = src && fs.existsSync(src) ? fs.readFileSync(src, "utf-8") : getTemplateContent(DEFAULT_STYLE);
  fs.writeFileSync(target, content, "utf-8");
  return n;
}

export function deleteTemplate(name: string): void {
  ensureTemplates();
  const n = sanitizeName(name);
  if (n === DEFAULT_STYLE) throw new Error("默认写作要求是基础模板，不能删除");
  const f = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

export function resetTemplate(name: string): string {
  ensureTemplates();
  const seed = seedContent(sanitizeName(name));
  const n = sanitizeName(name);
  const f = path.join(templatesDir(), `${n}.md`);
  fs.writeFileSync(f, seed, "utf-8");
  return seed;
}

// ===== 文风润色要求（按 XX写作要求 → XX润色要求 配对） =====

/** 初始化文风润色要求总库：只从 seeds/styles/polish 拷贝，不覆盖已有编辑 */
export function ensurePolishTemplates(): void {
  const dir = polishTemplatesDir();
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(POLISH_SEED_DIR)) {
    for (const f of fs.readdirSync(POLISH_SEED_DIR)) {
      if (f.endsWith(".md")) fs.copyFileSync(path.join(POLISH_SEED_DIR, f), path.join(dir, f));
    }
  }
}

export function listPolishTemplates(): string[] {
  ensurePolishTemplates();
  const names = fs
    .readdirSync(polishTemplatesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
  return defaultFirst(names, DEFAULT_POLISH_STYLE);
}

export function getPolishTemplateContent(name: string): string {
  ensurePolishTemplates();
  const f = path.join(polishTemplatesDir(), `${sanitizeName(name)}.md`);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf-8");
  return polishSeedContent(sanitizeName(name));
}

export function savePolishTemplate(name: string, content: string): void {
  ensurePolishTemplates();
  fs.writeFileSync(path.join(polishTemplatesDir(), `${sanitizeName(name)}.md`), content, "utf-8");
}

export function createPolishTemplate(name: string, baseName?: string): string {
  ensurePolishTemplates();
  const n = sanitizeName(name);
  const target = path.join(polishTemplatesDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`润色模板「${n}」已存在`);
  const base = baseName ? path.join(polishTemplatesDir(), `${sanitizeName(baseName)}.md`) : null;
  const content = base && fs.existsSync(base)
    ? fs.readFileSync(base, "utf-8")
    : getPolishTemplateContent(DEFAULT_POLISH_STYLE);
  fs.writeFileSync(target, content, "utf-8");
  return n;
}

export function deletePolishTemplate(name: string): void {
  ensurePolishTemplates();
  const n = sanitizeName(name);
  if (n === DEFAULT_POLISH_STYLE) throw new Error("默认润色要求是基础模板，不能删除");
  const f = path.join(polishTemplatesDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

const POLISH_GENRE_HINTS = ["权谋", "情感", "女频", "喜剧", "武侠", "玄幻", "仙侠", "悬疑", "科幻", "历史"];

/** 解析本次润色实际使用的润色要求模板名：显式指定优先，其次精确配对，再按题材关键词匹配，最后回落默认 */
export function resolvePolishTemplateName(polishTemplate?: string, styleName?: string): string {
  ensurePolishTemplates();
  const available = listPolishTemplates();
  if (polishTemplate && polishTemplate.trim()) {
    const explicit = sanitizeName(polishTemplate.trim());
    if (available.includes(explicit)) return explicit;
  }
  const rawStyle = sanitizeName(styleName || DEFAULT_STYLE);
  const paired = polishNameForStyle(rawStyle);
  if (available.includes(paired)) return paired;
  for (const kw of POLISH_GENRE_HINTS) {
    if (rawStyle.includes(kw)) {
      const hit = available.find((n) => n !== DEFAULT_POLISH_STYLE && n.includes(kw));
      if (hit) return hit;
    }
  }
  return DEFAULT_POLISH_STYLE;
}

/** 润色用文风要求：支持显式指定润色模板；未指定时按当前写作要求名称取对应润色要求，没有配对回落默认 */
export function readActivePolishRules(styleName?: string, maxChars = 12000, polishTemplate?: string): string {
  const picked = resolvePolishTemplateName(polishTemplate, styleName);
  return getPolishTemplateContent(picked).slice(0, maxChars);
}

// ===== 当前写作规则 =====

/** 当前写作规则：统一读取总库模板（缺省 默认写作要求）；截断保护 */
export function readActiveRules(styleName?: string, maxChars = 12000): string {
  const name = sanitizeName(styleName || DEFAULT_STYLE);
  const available = listTemplates();
  return getTemplateContent(available.includes(name) ? name : DEFAULT_STYLE).slice(0, maxChars);
}

// ===== 成章用的写稿核心（极简模式）=====
// 只给成章注入：通用写稿规则 + 例句/范例 + 当前章型相关段；自检、润色、量化指标和无关章型不进入初稿。

const CHAPTER_TYPE_WORDS = ["开端", "铺垫", "推进", "过渡", "冲突", "转折", "高潮", "反转", "决战", "收尾"];
const CHAPTER_TYPE_ALIASES: Record<string, string[]> = {
  建置: ["开端", "铺垫"],
  发展: ["推进"],
  中点: ["转折"],
  收束: ["收尾"]
};
const SKIP_STYLE_SECTION_RE = /自检|检查|验收|量化|指标|附录|润色|校订|修订|校验/;
const CHAPTER_TYPE_SECTION_RE = /类型写法|按剧情点类型|按章型|细纲类型/;

export interface CompactWriterStyleResult {
  text: string;
  sourceChars: number;
  keptChars: number;
  compacted: boolean;
  clipped: boolean;
  /** 写作要求里「## 分镜标签写作要求」的解析结果（不进入 text，按镜注入） */
  tagRules: Record<string, string>;
  /** 写作要求里「## 重头戏写作要求」的解析结果（独立于标签，只对重头戏镜注入） */
  highlightRule: string;
}

function typeWordsIn(text: string): string[] {
  const s = String(text ?? "").replace(/\\/g, "");
  const out = new Set<string>();
  for (const t of CHAPTER_TYPE_WORDS) if (s.includes(t)) out.add(t);
  for (const [alias, terms] of Object.entries(CHAPTER_TYPE_ALIASES)) {
    if (s.includes(alias)) terms.forEach((t) => out.add(t));
  }
  return [...out];
}

/** 从章纲属性/beat_role/事件功能里提取当前章型，用于只取对应文风段 */
export function writerStyleHints(parts: (string | undefined | string[])[]): string[] {
  const out = new Set<string>();
  for (const p of parts) {
    const list = Array.isArray(p) ? p : [p];
    for (const item of list) {
      if (!item) continue;
      for (const t of typeWordsIn(String(item))) out.add(t);
    }
  }
  return [...out];
}

function clipAtText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const nl = cut.lastIndexOf("\n");
  return (nl > maxChars * 0.55 ? cut.slice(0, nl) : cut).trimEnd();
}

function compactTypeBlock(block: string, hints: string[]): { text: string; changed: boolean } {
  const lines = block.split("\n");
  const firstSub = lines.findIndex((l) => /^###\s+/.test(l));
  if (firstSub >= 0) {
    const head = lines.slice(0, firstSub);
    const subs: { title: string; lines: string[] }[] = [];
    let cur: { title: string; lines: string[] } | null = null;
    for (let i = firstSub; i < lines.length; i++) {
      const line = lines[i];
      if (/^###\s+/.test(line)) {
        if (cur) subs.push(cur);
        cur = { title: line.replace(/^###\s+/, "").replace(/\\/g, ""), lines: [line] };
      } else if (cur) {
        cur.lines.push(line);
      }
    }
    if (cur) subs.push(cur);
    const typeSubs = subs.filter((s) => typeWordsIn(s.title).length > 0);
    if (typeSubs.length > 0) {
      const selected = hints.length > 0
        ? subs.filter((s) => {
            const ts = typeWordsIn(s.title);
            return ts.length === 0 || ts.some((t) => hints.includes(t));
          })
        : subs;
      const matchedTypes = selected.some((s) => typeWordsIn(s.title).some((t) => hints.includes(t)));
      const chosen = hints.length > 0 && matchedTypes ? selected : subs;
      return { text: [...head, ...chosen.flatMap((s) => s.lines)].join("\n").trim(), changed: true };
    }
  }

  // 表格式章型（v4/v5/v6）：保留表头，只留匹配章型的行
  if (hints.length > 0 && block.split("\n").some((l) => /^\s*\|/.test(l))) {
    const bLines = block.split("\n");
    const out: string[] = [];
    let i = 0;
    let changed = false;
    while (i < bLines.length) {
      if (!/^\s*\|/.test(bLines[i])) {
        out.push(bLines[i]);
        i += 1;
        continue;
      }
      const start = i;
      while (i < bLines.length && /^\s*\|/.test(bLines[i])) i += 1;
      const group = bLines.slice(start, i);
      const dataStart = group.length >= 2 ? 2 : 0;
      if (group.length >= 2) {
        const data = group.slice(dataStart);
        const selected = data.filter((row) => {
          const first = (row.split("|")[1] ?? "").replace(/\*/g, "").trim();
          return hints.some((h) => first.includes(h));
        });
        if (selected.length) {
          out.push(group[0], group[1], ...selected);
          changed = true;
          continue;
        }
      }
      out.push(...group);
    }
    if (changed) return { text: out.join("\n").trim(), changed: true };
  }
  return { text: block, changed: false };
}

/** 纯函数：压缩整篇文风模板（可单独测试）。 */
export function compactWriterStyle(text: string, hints: string[], maxChars = 3000): CompactWriterStyleResult {
  const rawText = String(text ?? "").replace(/\r\n?/g, "\n");
  const tagInfo = extractStyleTagRules(rawText);
  const src = tagInfo.cleanText.trim();
  if (!src) {
    return {
      text: "",
      sourceChars: 0,
      keptChars: 0,
      compacted: false,
      clipped: false,
      tagRules: tagInfo.rules,
      highlightRule: tagInfo.highlightRule
    };
  }
  const lines = src.split("\n");
  const hasH2 = lines.some((l) => /^##\s+/.test(l));
  let out = src;
  if (hasH2) {
    const preamble: string[] = [];
    const blocks: string[] = [];
    let cur: string[] = [];
    let seenH2 = false;
    for (const line of lines) {
      if (/^##\s+/.test(line)) {
        if (cur.length) blocks.push(cur.join("\n"));
        cur = [line];
        seenH2 = true;
      } else if (seenH2) {
        cur.push(line);
      } else {
        preamble.push(line);
      }
    }
    if (cur.length) blocks.push(cur.join("\n"));
    const kept: string[] = [];
    for (const block of blocks) {
      const title = block.split("\n")[0].replace(/^##\s+/, "").replace(/\\/g, "").trim();
      if (SKIP_STYLE_SECTION_RE.test(title)) continue;
      if (CHAPTER_TYPE_SECTION_RE.test(title)) {
        kept.push(compactTypeBlock(block, hints).text);
      } else {
        kept.push(block);
      }
    }
    out = [preamble.join("\n"), ...kept].join("\n\n").trim();
  }
  const clippedText = clipAtText(out, maxChars);
  return {
    text: clippedText,
    sourceChars: src.length,
    keptChars: clippedText.length,
    compacted: clippedText !== src || clippedText.length < out.length,
    clipped: clippedText.length < out.length,
    tagRules: tagInfo.rules,
    highlightRule: tagInfo.highlightRule
  };
}

/** 成章用：先读当前总库写作要求，再按写稿核心裁剪。 */
export function readWriterStyleRules(
  styleName: string | undefined,
  hints: string[],
  // 成章注入的通用写作要求上限。2026-12-22 由 3500 提高到 5000：
  // 权谋小说写作要求通用段已 3657 字，3500 会截掉末尾省略规则。
  maxChars = 5000
): CompactWriterStyleResult {
  const full = readActiveRules(styleName, 200000);
  return compactWriterStyle(full, hints, maxChars);
}

/** 把学习提炼的规则格式化成增量章节文本 */
export function formatLearningSection(
  atLabel: string,
  data: { added?: { rule_id?: string; category?: string; applies_genre?: string; description?: string; example?: string; density?: string }[]; modified?: { rule_id?: string; category?: string; description?: string; example?: string }[]; reinforced?: { rule_id?: string; description?: string }[] }
): string {
  const lines: string[] = [];
  lines.push(`## 五、风格学习增量（${atLabel}）`);
  lines.push("");
  if (data.added?.length) {
    lines.push("### 新增规则");
    for (const r of data.added) {
      lines.push(`- （规则 ${r.rule_id ?? "?"}·新增）[${r.category ?? ""}${r.applies_genre ? ` / ${r.applies_genre}` : ""}] ${r.description ?? ""}${r.example ? ` 例句："${r.example}"` : ""}${r.density ? ` ${r.density}` : ""}`);
    }
    lines.push("");
  }
  if (data.modified?.length) {
    lines.push("### 修正规则");
    for (const r of data.modified) {
      lines.push(`- （规则 ${r.rule_id ?? "?"}·修正）[${r.category ?? ""}] ${r.description ?? ""}${r.example ? ` 例句："${r.example}"` : ""}`);
    }
    lines.push("");
  }
  if (data.reinforced?.length) {
    lines.push("### 强化确认");
    for (const r of data.reinforced) {
      lines.push(`- （规则 ${r.rule_id ?? "?"}·强化）${r.description ?? ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

// ===== 兼容遗留（老 /api/styles 不再用，保留导出避免误删引用） =====

export const STYLE_MAIN = "写作基线.md"; // 兼容（迁移后不再使用）
