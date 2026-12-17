import type { StoryInput } from "../services/story.js";
import { storyBrief } from "./outline.js";
import type { ChapterCard } from "./detailCard.js";

/**
 * 剧情点细纲「AI 分析」：作者改好「情节概述」（谁要什么→谁用什么挡→谁退谁进→局面变成什么），
 * 点「🔎 AI 分析」让规划 AI 联系本章设定、策划卡、卷总纲、前后拍、故事线、伏笔与人物，
 * 把这一拍的其他字段（功能、目标、阻挡、代价、强度、视角、地点、物件、钩子、回报、伏笔等）推算出来。
 * 只出建议，不写库。
 */

export interface PlotPointAnalyzeInput {
  story: StoryInput;
  chapter: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
    wordTarget: number;
    readerEmotion?: string;
    emotionLevel?: number;
    emotionArc?: string;
    hook?: string;
    /** 本章中点反转是否必须落在某一点 */
  };
  volume?: { volNo: number; title: string; theme: string; summary: string; pos: number; total: number } | null;
  card?: ChapterCard | null;
  point: {
    seq: number;
    total: number;
    /** 作者写的情节概述（核心输入） */
    summary: string;
    function?: string;
    goal?: string;
    obstacle?: string;
    cost?: string;
    intensity?: number;
    hook?: string;
    payoff?: string;
    pov?: string;
    props?: string[];
    where?: string;
    act?: number;
    mode?: string;
    crossed?: boolean;
    midpoint?: boolean;
    lines?: string[];
  };
  prevPoint?: { seq: number; function?: string; summary?: string; intensity?: number; hook?: string } | null;
  nextPoint?: { seq: number; function?: string; summary?: string } | null;
  siblings?: { seq: number; function: string; intensity?: number; summary: string }[];
  openForeshadows?: string;
  castBlock?: string;
  storylineBlock?: string;
  /** 已登记在本章（非本点）的伏笔内容，避免重复建档 */
  chapterForeshadows?: string;
}

export function plotPointAnalyzeSystemPrompt(): string {
  return `你是一位资深网络小说细纲编辑，只负责根据作者写好的「情节概述」推算这个剧情点（一拍）的其他细纲字段。你不写正文、不排新拍、不改写作者的情节概述。

纪律：
1. 作者的情节概述是权威事实：不改写、不弱化、不另起炉灶，只把这一拍该有的字段补齐。
2. 一拍 = 一个交锋单元：谁要什么 → 谁用什么挡 → 谁退谁进 → 局面变成什么。你的字段要服务这个交锋。
3. 只输出 JSON。`;
}

