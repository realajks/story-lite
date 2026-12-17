import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON } from "./storage.js";
import { getStory } from "./story.js";
import { getVolumes } from "./outline.js";
import { getPlotPoints } from "./detail.js";
import { listCharacters } from "./characters.js";

/**
 * 故事设计稿（固定 Markdown 模板）的解析与导出。
 *
 * 模板结构：
 *   《书名》
 *   类型：… / 结构：五卷四十二章 / 时间跨度：… / 核心人物：… / 核心主题：…
 *   ## 第X卷：卷名（第A—B章）
 *   本卷功能：…
 *   | 章 | 章名 | 剧情梗概 | 章末钩子／情绪落点 |
 *   …（章表）
 *   （卷尾可能有人物弧光 / 意象 / 写作提醒等 ### 小节）
 *   # 附录：五卷详细写作指导细纲…
 *   ## 附录X：第X卷《…》写作指导细纲
 *   ## 卷导言：本卷写作目标
 *   ## 分章写作指导
 *   ### 第N章《章名》
 *   【原细纲梗概】…
 *   #### 环节N：环节名
 *   **应该写的内容** - …
 *   **意义 / 作用** - …
 *   **细节提示** - …
 */

export interface DesignBeat {
  /** 环节名（如「战场环境渲染（开篇定调）」） */
  title: string;
  should_write: string[];
  meaning: string[];
  detail_tips: string[];
}

export interface DesignChapter {
  /** 全书章号（1 起） */
  chapter_no: number;
  /** 卷内章号 */
  no_in_volume: number;
  title: string;
  /** 章表里的剧情梗概 */
  summary: string;
  /** 章末钩子 */
  hook: string;
  /** 附录细纲；没有附录则为空 */
  beats: DesignBeat[];
  /** 附录里重复的【原细纲梗概】（可为空） */
  recap?: string;
  /** 本章目标字数（短篇集拆分时按篇字数分配；缺省 3000） */
  word_target?: number;
}

export interface DesignVolume {
  vol_no: number;
  title: string;
  chapter_from: number;
  chapter_to: number;
  /** 卷功能 */
  function: string;
  /** 卷剧情梗概（AI 解析/短篇集来源；可空） */
  summary?: string;
  chapters: DesignChapter[];
  /** 卷尾的额外小节（人物弧光/意象/提醒），标题→正文 */
  extras: { title: string; body: string }[];
  /** 短篇集来源：每篇的原始设定（导入时据此拆章） */
  source?: {
    song?: string;
    genre?: string;
    pov?: string;
    cast?: string;
    plot?: string;
    growth?: string;
    imagery?: string;
  };
  /** 本篇目标字数（短篇集用） */
  target_words?: number;
}

export interface DesignDoc {
  title: string;
  meta: {
    type?: string;
    structure?: string;
    time_span?: string;
    core_characters?: string;
    core_theme?: string;
  };
  /** 附录前的零散正文（如序言） */
  preface?: string;
  volumes: DesignVolume[];
  /** 全书级小节（弧光表、意象表、写作提醒） */
  extras: { title: string; body: string }[];
  /** 原始文本（存档用） */
  raw?: string;
  /** volumes = 卷表模板；collection = 短篇集（每篇一卷，导入时拆章） */
  mode?: "volumes" | "collection" | "single";
}

const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 中文数字转整数（支持 一…九十九百 等常见写法） */
export function cnToInt(s: string): number {
  const t = (s || "").trim();
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  let total = 0;
  let num = 0;
  for (const ch of t) {
    if (ch === "百") {
      total += (num || 1) * 100;
      num = 0;
    } else if (ch === "十") {
      total += (num || 1) * 10;
      num = 0;
    } else if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch];
    }
  }
  return total + num;
}

const CN_NUMS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

/** 整数转中文（1–99 够用；超过 99 走阿拉伯数字） */
export function intToCn(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return String(n);
  if (n < 10) return CN_NUMS[n];
  if (n < 20) return `十${n % 10 ? CN_NUMS[n % 10] : ""}`;
  if (n < 100) return `${CN_NUMS[Math.floor(n / 10)]}十${n % 10 ? CN_NUMS[n % 10] : ""}`;
  return String(n);
}

