import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON, withWriteLock, listVolumeDirs } from "./storage.js";
import { uid } from "../db/index.js";
import { AIClient, type ChatMessage } from "../ai/client.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { getStory, saveStoryInternal, type Story } from "./story.js";
import { getVolumes, generateVolumeSynopsis, applyVolumeSynopsis, type VolumeRow, type ChapterRow } from "./outline.js";
import { createCharacter } from "./characters.js";
import { addStoryline } from "./storylines.js";
import { saveImportedChapterDetail, type ChapterBrief } from "./detail.js";
import type { DesignDoc, DesignVolume, DesignChapter, DesignBeat } from "./designDoc.js";

/**
 * 设计稿导入（后台任务）：把解析后的设计稿落成 lite 的 故事/卷/章/角色/故事线/细纲/规格。
 * - 结构性内容（卷/章/环节）确定性写入，不依赖 AI；
 * - AI 只做「补全与压缩」：角色卡、故事线、章节属性、卷总纲、把环节压成剧情点摘要与提规格；
 * - 每章都保留环节原文（should_write / meaning / detail_tips），导出时可原样还原。
 */

export interface DesignImportOptions {
  /** 用 AI 起草角色卡 */
  aiCharacters: boolean;
  /** 用 AI 归纳故事线 */
  aiStorylines: boolean;
  /** 用 AI 推断章节属性 */
  aiAttributes: boolean;
  /** 用 AI 合成各卷卷总纲（2000–3500 字） */
  aiVolumeSynopsis: boolean;
  /** 把附录环节转成剧情点 + 本章规格 */
  buildDetails: boolean;
  /** 短篇集模式：让 AI 把每一篇拆成若干章（默认开） */
  splitChapters: boolean;
}

export const DEFAULT_DESIGN_OPTIONS: DesignImportOptions = {
  aiCharacters: true,
  aiStorylines: true,
  aiAttributes: true,
  aiVolumeSynopsis: true,
  buildDetails: true,
  splitChapters: true
};

export interface DesignImportReport {
  status: "running" | "done" | "failed";
  startedAt: number;
  finishedAt?: number;
  options?: DesignImportOptions;
  counts: {
    volumes: number;
    chapters: number;
    characters: number;
    storylines: number;
    details: number;
    synopsis: number;
    attributes: number;
  };
  warnings: string[];
  error?: string;
  /** 缺项清单（导入后建议补的内容） */
  gaps: string[];
}

export function reportFile(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? path.join(dir, "design-import-report.json") : null;
}

export function readImportReport(storyId: string): DesignImportReport | null {
  const f = reportFile(storyId);
  if (!f || !fs.existsSync(f)) return null;
  try {
    return JSON.parse(fs.readFileSync(f, "utf-8")) as DesignImportReport;
  } catch {
    return null;
  }
}

function writeReport(storyId: string, r: DesignImportReport): void {
  const f = reportFile(storyId);
  if (!f) return;
  writeJSON(f, r);
}

function firstSentence(s: string, max = 120): string {
  const t = (s || "").replace(/\s+/g, " ").trim();
  const cut = t.split(/(?<=[。！？；])/)[0] || t;
  return cut.slice(0, max);
}

/** 章节属性的兜底推断（AI 关闭或失败时用） */
function heuristicAttributes(ch: DesignChapter, idxInVol: number, volSize: number): string[] {
  if (idxInVol === 0) return ["开端"];
  if (idxInVol === volSize - 1) return ["收尾"];
  const t = ch.summary + ch.hook;
  if (/决|弃|射|战|杀|断|死|裂|围/.test(t)) return ["冲突", "转折"];
  if (/议|论|争|谈|辩/.test(t)) return ["推进", "群像"];
  return idxInVol % 3 === 0 ? ["冲突"] : ["推进"];
}