export function plotPointAnalyzePrompt(input: PlotPointAnalyzeInput): string {
  const { story, chapter, volume, card, point, prevPoint, nextPoint, siblings, openForeshadows, castBlock, storylineBlock, chapterForeshadows } = input;
  const lines: string[] = [];
  lines.push(`请为【第 ${chapter.chapterNo} 章《${chapter.title || "未命名"}》】的【剧情点 #${point.seq} / 共 ${point.total} 拍】推算细纲字段。${storyBrief(story)}`);

  lines.push(`
## 作者写的这一拍情节概述（核心输入，必须以此为准，不得改写）
${point.summary.trim()}

## 本章信息
- 章名：${chapter.title || "（未定）"}
- 本章剧情概要：${chapter.summary || "（空）"}
- 章节属性：${chapter.attributes.join("、") || "（未标注）"}
- 读者情绪目标：${chapter.readerEmotion || "（未定）"}${chapter.emotionLevel ? `（情绪强度 ${chapter.emotionLevel}/10）` : ""}${chapter.emotionArc ? `；情绪走向：${chapter.emotionArc}` : ""}
${chapter.hook ? `- 章末钩子：${chapter.hook}` : ""}
- 目标字数：约 ${chapter.wordTarget} 字
- 本拍位置：第 ${point.seq} 拍 / 共 ${point.total} 拍${point.seq === 1 ? "（第一拍）" : ""}${point.seq === point.total ? "（最后一拍）" : ""}`);

  if (volume) {
    lines.push(`
## 本卷信息
- 卷名：第 ${volume.volNo} 卷《${volume.title || "未命名"}》
- 卷主题：${volume.theme || "（未填）"}
- 本卷总纲：${volume.summary || "（未填）"}
- 卷内位置：第 ${volume.pos} 章 / 共 ${volume.total} 章`);
  }

  if (card) {
    lines.push(`
## 本章策划卡（本章最高优先级；本拍必须服务它，不得改写卡上的判断）
- 本章功能：${card.role}
- 即时目标：${card.goal}
- 赌注：${[card.stakes.personal, card.stakes.relational, card.stakes.mainline].filter(Boolean).join("；") || "（未填）"}
- 价值轴：${card.value.from} → ${card.value.to}
- 读者回报：${card.payoff.join("；")}
- 章首钩子：${card.opening_hook.type}｜${card.opening_hook.text}
- 章尾落点：${card.ending.type}｜${card.ending.text}
${card.midpoint ? `- 中点反转（约 40–60% 位置）：${card.midpoint}` : ""}`);
  }

  if (prevPoint) {
    lines.push(`
## 上一拍（#${prevPoint.seq}）
- 功能：${prevPoint.function || "—"}${prevPoint.intensity ? `｜强度 ${prevPoint.intensity}` : ""}
- 概述：${prevPoint.summary || "（空）"}${prevPoint.hook ? `\n- 它的钩子：${prevPoint.hook}` : ""}`);
  }
  if (nextPoint) {
    lines.push(`
## 下一拍（#${nextPoint.seq}）
- 功能：${nextPoint.function || "—"}
- 概述：${nextPoint.summary || "（空）"}
本拍要承接上一拍留下的张力，并为下一拍蓄势；不要抢下一拍的功能。`);
  }
  if (siblings && siblings.length) {
    const rows = siblings
      .filter((s) => s.seq !== point.seq)
      .map((s) => `- #${s.seq}：${s.function}${s.intensity ? `（强度${s.intensity}）` : ""}｜${(s.summary || "").slice(0, 80)}`);
    if (rows.length) lines.push(`\n## 本章其他拍的节奏对照\n${rows.join("\n")}`);
  }
  if (chapterForeshadows && chapterForeshadows.trim()) lines.push(`\n## 本章已建档的伏笔（若本拍提及的是同一个，不要重复建档，改用 resolves_foreshadow 呼应）\n${chapterForeshadows.trim()}`);
  if (openForeshadows && openForeshadows.trim()) lines.push(`\n## 待呼应伏笔（本章可回收的伏笔清单；id 可填进 resolves_foreshadow）\n${openForeshadows.trim()}`);
  if (storylineBlock && storylineBlock.trim()) lines.push(`\n${storylineBlock.trim()}`);
  if (castBlock && castBlock.trim()) lines.push(`\n## 主要人物档案（判断视角/目标/阻挡时参考）\n${castBlock.trim()}`);

  lines.push(`
## 推算规则
1. **function 功能属性**：一个标签（开端/铺垫/过渡/推进/冲突/转折/反转/高潮/决战/收尾…，可用自定义），根据这一拍在章内的作用判断；相邻拍不要都写同一种功能，除非确实是连续交锋。
2. **goal 目标**：这一拍谁想要什么（具体、可失败，不是全书目标）。
3. **obstacle 阻挡**：谁用什么挡（人的主动施压或制度硬约束）。
4. **cost 代价**：这一拍结束谁付出了什么（钱/脸/人/退路/时间/把柄）。
5. **intensity 强度**：1–5 的整数（1 过场/2 铺垫/3 常规交锋/4 强峰不可逆/5 卷级爆发）；对照本章其他拍，不要连续三拍 ≥4；强峰要有不可逆的代价。
6. **pov 视角**：这一拍跟谁的视角（群像多视角时写；不确定可空）。
7. **where 地点**：最小地点锚点（≤10 字，可空）。
8. **props 物件**：这一拍必须出现/被使用或改变的物件、声音（0–2 个）。
9. **midpoint**：本章中点反转是否落在这一点（仅当策划卡有 midpoint 且位置约 40–60% 时可为 true）。
10. **crosses_chapter**：本拍是否可能在章末留（悬念未收）跨到下一章（一般仅最后一拍）。
11. **hook 章末钩子**：仅最后一拍填（威胁/损失/承诺 之一的具体一句）；非最后一拍留空。
12. **payoff 读者回报**：本拍兑现的读者回报（照抄策划卡上那一条的类型与内容；没有合适的就空）。
13. **foreshadow**：本拍是否在埋设一个新伏笔（若概述里明显是"扣"/暗示/秘密/物件，true；否则 false），**foreshadow_note** 写伏笔说明（缺省用概述）。
14. **resolves_foreshadow**：本拍回收了哪些已有伏笔（从下方待呼应清单里取 id，类数组）。
15. **lines 故事线**：本拍推进的故事线 id（从故事线清单里原样取，可多条，仅当概述推进了该线）。
16. **word_estimate 预计字数**：本拍大概多少字（与本章字数区间匹配，合计约等于本章目标字数）。
17. **reason**：一两句分析说明（为什么这些字段这样定），给作者看。

## 输出格式（严格 JSON，不要输出其他内容）
{
  "function": "冲突",
  "goal": "……",
  "obstacle": "……",
  "cost": "……",
  "intensity": 3,
  "pov": "……",
  "where": "……",
  "props": ["……"],
  "midpoint": false,
  "crosses_chapter": false,
  "hook": "……",
  "payoff": "……",
  "foreshadow": false,
  "foreshadow_note": "……",
  "resolves_foreshadow": [],
  "lines": [],
  "word_estimate": 600,
  "reason": "……"
}`);
  return lines.join("\n");
}
