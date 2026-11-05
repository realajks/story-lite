import fs from "node:fs";
import path from "node:path";
import {
  storyDir, writeJSON, readJSON, withWriteLock, chapterDirById
} from "./storage.js";
import { uid } from "../db/index.js";
import { AIClient, type ChatMessage } from "../ai/client.js";
import { detailUserPrompt } from "../prompts/detail.js";
import { getChapter, getChapters, getChaptersByVolume, getVolume, getVolumes } from "./outline.js";
import { getStory, listStories } from "./story.js";
import { getFeatureMaxTokens } from "./settings.js";
import { openForeshadowLines, syncFromPlotPoints, purgeForeshadowsOfPlotPoints } from "./foreshadow.js";
import { syncFromDetail, removeChapterOutlineEvents, storylineLinesForPrompt, getStoryline, activeInVolume, storylineRoleHintText } from "./storylines.js";
import { lockedDigestBlock } from "./proseDigest.js";
import { planningCharactersBlock } from "./characters.js";
import { canonicalizePlotTag } from "./plotTags.js";

export interface PlotPointRow {
  id: string;
  story_id: string;
  chapter_id: string;
  seq: number;
  function: string;
  summary: string;
  word_estimate: number;
  crosses_chapter: number;
  carried_from: number;
  status: "draft" | "confirmed";
  created_at: number;
  /** 写法模式（通用透传）：由细纲方法论套声明的执行阶段（如 撩拨/峰值/余韵…），成章时触发对应写法规程；代码不校验值域 */
  mode?: string;
  /** 本剧情点推进的故事线 id 列表（多线规划；可 1 条或多条，过渡/铺垫可空） */
  lines?: string[];
}

// 卷/章子目录布局：细纲落在 卷N/第M章/detail.json，内容是 PlotPointRow[]（单章一份，无聚合 map）。

