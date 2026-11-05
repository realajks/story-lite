import { extractJSON } from "../ai/client.js";

/** 材料分析：单块局部扫描提示词（只看当前块，上下文小、注意力集中） */
export function localUnitPrompt(args: {
  chapterNo?: number;
  title: string;
  chunkText: string;
  light: boolean; // light：只出摘要与疑似伏笔/人物，省 token
}): string {
  const { title, chunkText, light, chapterNo } = args;
  return `你是小说内容分析器。下面是某部小说的一份正文片段（${
    chapterNo ? `第 ${chapterNo} 章《${title}》` : `无章节标记的文本：${title}`
  } 的一部分）。请只基于这段文字分析，不要编造上下文之外的内容。

正文片段：
"""
${chunkText}
"""

${light
    ? `输出 JSON：{
  "summary": "这段讲了什么（120 字内）",
  "foreshadow_candidates": [ "疑似埋设伏笔/悬而未决的内容（原文里确实出现的，简短描述）" ],
  "characters": [ { "name": "出现的人物名", "role": "在该段中的定位（主角/配角/路人，不确定填'?'）" } ]
}`
    : `输出 JSON：{
  "summary": "这段讲了什么（150 字内）",
  "plot_points": [ { "function": "推进/铺垫/冲突/转折/高潮/收束/过渡…", "summary": "一个完整事件单元（两三句）", "word_estimate": 对应原文大致字数 } ],
  "foreshadow_candidates": [ "疑似埋设伏笔/悬而未决的内容（须是原文确实出现的，简短转述）" ],
  "characters": [ { "name": "出现的人物名", "role": "定位，不确定填'?'" } ],
  "style_notes": "这段文字给你的文风直觉（句式节奏/对话写法/描写习惯，一两句）"
}`
}`;
}

/** 材料分析：全局整合提示词（只喂各块浓缩物，不喂原文） */
export function globalAnalysisPrompt(args: {
  units: { no: number; title: string; summary: string; plotPoints: string[] }[];
  candidates: { no: number; text: string }[];
  characterNames: string[];
  extraContext: string; // 思路/设定/人物等非正文材料（截断）
  light: boolean;
}): string {
  const unitLines = args.units
    .map((u) => `【第 ${u.no} 单元《${u.title}》】\n摘要：${u.summary}\n剧情点：${(u.plotPoints || []).join("；")}`)
    .join("\n\n");
  const candLines = args.candidates.map((c) => `- [单元${c.no}] ${c.text}`).join("\n");
  return `你是一位小说结构分析师。下面是一部作品的【分单元摘要与线索清单】和【非正文材料节选】。请基于这些浓缩信息做整书级分析，不要臆造原文没有的东西。

## 分单元摘要
${unitLines || "（无）"}

## 疑似伏笔候选（原文局部扫描所得）
${candLines || "（无）"}

## 提及人物
${args.characterNames.join("、") || "（无）"}

## 创作思路 / 设定 / 人物材料（节选）
${args.extraContext || "（无）"}

${args.light
    ? `输出 JSON：{
  "core_idea": "核心立意一句话",
  "genre_suggestion": "建议题材（或空）",
  "structure_note": "整体结构说明（120 字内）",
  "characters": [ { "name": "", "role": "", "profile": "一句话身份/特点" } ],
  "open_hooks": [ "尚未回收/尚待交代的线索" ],
  "style_notes": "整体文风要点（几句）"
}`
    : `输出 JSON：{
  "core_idea": "核心立意一句话",
  "genre_suggestion": "建议题材（或空）",
  "structure_note": "整体结构说明：起承转合/主线弧/分卷或分块节奏（200 字内）",
  "characters": [ { "name": "", "role": "主角/配角/反派…", "profile": "一句话身份/动机/特点" } ],
  "foreshadows": [ { "text": "伏笔内容", "seeded_unit": 埋设所在单元号(数字或 null), "resolved_unit": 回收所在单元号(数字或 null), "note": "说明（如未收/部分收）" } ],
  "open_hooks": [ "尚未回收、后续续写需要交代的线索" ],
  "style_notes": "整体文风要点（句式/对话/场景习惯），供后续模仿"
}`
}`;
}

/** 宽容提取 JSON（复用 client 的 extractJSON） */
export function parseJSONLoose<T>(raw: string): T {
  return extractJSON<T>(raw);
}
