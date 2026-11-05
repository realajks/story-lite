import { loadSkillTemplate } from "../skills/skills.js";

export interface WriterPromptInput {
  title: string;
  genre: string;
  summary: string;
  points: string;
  existing: string;
  prevTail: string;
  rules: string;
  /** 细纲方法论套全文（含 mode 规程时成章按剧情点 mode 执行对应写法） */
  methodRules: string;
  instruction: string;
  cast: string; // 本章出场人物（临场人设），writer.md {{cast}}
}

export function writerPrompt(input: WriterPromptInput): string {
  return loadSkillTemplate("writer", {
    title: input.title,
    genre: input.genre,
    summary: input.summary,
    points: input.points,
    prev_tail: input.prevTail,
    rules: input.rules,
    method_rules: input.methodRules,
    existing_block: input.existing
      ? `已有正文（可参考，勿整篇重复）：\n${input.existing}`
      : "（本章暂无已有正文）",
    instruction: input.instruction || "（无）",
    cast: input.cast || "（本章未点名出场人物卡）"
  });
}
