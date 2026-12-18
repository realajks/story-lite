import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";
import { parseReviewDetection } from "../review/storyReviewDetection.js";

/**
 * 提示词外置：data/skills/<name>.md（数据卷，可编辑热加载）。
 * - 工作流 Skill：planner / writer / polisher / review（文字与剧情复核）/ expander（定向扩写）
 * 种子放镜像 seeds/skills/，首次使用拷入数据卷；支持占位符 {{xxx}} 注入动态数据。
 * 改文件即时生效（每次调用实时读盘）；saveSkill/resetSkill 供设置页编辑。
 */

export type SkillName = "planner" | "writer" | "polisher" | "review" | "expander";

export const SKILL_NAMES: SkillName[] = ["planner", "writer", "polisher", "review", "expander"];

export const SKILL_LABELS: Record<SkillName, string> = {
  planner: "规划",
  writer: "成章",
  polisher: "润色 / 定稿归纳",
  review: "文字与剧情复核",
  expander: "扩写",
};

/**
 * 工作流注入点：保存时强制保留。
 * 正文（落笔纪律、硬规则、禁止项等）可以随便改，但占位符和模式标题一旦删掉，
 * 页面/代码将无法注入动态数据。这里只锁这些“接口”，不锁写作要求本身。
 */
export const SKILL_REQUIRED_TOKENS: Partial<Record<SkillName, string[]>> = {
  writer: [
    "chapter_header", "emotion_section", "story_notes_section", "volume_section",
    "brief_section", "plan_section", "events_section", "prev_tail_section", "cast_section",
    "style_section", "existing_section", "instruction_section", "target_words"
  ],
  expander: [
    "chapter_header", "emotion_section", "story_notes_section", "volume_section",
    "brief_section", "plan_section", "events_section", "prev_tail_section", "cast_section",
    "style_section", "existing_section", "instruction_section", "target_words",
    "target_min_words", "current_words"
  ],
  polisher: [
    "genre", "rules", "content", "instruction",
    "vol_no", "chapter_no", "title", "roster", "line_roster", "chapter_foreshadows", "body"
  ]
};

export const SKILL_REQUIRED_MODES: Partial<Record<SkillName, string[]>> = {
  polisher: ["润色", "定稿归纳"],
  review: ["复核", "复核修订"]
};

/** 返回缺失的工作流接口；空数组=通过。 */
export function missingSkillParts(name: SkillName, content: string): string[] {
  const missing: string[] = [];
  for (const token of SKILL_REQUIRED_TOKENS[name] ?? []) {
    if (!content.includes(`{{${token}}}`)) missing.push(`{{${token}}}`);
  }
  for (const mode of SKILL_REQUIRED_MODES[name] ?? []) {
    const re = new RegExp(`^##\\s*模式[：:]\\s*${mode}\\s*$`, "m");
    if (!re.test(content)) missing.push(`## 模式：${mode}`);
  }
  return missing;
}

export function validateSkillContent(name: SkillName, content: string): string | null {
  const missing = missingSkillParts(name, content);
  if (missing.length) {
    return `不能保存：工作流注入点缺失（${missing.join("、")}）。这些是动态数据的接口，必须保留；正文规则可以自由修改。`;
  }
  if (name === "review") {
    const detection = parseReviewDetection(content);
    if (detection.errors.length) {
      return `不能保存：检测标准格式有误（${detection.errors.slice(0, 3).join("；")}）。请检查「## 检测标准」段。`;
    }
  }
  return null;
}

const SEED_DIR = path.resolve(process.cwd(), "seeds/skills");

function skillsDir(): string {
  return path.join(dataRoot, "skills");
}

