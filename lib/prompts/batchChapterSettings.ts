import { readSkill } from "../skills/skills.js";
import { genreGuideFor } from "../review/genres.js";
import type { StoryInput } from "../services/story.js";
import { ATTRIBUTE_GUIDE, CHAPTER_RHYTHM_GUIDE, outlineSystemPrompt } from "./outline.js";

export interface BatchChapterSettingsContext {
  story: StoryInput;
  brief: string;
  volume: {
    vol_no: number;
    title: string;
    theme: string;
    summary: string;
    chapterWordTarget?: number;
    beats?: { seq: number; title: string; event: string; turn?: string; cost?: string; chapter_hint?: number }[];
  };
  /** 本次要生成/重写的章号（未锁定，只包含这些章） */
  selectedChapters: { chapter_no: number; title?: string }[];
  /** 本卷所有锁定章节：只作事实参考，不修改、不输出 */
  lockedChapters: { chapter_no: number; title: string; summary?: string; prose_summary?: string }[];
  /** 本卷章设定已锁定的章节：章设定固定，只作边界参考；本批不为其输出章设定 */
  fixedSettingsChapters?: { chapter_no: number; title: string; summary?: string }[];
  previousContext?: string;
  targetPlot?: string;
  specifiedPlot?: string;
  castBlock?: string;
  storylineBlock?: string;
  foreshadowBlock?: string;
  userIntent?: string;
}

export function batchChapterSettingsSystemPrompt(): string {
  return `${outlineSystemPrompt()}

## 本次任务的额外边界
- 这是“批量章设定”任务：只更新指定范围的章设定，不写正文，不改锁定章节。
- 每章都要给出完整设定字段；用户指定的目标剧情/剧情内容必须被拆分并落实到这些章节中。`;
}

