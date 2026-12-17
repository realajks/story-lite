import type { ChapterPlan } from "../services/outline.js";
import { loadSkillTemplate } from "../skills/skills.js";

export interface WriterPlanInput {
  chapterNo: number;
  title: string;
  /** 故事标题/题材，供 writer.md 的章首信息使用 */
  storyTitle?: string;
  genre?: string;
  /** 全书设定与红线（最高优先级） */
  storyNotes?: string;
  pov?: string;
  /** 章级读者情绪目标（与冲突强度分开） */
  readerEmotion?: string;
  emotionLevel?: number;
  emotionArc?: string;
  targetWords: number;
  /** 主成章用 writer，定向扩写用 expander */
  skill?: "writer" | "expander";
  /** 扩写时的现有正文；非扩写为空 */
  existing?: string;
  currentWords?: number;
  plan: ChapterPlan;
  volumeSlice: string;
  prevTail: string;
  cast: string;
  rules: string;
  instruction?: string;
}

function section(title: string, body?: string): string {
  const text = (body ?? "").trim();
  return text ? `【${title}】\n${text}` : "";
}

export function writerPlanPrompt(input: WriterPlanInput): string {
  const p = input.plan;
  const chapterHeader = [
    `【本章】第${input.chapterNo}章《${input.title || "未命名"}》` +
      (input.storyTitle ? `｜故事《${input.storyTitle}》` : "") +
      (input.genre ? `｜题材：${input.genre}` : ""),
    `目标约 ${input.targetWords} 字｜视角：${input.pov || p.pov || "按章纲"}`
  ].join("\n");

  const emotionSection =
    input.readerEmotion || input.emotionLevel || input.emotionArc
      ? section(
          "本章读者情绪目标",
          `${input.readerEmotion ? `主情绪：${input.readerEmotion}` : ""}` +
            `${input.emotionLevel ? `；强度：${input.emotionLevel}/10` : ""}` +
            `${input.emotionArc ? `；走向：${input.emotionArc}` : ""}。` +
            `用动作、选择、对白和留白让读者走到这个感受，不要直接宣布情绪；情绪目标服务于剧情点，不得为了煽情违背事件因果。`
        )
      : "";

  const storyNotesSection = section(
    "全书设定与红线（最高优先级，任何情节都不得违背）",
    input.storyNotes ?? ""
  );
  const volumeSection = section("卷纲切片（背景，仅供理解处境；不要照抄原句）", input.volumeSlice ?? "");

  const planLines: string[] = [section("本章章纲", p.summary)];
  const spine = [
    p.turn ? `局面：${p.turn}` : "",
    p.cost ? `代价：${p.cost}` : "",
    p.hook ? `章末落点：${p.hook}` : "",
    p.info_gap ? `信息差：${p.info_gap}` : ""
  ].filter(Boolean);
  if (spine.length) planLines.push(section("三句骨架", spine.join("\n")));
  const stakes = [
    p.stakes?.personal ? `个人：${p.stakes.personal}` : "",
    p.stakes?.relational ? `关系：${p.stakes.relational}` : "",
    p.stakes?.mainline ? `主线：${p.stakes.mainline}` : ""
  ].filter(Boolean);
  if (stakes.length) planLines.push(section("赌注（谁在赌什么）", stakes.join("\n")));
  if (p.props?.length) planLines.push(section("本章必用物件/声音（必须出现并被使用或改变）", p.props.join("、")));

  const events = p.events.map((e, i) => {
    const meta = [
      `[${e.weight}]`,
      e.function ? `功能：${e.function}` : "",
      e.intensity ? `强度：${e.intensity}` : "",
      e.act ? `第${e.act}幕` : "",
      e.mode ? `写法：${e.mode}` : "",
      e.where ? `地点：${e.where}` : "",
      e.who?.length ? `在场：${e.who.join("、")}` : "",
      e.pov ? `视角：${e.pov}` : "",
      e.goal ? `目标：${e.goal}` : "",
      e.obstacle ? `阻挡：${e.obstacle}` : "",
      e.cost ? `代价：${e.cost}` : "",
      e.props?.length ? `物件：${e.props.join("、")}` : "",
      e.payoff ? `读者回报：${e.payoff}` : "",
      e.midpoint ? "中点反转" : ""
    ].filter(Boolean).join("｜");
    return `${i + 1}. ${e.what}（${meta}）`;
  });

  const vars: Record<string, string> = {
    chapter_header: chapterHeader,
    emotion_section: emotionSection,
    story_notes_section: storyNotesSection,
    volume_section: volumeSection,
    plan_section: planLines.filter(Boolean).join("\n\n"),
    events_section: section("本章事件表（全部必须发生；按场写，不要按事件顺序报幕）", events.join("\n")),
    prev_tail_section: section("上一章结尾（衔接用，不要复述）", input.prevTail ?? ""),
    cast_section: section(
      "本章人物 DNA 与近期状态（对白/动作必须贴合各自语言指纹与压力反应）",
      input.cast ?? ""
    ),
    style_section: section("写作要求（故事相关；先读范例，按语感写）", input.rules ?? ""),
    existing_section: input.existing?.trim()
      ? section("现有稿（保留事实，在此基础上补足并输出完整新稿）", input.existing)
      : "",
    instruction_section: section("作者额外要求", input.instruction ?? ""),
    target_words: String(input.targetWords),
    target_min_words: String(Math.ceil(Math.max(100, input.targetWords) * 0.9)),
    current_words: String(input.currentWords ?? 0)
  };
  return loadSkillTemplate(input.skill ?? "writer", vars);
}