function firstSentence(s: string, max: number): string {
  const t = (s || "").trim();
  const cut = t.split(/(?<=[。！？；])/)[0] || t;
  return cut.slice(0, max);
}

function cleanCell(s: string): string {
  return (s || "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\\?\|/, "")
    .trim();
}

/** 拆一行 Markdown 表格（支持 \| 转义） */
function splitTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|\s*$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && body[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "|") { cells.push(cur); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells.map(cleanCell);
}

/**
 * 解析卷内所有章表。兼容两种列：
 * - 4 列：章 | 章名 | 剧情梗概 | 章末钩子
 * - 3 列：章 | 发生了什么 | 作者备注（不进正文）
 * 也兼容列顺序变化（按表头找列）。summary 保留原文全文，不截断。
 */
function parseChapterTables(seg: string): DesignChapter[] {
  const lines = seg.split("\n");
  const found: DesignChapter[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim().startsWith("|")) { i++; continue; }
    const block: string[] = [];
    while (i < lines.length && lines[i].trim().startsWith("|")) { block.push(lines[i]); i++; }
    if (block.length < 3) continue;
    const header = splitTableRow(block[0]);
    const find = (...pats: RegExp[]): number => header.findIndex((h) => pats.some((p) => p.test(h)));
    const chCol = find(/^章$/, /^章节$/, /^章号$/, /^序号$/);
    // 章表的第一列必须是「章」，避免把「内容 | 章 | …」这类附录表当成章表
    if (chCol !== 0) continue;
    const titleCol = find(/章名/, /标题/, /章节名/);
    const sumCol = find(/发生了什么/, /剧情梗概/, /梗概/, /剧情/);
    const hookCol = find(/钩子/, /情绪落点/, /结尾/);
    for (const raw of block.slice(1)) {
      const cells = splitTableRow(raw);
      const chText = cells[chCol] ?? "";
      const m = chText.match(/^第?([一二三四五六七八九十百\d]+)章?$/);
      if (!m) continue;
      const no = cnToInt(m[1]);
      if (!no) continue;
      const title = titleCol >= 0 && cells[titleCol] ? cells[titleCol] : chText;
      const summary = sumCol >= 0 ? (cells[sumCol] ?? "") : "";
      if (!summary && titleCol < 0) continue;
      found.push({
        chapter_no: no,
        no_in_volume: 0,
        title: title || `第${no}章`,
        summary,
        hook: hookCol >= 0 ? (cells[hookCol] ?? "") : "",
        beats: []
      });
    }
  }
  // 去重（同一章号只留第一次出现）、按章号排序、重排卷内序号
  const seen = new Set<number>();
  return found
    .filter((c) => (seen.has(c.chapter_no) ? false : (seen.add(c.chapter_no), true)))
    .sort((a, b) => a.chapter_no - b.chapter_no)
    .map((c, idx) => ({ ...c, no_in_volume: idx + 1 }));
}

function bullets(section: string): string[] {
  return section
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- ") || l.startsWith("* "))
    .map((l) => l.replace(/^[-*]\s+/, "").trim())
    .filter(Boolean);
}

