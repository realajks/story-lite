import fs from "node:fs";
import path from "node:path";
import { dataRoot, storyDir } from "../services/storage.js";

/**
 * 三层文风库（设计文档 story-lite-style-system-design.md v0.1）
 *  ① 总文风库（模板工厂，不参与写作）：data/styles/templates/<名>.md + archive/
 *  ② 故事级模板副本：data/stories/<故事>/styles/<同名>.md（活动版无后缀）+ backup/<名>-vN.md
 *  ③ 章节级选择：读 ② 活动版注入 {{rules}}；学习写回 ②（先备份）
 * 命名：活动版 = <模板名>.md；备份 = <模板名>-vN.md（不出现在选择列表）
 */

export const DEFAULT_STYLE = "默认文风";

const SEED_DIR = path.resolve(process.cwd(), "seeds/styles");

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
function storyStylesDir(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? path.join(dir, "styles") : null;
}

function sanitizeName(name: string): string {
  const cleaned = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\s]/g, "").trim();
  return cleaned || DEFAULT_STYLE;
}

function seedContent(name: string): string {
  const f = path.join(SEED_DIR, `${name}.md`);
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
  return fs
    .readdirSync(templatesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""))
    .sort();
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
  if (n === DEFAULT_STYLE) throw new Error("默认文风是基础模板，不能删除");
  const f = path.join(templatesDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

export function resetTemplate(name: string): string {
  ensureTemplates();
  const seed = seedContent(sanitizeName(name));
  const f = path.join(templatesDir(), `${sanitizeName(name)}.md`);
  fs.writeFileSync(f, seed, "utf-8");
  return seed;
}

// ===== ② 故事级模板副本 =====

/** 确保故事有 styles 目录；缺失时把总库全部模板整份复制（建故事/老故事首次访问） */
export function ensureStoryStyles(storyId: string): void {
  ensureTemplates();
  const dir = storyStylesDir(storyId);
  if (!dir) return;
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const name of listTemplates()) {
    const src = path.join(templatesDir(), `${name}.md`);
    fs.copyFileSync(src, path.join(dir, `${name}.md`));
  }
}

export function listStoryStyles(storyId: string): string[] {
  ensureStoryStyles(storyId);
  const dir = storyStylesDir(storyId);
  if (!dir) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""))
    .sort();
}

export function storyStylePath(storyId: string, name: string): string | null {
  const dir = storyStylesDir(storyId);
  return dir ? path.join(dir, `${sanitizeName(name)}.md`) : null;
}

/** 补齐缺失：把总库中本故事还没有的模板复制过来（显式操作） */
export function syncStoryStyles(storyId: string): string[] {
  ensureStoryStyles(storyId);
  const dir = storyStylesDir(storyId);
  if (!dir) return [];
  for (const name of listTemplates()) {
    const target = path.join(dir, `${name}.md`);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(templatesDir(), `${name}.md`), target);
    }
  }
  return listStoryStyles(storyId);
}

/** 总库 vs 故事副本：已存在副本中内容不一致的模板名（总库改过、故事还没拉到） */
export function storyStyleDiffs(storyId: string): string[] {
  ensureStoryStyles(storyId);
  const dir = storyStylesDir(storyId);
  if (!dir) return [];
  const out: string[] = [];
  for (const name of listTemplates()) {
    const tpl = path.join(templatesDir(), `${name}.md`);
    const copy = path.join(dir, `${name}.md`);
    if (!fs.existsSync(tpl) || !fs.existsSync(copy)) continue;
    if (fs.readFileSync(tpl, "utf-8") !== fs.readFileSync(copy, "utf-8")) out.push(name);
  }
  return out.sort();
}

/**
 * 用总库内容覆盖故事副本（与「同步补齐」相反：更新已存在的副本）。
 * names 缺省 = 全部模板；返回 updated（被覆盖/新补）与 skipped（总库无此模板或内容已一致）。
 * ⚠️ 会覆盖故事副本上的本地修改/学习写回，调用方需确认。
 */
export function pullStoryStyles(
  storyId: string,
  names?: string[]
): { updated: string[]; skipped: string[] } {
  ensureStoryStyles(storyId);
  const dir = storyStylesDir(storyId);
  if (!dir) return { updated: [], skipped: names ? [...names] : [] };
  const wanted = names && names.length ? names.map(sanitizeName).filter(Boolean) : listTemplates();
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const name of wanted) {
    const tpl = path.join(templatesDir(), `${name}.md`);
    if (!fs.existsSync(tpl)) {
      skipped.push(name);
      continue;
    }
    const src = fs.readFileSync(tpl, "utf-8");
    const copy = path.join(dir, `${name}.md`);
    if (fs.existsSync(copy) && fs.readFileSync(copy, "utf-8") === src) {
      skipped.push(name);
      continue;
    }
    fs.writeFileSync(copy, src, "utf-8");
    updated.push(name);
  }
  return { updated, skipped };
}

