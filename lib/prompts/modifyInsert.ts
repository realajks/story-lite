export type ModifyInsertLength = "auto" | "short" | "medium" | "long";

export const MODIFY_INSERT_LENGTHS: ModifyInsertLength[] = ["auto", "short", "medium", "long"];

export function modifyInsertLengthLabel(length: ModifyInsertLength): string {
  switch (length) {
    case "short": return "短（约 200–400 字）";
    case "medium": return "中（约 400–800 字）";
    case "long": return "长（约 800–1500 字）";
    default: return "自动（按作者思路决定，通常 200–800 字）";
  }
}

export function modifyInsertSystemPrompt(): string {
  return `你是中文小说正文修改助手。编辑会在本章正文的某个位置留出插入点，并给出插入点前文、后文和作者的大概思路。你要补写一段能自然夹在前后文之间的新剧情。

必须遵守：
1. 只输出要插入的正文本身。不要输出解释、前言、标题、编号、分隔线、Markdown 标记或 HTML 标签，也不要写“以下是插入内容”“插入内容：”之类的话。需要分段时用空行分段。
2. 不要重写、复述或续抄“插入点前文”和“插入点后文”中已有的句子；不要输出“前文/后文/插入点”等标签。
3. 你的第一句必须能直接接在前文最后一句之后；最后一句必须能自然接回后文第一句。后文为空时，自然延续即可。
4. 与前后文的视角、人称、时态、语气、用词、称呼和文风保持一致；不要突然换风格，也不要刻意拔高或煽情。
5. 严格服从前后文中已发生的事实、人物身份、地点、时间、物品和人物关系；不要新增大事件，不要提前写后文之后才会发生的情节，不要用“几天后/他不知道的是/与此同时”这类跳到未来的预告性旁白。
6. 按作者思路写。作者只给大概方向，你可以补足动作、对话、感官、心理和必要过渡，但不要改变思路的意图，也不要在正文里解释思路。
7. 不要重复前文刚说过的信息，不要用套话开头或收尾，不要堆砌“仿佛/像是/不禁/微微/轻轻”等机械修饰。
8. 如果作者思路与前后文冲突，以保持既有事实和前后衔接为先，用最自然的方式落笔，不要向作者指出冲突。`;
}

export interface ModifyInsertPromptContext {
  chapterNo: number;
  title: string;
  summary?: string;
  before: string;
  after: string;
  previousTail?: string;
  idea: string;
  length: ModifyInsertLength;
}

export function modifyInsertUserPrompt(ctx: ModifyInsertPromptContext): string {
  const parts: string[] = [];
  parts.push(`【章节】第 ${ctx.chapterNo} 章《${ctx.title || "未命名"}》`);
  if (ctx.summary?.trim()) parts.push(`【本章概要】${ctx.summary.trim().slice(0, 1200)}`);
  if (ctx.previousTail?.trim()) parts.push(`【上一章结尾（仅作衔接参考，不要照抄）】\n${ctx.previousTail.trim()}`);
  parts.push(`【插入点前文】\n${ctx.before.trim() || "（插入点在章首，前文为空）"}`);
  parts.push(`【插入点后文】\n${ctx.after.trim() || "（插入点在章尾，后文为空）"}`);
  parts.push(`【作者思路】\n${ctx.idea.trim()}`);
  parts.push(`【篇幅】${modifyInsertLengthLabel(ctx.length)}`);
  parts.push(`请只输出插入点处的正文段落，用空行分段；不要输出任何说明、标题或标签。`);
  return parts.join("\n\n");
}
