import fs from "node:fs";
import path from "node:path";
import type { AIClient } from "../ai/client.js";
import { batchChapterSettingsSystemPrompt, batchChapterSettingsUserPrompt } from "../prompts/batchChapterSettings.js";
import { storyBrief } from "../prompts/outline.js";
import { getChapter, getChapters, getVolume, updateChapter, type ChapterRow, type VolumeRow } from "./outline.js";
import { getStory } from "./story.js";
import { getChapterContent } from "./content.js";
import { stripHtml } from "../review/stats.js";
import { planningCharactersBlock } from "./characters.js";
import { listStorylines, mainlineGapLines, storylineLinesForPrompt, storylineRoleHintText } from "./storylines.js";
import { openForeshadowLines } from "./foreshadow.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { chapterDirById, storyDir, withWriteLock } from "./storage.js";

export interface BatchSettingsAiChapter {
  chapter_no?: number;
  title?: string;
  attributes?: string[];
  summary?: string;
  word_target?: number;
  lines?: string[];
  beat_role?: string;
  value?: { from?: string; to?: string };
  turn?: string;
  cost?: string;
  intensity?: number;
  reader_emotion?: string;
  emotion_level?: number;
  emotion_arc?: string;
  conflict_form?: string;
  hook?: string;
}

export interface BatchChapterSettingsResult {
  updated: { id: string; chapter_no: number; title: string }[];
  warnings: string[];
}

function clean(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}

function intIn(v: unknown, min: number, max: number): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  const r = Math.round(n);
  return r >= min && r <= max ? r : undefined;
}

function chapterLabel(c: { chapter_no: number; title?: string }): string {
  return `第 ${c.chapter_no} 章《${c.title || "未命名"}》`;
}

function buildPreviousContext(storyId: string, vol: VolumeRow, selected: ChapterRow[]): string {
  const ordered = [...vol.chapters].sort((a, b) => a.chapter_no - b.chapter_no);
  const firstNo = selected[0]?.chapter_no;
  if (firstNo === undefined) return "";
  const prior = ordered.filter((c) => c.chapter_no < firstNo);
  const recent = prior.slice(-8);
  const rows: string[] = [];
  for (const c of recent) {
    rows.push(`- 第 ${c.chapter_no} 章《${c.title || "未命名"}》${c.locked ? "【锁定】" : ""}：${c.prose_summary || c.summary || "（无摘要）"}`);
  }
  // 紧邻上一章的正文尾部（新分镜/新正文的衔接锚点）；只参考，不修改
  let prevTail = "";
  const prev = ordered.find((c) => c.chapter_no === firstNo - 1);
  if (prev) {
    const content = getChapterContent(prev.id);
    const text = stripHtml(content?.user_version || content?.ai_draft || "").replace(/\n{3,}/g, "\n\n").trim();
    if (text) prevTail = text.slice(-900).trim();
    if (!rows.some((r) => r.startsWith(`- 第 ${prev.chapter_no} 章`))) {
      rows.push(`- 第 ${prev.chapter_no} 章《${prev.title || "未命名"}》${prev.locked ? "【锁定】" : ""}：${prev.prose_summary || prev.summary || "（无摘要）"}`);
    }
  }
  const blocks: string[] = [];
  if (rows.length) blocks.push(rows.join("\n"));
  if (prevTail) blocks.push(`上一章（第 ${prev?.chapter_no} 章）正文尾部（供衔接，不要照抄）：\n${prevTail}`);
  return blocks.join("\n\n");
}

/**
 * 批量生成章设定：一次规划调用把本批目标剧情拆分到所选未锁定章节，返回并落库。
 * 只有本批选中章会被改写；锁定章只作为事实参考。
 */
