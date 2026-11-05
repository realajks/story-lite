import { loadSkillTemplate } from "../skills/skills.js";
export interface LearnItem {
  seq: number | null;
  label: string;      // 剧情点/段落标识
  original: string;   // AI 原稿
  modified: string;   // 用户修改稿
}

export function learnerPrompt(genre: string, rules: string, items: LearnItem[]): string {
  const itemsText = items
    .map(
      (it, i) =>
        `【改动 ${i + 1}】${it.label}\nAI 原稿：\n${it.original}\n用户修改稿：\n${it.modified}`
    )
    .join("\n\n");
  return loadSkillTemplate("learner", { genre, rules, items: itemsText });
}
