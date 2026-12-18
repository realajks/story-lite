import { loadSkillTemplate } from "../skills/skills.js";

export interface WriterPromptInput {
  chapterNo?: number;
  storyTitle?: string;
  title: string;
  genre?: string;
  targetWords?: number;
  storyNotes?: string;
  pov?: string;
  summary: string;
  points: string;
  existing: string;
  prevTail: string;
  rules: string;
  instruction: string;
  cast: string; // 本章出场人物（临场人设）
}

function section(title: string, body?: string): string {
  const text = (body ?? "").trim();
  return text ? `【${title}】\n${text}` : "";
}

export function writerPrompt(input: WriterPromptInput): string {
  const chapterHeader = [
    `【本章】${input.chapterNo ? `第${input.chapterNo}章` : ""}《${input.title || "未命名"}》` +
      (input.storyTitle ? `｜故事《${input.storyTitle}》` : "") +
      (input.genre ? `｜题材：${input.genre}` : ""),
    `目标约 ${input.targetWords ?? 3000} 字｜视角：${input.pov || "按章纲"}`
  ].join("\n");

  return loadSkillTemplate("writer", {
    chapter_header: chapterHeader,
    emotion_section: "",
    story_notes_section: section("全书设定与红线（最高优先级，任何情节都不得违背）", input.storyNotes),
    volume_section: "",
    brief_section: "",
    plan_section: section("本章章纲", input.summary),
    events_section: section("本章事件表（全部必须发生；按场写，不要按事件顺序报幕）", input.points),
    prev_tail_section: section("上一章结尾（衔接用，不要复述）", input.prevTail),
    cast_section: section(
      "本章人物 DNA 与近期状态（对白/动作必须贴合各自语言指纹与压力反应）",
      input.cast
    ),
    style_section: section("写作要求（故事相关；先读范例，按语感写）", input.rules),
    existing_section: section("已有正文（可参考，勿整篇重复）", input.existing),
    instruction_section: section("作者额外要求", input.instruction),
    target_words: String(input.targetWords ?? 3000)
  });
}