export async function generateBatchChapterSettings(
  client: AIClient,
  storyId: string,
  volumeId: string,
  selectedChapterIds: string[],
  opts: { targetPlot?: string; specifiedPlot?: string; signal?: AbortSignal; userIntent?: string } = {}
): Promise<BatchChapterSettingsResult> {
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const vol = getVolume(volumeId);
  if (!vol || vol.story_id !== storyId) throw new Error("卷不存在");
  const ids = new Set(selectedChapterIds);
  const selected = vol.chapters.filter((c) => ids.has(c.id)).sort((a, b) => a.chapter_no - b.chapter_no);
  if (selected.length === 0) throw new Error("本批没有可生成的章节");
  if (selected.some((c) => c.locked)) throw new Error("本批包含已锁定章节，锁定章节不能被重写");
  if (selected.some((c) => c.settings_locked)) throw new Error("本批包含已锁定章设定的章节：章设定已锁定，不能被重写；请先解除章设定锁。");
  const selectedNos = selected.map((c) => c.chapter_no);
  if (new Set(selectedNos).size !== selectedNos.length) throw new Error("本批章节号重复");

  const lockedChapters = vol.chapters
    .filter((c) => c.locked)
    .sort((a, b) => a.chapter_no - b.chapter_no)
    .map((c) => ({ chapter_no: c.chapter_no, title: c.title || "未命名", summary: c.summary, prose_summary: c.prose_summary }));
  // 章设定已锁定的章节不参与本批章设定生成；把其现有设定作为固定边界交给 AI（正文可能在本批重做，不用旧正文摘要）
  const fixedSettingsChapters = vol.chapters
    .filter((c) => c.settings_locked)
    .sort((a, b) => a.chapter_no - b.chapter_no)
    .map((c) => ({ chapter_no: c.chapter_no, title: c.title || "未命名", summary: c.summary }));

  let storylineBlock = storylineLinesForPrompt(storyId, vol.vol_no);
  if (storylineBlock) {
    storylineBlock += [
      "\n- 以上是活跃于本卷的故事线；每章按序推进，主线每章至少推进一次，支线隔 2–3 章冒头，交汇处优先做高潮/爆点。",
      mainlineGapLines(storyId, 2, vol.vol_no),
      storylineRoleHintText(storyId, vol.vol_no)
    ].filter(Boolean).join("\n");
  }

  const messages = [
    { role: "system" as const, content: batchChapterSettingsSystemPrompt() },
    {
      role: "user" as const,
      content: batchChapterSettingsUserPrompt({
        story,
        brief: storyBrief(story),
        volume: {
          vol_no: vol.vol_no,
          title: vol.title,
          theme: vol.theme,
          summary: vol.summary,
          chapterWordTarget: vol.chapter_word_target ?? 3000,
          beats: vol.synopsis_beats
        },
        selectedChapters: selected.map((c) => ({ chapter_no: c.chapter_no, title: c.title })),
        lockedChapters,
        fixedSettingsChapters,
        previousContext: buildPreviousContext(storyId, vol, selected),
        targetPlot: opts.targetPlot,
        specifiedPlot: opts.specifiedPlot,
        castBlock: planningCharactersBlock(storyId),
        storylineBlock,
        foreshadowBlock: openForeshadowLines(storyId, 30),
        userIntent: opts.userIntent
      })
    }
  ];

  const result = await client.chatJSON<{ chapters?: BatchSettingsAiChapter[] }>(messages, {
    signal: opts.signal,
    temperature: getFeatureTemperature("planner"),
    maxTokens: getFeatureMaxTokens("planner")
  });
  const returned = Array.isArray(result.chapters) ? result.chapters : [];
  const selectedByNo = new Map(selected.map((c) => [c.chapter_no, c]));
  const byNo = new Map<number, BatchSettingsAiChapter>();
  for (const item of returned) {
    const no = Number(item?.chapter_no);
    if (!Number.isFinite(no) || !selectedByNo.has(no)) continue;
    byNo.set(no, item);
  }
  const missing = selected.filter((c) => !byNo.has(c.chapter_no));
  if (missing.length) {
    throw new Error(`AI 未返回本批章设定：${missing.map((c) => chapterLabel(c)).join("、")}。未写入任何章设定，请重试。`);
  }

  const lineIds = new Set(listStorylines(storyId).map((l) => l.id));
  const patches: Array<{ chapter: ChapterRow; patch: Partial<ChapterRow> }> = [];
  for (const chapter of selected) {
    const ai = byNo.get(chapter.chapter_no)!;
    const title = clean(ai.title, 80);
    const summary = clean(ai.summary, 1200);
    if (!title) throw new Error(`${chapterLabel(chapter)} 的章名为空，未写入任何章设定。`);
    if (!summary) throw new Error(`${chapterLabel(chapter)} 的剧情概要为空，未写入任何章设定。`);
    const wordTarget = intIn(ai.word_target, 500, 12000) ?? chapter.word_target ?? vol.chapter_word_target ?? 3000;
    const lines = Array.isArray(ai.lines) ? ai.lines.filter((id) => typeof id === "string" && lineIds.has(id)) : [];
    const attributes = Array.isArray(ai.attributes) ? ai.attributes.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).slice(0, 4) : chapter.attributes;
    const patch: Partial<ChapterRow> = {
      title,
      attributes,
      summary,
      word_target: wordTarget,
      lines: lines.length ? lines : undefined,
      beat_role: clean(ai.beat_role, 20),
      value_from: clean(ai.value?.from, 40),
      value_to: clean(ai.value?.to, 40),
      turn: clean(ai.turn, 300),
      cost: clean(ai.cost, 300),
      intensity: intIn(ai.intensity, 1, 5),
      reader_emotion: clean(ai.reader_emotion, 20),
      emotion_level: intIn(ai.emotion_level, 1, 10),
      emotion_arc: clean(ai.emotion_arc, 120),
      conflict_form: clean(ai.conflict_form, 20),
      hook: clean(ai.hook, 200),
      status: "draft",
      // 旧版章纲/细纲规划属于旧稿：整批重写时清掉，避免分镜或成章阶段回退读取旧稿
      plan: undefined,
      detail_plan: undefined
    };
    patches.push({ chapter, patch });
  }

  const dir = storyDir(storyId);
  if (!dir) throw new Error("故事目录不存在");
  const stamp = Date.now();
  const warnings: string[] = [];
  await withWriteLock(() => {
    for (const { chapter } of patches) {
      const cDir = chapterDirById(dir, chapter.id);
      if (!cDir) throw new Error(`找不到章节目录：${chapterLabel(chapter)}`);
      const metaFile = path.join(cDir, "chapter.json");
      if (fs.existsSync(metaFile)) {
        fs.copyFileSync(metaFile, `${metaFile}.batch-legacy-${stamp}`);
      }
    }
    for (const { chapter, patch } of patches) {
      const updated = updateChapter(chapter.id, patch);
      if (!updated) warnings.push(`${chapterLabel(chapter)} 写入章设定失败`);
    }
  });

  const latest = getChapters(storyId).filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, chapter_no: c.chapter_no, title: c.title || "未命名" }));
  return { updated: latest, warnings };
}
