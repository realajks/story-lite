import { loadSkillTemplate, loadSkillTemplateSection } from "../skills/skills.js";

export function polisherPrompt(
  content: string,
  instruction: string,
  rules: string,
  genre: string
): string {
  const vars = {
    genre,
    rules,
    content,
    instruction: instruction || "按作者风格润色，只修正明显不符合风格之处"
  };
  return loadSkillTemplateSection("polisher", "润色", vars) ?? loadSkillTemplate("polisher", vars);
}

/** 定稿归纳（与润色共用 polisher.md；文件里没有该模式段时返回 null，调用方走兼容兜底） */
export function digestPrompt(vars: {
  volNo: string;
  chapterNo: string;
  title: string;
  roster: string;
  lineRoster: string;
  chapterForeshadows: string;
  body: string;
}): string | null {
  return loadSkillTemplateSection("polisher", "定稿归纳", {
    vol_no: vars.volNo,
    chapter_no: vars.chapterNo,
    title: vars.title,
    roster: vars.roster,
    line_roster: vars.lineRoster,
    chapter_foreshadows: vars.chapterForeshadows,
    body: vars.body
  });
}