/** 解析固定模板 Markdown */
export function parseDesignMarkdown(raw: string): DesignDoc {
  const text = (raw || "").replace(/\r\n/g, "\n");
  if (!text.trim()) throw new Error("文件为空");

  const firstLine = text.split("\n").find((l) => l.trim()) ?? "";
  const titleMatch = firstLine.match(/《(.+?)》/);
  const title = titleMatch ? titleMatch[1].trim() : "未命名设计稿";

  const metaValue = (key: string): string | undefined => {
    const m = text.match(new RegExp(`^${key}[：:]\\s*(.+)$`, "m"));
    return m ? m[1].trim() : undefined;
  };

  const appendixIdx = text.indexOf("# 附录");
  const headPart = appendixIdx >= 0 ? text.slice(0, appendixIdx) : text;
  const appendixPart = appendixIdx >= 0 ? text.slice(appendixIdx) : "";

  // ---- 卷 + 章表 ----
  const volumes: DesignVolume[] = [];
  const volRe = /^##\s*第([一二三四五六七八九十百\d]+)[卷篇部][：:]\s*(.+?)(?:\s*[（(]第\s*(\d+)\s*[—\-–~至]\s*(\d+)\s*章[）)])?\s*$/gm;
  const volMatches = [...headPart.matchAll(volRe)];
  for (let i = 0; i < volMatches.length; i++) {
    const m = volMatches[i];
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < volMatches.length ? (volMatches[i + 1].index ?? headPart.length) : headPart.length;
    const seg = headPart.slice(start, end);

    const funcMatch = seg.match(/本卷功能[：:]\s*([\s\S]*?)(?:\n\s*\n|\n\|)/);
    // 卷首到第一张「章表」之间的散文（很多策划稿用它写本卷核心，代替「本卷功能」）
    const chapterTableAt = seg.search(/^\|\s*章\s*\|/m);
    const preface = (chapterTableAt >= 0 ? seg.slice(0, chapterTableAt) : seg)
      .split("\n")
      .filter((l) => !l.trim().startsWith("|") && !/^#{1,6}\s/.test(l))
      .join("\n")
      .replace(/\s+/g, " ")
      .trim();
    const volNo = cnToInt(m[1]);
    const chapterFrom = m[3] ? Number(m[3]) : NaN;
    const chapterTo = m[4] ? Number(m[4]) : NaN;

    // 章表：兼容 3 列（章 | 发生了什么 | 备注）与 4 列（章 | 章名 | 梗概 | 钩子）
    const chapters: DesignChapter[] = parseChapterTables(seg);

    // 卷尾小节（### 标题）
    const extras: { title: string; body: string }[] = [];
    const subRe = /^###\s+(.+)$/gm;
    const subs = [...seg.matchAll(subRe)];
    for (let j = 0; j < subs.length; j++) {
      const s = subs[j];
      const e = j + 1 < subs.length ? (subs[j + 1].index ?? seg.length) : seg.length;
      const body = seg.slice((s.index ?? 0) + s[0].length, e).trim();
      if (body) extras.push({ title: s[1].trim(), body });
    }

    volumes.push({
      vol_no: volNo || i + 1,
      title: m[2].trim(),
      chapter_from: Number.isFinite(chapterFrom) ? chapterFrom : chapters[0]?.chapter_no ?? 1,
      chapter_to: Number.isFinite(chapterTo) ? chapterTo : chapters[chapters.length - 1]?.chapter_no ?? chapters.length,
      function: funcMatch ? funcMatch[1].trim() : (preface ? firstSentence(preface, 200) : ""),
      summary: preface ? preface.slice(0, 3000) : "",
      chapters,
      extras
    });
  }

  if (!volumes.length) {
    const collection = parseCollectionMarkdown(text);
    if (collection) return collection;
    throw new Error("没有识别到卷：请确认使用「## 第X卷：卷名（第A—B章）」标题格式，或「篇目总览 + 01.《篇名》」的短篇集格式");
  }
  const totalChapters = volumes.reduce((s, v) => s + v.chapters.length, 0);
  if (!totalChapters) {
    throw new Error("没有识别到章表：请确认卷内使用「| 第一章 | 章名 | 剧情梗概 | 章末钩子 |」表格");
  }

  // ---- 附录：分章写作指导 ----
  const beatsByChapter = new Map<number, DesignBeat[]>();
  const recapByChapter = new Map<number, string>();
  if (appendixPart) {
    const chRe = /^###\s*第([一二三四五六七八九十百\d]+)章\s*《(.+?)》\s*$/gm;
    const chs = [...appendixPart.matchAll(chRe)];
    for (let i = 0; i < chs.length; i++) {
      const m = chs[i];
      const start = (m.index ?? 0) + m[0].length;
      const end = i + 1 < chs.length ? (chs[i + 1].index ?? appendixPart.length) : appendixPart.length;
      const seg = appendixPart.slice(start, end);
      const chNo = cnToInt(m[1]);

      const recap = seg.match(/【原细纲梗概】\s*([\s\S]*?)(?:\n\s*#|\n\s*\*\*|$)/);
      if (recap) recapByChapter.set(chNo, recap[1].trim());

      const beatRe = /^####\s*环节([一二三四五六七八九十百\d]+)[：:]\s*(.+)$/gm;
      const bms = [...seg.matchAll(beatRe)];
      const beats: DesignBeat[] = bms.map((bm, j) => {
        const bs = (bm.index ?? 0) + bm[0].length;
        const be = j + 1 < bms.length ? (bms[j + 1].index ?? seg.length) : seg.length;
        const block = seg.slice(bs, be);
        const grab = (label: string): string[] => {
          const mm = block.match(new RegExp(`\\*\\*${label}\\*\\*[\\s\\S]*?(?=\\n\\*\\*|$)`));
          return mm ? bullets(mm[0].replace(new RegExp(`\\*\\*${label}\\*\\*`), "")) : [];
        };
        return {
          title: bm[2].trim(),
          should_write: grab("应该写的内容"),
          meaning: grab("意义\\s*/\\s*作用"),
          detail_tips: grab("细节提示")
        };
      });
      if (beats.length) beatsByChapter.set(chNo, beats);
    }
  }

  for (const v of volumes) {
    for (const c of v.chapters) {
      c.beats = beatsByChapter.get(c.chapter_no) ?? [];
      c.recap = recapByChapter.get(c.chapter_no);
    }
    // 卷内章号兜底（章表缺序号时）
    v.chapters.forEach((c, i) => {
      c.no_in_volume = i + 1;
    });
  }

  // 全书级小节（卷表之后、附录前的 ### 段）
  const extras: { title: string; body: string }[] = [];
  const lastVolEnd = volumes.length ? (volMatches[volumes.length - 1].index ?? 0) + (volMatches[volumes.length - 1][0]?.length ?? 0) : 0;
  const tail = headPart.slice(lastVolEnd);
  const tailSubs = [...tail.matchAll(/^###\s+(.+)$/gm)];
  for (let j = 0; j < tailSubs.length; j++) {
    const s = tailSubs[j];
    const e = j + 1 < tailSubs.length ? (tailSubs[j + 1].index ?? tail.length) : tail.length;
    const body = tail.slice((s.index ?? 0) + s[0].length, e).trim();
    if (body && !body.startsWith("|") && !volumes.some((v) => v.extras.some((x) => x.title === s[1].trim()))) {
      extras.push({ title: s[1].trim(), body });
    }
  }

  // 卷尾小节里的「全书级」内容（人物弧光/意象/写作提醒）提升到 doc.extras
  const globalTitles: { title: string; body: string }[] = [];
  for (const v of volumes) {
    const keep: { title: string; body: string }[] = [];
    for (const e of v.extras) {
      if (/人物弧光|意象|写作执行|写作时|重点提醒/.test(e.title)) globalTitles.push(e);
      else keep.push(e);
    }
    v.extras = keep;
  }
  for (const e of globalTitles) {
    if (!extras.some((x) => x.title === e.title)) extras.push(e);
  }

  const doc: DesignDoc = {
    title,
    meta: {
      type: metaValue("类型"),
      structure: metaValue("结构"),
      time_span: metaValue("时间跨度"),
      core_characters: metaValue("核心人物"),
      core_theme: metaValue("核心主题")
    },
    volumes,
    extras,
    raw: text
  };
  return doc;
}

/**
 * 短篇集格式：`三、全集篇目总览` + `四、单篇故事策划细案`，
 * 每篇用 `01.《篇名》—— 关联歌曲：…` 开头，下面按「题材类型 / 暗恋视角 / 人物设定 / 核心脉络 / 女性关系与成长落点 / 意象与结构」分块。
 * 映射：每篇 = 一卷（导入时再由 AI 把该篇拆成若干章）。
 */
function parseCollectionMarkdown(text: string): DesignDoc | null {
  const storyRe = /^\s*(\d{2})[.、]\s*《(.+?)》\s*——\s*(.+)$/gm;
  const matches = [...text.matchAll(storyRe)];
  if (matches.length < 2) return null;

  const trim = (x: string): string => x.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const block = (seg: string, start: string, stops: string[]): string => {
    const stopPat = stops.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(`${start}[：:]\\s*([\\s\\S]*?)(?=\\n(?:${stopPat})[：:]|$)`);
    const m = seg.match(re);
    return m ? trim(m[1]) : "";
  };

  const volumes: DesignVolume[] = matches.map((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const seg = text.slice(start, end);
    const songLine = m[3].trim();
    const song = (songLine.match(/关联歌曲[：:]\s*(.+)$/)?.[1] ?? songLine).replace(/（[^）]*已完成[^）]*）/g, "").trim();
    const genre = block(seg, "题材类型", ["暗恋视角", "人物设定"]);
    const pov = block(seg, "暗恋视角", ["人物设定", "核心脉络"]);
    const cast = block(seg, "人物设定", ["核心脉络", "女性关系与成长落点", "女性关系与镜像觉醒落点"]);
    const plot = block(seg, "核心脉络", ["女性关系与成长落点", "女性关系与镜像觉醒落点", "意象与结构"]);
    const growth = block(seg, "女性关系与成长落点", ["意象与结构"]) || block(seg, "女性关系与镜像觉醒落点", ["意象与结构"]);
    const imagery = block(seg, "意象与结构", ["五、", "##"]);
    return {
      vol_no: i + 1,
      title: m[2].trim(),
      chapter_from: 0,
      chapter_to: 0,
      function: [genre && `题材类型：${genre}`, pov && `暗恋视角：${pov}`, song && `关联歌曲：${song}`].filter(Boolean).join("｜"),
      chapters: [],
      extras: [],
      source: { song, genre, pov, cast, plot, growth, imagery },
      target_words: 20000
    };
  });

  const firstLine = text.split("\n").find((l) => l.trim())?.trim() ?? "短篇系列";
  const title = firstLine.replace(/策划案$/, "").trim() || "短篇系列";
  const theme = block(text, "(?:系列主题|核心母题)", ["篇幅体量", "核心特色"]);
  const positioning = block(text, "篇幅体量", ["核心特色", "目标受众"]);

  const extras: { title: string; body: string }[] = [];
  const principles = block(text, "三大创作原则", ["三、", "全集篇目总览"]);
  if (principles) extras.push({ title: "三大创作原则", body: principles });
  const highlights = block(text, "全集编排亮点与下一步推进", []);
  if (highlights) extras.push({ title: "全集编排亮点与下一步推进", body: highlights });

  return {
    title,
    meta: {
      type: "都市情感 / 暗恋短篇集",
      structure: `${volumes.length} 卷（每卷 1 篇）`,
      core_theme: theme || "",
      core_characters: ""
    },
    volumes,
    extras,
    raw: text,
    mode: "collection"
  };
}

// ===== 导出：从 lite 数据生成模板 Markdown =====

function mdEscapeCell(s: string): string {
  return (s || "").replace(/\|/g, "\\|").replace(/\r?\n+/g, " ").trim();
}

/** 从已有故事生成固定模板 Markdown（用于导出修改后再次导入） */
export function exportDesignMarkdown(storyId: string): string {
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const volumes = getVolumes(storyId);
  if (!volumes.length) throw new Error("故事还没有卷章结构，无法导出设计稿");

  const designMeta = (story.extra ?? {}).design_meta as Record<string, string> | undefined;
  const chars = listCharacters(storyId);
  const out: string[] = [];

  out.push(`《${story.title || "未命名"}》`);
  out.push("");
  out.push(story.extra?.outline_structure ? String(story.extra.outline_structure) : "分卷分章细纲");
  out.push("");
  out.push(`类型：${designMeta?.type || story.genre || ""}`);
  out.push(`结构：${designMeta?.structure || `${intToCn(volumes.length)}卷${intToCn(volumes.reduce((s, v) => s + v.chapters.length, 0))}章`}`);
  if (designMeta?.time_span) out.push(`时间跨度：${designMeta.time_span}`);
  const coreChars = designMeta?.core_characters
    || chars.filter((c) => c.role === "主角" || c.role === "关键配角").map((c) => c.name).join("、");
  if (coreChars) out.push(`核心人物：${coreChars}`);
  out.push(`核心主题：${designMeta?.core_theme || story.core_idea || ""}`);
  out.push("");

  let globalNo = 0;
  const globalStart: number[] = [];
  volumes.forEach((v) => { globalStart.push(globalNo + 1); globalNo += v.chapters.length; });
  const globalOf = (vi: number, ci: number) => globalStart[vi] + ci;

  volumes.forEach((v, i) => {
    const chs = v.chapters;
    const from = globalOf(i, 0);
    const to = chs.length ? globalOf(i, chs.length - 1) : from - 1;
    out.push(`## 第${intToCn(i + 1)}卷：${v.title}${chs.length ? `（第${from}—${to}章）` : ""}`);
    out.push("");
    const designFunc = (v as unknown as { design_function?: string }).design_function;
    out.push(`本卷功能：${designFunc || v.theme || ""}`);
    out.push("");
    out.push("| 章 | 章名 | 剧情梗概 | 章末钩子／情绪落点 |");
    out.push("|---|---|---|---|");
    if (!chs.length) out.push("（本卷尚未展开章节）");
    chs.forEach((c, ci) => {
      const hook = (c as unknown as { hook?: string }).hook || "";
      out.push(`| 第${intToCn(globalOf(i, ci))}章 | ${mdEscapeCell(c.title)} | ${mdEscapeCell(c.summary)} | ${mdEscapeCell(hook)} |`);
    });
    out.push("");
    if (v.summary && !designFunc) {
      out.push("### 卷总纲（lite 生成）");
      out.push("");
      out.push(v.summary);
      out.push("");
    }
  });

  // 全书级小节（人物弧光 / 意象 / 提醒）暂存于 story.extra.design_extras
  const extras = (story.extra ?? {}).design_extras as { title: string; body: string }[] | undefined;
  if (Array.isArray(extras)) {
    for (const e of extras) {
      out.push(`### ${e.title}`);
      out.push("");
      out.push(e.body);
      out.push("");
    }
  }

  out.push("# 附录：五卷详细写作指导细纲（分卷场景化展开）");
  out.push("");
  out.push("以下内容为在上述分卷分章细纲基础上，针对每一章具体场景、台词与细节的写作指导展开，供落笔时对照参考。");
  out.push("");

  volumes.forEach((v, i) => {
    out.push(`## 附录${intToCn(i + 1)}：第${intToCn(i + 1)}卷《${v.title}》写作指导细纲`);
    out.push("");
    out.push(`# 《${story.title || "未命名"}》`);
    out.push("");
    out.push(v.chapters.length
      ? `*第${intToCn(i + 1)}卷《${v.title}》写作指导细纲（第${globalOf(i, 0)}章至第${globalOf(i, v.chapters.length - 1)}章）*`
      : `*第${intToCn(i + 1)}卷《${v.title}》写作指导细纲（本卷尚未展开章节）*`);
    out.push("");
    out.push("## 卷导言：本卷写作目标");
    out.push("");
    out.push(`本卷功能：${(v as unknown as { design_function?: string }).design_function || v.theme || ""}`);
    out.push("");
    out.push("## 分章写作指导");
    out.push("");
    v.chapters.forEach((c, ci) => {
      out.push(`### 第${intToCn(globalOf(i, ci))}章《${c.title}》`);
      out.push("");
      out.push(`【原细纲梗概】${c.summary}`);
      out.push("");
      const points = getPlotPoints(c.id);
      if (points.length) {
        points.forEach((p, j) => {
          out.push(`#### 环节${intToCn(j + 1)}：${p.import_title || p.function || `环节${j + 1}`}`);
          out.push("");
          const should = (p.should_write ?? []).length ? p.should_write! : [p.summary];
          const meaning = p.meaning ?? [];
          const tips = p.detail_tips ?? [];
          out.push("**应该写的内容**");
          out.push("");
          for (const s of should) out.push(`- ${s}`);
          out.push("");
          out.push("**意义 / 作用**");
          out.push("");
          if (meaning.length) for (const s of meaning) out.push(`- ${s}`);
          else out.push(`- ${p.summary}`);
          out.push("");
          if (tips.length) {
            out.push("**细节提示**");
            out.push("");
            for (const s of tips) out.push(`- ${s}`);
            out.push("");
          }
        });
      } else {
        out.push("（本章尚无细纲环节）");
        out.push("");
      }
    });
  });

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ===== 解析结果暂存（预览 → 应用） =====

export function designTempDir(): string {
  return path.join(process.env.DATA_DIR || path.resolve(process.cwd(), "data"), "designs");
}

export function saveParsedDesign(token: string, doc: DesignDoc): string {
  const file = path.join(designTempDir(), `${token}.json`);
  writeJSON(file, doc);
  return file;
}

export function loadParsedDesign(token: string): DesignDoc | null {
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) return null;
  const file = path.join(designTempDir(), `${token}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as DesignDoc;
  } catch {
    return null;
  }
}

/** 导出用的原始设计稿存档（每章），重导入时优先使用，保留手写原文 */
export function chapterDesignFile(storyId: string, dir: string): string {
  return path.join(dir, "design-source.md");
}
