import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";

/**
 * 分镜细纲方法论库：一套 = 一份完整 md。
 * 文件：data/detail-methods/<套名>.md（数据卷，可编辑热加载）；种子 seeds/detail-methods/。
 * 用法：故事级选一套作默认（story.storyboard_method）；生成分镜时可在界面临时切换。
 *
 * 方法文件 = 顶部可选方法头（--- ... ---）+ 可编辑方法论正文。
 * 方法头字段：shots_min / shots_max / tags / strong_tags / budget_tolerance。
 * 代码只读这些结构参数做校验；正文完全由作者维护。
 *
 * 旧的剧情点细纲方法论首次启动时会自动归档到 data/detail-methods/archive/，不再展示。
 */

export const DEFAULT_METHOD = "默认细纲模版";
export const STORYBOARD_METHOD_MARKER = "kind: storyboard";

export const DEFAULT_STORYBOARD_TAGS = ["悬念", "反转", "危机", "反讽", "情感", "转场", "收束"];
export const DEFAULT_STORYBOARD_STRONG_TAGS = ["悬念", "反转", "危机", "反讽", "情感"];

export interface StoryboardMethodConfig {
  shots_min: number;
  shots_max: number;
  tags: string[];
  strong_tags: string[];
  budget_tolerance: number;
}

export interface ParsedStoryboardMethod {
  config: StoryboardMethodConfig;
  body: string;
  errors: string[];
}

export const DEFAULT_STORYBOARD_METHOD_CONFIG: StoryboardMethodConfig = {
  shots_min: 4,
  shots_max: 6,
  tags: [...DEFAULT_STORYBOARD_TAGS],
  strong_tags: [...DEFAULT_STORYBOARD_STRONG_TAGS],
  budget_tolerance: 0.1
};

const SEED_DIR = path.resolve(process.cwd(), "seeds/detail-methods");

function methodsDir(): string {
  return path.join(dataRoot, "detail-methods");
}

function copySeedMethods(): void {
  const dir = methodsDir();
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(SEED_DIR)) return;
  for (const f of fs.readdirSync(SEED_DIR)) {
    if (!f.endsWith(".md")) continue;
    const src = path.join(SEED_DIR, f);
    if (!fs.statSync(src).isFile()) continue;
    fs.copyFileSync(src, path.join(dir, f));
  }
}

function archiveLegacyMethods(): void {
  const dir = methodsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  if (!files.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = path.join(dir, "archive", `旧剧情点方法论-${stamp}`);
  fs.mkdirSync(archive, { recursive: true });
  for (const f of files) {
    fs.renameSync(path.join(dir, f), path.join(archive, f));
  }
}

/** 确保数据卷存在；首次从种子拷贝；旧剧情点方法论自动归档并换成分镜方法论。 */
export function ensureMethods(): void {
  const dir = methodsDir();
  if (!fs.existsSync(dir)) {
    copySeedMethods();
    return;
  }
  const defaultFile = path.join(dir, `${DEFAULT_METHOD}.md`);
  const defaultContent = fs.existsSync(defaultFile) ? fs.readFileSync(defaultFile, "utf-8") : "";
  const hasStoryboardMarker = defaultContent.includes("kind: storyboard") || /shots_min\s*:/.test(defaultContent);
  if (!hasStoryboardMarker) {
    // 旧版数据：全部归档（保留），再放入新的分镜方法论种子
    archiveLegacyMethods();
    copySeedMethods();
    return;
  }
  // 已有分镜方法论：只补齐缺失的种子文件，不覆盖用户改动
  const seedDefault = path.join(SEED_DIR, `${DEFAULT_METHOD}.md`);
  if (!fs.existsSync(defaultFile) && fs.existsSync(seedDefault)) {
    fs.copyFileSync(seedDefault, defaultFile);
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

function parseTagList(raw: string): string[] {
  return raw
    .replace(/^\[|\]$/g, "")
    .split(/[、,，;；|\s]+/)
    .map((x) => x.replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
}

/** 解析方法头；没有 frontmatter 时使用默认结构配置。 */
export function parseStoryboardMethod(content: string): ParsedStoryboardMethod {
  const text = String(content ?? "").replace(/\r\n?/g, "\n");
  const errors: string[] = [];
  const config: StoryboardMethodConfig = {
    shots_min: DEFAULT_STORYBOARD_METHOD_CONFIG.shots_min,
    shots_max: DEFAULT_STORYBOARD_METHOD_CONFIG.shots_max,
    tags: [...DEFAULT_STORYBOARD_METHOD_CONFIG.tags],
    strong_tags: [...DEFAULT_STORYBOARD_METHOD_CONFIG.strong_tags],
    budget_tolerance: DEFAULT_STORYBOARD_METHOD_CONFIG.budget_tolerance
  };
  let body = text.trim();
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end < 0) {
      errors.push("方法头缺少结束的 --- 行");
    } else {
      const head = text.slice(4, end).split("\n");
      body = text.slice(end + 4).replace(/^\n+/, "").trim();
      let sawStrong = false;
      for (const rawLine of head) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const idx = line.indexOf(":");
        if (idx < 0) {
          errors.push(`方法头行格式无法识别：${line.slice(0, 80)}`);
          continue;
        }
        const key = line.slice(0, idx).trim().toLowerCase();
        const value = line.slice(idx + 1).trim();
        if (key === "kind" || key === "name" || key === "description") continue;
        if (key === "shots_min") {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 1 || n > 12) errors.push("shots_min 必须是 1–12 的整数");
          else config.shots_min = n;
        } else if (key === "shots_max") {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 1 || n > 12) errors.push("shots_max 必须是 1–12 的整数");
          else config.shots_max = n;
        } else if (key === "tags") {
          const list = parseTagList(value);
          if (!list.length) errors.push("tags 不能为空");
          else config.tags = list;
        } else if (key === "strong_tags") {
          sawStrong = true;
          const list = parseTagList(value);
          config.strong_tags = list;
        } else if (key === "budget_tolerance") {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0 || n > 0.5) errors.push("budget_tolerance 必须在 0–0.5 之间");
          else config.budget_tolerance = n;
        } else {
          errors.push(`方法头包含未知字段：${key}`);
        }
      }
      if (config.shots_max < config.shots_min) errors.push("shots_max 不能小于 shots_min");
      if (!sawStrong) {
        const inherited = config.tags.filter((t) => DEFAULT_STORYBOARD_STRONG_TAGS.includes(t));
        config.strong_tags = inherited.length ? inherited : [...config.tags];
      }
      config.strong_tags = config.strong_tags.filter((t) => config.tags.includes(t));
      if (!config.tags.length) config.tags = [...DEFAULT_STORYBOARD_TAGS];
      if (!body) errors.push("方法论正文为空");
    }
  }
  return { config, body, errors };
}

