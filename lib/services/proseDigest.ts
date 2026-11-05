import { getChapter, getVolumes, updateChapter } from "./outline.js";
import { getChapterContent } from "./content.js";
import { listCharacters, setChapterEvents, type ChapterEventResult } from "./characters.js";
import { listStorylines, replaceChapterStorylinesProgress } from "./storylines.js";
import { listForeshadows, replaceChapterPendingForeshadows, type PendingForeshadow } from "./foreshadow.js";
import { stripHtml } from "../review/stats.js";
import type { AIClient, ChatMessage } from "../ai/client.js";

/**
 * 定稿归纳（prose digest）：
 * 一次 AI 调用读某章正文 → 拆写四处统计（各自覆盖该章旧结果，正文为唯一事实源）：
 *   1. 章剧情摘要 prose_summary（存 chapter.json，单值覆盖）
 *   2. 人物经历（角色卡 story_events，覆盖该章同人记录）
 *   3. 故事线事件（线 events，覆盖该章全部旧事件）
 *   4. 正文伏笔候选（pending_foreshadows.json，覆盖该章 pending；确认建档后不重复）
 * 供后续规划注入的"定稿账本"（lockedDigestBlock）只取已锁定章的摘要链。
 */

export interface DigestAIResult {
  chapter_summary?: string;
  characters?: { name?: string; summaries?: string[] }[];
  storylines?: { line_id?: string; summary?: string }[];
  foreshadow_candidates?: { hint?: string }[];
  unknown_names?: string[];
}

export interface DigestResult {
  chapter_summary: string;
  characters_updated: number;
  unknown_names: string[];
  lines_updated: number;
  candidates: PendingForeshadow[];
}

/** 正文取"头 + 尾"（剧情要旨/钩子多在尾部，防单取头丢尾部） */
function digestText(html: string): string {
  const text = stripHtml(html).replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return "";
  if (text.length <= 10000) return text;
  return `${text.slice(0, 3000)}\n\n……（中段省略）……\n\n${text.slice(-7000)}`;
}

export async function runChapterDigest(client: AIClient, chapterId: string): Promise<DigestResult> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const storyId = ch.story_id;
  const vol = ch.volume_id ? getVolumes(storyId).find((v) => v.id === ch.volume_id) : null;
  const content = getChapterContent(chapterId);
  const body = digestText(content?.user_version || content?.ai_draft || "");
  if (!body) throw new Error("本章还没有正文，先写正文或成章后再「定稿归纳」");

  // 名单/线/该章已建档伏笔（供 AI 对齐与防重复）
  const roster = listCharacters(storyId).map((c) => c.name || "?").filter(Boolean).join("、") || "（无角色卡）";
  const lines = listStorylines(storyId);
  const lineRoster = lines.length
    ? lines.map((l) => `[${l.id}] ${l.name}（${l.kind}）`).join("\n")
    : "（本故事无故事线）";
  const chapterForeshadows = listForeshadows(storyId)
    .filter((f) => f.chapter_id === chapterId)
    .map((f) => f.content)
    .join("；");

  const userContent = `你是小说剧情记录员，只做事实摘录蒸馏，不评价不改写。请读下面的正文，输出四个部分的 JSON：

【本章】第 ${vol?.vol_no ?? "?"} 卷 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》

输出要求：
1. chapter_summary：本章剧情要旨 2–3 句（这章把剧情/局势推进到了什么状态、埋下/推进了什么，供后续章节承接；不要逐人物流水账）
2. characters：本章实际出场并"发生了事"的角色（名字必须取自下面角色名单；名单外放进 unknown_names）。每人 1–3 条，每条一句话（≤60 字），只写事实
3. storylines：本章推进了哪些故事线（line_id 从下面清单原样取）；每线 1 条进展（≤60 字）；没推进任何线就空数组
4. foreshadow_candidates：本章疑似**新埋设**的伏笔候选（暗示/物件/秘密/信息差/人物隐瞒，将来可能要回收的"扣"），每条一句话（≤60 字）；【该章已建档伏笔】里已列出的不要重复

角色名单：${roster}
故事线清单：${lineRoster}
该章已建档伏笔：${chapterForeshadows || "（无）"}

正文：
${body}

只输出 JSON：{"chapter_summary":"…","characters":[{"name":"…","summaries":["…"]}],"storylines":[{"line_id":"…","summary":"…"}],"foreshadow_candidates":[{"hint":"…"}],"unknown_names":["…"]}`;

  const messages: ChatMessage[] = [
    { role: "system", content: "你是小说剧情记录员（蒸馏助手）。只做摘录，不创作、不评价。" },
    { role: "user", content: userContent }
  ];
  const r = await client.chatJSON<DigestAIResult>(messages, { temperature: 0.2 });

  const chapterSummary = (r.chapter_summary ?? "").trim();
  // 1) 章摘要（单值覆盖）
  if (chapterSummary) {
    await updateChapter(chapterId, { prose_summary: chapterSummary.slice(0, 600), digested_at: Date.now() });
  }
  // 2) 人物经历（覆盖该章同人记录）
  const entries = (Array.isArray(r.characters) ? r.characters : [])
    .map((e) => ({
      name: (e?.name ?? "").trim(),
      summaries: (Array.isArray(e?.summaries) ? e.summaries : []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 120))
    }))
    .filter((e) => e.name && e.summaries.length);
  const castRes: ChapterEventResult = entries.length
    ? setChapterEvents(storyId, chapterId, {
        vol_no: vol?.vol_no ?? 0,
        chapter_no: ch.chapter_no,
        chapter_title: ch.title || ""
      }, entries)
    : { updated: [], unknown: [] };
  const unknown = [...new Set([...(castRes.unknown ?? []), ...(Array.isArray(r.unknown_names) ? r.unknown_names.filter((x) => typeof x === "string" && x.trim()).map((x) => x.slice(0, 40)) : [])])].slice(0, 8);
  // 3) 线事件（覆盖该章全部旧事件）
  const lineEntries = (Array.isArray(r.storylines) ? r.storylines : [])
    .filter((e) => e && typeof e.line_id === "string" && e.line_id && lines.some((l) => l.id === e.line_id))
    .map((e) => ({ line_id: e.line_id as string, summary: (e.summary ?? "").trim().slice(0, 120) }))
    .filter((e) => e.summary);
  const linesUpdated = await replaceChapterStorylinesProgress(storyId, chapterId, lineEntries);
  // 4) 伏笔候选（覆盖该章 pending）
  const hints = (Array.isArray(r.foreshadow_candidates) ? r.foreshadow_candidates : [])
    .map((c) => (c?.hint ?? "").trim())
    .filter(Boolean);
  const candidates = replaceChapterPendingForeshadows(storyId, chapterId, hints);

  return {
    chapter_summary: chapterSummary,
    characters_updated: castRes.updated.length,
    unknown_names: unknown,
    lines_updated: linesUpdated,
    candidates
  };
}

