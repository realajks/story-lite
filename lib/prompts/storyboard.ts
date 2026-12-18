/**
 * 章节分镜细纲 v1（微观剧情分镜）提示词。
 *
 * 方法论正文来自「分镜细纲方法论库」当前选中的方法（data/detail-methods/<套名>.md）；
 * 代码只负责数据上下文、方法头结构配置、固定输出 JSON 契约与校验。
 */

import type { StoryboardMethodConfig } from "../services/detailMethods.js";

export interface StoryboardPromptInput {
  storyTitle: string;
  genre: string;
  /** 故事设定与红线（不含故事总梗概/后续情节，避免跨章串戏） */
  storyNotes: string;
  chapter: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
    readerEmotion?: string;
    emotionLevel?: number;
    emotionArc?: string;
    turn?: string;
    cost?: string;
    hook?: string;
    targetWords: number;
    lines?: string[];
  };
  volume?: {
    no: number;
    title: string;
    theme: string;
    index: number;
    total: number;
    storylineText: string;
    storylineRoleHint: string;
  } | null;
  prevChapter?: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
  } | null;
  prevTail?: string;
  prevFrame?: string;
  castBlock?: string;
  foreshadowBlock?: string;
  lockedBlock?: string;
  userIntent?: string;
}

function block(title: string, body?: string | null): string {
  const text = (body ?? "").trim();
  return text ? `## ${title}\n${text}` : "";
}

function storyboardOutputContract(config: StoryboardMethodConfig): string {
  const exampleTag = config.tags[0] || "悬念";
  const tags = config.tags.length ? config.tags.join("、") : "（方法头未定义）";
  const strong = config.strong_tags.length ? config.strong_tags.join("、") : "（不强制）";
  return `## 方法配置（系统按方法头注入；结构校验以此为准）
- 镜头数：${config.shots_min}–${config.shots_max}
- 可用落点标签：${tags}
- 最后一镜必须是强标签：${strong}
- 字数预算容差：±${Math.round(config.budget_tolerance * 100)}%

## 输出 JSON（严格按此结构）
{
  "frame": {
    "pov_plan": "全章 POV 方案（谁在哪些镜跟随；切换点在哪镜末）",
    "storylines_progress": [
      { "line_id": "输入里的故事线 id", "summary": "本章该线发生了什么/推进到哪（≤60字）" }
    ],
    "cross_chapter": {
      "from_prev": "承接上一章哪一句/哪个动作（没有则空）",
      "to_next": true,
      "note": "哪一镜跨章、下一章从哪里接（没有则空）"
    },
    "notes": "章级备注（可选）"
  },
  "shots": [
    {
      "title": "2–8 字分镜标题",
      "where": "具体空间/地点",
      "time": "时间或与上一镜的衔接",
      "transition_from_prev": "第2镜起：上一镜留下什么 → 什么触发进入本镜 → 如何落入本地点/人物状态/情绪余波（第一镜为空）",
      "props": ["0–2个会参与动作的对象/声音"],
      "cast": [
        { "name": "人物姓名", "purpose": "本镜为何在场（一句话）" }
      ],
      "pov": "本镜视角人物",
      "conflict_action": "谁要什么 → 谁用什么挡 → 谁做了什么 → 局面变成什么（可视动作链）",
      "reveals": [
        { "fact": "被揭露/改变的事实或信息状态", "reader_knows": true, "known_by": ["角色名"], "misled_by": ["角色名"] }
      ],
      "value": { "from": "本镜入场状态", "to": "本镜离场状态" },
      "end_beat": { "text": "本镜最后停在的一句原文/落点（建议≤40字）", "type": "${exampleTag}" },
      "word_budget": 500,
      "forbidden": ["本镜禁写项（0–3条）"],
      "supplements": [
        { "text": "为可写性补的细节", "kind": "texture" }
      ],
      "lines": ["本镜推进的故事线 id"],
      "foreshadow": { "setup": "本镜新埋伏笔（没有则空）", "note": "埋设说明（没有则空）", "resolves": ["本镜回收的伏笔 id"] },
      "carries_to_next": false
    }
  ],
  "self_check": {
    "passed": true,
    "issues": []
  }
}

补充：
- 'supplements.kind' 只能是 "plot"（会影响后续走向，作者必须确认）或 "texture"（氛围/动作质感）。
- 'frame.storylines_progress' 每条被推进的线一条；纯过渡章可不写。
- 不要把 'is_chapter_hook'、'seq'、'id' 写进输出；系统会按顺序补齐。
- 如果信息/故事线/伏笔不需要，给空数组或空字符串，不要编造 id。
- 只输出一个 JSON 对象；不要输出解释、标题、Markdown 代码块。`;
}

/** 系统提示：可编辑方法论正文 + 系统注入的方法配置 + 固定输出契约。 */
export function storyboardSystemPrompt(method: {
  name?: string;
  config: StoryboardMethodConfig;
  body: string;
}): string {
  const body = (method.body ?? "").trim();
  const name = (method.name ?? "").trim();
  return `${name ? `当前分镜方法论：${name}\n\n` : ""}${body}

${storyboardOutputContract(method.config)}`;
}

