import { AIClient, type ChatMessage } from "../ai/client.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import type { DesignDoc, DesignVolume, DesignChapter } from "./designDoc.js";

/**
 * AI 结构提取：把任意格式的小说策划/大纲/设定文档，提取成设计稿 IR。
 * 用于非固定模板（无「## 第X卷」、无篇目小节）的输入；结构化解析失败或用户强制时调用。
 * 使用独立的「资料分析」工作流（与资料起稿相同），不占用规划模型。
 * 只做"搬运与归类"，不补写剧情；原文没有的字段留空。
 */

const MAX_INPUT_CHARS = 120_000;

interface AIRaw {
  mode?: string;
  title?: string;
  meta?: {
    type?: string;
    structure?: string;
    time_span?: string;
    core_characters?: string;
    core_theme?: string;
  };
  extras?: { title?: string; body?: string }[];
  volumes?: {
    title?: string;
    function?: string;
    summary?: string;
    target_words?: number;
    source?: {
      song?: string;
      genre?: string;
      pov?: string;
      cast?: string;
      plot?: string;
      growth?: string;
      imagery?: string;
    };
    chapters?: {
      title?: string;
      summary?: string;
      hook?: string;
      word_target?: number;
    }[];
  }[];
}

const SYSTEM = `你是「故事设计稿结构提取器」。把用户提供的任意格式小说策划/大纲文档，提取成结构化 JSON。
原则：
1. 只做搬运、归类、压缩，不新增原文没有的剧情、人物或设定；原文没有的字段留空字符串或省略。
2. 先判断文档形态（mode）：
   - "volumes"：有明确分卷/分章结构（卷名、章节列表/梗概）；
   - "collection"：由多篇独立短篇/单元故事组成（每篇一个故事，各自人物与结局）；
   - "single"：只有整体故事梗概，没有卷章拆分。
3. 保留原文用词与专名；summary 要保留原文细节（一般 150–600 字；原文更详细时可到 1000 字），不要压成一句话；人名、数字、关键物件、关键动作不能丢。
4. 不要把"写作建议/主题分析"写成剧情；它们放 extras。
5. 只输出 JSON，不要解释。`;

function promptFor(text: string): string {
  return `请从下面的文档中提取故事结构。

## 输出 JSON 格式
{
  "mode": "volumes | collection | single",
  "title": "书名/系列名（去掉‘策划案’等后缀）",
  "meta": {
    "type": "题材类型（可留空）",
    "structure": "如‘五卷四十二章’/‘11 篇短篇集’（可留空）",
    "time_span": "时间跨度（可留空）",
    "core_characters": "核心人物，顿号分隔（可留空）",
    "core_theme": "核心主题（可留空）"
  },
  "extras": [{ "title": "创作原则/意象/写作提醒等小节名", "body": "原文内容" }],
  "volumes": [
    {
      "title": "卷名或篇名",
      "function": "本卷/本篇功能（一句话）",
      "summary": "本卷剧情梗概（可留空，导入时可再生成）",
      "target_words": 0,
      "source": { "song": "", "genre": "", "pov": "", "cast": "", "plot": "", "growth": "", "imagery": "" },
      "chapters": [
        { "title": "章名", "summary": "本章梗概（120字内）", "hook": "章末钩子（可留空）", "word_target": 3000 }
      ]
    }
  ]
}

## 规则
- mode=collection 时：每个短篇 = 一个 volume；chapters 可以留空（导入时会按篇拆章）；source 填该篇的人物设定/核心脉络/成长落点/意象结构。
- mode=volumes 时：chapters 按原文章节填；原文只有卷没有章 → chapters 留空，导入时拆章。
- 若某章原文有很长的“发生了什么/剧情”段落，summary 尽量保留其细节（可到 1000 字），不要只写一句概括。
- mode=single 时：只给 1 个 volume，chapters 留空。
- 任何字段都不要编造；不确定就留空。
- 文档很长时，优先保证所有卷/篇都列出，summary 可以更短。

## 文档
${text}`;
}

/** 用 AI 解析任意格式设计稿；失败抛错 */
export async function parseDesignWithAI(client: AIClient, raw: string): Promise<DesignDoc> {
  const text = (raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("文件为空");
  const clipped = text.length > MAX_INPUT_CHARS
    ? text.slice(0, MAX_INPUT_CHARS) + `\n\n（文档过长，后面 ${text.length - MAX_INPUT_CHARS} 字已截断；如结构不完整请拆分后分次导入）`
    : text;

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: promptFor(clipped) }
  ];
  const r = await client.chatJSON<AIRaw>(messages, { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") });
  const mode: DesignDoc["mode"] = r.mode === "collection" ? "collection" : r.mode === "single" ? "single" : "volumes";
  const volumesRaw = Array.isArray(r.volumes) ? r.volumes : [];
  if (!volumesRaw.length) throw new Error("AI 没能从文档里识别出卷/篇结构");

  let globalNo = 0;
  const volumes: DesignVolume[] = volumesRaw.map((v, i) => {
    const chapters: DesignChapter[] = (Array.isArray(v.chapters) ? v.chapters : [])
      .map((c) => ({
        chapter_no: Number.isFinite(Number(c?.title)) ? 0 : 0,
        no_in_volume: 0,
        title: String(c?.title ?? "").trim(),
        summary: String(c?.summary ?? "").trim(),
        hook: String(c?.hook ?? "").trim(),
        beats: [],
        word_target: Number(c?.word_target) > 0 ? Number(c.word_target) : 3000
      }))
      .filter((c) => c.title && c.summary)
      .map((c, j) => ({ ...c, chapter_no: ++globalNo, no_in_volume: j + 1 }));

    return {
      vol_no: i + 1,
      title: String(v?.title ?? `第${i + 1}卷`).trim(),
      chapter_from: chapters[0]?.chapter_no ?? 0,
      chapter_to: chapters[chapters.length - 1]?.chapter_no ?? 0,
      function: String(v?.function ?? "").trim(),
      summary: String(v?.summary ?? "").trim(),
      target_words: Number(v?.target_words) > 0 ? Number(v.target_words) : undefined,
      chapters,
      extras: [],
      source: v?.source && typeof v.source === "object"
        ? {
            song: String(v.source.song ?? "").trim(),
            genre: String(v.source.genre ?? "").trim(),
            pov: String(v.source.pov ?? "").trim(),
            cast: String(v.source.cast ?? "").trim(),
            plot: String(v.source.plot ?? "").trim(),
            growth: String(v.source.growth ?? "").trim(),
            imagery: String(v.source.imagery ?? "").trim()
          }
        : undefined
    };
  });

  const extras = (Array.isArray(r.extras) ? r.extras : [])
    .map((e) => ({ title: String(e?.title ?? "").trim(), body: String(e?.body ?? "").trim() }))
    .filter((e) => e.title && e.body);

  const meta = r.meta ?? {};
  return {
    title: String(r.title ?? "未命名设计稿").trim(),
    meta: {
      type: String(meta.type ?? "").trim() || undefined,
      structure: String(meta.structure ?? "").trim() || undefined,
      time_span: String(meta.time_span ?? "").trim() || undefined,
      core_characters: String(meta.core_characters ?? "").trim() || undefined,
      core_theme: String(meta.core_theme ?? "").trim() || undefined
    },
    volumes,
    extras,
    raw: text,
    mode
  };
}
