import { loadSkillTemplate } from "../skills/skills.js";

export function reviewerPrompt(paragraphs: string[], rules: string, genre: string): string {
  return loadSkillTemplate("reviewer", {
    genre,
    rules,
    paragraphs: paragraphs.map((p, i) => `[段${i + 1}] ${p}`).join("\n\n")
  });
}

export function polisherPrompt(
  content: string,
  instruction: string,
  rules: string,
  genre: string
): string {
  return loadSkillTemplate("polisher", {
    genre,
    rules,
    content,
    instruction: instruction || "按作者风格润色，只修正明显不符合风格之处"
  });
}
