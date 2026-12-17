export interface WriterExpandInput {
  chapterNo: number;
  title: string;
  targetWords: number;
  currentWords: number;
  existing: string;
  instruction?: string;
}

/**
 * 扩写追加消息（新建提示词，不改 writerPlanPrompt 原文）：
 * 读取现有稿，保留事件与章末落点，只补足未展开处，输出完整新稿。
 */
export function writerExpandPrompt(input: WriterExpandInput): string {
  const minWords = Math.ceil(Math.max(100, input.targetWords) * 0.9);
  const need = Math.max(0, minWords - input.currentWords);
  const lines: string[] = [];
  lines.push(`【本次任务：在现有稿上扩写，不是从零写作（第 ${input.chapterNo} 章《${input.title || "未命名"}》）】`);
  lines.push(`现有稿约 ${input.currentWords} 字，本章目标约 ${input.targetWords} 字（至少 ${minWords} 字）。`);
  if (need > 0) lines.push(`当前距离下限还差约 ${need} 字；请先补足，再视需要展开。`);
  lines.push(
    "要求：",
    "- 保留现有稿的事件顺序、视角、人物关系、已经发生的事实、章末落点和既有语气；不新增章纲外的大事件、新人物或新线索。",
    "- 先判断薄在哪里（场景 / 应对过程 / 情感 / 对话 / 事件），再按「字数不足时的定向扩写」提示词选择 1–3 种技法，展开已有因果；重点事件写透，过渡事件保持过渡。",
    "- 所有扩写都放在最后一场戏开始之前；严禁在章末钩子之后追加场景，一章只能有一个结尾。",
    "- 不注水：不要无关风景、凑字数的回忆、重复已知信息、冗长过渡或没有信息量的寒暄。",
    "- 直接输出完整新稿（从开头到结尾），不要只输出新增段落；不要标题、序号、JSON、HTML、Markdown，也不要出现“（补）”“（扩）”“（新增）”等内部标记。"
  );
  if (input.instruction?.trim()) lines.push(`- 作者额外要求：${input.instruction.trim()}`);
  lines.push(`\n【现有稿（仅用于扩写参考，不是让你从它后面接着写）】\n${input.existing.trim()}`);
  lines.push("\n现在输出完整新稿，直接开始，不要解释。");
  return lines.join("\n");
}
