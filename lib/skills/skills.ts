import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../services/storage.js";

/**
 * 工作流 Skill 外置：data/skills/<workflow>.md（数据卷，可编辑热加载）。
 * 种子放镜像 seeds/skills/，首次使用拷入数据卷；支持占位符 {{xxx}} 注入动态数据。
 * 改文件即时生效（每次调用实时读盘）；saveSkill/resetSkill 供设置页编辑。
 */

export type SkillName = "planner" | "writer" | "reviewer" | "polisher" | "learner";

export const SKILL_NAMES: SkillName[] = ["planner", "writer", "reviewer", "polisher", "learner"];

export const SKILL_LABELS: Record<SkillName, string> = {
  planner: "规划（大纲/章纲/引导提问）",
  writer: "成章（AI 写作）",
  reviewer: "文风审查（逐段判定）",
  polisher: "润色",
  learner: "风格学习（解剖师）"
};

const SEED_DIR = path.resolve(process.cwd(), "seeds/skills");

function skillsDir(): string {
  return path.join(dataRoot, "skills");
}

function seedFor(name: SkillName): string {
  const f = path.join(SEED_DIR, `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

/** 确保数据卷 skills 存在（首次从种子拷贝） */
export function ensureSkills(): void {
  const dir = skillsDir();
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(SEED_DIR)) {
    for (const f of fs.readdirSync(SEED_DIR)) {
      if (f.endsWith(".md")) fs.copyFileSync(path.join(SEED_DIR, f), path.join(dir, f));
    }
  }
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

export function listSkills(): { name: SkillName; label: string; size: number; isSeed: boolean }[] {
  ensureSkills();
  return SKILL_NAMES.map((n) => {
    const f = path.join(skillsDir(), `${n}.md`);
    return { name: n, label: SKILL_LABELS[n], size: fs.existsSync(f) ? fs.statSync(f).size : 0, isSeed: !fs.existsSync(f) };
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
