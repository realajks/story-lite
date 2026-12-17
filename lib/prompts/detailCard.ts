import type { StoryInput } from "../services/story.js";
import { storyBrief } from "./outline.js";

/**
 * 章节策划卡（细纲第一段调用）：先回答"这章要干什么、给读者什么"，再由第二段调用拆剧情点。
 * 字段与《章节策划思路》对齐：功能定位 / 即时目标 / 赌注 / 价值轴 / 章首钩子 / 读者回报 / 结尾类型 /
 * 对抗力量 / 信息差 / 中点反转。
 */

export interface ChapterCard {
  /** 本章功能定位（可组合）：推进主线 / 人物弧光 / 过渡关系 */
  role: string;
  /** 本章即时目标（具体到"可以失败"） */
  goal: string;
  /** 赌注：失败会失去什么（三层，至少一层） */
  stakes: { personal?: string; relational?: string; mainline?: string };
  /** 价值轴：本章从哪种价值状态走到哪种（必须是一对对立价值） */
  value: { from: string; to: string };
  /** 章首钩子 */
  opening_hook: { type: string; text: string };
  /** 读者回报：至少一项，格式「类型：具体内容」 */
  payoff: string[];
  /** 章尾落点：行动悬崖 / 信息悬崖 / 平稳收束 */
  ending: { type: string; text: string };
  /** 对抗力量的类别（他人 / 环境 / 自身 / 信息差） */
  opposition: string[];
  /** 信息差模式：读者比主角知道得多 / 一样多 / 少 */
  info_mode: string;
  /** 本章中点反转（50% 处希望上升或跌落） */
  midpoint: string;
  generated_at?: number;
  edited_at?: number;
}

export const CARD_ENDING_TYPES = ["行动悬崖", "信息悬崖", "平稳收束"] as const;
export const CARD_INFO_MODES = ["reader_above", "equal", "reader_below"] as const;
export const CARD_OPENING_TYPES = ["行动中途", "反常现象", "冲突对话", "情绪冲击", "信息悬念"] as const;
export const CARD_OPPOSITION_TYPES = ["他人", "环境", "自身", "信息差"] as const;

export interface ChapterCardInput {
  story: StoryInput;
  chapter: {
    chapterNo: number;
    title: string;
    attributes: string[];
    summary: string;
    wordTarget: number;
    /** 章纲（作者策划）已有的价值轴/转折/代价/钩子/功能；有则必须沿用 */
    valueFrom?: string;
    valueTo?: string;
    turn?: string;
    cost?: string;
    hook?: string;
    beatRole?: string;
    conflictForm?: string;
  };
  volumeTheme?: string;
  volumeSummary?: string;
  volumePos?: { index: number; total: number } | null;
  prevChapter?: { chapterNo: number; title: string; summary: string; card?: ChapterCard | null } | null;
  openForeshadows?: string;
  castBlock?: string;
}