/** 章目录下的细纲文件路径（章不存在则 null） */
function detailFileForChapter(chapterId: string): string | null {
  const ch = getChapter(chapterId);
  if (!ch) return null;
  const dir = storyDir(ch.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  return cDir ? path.join(cDir, "detail.json") : null;
}

function readChapterRows(chapterId: string): PlotPointRow[] {
  const file = detailFileForChapter(chapterId);
  if (!file) return [];
  return readJSON<PlotPointRow[]>(file, []) ?? [];
}

function writeChapterRows(chapterId: string, rows: PlotPointRow[]): void {
  const file = detailFileForChapter(chapterId);
  if (!file) return;
  writeJSON(file, rows);
}

/** 按剧情点 id 找到所属章（story_id + chapter_id 都记在行上） */
function locateRow(id: string): { row: PlotPointRow; chapterId: string } | null {
  for (const story of listStories() as { id: string }[]) {
    for (const ch of getChapters(story.id)) {
      const rows = readChapterRows(ch.id);
      const row = rows.find((x) => x.id === id);
      if (row) return { row, chapterId: ch.id };
    }
  }
  return null;
}

// ===== 查询 =====

export function getPlotPoints(chapterId: string): PlotPointRow[] {
  return readChapterRows(chapterId);
}

export function getPlotPoint(id: string): PlotPointRow | null {
  return locateRow(id)?.row ?? null;
}

export interface DetailAIResult {
  plot_points?: {
    seq?: number;
    function?: string;
    summary?: string;
    word_estimate?: number;
    crosses_chapter?: boolean;
    foreshadow?: boolean;          // 新埋设伏笔
    foreshadow_note?: string;      // 伏笔说明（缺省用 summary）
    resolves_foreshadow?: string[]; // 回收的已有伏笔 id 列表
    mode?: string;                 // 写法模式（通用透传，值域由细纲方法论套声明；代码不校验）
    lines?: string[];              // 本剧情点推进的故事线 id（1 条或多条；过渡/铺垫可空）
  }[];
  cross_chapter_note?: string;
  /** 各线在本章的进展（每线一条一句话），用于故事线进度打底 */
  storylines_progress?: { line_id?: string; summary?: string }[];
}

/** 生成单章细纲。自动检测上一章是否有跨章剧情点需要承接。detailMethod 可临时覆盖故事默认的细纲方法论套 */
export async function generateChapterDetail(
  client: AIClient,
  storyId: string,
  chapterId: string,
  opts?: { signal?: AbortSignal; userIntent?: string; detailMethod?: string }
): Promise<DetailAIResult> {
  const { signal, userIntent, detailMethod } = opts ?? {};
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  // 单章临时覆盖细纲方法论（不落库，仅本次生效）
  const effStory = detailMethod && detailMethod !== story.detail_method
    ? { ...story, detail_method: detailMethod }
    : story;

  const prevChapter = findPrevChapter(storyId, chapter);
  const carried = prevChapter ? getCarriedPlotPoint(prevChapter.id) : null;

  const volume = chapter.volume_id ? getVolume(chapter.volume_id) : null;
  // 上下文现算（修法B）：不再读大纲生成时的快照；伏笔清单实时取
  const openForeshadows = openForeshadowLines(storyId);

  // 故事线块（多线规划）：本章推进线（章纲 lines 标注）+ 活跃于本卷的故事线
  let storylineBlock = "";
  const slText = storylineLinesForPrompt(storyId, volume?.vol_no);
  if (slText) {
    // 章纲标注的线也按"活跃于本章所在卷"复核：线被更早卷收束后，旧章纲残留的 lines 不再要求推进
    const chVolNo = volume?.vol_no ?? 1;
    const chLineIds = (chapter.lines ?? []).filter((id) => {
      const sl = getStoryline(storyId, id);
      return !!sl && activeInVolume(sl, chVolNo);
    });
    const chLineTxt = chLineIds.length
      ? chLineIds.map((id) => getStoryline(storyId, id)!.name).join("、")
      : "（本章章纲未标注推进线；如本章确有某线剧情请从全集挑选并标注，纯过渡/衔接章可不推进任何线）";
    storylineBlock = `## 故事线（多线规划，围绕它们推演本章）\n${slText}\n\n- 本章应推进的故事线（章纲标注，必须逐条落实）：${chLineTxt}\n每条被推进的线：至少一个剧情点 lines 含其 id（可多点推进同线，可单点交汇多线），并在顶层 storylines_progress 给一句话进展。`;
    const roleHint = storylineRoleHintText(storyId, chVolNo);
    if (roleHint) storylineBlock += roleHint;
  }

  const messages: ChatMessage[] = [
    { role: "system", content: "你是一位资深小说细纲规划师。你只负责章节细纲（章内剧情点），绝不写正文。" },
    {
      role: "user",
      content: detailUserPrompt({
        story: effStory,
        brief: "",
        chapter: {
          chapterNo: chapter.chapter_no,
          title: chapter.title,
          attributes: chapter.attributes,
          summary: chapter.summary,
          wordTarget: chapter.word_target,
          lines: chapter.lines
        },
        prevChapter: prevChapter
          ? {
              chapterNo: prevChapter.chapter_no,
              title: prevChapter.title,
              attributes: prevChapter.attributes,
              summary: prevChapter.summary,
              wordTarget: prevChapter.word_target,
              lines: prevChapter.lines
            }
          : null,
        carriedPlotPoint: carried,
        volumeTheme: volume?.theme ?? "",
        openForeshadows,
        plan: planOf(chapter),
        storylineBlock
      }, userIntent)
    }
  ];

  const castBlock = planningCharactersBlock(storyId);
  if (castBlock && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n### 主要人物档案（规划参考，设计剧情点须贴合人物设定）\n${castBlock}` };
  }
  // 已锁定定稿章账本：本章若位于已写定稿之后，承接它们（不得重写已写内容）
  const lockedBlockCh = lockedDigestBlock(storyId, volume?.vol_no, 3000);
  if (lockedBlockCh && messages[1]) {
    messages[1] = { ...messages[1], content: messages[1].content + `\n\n${lockedBlockCh}` };
  }
  const result = await client.chatJSON<DetailAIResult>(messages, { signal, maxTokens: getFeatureMaxTokens("planner") });
  if (!Array.isArray(result.plot_points) || result.plot_points.length === 0) {
    throw new Error("AI 未返回剧情点");
  }
  for (const p of result.plot_points) {
    if (p && typeof p.function === "string") p.function = canonicalizePlotTag(p.function);
  }
  await persistPlotPoints(storyId, chapterId, result, carried ? true : false);
  return result;
}

/** 查找上一章：同卷前一章；没有则上一卷最后一章；都没有返回 null */
function findPrevChapter(storyId: string, chapter: ReturnType<typeof getChapter>): ReturnType<typeof getChapter> {
  if (!chapter) return null;
  if (chapter.volume_id) {
    const siblings = getChaptersByVolume(chapter.volume_id);
    const idx = siblings.findIndex((c) => c.id === chapter.id);
    if (idx > 0) return siblings[idx - 1];
  }
  // 跨卷（卷内第 1 章）：找前一卷的最后一章（卷内编号后不能按章号大小全书比较）
  const vols = getVolumes(storyId);
  const volIdx = vols.findIndex((v) => v.id === chapter.volume_id);
  if (volIdx > 0) {
    const prevVolChapters = vols[volIdx - 1]?.chapters ?? [];
    if (prevVolChapters.length) return prevVolChapters[prevVolChapters.length - 1];
  }
  return null;
}

/** 上一章最后一个标记为跨章的剧情点描述 */
function getCarriedPlotPoint(prevChapterId: string): string | null {
  const rows = getPlotPoints(prevChapterId);
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  if (!last.crosses_chapter) return null;
  return `【${last.function}】${last.summary}`;
}

async function persistPlotPoints(storyId: string, chapterId: string, result: DetailAIResult, hasCarried: boolean): Promise<void> {
  await withWriteLock(() => {
    const t = Date.now();
    const list: PlotPointRow[] = [];
    let seq = 0;
    for (const pp of result.plot_points ?? []) {
      seq += 1;
      list.push({
        id: uid("pp"),
        story_id: storyId,
        chapter_id: chapterId,
        seq,
        function: pp.function ?? "",
        summary: pp.summary ?? "",
        word_estimate: pp.word_estimate ?? 300,
        crosses_chapter: pp.crosses_chapter ? 1 : 0,
        carried_from: seq === 1 && hasCarried ? 1 : 0,
        mode: typeof pp.mode === "string" && pp.mode.trim() ? pp.mode.trim() : undefined,
        lines: Array.isArray(pp.lines) ? pp.lines.filter((x) => typeof x === "string" && x.trim()) : undefined,
        status: "draft",
        created_at: t
      });
    }
    // 建议1：AI 重生成前旧细纲留档（与卷/章一致，可回滚）
    // 作废清理：本章旧细纲的剧情点全部作废，挂在旧剧情点上的伏笔删除（避免指向失效剧情点的孤儿）
    const oldRows = readChapterRows(chapterId);
    if (oldRows.length > 0) {
      purgeForeshadowsOfPlotPoints(storyId, chapterId, oldRows.map((r) => r.id));
    }
    // 旧细纲的故事线打底（source=outline）作废重来；正文归纳（source=prose）保留
    if (oldRows.length > 0) removeChapterOutlineEvents(storyId, chapterId);
    const file = detailFileForChapter(chapterId);
    if (file && fs.existsSync(file)) {
      try {
        fs.renameSync(file, `${file}.legacy-${t}`);
      } catch (e) {
        console.error(`[detail] 细纲留档失败 ${file}:`, (e as Error).message);
      }
    }
    writeChapterRows(chapterId, list);

    // 伏笔联动（③）：AI 标注的新伏笔建档；resolves_foreshadow 命中 → 追加呼应记录
    const srcs = result.plot_points ?? [];
    syncFromPlotPoints(
      storyId,
      chapterId,
      list.map((row, i) => {
        const src = srcs[i] ?? {};
        return {
          point: { id: row.id, function: row.function, summary: row.summary },
          source: "ai",
          foreshadow: src.foreshadow === true,
          note: src.foreshadow_note,
          resolves: Array.isArray(src.resolves_foreshadow) ? src.resolves_foreshadow : undefined
        };
      })
    );
    // 故事线打底（④）：AI 按本章推进的线输出 storylines_progress → 写入各线事件流
    syncFromDetail(storyId, chapterId, result.storylines_progress ?? []);
  });
}

/** 细纲规划默认值（剧情点数范围 / 单点参考字数） */
export const DEFAULT_DETAIL_PLAN = { min: 6, max: 8, word: 300 } as const;

function planOf(chapter: { detail_plan?: { min?: number; max?: number; word?: number } }): { min: number; max: number; word: number } {
  const p = chapter.detail_plan;
  return {
    min: Number.isFinite(p?.min) && (p?.min ?? 0) > 0 ? p!.min! : DEFAULT_DETAIL_PLAN.min,
    max: Number.isFinite(p?.max) && (p?.max ?? 0) > 0 ? p!.max! : DEFAULT_DETAIL_PLAN.max,
    word: Number.isFinite(p?.word) && (p?.word ?? 0) > 0 ? p!.word! : DEFAULT_DETAIL_PLAN.word
  };
}

// ===== 草稿确认 / 修改 =====

export function confirmChapterDetail(chapterId: string): void {
  const rows = readChapterRows(chapterId);
  if (!rows.length) return;
  for (const pp of rows) pp.status = "confirmed";
  writeChapterRows(chapterId, rows);
}

export interface PlotPointEditExtra {
  foreshadow?: boolean;       // 手动标注：该剧情点是伏笔
  foreshadow_note?: string;   // 伏笔说明（缺省用 summary）
  resolves_foreshadow?: string[]; // 手动标注：回收的已有伏笔 id
}

export function updatePlotPoint(id: string, patch: Partial<PlotPointRow>, extra?: PlotPointEditExtra): PlotPointRow | null {
  const found = locateRow(id);
  if (!found) return null;
  const { row, chapterId } = found;
  Object.assign(row, patch);
  const rows = readChapterRows(chapterId);
  const idx = rows.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  rows[idx] = row;
  writeChapterRows(chapterId, rows);

  // 手动细纲编辑的伏笔联动（建档/取消/呼应）
  if (extra) {
    syncFromPlotPoints(
      row.story_id,
      chapterId,
      [{
        point: { id: row.id, function: row.function, summary: row.summary },
        source: "manual",
        foreshadow: extra.foreshadow === true,
        note: extra.foreshadow_note,
        resolves: Array.isArray(extra.resolves_foreshadow) ? extra.resolves_foreshadow : undefined
      }]
    );
  }
  return { ...row };
}

/** 重排 seq = 数组下标 + 1（插入/移动/删除后保持连续） */
function renumber(rows: PlotPointRow[]): void {
  rows.forEach((r, i) => { r.seq = i + 1; });
}

/**
 * 手动加剧情点：缺省追加到末尾；传 beforePlotPointId 时插入到该剧情点之前。
 * 插入/追加后统一重排 seq（1..N 连续）。
 */
export async function addPlotPoint(chapterId: string, beforePlotPointId?: string): Promise<PlotPointRow> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  return withWriteLock(() => {
    const t = Date.now();
    const pp: PlotPointRow = {
      id: uid("pp"),
      story_id: ch.story_id,
      chapter_id: chapterId,
      seq: 0,
      function: "推进",
      summary: "",
      word_estimate: 300,
      crosses_chapter: 0,
      carried_from: 0,
      status: "draft",
      created_at: t
    };
    const rows = readChapterRows(chapterId);
    let bi = -1;
    if (beforePlotPointId) bi = rows.findIndex((x) => x.id === beforePlotPointId);
    if (bi < 0) rows.push(pp); else rows.splice(bi, 0, pp);
    renumber(rows);
    writeChapterRows(chapterId, rows);
    return pp;
  });
}