/** 读故事某文风的活动版；故事缺该模板则从总库懒补齐 */
export function readStoryStyle(storyId: string, name: string): string {
  ensureStoryStyles(storyId);
  const p = storyStylePath(storyId, name);
  if (!p) return "";
  if (!fs.existsSync(p)) {
    // 懒补齐：总库有则复制；都没有回种子
    const tpl = path.join(templatesDir(), `${sanitizeName(name)}.md`);
    const seed = seedContent(sanitizeName(name));
    if (fs.existsSync(tpl)) {
      fs.copyFileSync(tpl, p);
    } else if (seed) {
      fs.writeFileSync(p, seed, "utf-8");
    }
  }
  return fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : "";
}

/** 当前写作规则：故事活动模板（缺省 默认文风）；截断保护 */
export function readActiveRules(storyId: string, styleName?: string, maxChars = 12000): string {
  ensureStoryStyles(storyId);
  const name = sanitizeName(styleName || DEFAULT_STYLE);
  const c = readStoryStyle(storyId, name);
  return (c || getTemplateContent(name)).slice(0, maxChars);
}

/** 备份故事活动版 → backup/<名>-vN.md（N = 现有备份最大 +1） */
export function backupStoryStyle(storyId: string, name: string): string | null {
  const dir = storyStylesDir(storyId);
  const p = storyStylePath(storyId, name);
  if (!dir || !p || !fs.existsSync(p)) return null;
  const bakDir = path.join(dir, "backup");
  fs.mkdirSync(bakDir, { recursive: true });
  const safe = sanitizeName(name);
  let maxN = 0;
  for (const f of fs.readdirSync(bakDir)) {
    const m = f.match(new RegExp(`^${safe}-v(\\d+)\\.md$`));
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  const n = maxN + 1;
  const target = path.join(bakDir, `${safe}-v${n}.md`);
  fs.copyFileSync(p, target);
  return target;
}

/** 故事文风的版本号 = backup 里最大 vN（无备份为 0） */
export function storyStyleVersion(storyId: string, name: string): number {
  const dir = storyStylesDir(storyId);
  if (!dir) return 0;
  const bakDir = path.join(dir, "backup");
  if (!fs.existsSync(bakDir)) return 0;
  const safe = sanitizeName(name);
  let maxN = 0;
  for (const f of fs.readdirSync(bakDir)) {
    const m = f.match(new RegExp(`^${safe}-v(\\d+)\\.md$`));
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  return maxN;
}

/** 把学习增量追加到故事活动版 */
export function appendToStoryStyle(storyId: string, name: string, sectionText: string): void {
  const p = storyStylePath(storyId, name);
  if (!p) return;
  ensureStoryStyles(storyId);
  if (!fs.existsSync(p)) {
    const tpl = path.join(templatesDir(), `${sanitizeName(name)}.md`);
    if (fs.existsSync(tpl)) fs.copyFileSync(tpl, p);
  }
  fs.appendFileSync(p, "\n" + sectionText, "utf-8");
}

/**
 * 手动保存故事级文风（覆盖活动版，仅本故事生效；总库与其他故事不受影响）。
 * 写入前自动把旧版备份为 backup/<名>-vN.md；内容与现版一致则不动。
 * 返回保存后的版本号（= backup 中最大 vN）。
 */
export function saveStoryStyle(storyId: string, name: string, content: string): number {
  ensureStoryStyles(storyId);
  const p = storyStylePath(storyId, name);
  if (!p) throw new Error("故事不存在");
  const safe = sanitizeName(name);
  if (!fs.existsSync(p)) {
    const tpl = path.join(templatesDir(), `${safe}.md`);
    const seed = seedContent(safe);
    if (fs.existsSync(tpl)) fs.copyFileSync(tpl, p);
    else if (seed) fs.writeFileSync(p, seed, "utf-8");
  }
  const cur = fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : "";
  if (cur !== content) {
    backupStoryStyle(storyId, name);
    fs.writeFileSync(p, content, "utf-8");
  }
  return storyStyleVersion(storyId, name);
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