export function chapterCardPrompt(input: ChapterCardInput): string {
  const { story, chapter, volumeTheme, volumeSummary, volumePos, prevChapter, openForeshadows, castBlock } = input;
  const lines: string[] = [];

  lines.push(`请为下面的小说策划【第 ${chapter.chapterNo} 章《${chapter.title}》】的本章策划卡。${storyBrief(story)}`);

  lines.push(`
## 本章信息（作者章纲）
- 章名：${chapter.title}
- 章节属性：${chapter.attributes.join("、") || "（未标注）"}
- 章纲概括：${chapter.summary}
- 目标字数：约 ${chapter.wordTarget} 字
${volumeTheme ? `- 本卷主题：${volumeTheme}` : ""}${volumePos ? `
- 卷内位置：第 ${volumePos.index} 章 / 共 ${volumePos.total} 章` : ""}${chapter.beatRole ? `
- 章纲标注的结构功能：${chapter.beatRole}` : ""}${chapter.conflictForm ? `
- 章纲标注的主冲突形式：${chapter.conflictForm}` : ""}`);

  if (chapter.valueFrom || chapter.valueTo || chapter.turn || chapter.cost) {
    lines.push(`
## 作者已定的本章走向（权威事实，必须沿用，只能细化不能改写）
${chapter.valueFrom && chapter.valueTo ? `- 价值轴：${chapter.valueFrom} → ${chapter.valueTo}\n` : ""}${chapter.turn ? `- 局面变化：${chapter.turn}\n` : ""}${chapter.cost ? `- 代价：${chapter.cost}\n` : ""}`);
  }

  if (volumeSummary && volumeSummary.trim()) {
    lines.push(`
## 本卷总纲（本章必须服务其中，不得抢用后段事件）
${volumeSummary.trim()}`);
  }

  if (prevChapter) {
    lines.push(`
## 上一章
- 第 ${prevChapter.chapterNo} 章《${prevChapter.title}》：${prevChapter.summary}${prevChapter.card ? `
- 上一章价值轴：${prevChapter.card.value.from} → ${prevChapter.card.value.to}
- 上一章结尾：${prevChapter.card.ending.type}｜${prevChapter.card.ending.text}
- 上一章回报：${prevChapter.card.payoff.join("；")}` : ""}

本章开头要接着上一章留下的处境与未解决的张力；不要重复上一章已经兑现的回报。`);
  }

  if (openForeshadows && openForeshadows.trim()) {
    lines.push(`
## 待呼应伏笔（可作为本章回报来源）
${openForeshadows.trim()}`);
  }

  if (castBlock && castBlock.trim()) {
    lines.push(`
## 主要人物档案（本章目标与赌注要贴合人物）
${castBlock.trim()}`);
  }

  lines.push(`
## 策划卡填写规则（逐条执行）

1. **role**：从「推进主线 / 人物弧光 / 过渡关系」里选，可组合（如「推进主线 + 人物弧光」）。过渡章不等于无事发生。
2. **goal**：本章即时目标——当下想做到的一件具体的事（不是全书目标），必须是"可能失败"的。
3. **stakes**：失败会失去什么，分个人/关系/主线三层，至少填一层，要具体（"失去信任"不算，"刘据从此不再把底牌给她看"算）。
4. **value**：本章翻转的一对**对立价值**（信任→怀疑、安全→危机、体面→失势、主动→被动、掌控→失控）。from 与 to 不能相同，也不能是同义改写。
5. **opening_hook**：type 取 ${CARD_OPENING_TYPES.join(" / ")} 之一；text 写一句具体的开场画面或台词，不要写"以悬念开场"这种说明。
6. **payoff**：读者这章拿到什么，至少 1 条、最多 3 条，格式「回报类型：具体内容」。类型限：悬念回报 / 情绪回报 / 认知回报 / 关系回报 / 人物回报。必须具体可兑现（"认知回报：确认证人给的是删节版记录"），不接受"推进剧情""增加紧张感"。
7. **ending**：type 取 ${CARD_ENDING_TYPES.join(" / ")} 之一。冲突/高潮章用悬崖；情怀/群像/收尾章允许「平稳收束」（兑现本章问题、给余韵，不强留人）。text 写一句具体落点。
8. **opposition**：对抗力量类型，可多选（${CARD_OPPOSITION_TYPES.join(" / ")}），至少一项；要有"他人"以外的层次才不单薄。
9. **info_mode**：${CARD_INFO_MODES.join(" / ")} 之一。reader_above=读者比主角先知道（揪心）；equal=一起查（代入）；reader_below=主角藏着事（悬念）。
10. **midpoint**：本章 50% 处的反转——希望上升或跌落，一句写清"以为 A，结果 B"；不是"冲突升级"。

## 硬性要求
- 若作者章纲已给价值轴/转折/代价，必须沿用原文方向，只能补细节。
- 价值轴、即时目标、回报三者要能对上：目标失败 → 价值翻负 → 读者仍拿到至少一项回报（认知/情绪/关系）。
- 结尾类型要与章节属性一致：属性含「情怀/群像/收尾」时不得硬安威胁型悬崖。

## 输出格式（严格 JSON，不要输出其他内容）
{
  "role": "推进主线",
  "goal": "……",
  "stakes": { "personal": "……", "relational": "……", "mainline": "……" },
  "value": { "from": "……", "to": "……" },
  "opening_hook": { "type": "反常现象", "text": "……" },
  "payoff": ["认知回报：……"],
  "ending": { "type": "信息悬崖", "text": "……" },
  "opposition": ["他人", "信息差"],
  "info_mode": "reader_above",
  "midpoint": "以为……，结果……"
}`);

  return lines.join("\n");
}

export function chapterCardSystemPrompt(): string {
  return `你是一位长篇小说的章节策划编辑。你只做「本章策划卡」：判断这一章要完成什么、翻转什么价值、给读者什么回报。你不写正文，也不排剧情点。

纪律：
1. 作者章纲与项目事实是权威，不得改写、弱化或反转；只能把概括细化成可执行的判断。
2. 每张卡都要能回答：这章结束时，什么状态变了？读者拿到了什么？如果两个都答不出，这章就是水章，必须重新设计。
3. 不要输出空话：\"制造张力\"\"推进剧情\"\"情感冲突\"这类词一律不接受，必须落到具体的人、事、代价。
4. 只输出 JSON。`;
}
