import type { StoryInput } from "../services/story.js";
import { storyBrief, ATTRIBUTE_GUIDE, CHAPTER_RHYTHM_GUIDE } from "./outline.js";

/**
 * 章设定分析（剧情概要 → 章级设定字段）：
 * 作者在「章设定」里写下自己构思的本章剧情概要，点「AI 分析」时，
 * 让规划 AI 联系卷总纲、前后章、故事线、伏笔、人物，把这章的
 * 属性标签 / 读者情绪 / 情绪强度 / 情绪走向（以及章级结构字段）推算出来。
 * 只出建议，不直接落库。
 */

export interface AnalyzeTag {
  beat_role?: string;
  value_from?: string;
  value_to?: string;
  turn?: string;
  cost?: string;
}

export interface AnalyzeNeighbor {
  label: string;
  title: string;
  summary: string;
  attributes: string[];
  reader_emotion?: string;
  emotion_level?: number;
  emotion_arc?: string;
  beat_role?: string;
  intensity?: number;
  value_from?: string;
  value_to?: string;
  conflict_form?: string;
  hook?: string;
}

export interface ChapterAnalyzeInput {
  story: StoryInput;
  chapter: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
    wordTarget: number;
    reader_emotion?: string;
    emotion_level?: number;
    emotion_arc?: string;
    beat_role?: string;
    intensity?: number;
    value_from?: string;
    value_to?: string;
    conflict_form?: string;
    hook?: string;
  };
  volume: {
    volNo: number;
    title: string;
    theme: string;
    summary: string;
    pos: number;
    total: number;
    beats?: { seq: number; title: string; event: string; turn?: string }[];
  } | null;
  prev?: AnalyzeNeighbor | null;
  next?: AnalyzeNeighbor | null;
  /** 同卷其他章（用于节奏对照；已按章号排序，含本章） */
  siblings?: { chapter_no: number; title: string; beat_role?: string; intensity?: number; conflict_form?: string; reader_emotion?: string }[];
  storylines?: string;
  openForeshadows?: string;
  castBlock?: string;
}

export function chapterAnalyzeSystemPrompt(): string {
  return `你是一位资深网络小说策划编辑，只负责根据作者写的「本章剧情概要」，推算这一章的章节设定字段。你不写正文，不改写作者给出的剧情，只做判断与建议。

纪律：
1. 作者的本章剧情概要是权威事实，不得改写、不得另起炉灶；你的任务是给这份概要对上恰当的标签/情绪/节奏设定。
2. 必须联系上下文：卷总纲（本章只能服务本卷所处阶段，不得抢用后段事件）、上一章结尾的处境与情绪、下一章的走向、故事线推进、待呼应伏笔。
3. 输出必须具体可落地：情绪用常见的读者情绪词（好奇/期待/紧张/不安/愤怒/心疼/爽/震撼/释然/憋屈/温暖等），不要自造空泛词。
4. 只输出 JSON。`;
}

