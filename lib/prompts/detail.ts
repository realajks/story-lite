import { readSkill } from "../skills/skills.js";
import { genreGuideFor } from "../review/genres.js";
import { methodGuideFor } from "../services/detailMethods.js";
import type { StoryInput } from "../services/story.js";
import { storyBrief } from "./outline.js";

export interface ChapterContext {
  chapterNo: number;
  title: string;
  attributes: string[];
  summary: string;
  wordTarget: number;
  /** 本章推进的故事线 id（多线规划；章纲标注） */
  lines?: string[];
}

/** 细纲生成用户提示词：为单章生成剧情点（上下文现算，伏笔在细纲层声明/呼应） */
function detailUserPromptImpl(args: {
  story: StoryInput;
  brief: string;
  chapter: ChapterContext;
  prevChapter?: ChapterContext | null;
  carriedPlotPoint?: string | null; // 上一章标记为跨章、需在本章承接的剧情点
  volumeTheme: string;
  openForeshadows: string; // 待呼应伏笔清单（实时现算）
  plan: { min: number; max: number; word: number }; // 细纲规划：剧情点数范围 / 单点参考字数
  storylineBlock?: string; // 故事线全集 + 本章推进线要求（多线规划；服务层注入）
}): string {
  const { story, chapter, prevChapter, carriedPlotPoint, volumeTheme, openForeshadows, plan, storylineBlock } = args;
  const lines: string[] = [];

  lines.push(`请为下面的故事生成第 ${chapter.chapterNo} 章《${chapter.title}》的章节细纲。${storyBrief(story)}`);

  lines.push(`
## 本章信息
- 章名：${chapter.title}
- 章节属性：${chapter.attributes.join("、") || "（未标注）"}
- 卷主题：${volumeTheme || "（未标注）"}
- 本章剧情概括：${chapter.summary}
- 目标字数：约 ${chapter.wordTarget} 字${chapter.lines?.length ? `\n- 本章推进的故事线（章纲标注）：见下方【故事线】段` : ""}`);

  if (prevChapter) {
    lines.push(`
## 上一章回顾（第 ${prevChapter.chapterNo} 章《${prevChapter.title}》）
- 属性：${prevChapter.attributes.join("、") || "—"}
- 概括：${prevChapter.summary}`);
  }

  if (carriedPlotPoint) {
    lines.push(`
## ⚠️ 跨章剧情点（必须承接！）
上一章有一个剧情点被标记为"可能跨章"，本章细纲的【第 1 个剧情点】必须自动承接它：
${carriedPlotPoint}
承接方式：直接续写该剧情点的后续发展，保证连续性；并在该剧情点上设置 carried_from: true。`);
  }

  lines.push(`
## 待呼应的伏笔（本书尚未回收的伏笔清单，按出现位置列出）
${openForeshadows}

规则：
1. 若本章某个剧情点**明确是在回收**清单里的某个伏笔 → 在该剧情点上写 resolves_foreshadow: ["对应 id"]（id 用清单里方括号内的原始 id，如 fs_xxx），不要自己新造 id。
2. 若你判断清单里某个伏笔本应在这附近回收、但本章并不合适 → 不要强行回收，可在 cross_chapter_note 里说明。
3. 回收伏笔要自然：呼应发生时读者应能回忆起埋设，但不要机械复述原文。`);

  if (storylineBlock) {
    lines.push(`
${storylineBlock}`);
  }

  lines.push(`
## 细纲输出规则
1. 细纲 = 章内剧情点列表。每个剧情点包含：
   - function：功能标注，**只能取以下稳定词之一**（必选其一，别用其它词）：开端、铺垫、推进、过渡、冲突、转折、高潮、反转、决战、收尾
   - summary：情节概述，两三句话简短描述（100 字内）
   - word_estimate：预计字数
   - crosses_chapter：boolean，是否可能跨章（重要剧情需要更多篇幅展开、或明显要到下一章才收束时，置 true）
   - foreshadow：boolean，可选。这个剧情点是否**埋设一个新伏笔**（埋新的扣）→ true
   - foreshadow_note：可选。埋设伏笔的说明（埋的什么扣、打算何时呼应）；不给则系统默认用该剧情点的 summary
   - resolves_foreshadow：string[]，可选。本章回收的伏笔 id（从上面【待呼应的伏笔】清单取）
   - lines：string[]，可选（多线规划）。这个剧情点在推进哪些故事线（id 从上面【故事线】段取；一个剧情点可推进 1 条线，也可同时推进多条——两线事件在同一剧情点交汇是设计亮点；过渡/铺垫等纯衔接剧情可不标）
   - mode：可选。**写法模式**——若上方注入的细纲方法论声明了 mode 链（形如【mode 链】撩拨 / 进入 / …，有序链），则：
     · 按方法论判定：该剧情点正文会进入"方法论指定的特殊写法"时标对应 mode；
     · 方法论声明的是**有序完整链**时，特殊戏份必须按链从首到末完整推进、不许跳环节（链上每一环都要有剧情点承载或并入相邻点）；单点承载整场时标主阶段、摘要体现全弧。
     · 不适用或方法论未声明则省略。mode 与 function 正交：function 决定剧情点在全章的位置与张力方向，mode 决定该段正文内部怎么写。
2. 多线要求（若上方注入了【故事线】段）：本章标注要推进的每条线都必须有剧情点承载（该点 lines 含该线 id），并在顶层 storylines_progress 里为每条被推进的线写一句"本章该线发生了什么/推进到什么"（≤60 字，只写事实）。
3. 密度：本章目标约 ${chapter.wordTarget} 字，通常 ${plan.min}–${plan.max} 个剧情点，单点参考字数约 ${plan.word} 字推进一次。
   ⚠️ 单点字数只是**节奏参考**，请按剧情需要自由浮动，不要机械平均或凑字数：
   - 过渡/铺垫类可以只有 100 多字
   - 高潮/大战等重点可以 600 字以上甚至更多
   - function 词类与篇幅天然匹配（高潮/决战写足，过渡/铺垫精简）
   - 剧情点之间要有快慢张弛，不等长、不等速
   - 非常重要的剧情可以不受篇幅限制，允许跨章节
4. 若识别到某个剧情点可能跨章，必须 crosses_chapter: true。下一章会自动承接。
5. 结尾剧情点最好留钩子（章末钩子），让读者想点下一章。

## 输出格式（严格 JSON，不要输出其他内容）
{
  "plot_points": [
    { "seq": 1, "function": "推进", "summary": "……（两三句话）", "word_estimate": 400, "crosses_chapter": false, "foreshadow": true, "foreshadow_note": "埋什么扣、打算何时收（可选）", "resolves_foreshadow": [], "lines": ["sl_a"], "mode": "（可选：方法论声明的写法模式，无则省略）" }
  ],
  "storylines_progress": [ { "line_id": "sl_a", "summary": "本章该线发生了什么/推进到什么（每被推进线一条，≤60 字）" } ],
  "cross_chapter_note": "如果本章有剧情点跨章，说明它会在下一章如何继续（1–2 句）；没有则空字符串"
}`);

  return lines.join("\n");
}

export function detailUserPrompt(...args: [Parameters<typeof detailUserPromptImpl>[0], (string | undefined)?]): string {
  const req = args[0];
  const userIntent = args[1];
  const st = (req ?? {}) as { story?: { genre?: string; story_template?: string; detail_method?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  // 细纲方法论 = 故事选定的套（story.detail_method），未选/不存在回落内置默认「细纲通用模版」
  const method = st.story ? methodGuideFor(st.story.detail_method) : "";
  return (
    (method ? method + "\n\n### 本次任务\n" : "") +
    detailUserPromptImpl(req) +
    (guide ? "\n\n【故事模板 · 细纲结构指导】\n" + guide : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}