/** 无 AI 时的剧情点兜底：环节 1:1 映射 */
function fallbackPoints(ch: DesignChapter, target: number): {
  points: { title: string; function: string; summary: string; word_estimate: number; should_write: string[]; meaning: string[]; detail_tips: string[] }[];
  brief: ChapterBrief;
} {
  const n = Math.max(1, ch.beats.length);
  const per = Math.round(target / n);
  const points = ch.beats.map((b, i) => ({
    title: b.title,
    function: i === 0 ? "开端" : i === n - 1 ? "收尾" : (i === Math.floor(n / 2) ? "高潮" : "推进"),
    summary: `${b.title}：${b.should_write[0] ?? ""}`.slice(0, 120),
    word_estimate: per,
    should_write: b.should_write,
    meaning: b.meaning,
    detail_tips: b.detail_tips
  }));
  const t1 = Math.round(target * 0.25), t2 = Math.round(target * 0.5);
  const brief: ChapterBrief = {
    pov: "",
    tone: "",
    word_range: { min: target, max: Math.max(target + 300, Math.round((target * 1.17) / 50) * 50) },
    acts: [
      { name: "第一幕", target_words: t1, purpose: "", scenes: "" },
      { name: "第二幕", target_words: t2, purpose: "", scenes: "" },
      { name: "第三幕", target_words: Math.max(0, target - t1 - t2), purpose: "", scenes: "" }
    ],
    cast: [],
    must_include: ch.beats.flatMap((b) => b.should_write).slice(0, 4),
    forbidden: ch.beats.flatMap((b) => b.detail_tips).filter((t) => /不要|避免|禁止|不得|切勿/.test(t)).slice(0, 3),
    expansion: "",
    ending_image: ch.hook || ""
  };
  return { points, brief };
}