export function chapterAnalyzePrompt(input: ChapterAnalyzeInput): string {
  const { story, chapter, volume, prev, next, siblings, storylines, openForeshadows, castBlock } = input;
  const lines: string[] = [];
  lines.push(`请根据下面信息，为【第 ${chapter.chapterNo} 章《${chapter.title || "未命名"}》】推算章节设定。${storyBrief(story)}`);

  lines.push(`
## 作者写的本章剧情概要（核心输入，必须以此为准，不得改写）
${chapter.summary.trim()}

## 本章已有设定（可参考；若与你的推算冲突，以你的推算为准）
- 章名：${chapter.title || "（未定）"}
- 目标字数：约 ${chapter.wordTarget} 字
- 现有属性标签：${chapter.attributes.length ? chapter.attributes.join("、") : "（未标注）"}
- 现有读者情绪：${chapter.reader_emotion || "（未填）"}${chapter.emotion_level ? `（${chapter.emotion_level}/10）` : ""}${chapter.emotion_arc ? ` · ${chapter.emotion_arc}` : ""}
${volume ? `- 卷内位置：第 ${volume.pos} 章 / 共 ${volume.total} 章` : ""}`);

  if (volume) {
    lines.push(`
## 本卷信息
- 卷名：第 ${volume.volNo} 卷《${volume.title || "未命名"}》
- 卷主题：${volume.theme || "（未填）"}
- 本卷总纲：${volume.summary || "（未填）"}
${volume.beats?.length ? `- 本卷关键节点：\n${volume.beats.map((b) => `  · ${b.seq}. ${b.title}：${b.event}${b.turn ? `（${b.turn}）` : ""}`).join("\n")}` : ""}`);
  }

  if (prev) {
    lines.push(`
## 上一章（第 ${prev.label} 章《${prev.title || "未命名"}》）
- 概要：${prev.summary || "（无）"}
- 设定：${[prev.beat_role, prev.reader_emotion, prev.emotion_level ? `${prev.emotion_level}/10` : "", prev.intensity ? `冲突强度 ${prev.intensity}` : "", prev.conflict_form, prev.value_from && prev.value_to ? `${prev.value_from}→${prev.value_to}` : ""].filter(Boolean).join("｜") || "（未标注）"}
- 章末钩子：${prev.hook || "（无）"}`);
  }
  if (next) {
    lines.push(`
## 下一章（第 ${next.label} 章《${next.title || "未命名"}》）
- 概要：${next.summary || "（无）"}
- 设定：${[next.beat_role, next.reader_emotion, next.emotion_level ? `${next.emotion_level}/10` : "", next.intensity ? `冲突强度 ${next.intensity}` : "", next.conflict_form, next.value_from && next.value_to ? `${next.value_from}→${next.value_to}` : ""].filter(Boolean).join("｜") || "（未标注）"}`);
  }

  if (siblings && siblings.length) {
    const rows = siblings
      .filter((s) => s.chapter_no !== chapter.chapterNo)
      .map((s) => `- 第 ${s.chapter_no} 章《${s.title || "未命名"}》：功能 ${s.beat_role || "—"}｜冲突强度 ${s.intensity ?? "—"}｜冲突形式 ${s.conflict_form || "—"}｜读者情绪 ${s.reader_emotion || "—"}`);
    if (rows.length) lines.push(`\n## 同卷其他章节奏对照（相邻章不得重复项请看这里）\n${rows.join("\n")}`);
  }

  if (storylines && storylines.trim()) lines.push(`\n${storylines.trim()}`);
  if (openForeshadows && openForeshadows.trim()) lines.push(`\n## 待呼应伏笔（本章概要若涉及回收，可据此标注）\n${openForeshadows.trim()}`);
  if (castBlock && castBlock.trim()) lines.push(`\n## 主要人物档案（判断情绪与冲突时参考）\n${castBlock.trim()}`);

  lines.push(`
## 推算规则
1. **属性标签 attributes**：1–4 个，沿用 ${ATTRIBUTE_GUIDE.split("\n")[0].replace(/^.*？/, "")} 的开放体系；要体现本章在卷中的节奏作用。
2. **读者情绪 reader_emotion**：本章读者主情绪，从常见情绪词里选一个（好奇/期待/紧张/不安/愤怒/心疼/爽/震撼/释然/憋屈/温暖…）。
3. **情绪强度 emotion_level**：1–10 的整数。强峰章建议 ≥7，过渡章 ≥3。不要与冲突强度（intensity）混为一谈。
4. **情绪走向 emotion_arc**：2–4 个阶段，如「不安→紧张→松一口气」，结尾留钩也要写出来。
5. **beat_role**：建置/发展/转折/中点/高潮/收束 之一（按卷内位置与概要判断；中点章必须写「中点」）。
6. **intensity**：1–5 的整数（冲突/剧力强度）。遵守：不得与上一章和下一章的 conflict_form 相同；不得连续三章 ≥4（与前后章对照）。
7. **value_from → value_to**：本章开场与结尾的价值状态（如 信任→怀疑），必须不同且是从概要里能推出来的。
8. **conflict_form**：本章主冲突形式（会议/文件/传话/审讯/交易/对峙/宴席/家事/舆情…），相邻章不得相同。
9. **hook**：章末钩子（威胁/损失/承诺/新疑问 之一，一句具体的话）。
10. **lines**：本章推进的故事线 id 数组（从下面故事线清单里原样取，没有就空数组）。
11. **reason**：一两句分析说明（为什么这样定，尤其对强度/情绪与相邻章的关系），给作者看。

${CHAPTER_RHYTHM_GUIDE}

## 输出格式（严格 JSON，不要输出其他内容）
{
  "attributes": ["…"],
  "reader_emotion": "…",
  "emotion_level": 7,
  "emotion_arc": "…",
  "beat_role": "…",
  "intensity": 3,
  "value_from": "…",
  "value_to": "…",
  "turn": "…",
  "cost": "…",
  "conflict_form": "…",
  "hook": "…",
  "lines": ["<故事线 id>"],
  "reason": "…"
}`);

  return lines.join("\n");
}