export function batchChapterSettingsUserPrompt(ctx: BatchChapterSettingsContext): string {
  const { story, volume, selectedChapters, lockedChapters, fixedSettingsChapters = [] } = ctx;
  const guide = genreGuideFor(story.genre || "", story.story_template || "");
  const lines: string[] = [];

  lines.push(readSkill("planner") + "\n\n### 本次任务");
  lines.push(`请为《${story.title || "未命名故事"}》第 ${volume.vol_no} 卷生成本批 ${selectedChapters.length} 章的【章设定】。`);
  lines.push(`本批输出章号：${selectedChapters.map((c) => `第 ${c.chapter_no} 章`).join("、")}。`);

  lines.push(`
## 故事信息
${ctx.brief}

## 本卷总纲
- 卷名：${volume.title || "（未命名）"}
- 卷主题：${volume.theme || "（未标注）"}
- 卷总纲（本卷剧情梗概）：${volume.summary || "（未提供）"}
${volume.chapterWordTarget ? `- 每章目标字数参考：约 ${volume.chapterWordTarget} 字` : ""}`);

  if (volume.beats?.length) {
    lines.push(`
## 本卷总纲关键节点
${volume.beats.map((b) => `${b.seq}. 【${b.title}】${b.event}${b.turn ? ` → ${b.turn}` : ""}${b.cost ? `（代价：${b.cost}）` : ""}${b.chapter_hint ? `（建议第 ${b.chapter_hint} 章左右）` : ""}`).join("\n")}`);
  }

  lines.push(`
## 本批要写到的剧情（重要）
- 目标/收束剧情：${ctx.targetPlot?.trim() || "（未指定；按卷总纲和本批章数自然推进到本批结束）"}
- 用户指定剧情内容：${ctx.specifiedPlot?.trim() || "（无）"}

要求：
1. 本批必须写到上面的目标剧情为止，不要提前展开目标之后的剧情；用户指定剧情内容必须拆分到本批各章，不得整段遗漏或照抄，可补充必要的衔接情节与细节。
2. 用户指定内容与卷总纲细节冲突时，以用户指定内容优先；但不得与锁定章节的既定事实冲突，也不得修改锁定章节。
3. 如果本批章数与目标剧情容量不匹配，优先保证目标剧情与用户指定内容落地，可压缩或合理增加过渡；每章仍需有明确的事件推进、代价和章末钩子。`);

  if (lockedChapters.length) {
    lines.push(`
## 已锁定章节（事实参考，绝对不可修改，不要输出）
${lockedChapters.map((c) => `- 【锁定】第 ${c.chapter_no} 章《${c.title || "未命名"}》：${c.prose_summary || c.summary || "（正文已锁定，无摘要）"}`).join("\n")}

锁定章保持原章号与原内容；本批其他章的设定必须自然承接锁定章事实，不能改写、覆盖或把它们当作待写章节。`);
  } else {
    lines.push("\n## 已锁定章节\n本卷无锁定章节。");
  }

  if (fixedSettingsChapters.length) {
    lines.push(`
## 章设定已锁定的章节（章设定固定，不要输出这些章的章设定）
${fixedSettingsChapters.map((c) => `- 第 ${c.chapter_no} 章《${c.title || "未命名"}》：${c.summary || "（无概要）"}`).join("\n")}

这些章的章设定不会被改写；本批只为「本批输出章号」里的章节生成章设定。其他章的设定应自然衔接这些固定设定，但不得覆盖它们，也不要为它们输出章设定。它们的正文/分镜可能在本批重做，引用时以章设定为准，不要依赖旧正文摘要。`);
  }

  if (ctx.previousContext?.trim()) {
    lines.push(`\n## 前文状态（用于承接，不要修改）\n${ctx.previousContext.trim()}`);
  }
  if (ctx.castBlock?.trim()) lines.push(`\n## 主要人物档案（规划参考）\n${ctx.castBlock.trim()}`);
  if (ctx.storylineBlock?.trim()) lines.push(`\n## 活跃故事线（规划参考）\n${ctx.storylineBlock.trim()}`);
  if (ctx.foreshadowBlock?.trim()) lines.push(`\n## 待回收伏笔（规划参考）\n${ctx.foreshadowBlock.trim()}`);

  lines.push(`
## 本批需要生成的章号与边界
${selectedChapters.map((c) => `- 第 ${c.chapter_no} 章${c.title ? `（原章名：${c.title}，可重写）` : ""}`).join("\n")}

硬性要求：
- 这些章都未被锁定，章设定按本批重新生成；不要保留旧章设定里未被本批依据支持的内容。
- **只输出上面的章号**，数量必须恰好 ${selectedChapters.length} 条；chapter_no 必须一一对应，不能多、不能少、不能输出锁定章或本批之外的章。
- 每章必须完整填写 title / attributes / summary / word_target / lines / beat_role / value.from / value.to / turn / cost / intensity / reader_emotion / emotion_level / emotion_arc / conflict_form / hook。
- 章号使用本卷内编号；不要重排章号。
- ${volume.vol_no === 1 ? "这是第一卷，开篇紧凑、信息量足。" : "这是后续卷，开篇承接前文，卷内推进清晰。"}
- 章与章之间遵循下方节奏规则，不要连续使用相同主冲突形式或相同强度。

${CHAPTER_RHYTHM_GUIDE}

${ATTRIBUTE_GUIDE}

## 输出格式（严格 JSON，只输出这个对象，不要 Markdown 代码块和解释）
{
  "chapters": [
    {
      "chapter_no": 3,
      "title": "章名",
      "attributes": ["标签1", "标签2"],
      "summary": "本章剧情概要（150–300 字，写清推进了什么、结果和代价）",
      "word_target": 3000,
      "lines": ["故事线id（可省略）"],
      "beat_role": "建置/发展/转折/中点/高潮/收束 之一",
      "value": { "from": "起点价值", "to": "终点价值（必须不同）" },
      "turn": "局面从什么变成什么",
      "cost": "谁付出了什么代价",
      "intensity": 3,
      "reader_emotion": "读者主情绪",
      "emotion_level": 5,
      "emotion_arc": "情绪走向",
      "conflict_form": "本章主冲突形式",
      "hook": "章末钩子"
    }
  ]
}`);

  if (guide) lines.push(`\n【故事模板 · 卷结构指导】\n${guide}`);
  if (ctx.userIntent?.trim()) {
    lines.push(`\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n${ctx.userIntent.trim()}`);
  }
  return lines.join("\n");
}

export function lockedChaptersReference(chapters: { chapter_no: number; title: string; summary?: string; prose_summary?: string; locked?: boolean }[]) {
  return chapters
    .filter((c) => c.locked)
    .map((c) => ({ chapter_no: c.chapter_no, title: c.title, summary: c.summary, prose_summary: c.prose_summary }));
}