/** 把一章的环节压缩成剧情点 + 规格（AI；失败回退兜底） */
async function buildChapterDetail(client: AIClient, ch: DesignChapter, volumeFunction: string, target: number): Promise<{ points: ReturnType<typeof fallbackPoints>["points"]; brief: ChapterBrief; ai: boolean }> {
  const { points: fbPoints, brief: fbBrief } = fallbackPoints(ch, target);
  if (!ch.beats.length) return { points: [], brief: fbBrief, ai: false };

  const beatText = ch.beats
    .map((b, i) => `环节${i + 1}「${b.title}」\n应写：${b.should_write.join("；") || "（无）"}\n意义：${b.meaning.join("；") || "（无）"}\n细节提示：${b.detail_tips.join("；") || "（无）"}`)
    .join("\n\n");

  const prompt = `你在把一份已经写好的小说写作指导，转换成细分纲数据。**不得增删环节、不得改变情节**，只做压缩与标注。

## 本章
- 章名：${ch.title}
- 剧情梗概：${ch.summary}
- 章末钩子：${ch.hook}
- 本卷功能：${volumeFunction}
- 目标字数：约 ${target} 字

## 本章环节（共 ${ch.beats.length} 个，必须逐一输出，顺序不变）
${beatText}

## 输出要求
1. plot_points：与上面环节**一一对应**（数量、顺序完全一致）。每个环节输出：
   - function：只能取 开端/铺垫/推进/过渡/冲突/转折/高潮/反转/决战/收尾 之一（按环节在章内的位置与张力）
   - summary：把该环节的"应写内容"压缩成 60–120 字的可执行剧情概述（动作/事件导向，不要写"要描写…"这类写作指令）
   - word_estimate：按目标字数与环节重要性分配（合计≈${target}）
2. brief：本章硬性规格
   - pov：叙事视角（全章统一）
   - tone：核心基调
   - acts：三幕（target_words 合计≈${target}；purpose/scenes 各一句）
   - cast：本章出场人物与当前状态（从梗概与环节判断，2–6 人；state 写处境/目的）
   - must_include：2–4 条必须写到的具体细节（从"应写内容/细节提示"提炼，保留原文具体名词）
   - forbidden：1–3 条绝对禁止（从"不要/避免/禁止/不得"类提示提炼）
   - expansion：扩写策略一句
   - ending_image：结尾定格画面（取自钩子或末环节）

## 输出格式（严格 JSON）
{
  "plot_points": [{"seq":1,"function":"推进","summary":"…","word_estimate":350}],
  "brief": {"pov":"…","tone":"…","acts":[{"name":"第一幕","target_words":0,"purpose":"…","scenes":"…"}],"cast":[{"name":"…","state":"…"}],"must_include":["…"],"forbidden":["…"],"expansion":"…","ending_image":"…"}
}`;

  const messages: ChatMessage[] = [
    { role: "system", content: "你是严谨的细纲数据整理员：只按原文压缩与标注，绝不改写剧情、不新增事件。" },
    { role: "user", content: prompt }
  ];
  try {
    const r = await client.chatJSON<{
      plot_points?: { seq?: number; function?: string; summary?: string; word_estimate?: number }[];
      brief?: Record<string, unknown>;
    }>(messages, { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") });

    const raw = Array.isArray(r.plot_points) ? r.plot_points : [];
    if (raw.length === 0) throw new Error("AI 未返回剧情点");
    const points = ch.beats.map((b, i) => {
      const p = raw[i];
      const src = p && typeof p.summary === "string" && p.summary.trim() ? p : fbPoints[i];
      return {
        title: b.title,
        function: typeof p?.function === "string" && p.function.trim() ? p.function.trim() : fbPoints[i].function,
        summary: (typeof src?.summary === "string" && src.summary.trim() ? src.summary : fbPoints[i].summary).slice(0, 200),
        word_estimate: Number.isFinite(Number(p?.word_estimate)) && Number(p?.word_estimate) > 0 ? Number(p!.word_estimate) : fbPoints[i].word_estimate,
        should_write: b.should_write,
        meaning: b.meaning,
        detail_tips: b.detail_tips
      };
    });
    const brief = normalizeBrief(r.brief, target, fbBrief, ch);
    assignActs(points, brief);
    return { points, brief, ai: true };
  } catch (e) {
    console.error(`[design] 第 ${ch.chapter_no} 章细纲压缩失败，回退确定性映射:`, (e as Error).message);
    assignActs(fbPoints, fbBrief);
    return { points: fbPoints, brief: fbBrief, ai: false };
  }
}

/** 按三幕目标字数把剧情点分配到幕（无 AI 依赖，保证 UI 有「第X幕」） */
function assignActs(points: { word_estimate: number; act?: number }[], brief: ChapterBrief): void {
  const acts = brief.acts ?? [];
  if (!acts.length) return;
  const targetSum = acts.reduce((s, a) => s + (a.target_words || 0), 0);
  const wordSum = points.reduce((s, p) => s + (p.word_estimate || 0), 0) || 1;
  const useTargets = targetSum > 0;
  const bounds: number[] = [];
  let acc = 0;
  for (const a of acts) {
    acc += useTargets ? (a.target_words || 0) : 1;
    bounds.push(acc / (useTargets ? targetSum : acts.length));
  }
  let cum = 0;
  for (const p of points) {
    cum += p.word_estimate || 0;
    const frac = cum / wordSum;
    let act = 1;
    while (act < bounds.length && frac > bounds[act - 1] + 1e-9) act += 1;
    p.act = Math.min(act, acts.length);
  }
}

function normalizeBrief(raw: unknown, target: number, fallback: ChapterBrief, ch: DesignChapter): ChapterBrief {
  const src = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const list = (v: unknown, max = 6): string[] => (Array.isArray(v) ? v.map((x) => str(x, 200)).filter(Boolean).slice(0, max) : []);
  const actsRaw = Array.isArray(src.acts) ? src.acts : [];
  const acts = actsRaw
    .map((a) => {
      const o = a && typeof a === "object" ? a as Record<string, unknown> : {};
      return {
        name: str(o.name, 20) || "幕",
        target_words: Number.isFinite(Number(o.target_words)) ? Math.max(0, Math.round(Number(o.target_words))) : 0,
        purpose: str(o.purpose, 200),
        scenes: str(o.scenes, 600)
      };
    })
    .filter((a) => a.purpose || a.scenes);
  const cast = (Array.isArray(src.cast) ? src.cast : [])
    .map((c) => {
      const o = c && typeof c === "object" ? c as Record<string, unknown> : {};
      return { name: str(o.name, 40), state: str(o.state, 200), want: str(o.want, 160) || undefined, style: str(o.style, 120) || undefined };
    })
    .filter((c) => c.name)
    .slice(0, 8);
  const min = target;
  const max = Math.max(target + 300, Math.round((target * 1.17) / 50) * 50);
  return {
    logline: str(src.logline, 160) || undefined,
    pov: str(src.pov, 120) || fallback.pov,
    tone: str(src.tone, 160) || fallback.tone,
    word_range: { min, max },
    acts: acts.length >= 2 ? acts : fallback.acts,
    cast: cast.length ? cast : fallback.cast,
    must_include: list(src.must_include).length ? list(src.must_include) : fallback.must_include,
    forbidden: list(src.forbidden).length ? list(src.forbidden) : fallback.forbidden,
    expansion: str(src.expansion, 500) || fallback.expansion,
    ending_image: str(src.ending_image, 200) || fallback.ending_image || ch.hook
  };
}

/** 短篇集：把一篇的原始设定拆成若干章（3–6 章，按目标字数分配） */
async function splitCollectionVolume(
  client: AIClient,
  vol: DesignVolume,
  targetWords: number
): Promise<DesignChapter[]> {
  const src = vol.source ?? {};
  const want = Math.max(3, Math.min(6, Math.round(targetWords / 4500)));
  const prompt = `这是一个中短篇系列里的一篇。请把它拆成 ${want} 章（3–6 章，按情节自然分段，不要平均切）。
- 篇名：《${vol.title}》
- 题材：${src.genre ?? ""}
- 暗恋视角：${src.pov ?? ""}
- 人物设定：${(src.cast ?? "").slice(0, 1200)}
- 核心脉络：${(src.plot ?? vol.summary ?? "").slice(0, 2000)}
- 女性关系与成长落点：${(src.growth ?? "").slice(0, 1000)}
- 意象与结构：${(src.imagery ?? "").slice(0, 1000)}

要求：
1. 章节按情节顺序推进，覆盖整篇核心脉络（不得漏掉结局与成长落点）；
2. 每章 title 具体（6–14 字，可用意象/事件命名，不要“第X章”这种编号）；
3. summary 200–400 字，写清本章发生什么、谁做了什么、关键数字/物件/动作，不要压成一句概括；
4. hook 一句话，章末钩子/情绪落点；
5. word_target 合计约 ${targetWords} 字（单章 3000–5500）。

只输出 JSON：{"chapters":[{"title":"","summary":"","hook":"","word_target":4000}]}`;
  const r = await client.chatJSON<{ chapters?: { title?: string; summary?: string; hook?: string; word_target?: number }[] }>(
    [{ role: "system", content: "你是短篇小说结构编辑：只按已有情节拆分章节，不新增剧情。" }, { role: "user", content: prompt }],
    { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") }
  );
  const list = (r.chapters ?? [])
    .map((c) => ({ title: (c.title ?? "").trim(), summary: (c.summary ?? "").trim(), hook: (c.hook ?? "").trim(), word_target: Number(c.word_target) || 0 }))
    .filter((c) => c.title && c.summary);
  if (list.length >= 2) {
    return list.map((c, i) => ({
      chapter_no: i + 1,
      no_in_volume: i + 1,
      title: c.title,
      summary: c.summary,
      hook: c.hook,
      beats: [],
      word_target: c.word_target > 0 ? c.word_target : Math.round(targetWords / list.length)
    }));
  }

  // 兜底：按句子切分核心脉络
  const sentences = (src.plot ?? "").split(/(?<=[。！？])/).map((x) => x.trim()).filter(Boolean);
  const chunks: string[] = [];
  const per = Math.max(1, Math.ceil(sentences.length / want));
  for (let i = 0; i < want; i++) {
    const part = sentences.slice(i * per, (i + 1) * per).join("");
    if (part) chunks.push(part);
  }
  const n = Math.max(2, chunks.length);
  return chunks.map((text, i) => ({
    chapter_no: i + 1,
    no_in_volume: i + 1,
    title: `第${i + 1}章`,
    summary: text.slice(0, 160),
    hook: i === n - 1 ? (src.growth ?? "").slice(0, 100) : "",
    beats: [],
    word_target: Math.round(targetWords / n)
  }));
}

/** 写卷/章结构（会先把旧卷目录改名留档） */
async function writeStructure(storyId: string, doc: DesignDoc, attrMap: Map<number, string[]>): Promise<{ chapters: Map<number, ChapterRow> }> {
  const dir = storyDir(storyId);
  if (!dir) throw new Error("故事不存在");
  const chapterIndex = new Map<number, ChapterRow>();

  await withWriteLock(() => {
    const t = Date.now();
    for (const v of listVolumeDirs(dir)) {
      try {
        fs.renameSync(v.dir, `${v.dir}.legacy-${t}`);
      } catch (e) {
        console.error("[design] 旧卷留档失败:", (e as Error).message);
      }
    }
    doc.volumes.forEach((vol, vi) => {
      const volId = uid("vol");
      const chapters: ChapterRow[] = vol.chapters.map((c, ci) => {
        const cid = uid("ch");
        const row: ChapterRow = {
          id: cid,
          story_id: storyId,
          volume_id: volId,
          chapter_no: ci + 1,
          title: c.title,
          attributes: attrMap.get(c.chapter_no) ?? heuristicAttributes(c, ci, vol.chapters.length),
          summary: c.summary,
          hook: c.hook || undefined,
          word_target: c.word_target && c.word_target > 0 ? Math.round(c.word_target) : 3000,
          status: "draft",
          created_at: t,
          updated_at: t
        };
        chapterIndex.set(c.chapter_no, row);
        return row;
      });
      const volRow: VolumeRow = {
        id: volId,
        story_id: storyId,
        vol_no: vi + 1,
        title: vol.title,
        chapter_from: 1,
        chapter_to: chapters.length,
        theme: firstSentence(vol.function, 120),
        summary: vol.summary && vol.summary.trim()
          ? vol.summary.trim().slice(0, 3000)
          : vol.source
          ? [
              vol.function ? `本卷功能：${vol.function}` : "",
              vol.source.plot ? `核心脉络：${vol.source.plot}` : "",
              vol.source.growth ? `女性关系与成长落点：${vol.source.growth}` : "",
              vol.source.imagery ? `意象与结构：${vol.source.imagery}` : ""
            ].filter(Boolean).join("\n\n").slice(0, 3000)
          : [
              vol.function ? `本卷功能：${vol.function}` : "",
              ...vol.chapters.map((c) => `第${c.no_in_volume}章《${c.title}》：${c.summary}`)
            ].filter(Boolean).join("\n\n").slice(0, 1200),
        design_function: vol.function || undefined,
        status: "draft",
        created_at: t,
        updated_at: t,
        chapter_count: chapters.length,
        chapters: []
      };
      const volDir = path.join(dir, `卷${vi + 1}`);
      const { chapters: _omit, ...meta } = volRow;
      writeJSON(path.join(volDir, "volume.json"), meta);
      for (const ch of chapters) {
        writeJSON(path.join(volDir, `第${ch.chapter_no}章`, "chapter.json"), ch);
      }
    });
  });
  return { chapters: chapterIndex };
}

/** AI：角色卡 */
async function draftCharacters(client: AIClient, doc: DesignDoc): Promise<{ name: string; role: string; profile: string; relations: string; notes: string }[]> {
  const arcs = doc.extras.find((e) => /人物弧光/.test(e.title))?.body ?? "";
  const list = doc.mode === "collection"
    ? doc.volumes.map((v) => `《${v.title}》\n${(v.source?.cast ?? "").slice(0, 500)}`).join("\n\n")
    : doc.volumes.flatMap((v) => v.chapters.map((c) => `第${c.chapter_no}章：${c.summary.slice(0, 80)}`)).join("\n");
  const prompt = `根据以下小说设计稿，起草角色卡（只列实际出场、有戏份的人物；虚构与历史人物都要）。
要求：
- role：主角/关键配角/配角/反派/背景人物（用这几个词）
- profile：身份+核心动机+最关键的性格底色（1–2 句）
- relations：与其它人物的关系（可空）
- notes：写作时要注意的表演要点/说话风格（可空）
不要编造设计稿里没有的重大设定；不确定的写"（待补）"。

核心人物：${doc.meta.core_characters ?? "（未给出）"}
人物弧光表：
${arcs.slice(0, 3000)}

章节梗概：
${list.slice(0, 6000)}

输出严格 JSON：{"characters":[{"name":"","role":"","profile":"","relations":"","notes":""}]}，最多 20 人，主要人物在前。`;
  const r = await client.chatJSON<{ characters?: { name?: string; role?: string; profile?: string; relations?: string; notes?: string }[] }>(
    [{ role: "system", content: "你是小说角色设定编辑，只依据给定资料整理，不编造重大设定。" }, { role: "user", content: prompt }],
    { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") }
  );
  return (r.characters ?? [])
    .map((c) => ({ name: (c.name ?? "").trim(), role: (c.role ?? "").trim(), profile: (c.profile ?? "").trim(), relations: (c.relations ?? "").trim(), notes: (c.notes ?? "").trim() }))
    .filter((c) => c.name)
    .slice(0, 20);
}

/** AI：故事线 */
async function draftStorylines(client: AIClient, doc: DesignDoc): Promise<{ name: string; kind: "主线" | "支线"; desc: string; goal: string; characters: string[]; vol_from: number; vol_to: number | null }[]> {
  const outline = doc.volumes.map((v) => `第${v.vol_no}卷《${v.title}》\n` + v.chapters.map((c) => `  第${c.chapter_no}章《${c.title}》：${c.summary.slice(0, 100)}`).join("\n")).join("\n");
  const prompt = `根据以下五卷章表，归纳这个故事的故事线（主线 1 条 + 支线 2–4 条），用于长篇多线规划。
- name：线名（短，如「墨栎的道路」「陆平的公议」）
- kind：主线/支线
- desc：这条线讲什么（1–2 句）
- goal：这条线最终要走到什么结局
- characters：参与的主要人物
- vol_from/vol_to：活跃卷范围（贯穿全书 vol_from=1, vol_to=null）

${outline.slice(0, 8000)}

输出严格 JSON：{"storylines":[{"name":"","kind":"主线","desc":"","goal":"","characters":[""],"vol_from":1,"vol_to":null}]}`;
  const r = await client.chatJSON<{ storylines?: { name?: string; kind?: string; desc?: string; goal?: string; characters?: string[]; vol_from?: number; vol_to?: number | null }[] }>(
    [{ role: "system", content: "你是长篇小说结构编辑，只归纳已有章表里的线，不新增剧情。" }, { role: "user", content: prompt }],
    { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") }
  );
  return (r.storylines ?? [])
    .map((s) => ({
      name: (s.name ?? "").trim(),
      kind: (s.kind === "支线" ? "支线" : "主线") as "主线" | "支线",
      desc: (s.desc ?? "").trim(),
      goal: (s.goal ?? "").trim(),
      characters: Array.isArray(s.characters) ? s.characters.map((x) => String(x).trim()).filter(Boolean).slice(0, 8) : [],
      vol_from: Number.isInteger(s.vol_from) && Number(s.vol_from) > 0 ? Number(s.vol_from) : 1,
      vol_to: s.vol_to === null || s.vol_to === undefined ? null : Number(s.vol_to)
    }))
    .filter((s) => s.name)
    .slice(0, 6);
}

/** AI：章节属性（一次性给全部章） */
async function draftAttributes(client: AIClient, doc: DesignDoc): Promise<Map<number, string[]>> {
  const rows = doc.volumes.flatMap((v) => v.chapters.map((c) => `第${c.chapter_no}章《${c.title}》：${c.summary.slice(0, 100)}｜钩子：${c.hook.slice(0, 60)}`));
  const prompt = `给下面每一章标注章节属性标签（1–3 个），用于长篇节奏规划。标签从这些稳定词里选：开端、铺垫、过渡、推进、冲突、转折、高潮、反转、决战、收尾、情怀、群像、独白（可组合）。
要求：整体有张弛，不要每章都"高潮"；同一卷内标签要体现节奏变化。

${rows.join("\n").slice(0, 9000)}

只输出 JSON：{"chapters":[{"chapter_no":1,"attributes":["开端","危机"]}]}`;
  const r = await client.chatJSON<{ chapters?: { chapter_no?: number; attributes?: string[] }[] }>(
    [{ role: "system", content: "你是网文节奏规划师，只输出标签 JSON。" }, { role: "user", content: prompt }],
    { temperature: getFeatureTemperature("material"), maxTokens: getFeatureMaxTokens("material") }
  );
  const map = new Map<number, string[]>();
  for (const c of r.chapters ?? []) {
    const no = Number(c.chapter_no);
    if (!Number.isInteger(no) || no <= 0) continue;
    const tags = Array.isArray(c.attributes) ? c.attributes.map((x) => String(x).trim()).filter(Boolean).slice(0, 4) : [];
    if (tags.length) map.set(no, tags);
  }
  return map;
}

export interface RunDesignImportArgs {
  storyId: string;
  doc: DesignDoc;
  options: DesignImportOptions;
  materialClient: AIClient;
  update?: (patch: { label?: string; progress?: { current: number; total: number; chapterNo?: number; chapterTitle?: string } }) => void;
}

export async function runDesignImport({ storyId, doc, options, materialClient, update }: RunDesignImportArgs): Promise<DesignImportReport> {
  const report: DesignImportReport = {
    status: "running",
    startedAt: Date.now(),
    options,
    counts: { volumes: 0, chapters: 0, characters: 0, storylines: 0, details: 0, synopsis: 0, attributes: 0 },
    warnings: [],
    gaps: []
  };
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  writeReport(storyId, report);

  // ---- 0) 短篇集 / 无章节的单篇：先拆章 ----
  const isCollection = doc.mode === "collection" || doc.mode === "single";
  if (isCollection && options.splitChapters) {
    let gno = 0;
    for (let i = 0; i < doc.volumes.length; i++) {
      const vol = doc.volumes[i];
      update?.({ label: `设计导入：拆分第 ${i + 1}/${doc.volumes.length} 篇《${vol.title}》的章节…`, progress: { current: i + 1, total: doc.volumes.length } });
      try {
        const chs = await splitCollectionVolume(materialClient, vol, vol.target_words ?? 20000);
        vol.chapters = chs.map((c, j) => ({ ...c, chapter_no: ++gno, no_in_volume: j + 1 }));
      } catch (e) {
        report.warnings.push(`《${vol.title}》拆章失败：${(e as Error).message}`);
        vol.chapters = [];
      }
    }
  }
  const totalChapters = doc.volumes.reduce((s, v) => s + v.chapters.length, 0);

  // ---- 1) 章节属性 ----
  let attrMap = new Map<number, string[]>();
  if (options.aiAttributes) {
    update?.({ label: "设计导入：推断章节属性…" });
    try {
      attrMap = await draftAttributes(materialClient, doc);
      report.counts.attributes = attrMap.size;
    } catch (e) {
      report.warnings.push(`章节属性推断失败，改用规则推断：${(e as Error).message}`);
    }
  }

  // ---- 2) 写卷/章结构 ----
  update?.({ label: "设计导入：写入卷章结构…" });
  const { chapters } = await writeStructure(storyId, doc, attrMap);
  report.counts.volumes = doc.volumes.length;
  report.counts.chapters = totalChapters;
  writeReport(storyId, report);

  // ---- 3) 故事级信息 ----
  const extras = doc.extras;
  const designMeta = {
    type: doc.meta.type ?? "",
    time_span: doc.meta.time_span ?? "",
    core_characters: doc.meta.core_characters ?? "",
    structure: doc.meta.structure ?? "",
    core_theme: doc.meta.core_theme ?? ""
  };
  const notesAppend = extras.filter((e) => /写作执行|提醒/.test(e.title)).map((e) => e.body).join("\n\n");
  const updatedStory: Story = {
    ...story,
    title: story.title && story.title !== "未命名故事" ? story.title : doc.title,
    genre: story.genre || doc.meta.type || "",
    core_idea: story.core_idea || doc.meta.core_theme || "",
    story_notes: [story.story_notes, notesAppend].filter(Boolean).join("\n\n").slice(0, 12000),
    planned_volumes: doc.volumes.length,
    architecture: "volumes",
    status: "outline_draft",
    extra: {
      ...(story.extra ?? {}),
      outline_core: doc.meta.core_theme ?? "",
      outline_structure: doc.meta.structure ?? "",
      outline_characters_note: doc.meta.core_characters ?? "",
      design_meta: designMeta,
      design_extras: extras,
      design_imported_at: Date.now(),
      design_source_title: doc.title
    },
    updated_at: Date.now()
  };
  saveStoryInternal(updatedStory);

  // ---- 4) 角色 ----
  if (options.aiCharacters) {
    update?.({ label: "设计导入：起草角色卡…" });
    try {
      const chars = await draftCharacters(materialClient, doc);
      for (const c of chars) {
        try {
          createCharacter(storyId, { name: c.name, role: c.role, profile: c.profile, relations: c.relations, notes: c.notes });
          report.counts.characters += 1;
        } catch (e) {
          report.warnings.push(`角色「${c.name}」写入失败：${(e as Error).message}`);
        }
      }
      writeReport(storyId, report);
    } catch (e) {
      report.warnings.push(`角色卡起草失败：${(e as Error).message}`);
    }
  }

  // ---- 5) 故事线 ----
  if (options.aiStorylines) {
    update?.({ label: "设计导入：归纳故事线…" });
    try {
      const lines = await draftStorylines(materialClient, doc);
      for (const l of lines) {
        try {
          addStoryline(storyId, l);
          report.counts.storylines += 1;
        } catch (e) {
          report.warnings.push(`故事线「${l.name}」写入失败：${(e as Error).message}`);
        }
      }
      writeReport(storyId, report);
    } catch (e) {
      report.warnings.push(`故事线归纳失败：${(e as Error).message}`);
    }
  }

  // ---- 6) 卷总纲（AI） ----
  if (options.aiVolumeSynopsis) {
    const vols = getVolumes(storyId);
    for (let i = 0; i < vols.length; i++) {
      update?.({ label: `设计导入：合成第 ${i + 1}/${vols.length} 卷总纲…`, progress: { current: i + 1, total: vols.length } });
      try {
        const r = await generateVolumeSynopsis(materialClient, vols[i].id, { detailLevel: "detailed", workflow: "material" });
        applyVolumeSynopsis(vols[i].id, r);
        report.counts.synopsis += 1;
        writeReport(storyId, report);
      } catch (e) {
        report.warnings.push(`第 ${i + 1} 卷总纲合成失败（保留章表拼装的中纲）：${(e as Error).message}`);
      }
    }
  }

  // ---- 7) 细纲 + 规格（逐章） ----
  if (options.buildDetails) {
    const ordered = doc.volumes.flatMap((v) => v.chapters.map((c) => ({ vol: v, ch: c })));
    for (let i = 0; i < ordered.length; i++) {
      const { vol, ch } = ordered[i];
      const row = chapters.get(ch.chapter_no);
      update?.({ label: `设计导入：写细纲 第 ${ch.chapter_no} 章《${ch.title}》（${i + 1}/${ordered.length}）`, progress: { current: i + 1, total: ordered.length, chapterNo: ch.chapter_no, chapterTitle: ch.title } });
      if (!row) continue;
      if (!ch.beats.length) {
        report.warnings.push(`第 ${ch.chapter_no} 章《${ch.title}》没有附录环节，未生成细纲`);
        continue;
      }
      try {
        const { points, brief } = await buildChapterDetail(materialClient, ch, vol.function, 3000);
        saveImportedChapterDetail(storyId, row.id, points, brief);
        report.counts.details += 1;
        writeReport(storyId, report);
      } catch (e) {
        report.warnings.push(`第 ${ch.chapter_no} 章细纲写入失败：${(e as Error).message}`);
      }
    }
  }

  // ---- 8) 缺项清单 ----
  if (isCollection) {
    report.gaps.push(`短篇集已按篇拆成 ${report.counts.chapters} 章；细纲需逐章生成（细纲页「生成细纲」或后续批量）`);
    if (!options.splitChapters) report.gaps.push("未拆章：各卷目前是空的，可在卷内点「生成章纲」");
    report.gaps.push("角色卡为多篇汇总，写作时请按所在篇目核对，避免串人");
  } else {
    const noAppendix = doc.volumes.flatMap((v) => v.chapters.filter((c) => !c.beats.length).map((c) => `第${c.chapter_no}章《${c.title}》`));
    if (noAppendix.length) report.gaps.push(`缺附录环节的章（未生成细纲）：${noAppendix.join("、")}`);
    if (!doc.meta.core_characters) report.gaps.push("原文未列出核心人物，角色卡可能不全");
    if (!extras.some((e) => /人物弧光/.test(e.title))) report.gaps.push("原文没有人物弧光表，角色动机需人工补充");
    if (!extras.some((e) => /意象/.test(e.title))) report.gaps.push("原文没有意象/伏笔表，伏笔需后续补");
    if (!options.buildDetails) report.gaps.push("未生成细纲：可在各章点「生成细纲」或重新导入时勾选");
    if (!options.aiVolumeSynopsis) report.gaps.push("未合成卷总纲：当前用「卷功能+章表」拼装的中纲");
  }

  report.status = "done";
  report.finishedAt = Date.now();
  writeReport(storyId, report);
  return report;
}

/** 后台启动导入（先返回，任务继续；进度走 /api/jobs，结果走 design-import-report.json） */
export function startDesignImport(args: RunDesignImportArgs): void {
  void runDesignImport(args)
    .catch((e) => {
      const report: DesignImportReport = {
        status: "failed",
        startedAt: Date.now(),
        finishedAt: Date.now(),
        counts: { volumes: 0, chapters: 0, characters: 0, storylines: 0, details: 0, synopsis: 0, attributes: 0 },
        warnings: [],
        gaps: [],
        error: (e as Error).message
      };
      writeReport(args.storyId, report);
      console.error("[design] 导入失败:", (e as Error).message);
    });
}

/** 导出解析类型，供 UI/路由复用 */
export type { DesignVolume, DesignChapter, DesignBeat };