/** 上移/下移剧情点（dir=-1 向前移一位；+1 向后移一位）；已在边界时为 noop。返回移动后的行 */
export async function movePlotPoint(id: string, dir: 1 | -1): Promise<PlotPointRow | null> {
  return withWriteLock(() => {
    const found = locateRow(id);
    if (!found) return null;
    const { chapterId } = found;
    const rows = readChapterRows(chapterId);
    const idx = rows.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const to = idx + dir;
    if (to < 0 || to >= rows.length) return rows[idx];
    const [moved] = rows.splice(idx, 1);
    rows.splice(to, 0, moved);
    renumber(rows);
    writeChapterRows(chapterId, rows);
    return rows[to];
  });
}

export function deletePlotPoint(id: string): void {
  const found = locateRow(id);
  if (!found) return;
  const { chapterId } = found;
  const rows = readChapterRows(chapterId).filter((x) => x.id !== id);
  renumber(rows);
  writeChapterRows(chapterId, rows);
}

/** 章节详情视图：章信息 + 剧情点列表 */
export function chapterDetail(chapterId: string): { chapter: ReturnType<typeof getChapter>; plot_points: PlotPointRow[] } {
  return {
    chapter: getChapter(chapterId),
    plot_points: getPlotPoints(chapterId)
  };
}