/** 用户提示：注入本章上下文与本次要求（方法论/输出契约在系统提示）。 */
export function storyboardUserPrompt(input: StoryboardPromptInput): string {
  const c = input.chapter;
  const vol = input.volume;
  const parts: string[] = [];

  parts.push(`# 任务
请为故事《${input.storyTitle || "未命名"}》（题材：${input.genre || "未提供"}）第 ${c.chapterNo} 章《${c.title || "未命名"}》生成微观剧情分镜细纲。只输出 JSON。

## 本章设定
- 章号/章名：第 ${c.chapterNo} 章《${c.title || "未命名"}》
- 目标字数：${c.targetWords}
- 章节属性：${c.attributes?.length ? c.attributes.join("、") : "（未标注）"}`);

  const chapterMeta: string[] = [];
  if (c.readerEmotion || c.emotionLevel || c.emotionArc) {
    chapterMeta.push(
      `- 读者情绪目标：${c.readerEmotion || "未定"}${c.emotionLevel ? `（情绪强度 ${c.emotionLevel}/10）` : ""}${c.emotionArc ? `；走向：${c.emotionArc}` : ""}`
    );
  }
  if (c.turn) chapterMeta.push(`- 章纲局面变化（参考）：${c.turn}`);
  if (c.cost) chapterMeta.push(`- 章级代价（参考）：${c.cost}`);
  if (c.hook) chapterMeta.push(`- 章末钩子（参考）：${c.hook}`);
  if (c.lines?.length) chapterMeta.push(`- 本章须推进的故事线 id：${c.lines.join("、")}`);
  if (chapterMeta.length) parts.push(chapterMeta.join("\n"));

  parts.push(`### 本章剧情概要（唯一主输入）
${c.summary || "（空）"}`);

  parts.push(`> **范围边界**：上面的「本章剧情概要」是唯一剧情来源。下面的故事设定、本卷信息、上一章、人物、故事线、伏笔、锁定定稿都只是背景资料，只用于核对专名、既有事实、人物关系与衔接；不得把其中发生在其他章节（尤其是后续章节）的事件搬进本章，也不得提前使用后续事件。若背景资料与本章概要范围冲突，以本章概要为准。`);

  if (input.storyNotes) parts.push(block("故事设定与红线", input.storyNotes));

  if (vol) {
    parts.push(block(
      "本卷信息",
      [
        `- 第${vol.no}卷《${vol.title || "未命名"}》｜卷内位置：第 ${vol.index} 章 / 共 ${vol.total} 章`,
        vol.theme ? `- 卷主题：${vol.theme}` : "",
        "（本卷总纲不注入本章分镜，避免把后续章节事件提前；如需宏观判断以本卷主题与故事线为准。）"
      ].filter(Boolean).join("\n")
    ));
  }

  if (input.prevChapter) {
    const p = input.prevChapter;
    parts.push(block(
      "上一章回顾",
      [
        `- 第${p.chapterNo}章《${p.title}》`,
        p.attributes?.length ? `- 属性：${p.attributes.join("、")}` : "",
        p.summary ? `- 概要：${p.summary}` : "",
        input.prevTail ? `\n### 上一章正文结尾（只作势能与边界，不可重演）\n${input.prevTail}` : "",
        input.prevFrame ? `\n### 上一章分镜框架（如已有）\n${input.prevFrame}` : ""
      ].filter(Boolean).join("\n")
    ));
  }

  if (input.castBlock) parts.push(block("人物档案（本章可能出场者）", input.castBlock));
  if (vol && (vol.storylineText || vol.storylineRoleHint)) {
    parts.push(block("故事线", [vol.storylineText, vol.storylineRoleHint].filter(Boolean).join("\n")));
  }
  if (input.foreshadowBlock) parts.push(block("待呼应伏笔", input.foreshadowBlock));
  if (input.lockedBlock) parts.push(block("已锁定定稿的事实边界（不得违背）", input.lockedBlock));
  if (input.userIntent?.trim()) parts.push(block("作者本次要求（最高优先级，必须优先采纳）", input.userIntent.trim()));

  parts.push(`## 最后提醒
- 按系统里的分镜方法论与方法头配置工作，不沿用旧剧情点模板。
- 所有分镜事件都必须能由【本章剧情概要】直接支持，禁止搬用其他章事件；补写细节全部进入 supplements。
- 故事线/伏笔只使用输入中给出的 id；目标字数 ${c.targetWords}。
- 只输出合法 JSON；字段结构以系统输出契约为准。`);

  return parts.join("\n\n");
}

/** 一次修复重试的用户消息 */
export function storyboardRepairMessage(issues: string[]): string {
  return `上一版分镜未通过检查，请针对以下问题修改，并重新输出**完整** JSON（不要解释，不要只输出修改部分）：

${issues.map((x, i) => `${i + 1}. ${x}`).join("\n")}

要求：不改变事实，不新增事件；只修复分镜结构/字段/预算/信息/落点/连续性。`;
}