// ===== 定稿账本：已锁定章的剧情摘要链（供卷章纲/细纲/整书规划注入） =====

export interface LockedDigestLine {
  volNo: number;
  chapterNo: number;
  title: string;
  summary: string;
  hasSummary: boolean;
}

/** 已锁定章（按卷/章序）：volumeNo 给出时只取该卷，否则全书 */
export function lockedDigestLines(storyId: string, volumeNo?: number): LockedDigestLine[] {
  const out: LockedDigestLine[] = [];
  for (const v of getVolumes(storyId)) {
    if (volumeNo !== undefined && v.vol_no !== volumeNo) continue;
    for (const c of v.chapters) {
      if (!c.locked) continue;
      out.push({
        volNo: v.vol_no,
        chapterNo: c.chapter_no,
        title: c.title || "未命名章",
        summary: c.prose_summary || "",
        hasSummary: Boolean(c.prose_summary)
      });
    }
  }
  return out;
}

/** 注入文本（非空才追加）：已锁定章是"已写定稿"——后续规划必须承接、不得重写或与之冲突 */
export function lockedDigestBlock(storyId: string, volumeNo?: number, maxChars = 4000): string {
  const lines = lockedDigestLines(storyId, volumeNo);
  if (!lines.length) return "";
  const head = volumeNo !== undefined
    ? `本卷已有 ${lines.length} 章被作者锁定为定稿（以下为各章剧情要旨/正文已定稿，新章纲只能规划它们**之后**的章节，必须自然承接，不得重写或与已写内容冲突）：`
    : `全书已有 ${lines.length} 章被作者锁定为定稿（剧情要旨如下；生成后续卷/章必须承接已写内容，不得重写或冲突）：`;
  const rows: string[] = [];
  let used = head.length;
  for (const l of lines) {
    const tag = volumeNo !== undefined ? `第${l.chapterNo}章` : `第${l.volNo}卷·第${l.chapterNo}章`;
    const row = l.hasSummary
      ? `- 【锁定定稿】${tag}《${l.title}》：${l.summary}`
      : `- 【锁定定稿】${tag}《${l.title}》：（正文已锁定，尚未运行「定稿归纳」，无剧情要旨）`;
    if (used + row.length > maxChars && rows.length) break;
    rows.push(row);
    used += row.length;
  }
  const tail = volumeNo !== undefined
    ? "\n要求：只输出锁定章**之后**的新章节（锁定章已定稿，不重写）；新章序号自定，落库会接在锁定章后连续编号。"
    : "";
  return `## 已锁定定稿章（作者已写内容 = 事实依据，规划必须承接、不得重写或冲突）\n${rows.join("\n")}${tail}`;
}