function seedFor(name: SkillName): string {
  const f = path.join(SEED_DIR, `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

/**
 * 旧版主 Skill 迁移：
 * - writer.md 旧版是“场次/事件”模板（{{points}}/{{summary}}/{{existing_block}}），主成章从未读它；
 * - polisher.md 旧版没有模式分节，定稿归纳无法共用。
 * 发现旧结构时先备份，再用当前种子替换，避免升级后主成章/归纳读到不兼容模板。
 * 用户新建的新结构自定义文件不会被替换。
 */
const LEGACY_SKILL_SIGNATURES: Partial<Record<SkillName, string[]>> = {
  writer: ["{{points}}", "{{summary}}", "{{existing_block}}"],
  polisher: ["{{content}}", "{{rules}}"]
};

function migrateLegacySkill(name: SkillName): void {
  const signature = LEGACY_SKILL_SIGNATURES[name];
  if (!signature) return;
  const f = path.join(skillsDir(), `${name}.md`);
  if (!fs.existsSync(f)) return;
  const current = fs.readFileSync(f, "utf-8");
  const isNewStructure =
    name === "writer"
      ? current.includes("{{chapter_header}}")
      : /^##\s*模式[：:]\s*定稿归纳/m.test(current);
  if (isNewStructure) return;
  if (!signature.every((token) => current.includes(token))) return;
  const backup = `${f}.pre-unify.bak`;
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, current, "utf-8");
  const seed = seedFor(name);
  if (seed) {
    fs.writeFileSync(f, seed, "utf-8");
    try { fs.chmodSync(f, 0o600); } catch { /* ignore */ }
  }
}

/** 确保数据卷 skills 存在：只补齐当前 SKILL_NAMES 的缺失文件（不覆盖已有自定义内容） */
export function ensureSkills(): void {
  const dir = skillsDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  for (const name of SKILL_NAMES) {
    const target = path.join(dir, `${name}.md`);
    if (fs.existsSync(target)) continue;
    const seed = seedFor(name);
    if (seed) fs.writeFileSync(target, seed, "utf-8");
  }
  for (const name of SKILL_NAMES) migrateLegacySkill(name);
}

export function readSkill(name: SkillName): string {
  ensureSkills();
  const f = path.join(skillsDir(), `${name}.md`);
  if (fs.existsSync(f)) {
    const c = fs.readFileSync(f, "utf-8");
    if (c.trim()) return c;
  }
  return seedFor(name);
}

export function saveSkill(name: SkillName, content: string): void {
  const error = validateSkillContent(name, content);
  if (error) throw new Error(error);
  ensureSkills();
  const f = path.join(skillsDir(), `${name}.md`);
  fs.writeFileSync(f, content, "utf-8");
  try {
    fs.chmodSync(f, 0o600);
  } catch { /* ignore */ }
}

export function resetSkill(name: SkillName): void {
  ensureSkills();
  const seed = seedFor(name);
  saveSkill(name, seed);
}

export function listSkills(): {
  name: SkillName; label: string; size: number; isSeed: boolean;
  requiredTokens: string[]; requiredModes: string[];
}[] {
  ensureSkills();
  return SKILL_NAMES.map((n) => {
    const f = path.join(skillsDir(), `${n}.md`);
    return {
      name: n, label: SKILL_LABELS[n],
      size: fs.existsSync(f) ? fs.statSync(f).size : 0, isSeed: !fs.existsSync(f),
      requiredTokens: SKILL_REQUIRED_TOKENS[n] ?? [],
      requiredModes: SKILL_REQUIRED_MODES[n] ?? []
    };
  });
}

/** 读模板并按占位符填充；缺文件回落种子 */
export function loadSkillTemplate(name: SkillName, vars: Record<string, string>): string {
  let tpl = readSkill(name);
  for (const [k, v] of Object.entries(vars)) {
    tpl = tpl.split(`{{${k}}}`).join(v ?? "");
  }
  return tpl;
}

/** 读取单个 mode 文件里的某个模式段。约定：`## 模式：名称` 开头，下一段模式前结束。 */
export function readSkillSection(name: SkillName, mode: string): string {
  const lines = readSkill(name).replace(/\r\n?/g, "\n").split("\n");
  let current: string | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const m = line.match(/^##\s*模式[：:]\s*(.+?)\s*$/);
    if (m) {
      if (current === mode) break;
      current = m[1].trim();
      continue;
    }
    if (current === mode) out.push(line);
  }
  return out.join("\n").trim();
}

/** 按 mode 读取并填充；没有对应模式段时返回 null，调用方可以回退。 */
export function loadSkillTemplateSection(
  name: SkillName,
  mode: string,
  vars: Record<string, string>
): string | null {
  const tpl = readSkillSection(name, mode);
  if (!tpl) return null;
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{{${k}}}`).join(v ?? "");
  }
  return out;
}