/**
 * 删除一批章节的细纲/审查文件（供外部清理调用）。
 * 卷重生成已改为整章目录留档，一般不再需要；保留导出以备清理语义。
 */
export function deleteChapterDetails(storyId: string, chapterIds: string[]): void {
  const dir = storyDir(storyId);
  if (!dir) return;
  for (const cid of chapterIds) {
    const cDir = chapterDirById(dir, cid);
    if (!cDir) continue;
    for (const f of ["detail.json", "review.json"]) {
      const p = path.join(cDir, f);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          /* 忽略：留档目录里的文件删除失败不影响 */
        }
      }
    }
  }
}

/** 本章细纲最近生成时间（detail.json mtime；无细纲返回 null）——供"设定已改"提示 */
export function detailGeneratedAt(chapterId: string): number | null {
  const file = detailFileForChapter(chapterId);
  if (!file || !fs.existsSync(file)) return null;
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** B4 落库：整篇(flow)架构导入剧情点链（按序建行，状态 draft） */
export function setDetailRowsFromImport(
  storyId: string,
  chapterId: string,
  points: { function?: string; summary?: string; word_estimate?: number }[]
): number {
  const ch = getChapter(chapterId);
  if (!ch) return 0;
  const t = Date.now();
  const rows: PlotPointRow[] = points.map((p, i) => ({
    id: uid("pp"),
    story_id: storyId,
    chapter_id: chapterId,
    seq: i + 1,
    function: p.function ?? "推进",
    summary: p.summary ?? "",
    word_estimate: p.word_estimate ?? 300,
    crosses_chapter: 0,
    carried_from: i === 0 ? 0 : 0,
    status: "draft",
    created_at: t
  }));
  writeChapterRows(chapterId, rows);
  return rows.length;
}