function fallbackConfig(): StoryboardMethodConfig {
  return {
    shots_min: DEFAULT_STORYBOARD_METHOD_CONFIG.shots_min,
    shots_max: DEFAULT_STORYBOARD_METHOD_CONFIG.shots_max,
    tags: [...DEFAULT_STORYBOARD_METHOD_CONFIG.tags],
    strong_tags: [...DEFAULT_STORYBOARD_METHOD_CONFIG.strong_tags],
    budget_tolerance: DEFAULT_STORYBOARD_METHOD_CONFIG.budget_tolerance
  };
}

/** 取某套（显式选 → 回落默认）的解析结果；配置无效时回落默认结构。 */
export function getStoryboardMethod(chosen?: string): {
  name: string;
  config: StoryboardMethodConfig;
  body: string;
  errors: string[];
} {
  ensureMethods();
  const names = listMethods();
  const name = chosen && names.includes(sanitizeName(chosen)) ? sanitizeName(chosen) : DEFAULT_METHOD;
  const content = getMethodContent(name) || getMethodContent(DEFAULT_METHOD) || "";
  const parsed = parseStoryboardMethod(content);
  if (parsed.errors.length) {
    return { name, config: fallbackConfig(), body: parsed.body || content, errors: parsed.errors };
  }
  return { name, config: parsed.config, body: parsed.body, errors: [] };
}

/** 兼容旧调用：细纲方法论文本（现供历史/旧代码读取；新分镜用 getStoryboardMethod）。 */
export function methodGuideFor(chosen?: string): string {
  if (chosen) {
    const c = getMethodContent(chosen);
    if (c) return c;
  }
  return getMethodContent(DEFAULT_METHOD);
}

export function saveMethod(name: string, content: string): void {
  ensureMethods();
  const parsed = parseStoryboardMethod(content);
  if (parsed.errors.length) throw new Error(`方法论格式有误：${parsed.errors.slice(0, 3).join("；")}`);
  fs.writeFileSync(path.join(methodsDir(), `${sanitizeName(name)}.md`), content, "utf-8");
}

/** 新建一套：可指定以某套为底（默认以 DEFAULT_METHOD 为底） */
export function createMethod(name: string, baseName?: string): string {
  ensureMethods();
  const n = sanitizeName(name);
  const target = path.join(methodsDir(), `${n}.md`);
  if (fs.existsSync(target)) throw new Error(`分镜方法论「${n}」已存在`);
  const base = baseName && baseName !== n ? getMethodContent(baseName) : getMethodContent(DEFAULT_METHOD);
  fs.writeFileSync(target, base || `# 分镜细纲方法论 · ${n}\n\n（内容待编辑）\n`, "utf-8");
  return n;
}

export function deleteMethod(name: string): void {
  ensureMethods();
  const n = sanitizeName(name);
  if (n === DEFAULT_METHOD) throw new Error("「默认细纲模版」为内置默认方法论，不能删除");
  const f = path.join(methodsDir(), `${n}.md`);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

/** API 汇总：返回每套的结构配置，供故事信息/分镜面板使用。 */
export function methodConfigs(): Record<string, StoryboardMethodConfig> {
  const out: Record<string, StoryboardMethodConfig> = {};
  for (const name of listMethods()) {
    const parsed = parseStoryboardMethod(getMethodContent(name));
    out[name] = parsed.errors.length ? fallbackConfig() : parsed.config;
  }
  return out;
}

/**
 * 兼容旧接口：解析方法论套声明的 mode 链（旧剧情点方法论曾用）。
 * 保留导出，避免旧 API/历史代码引用断裂；分镜方法不依赖它。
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

export function methodModeChain(name?: string): string[] {
  return parseModeChain(methodGuideFor(name));
}
