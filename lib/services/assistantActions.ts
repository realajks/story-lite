import { z } from "zod";
import { getStory } from "./story.js";
import {
  createCharacter, deleteCharacter, findCharacter, listCharacters, updateCharacter
} from "./characters.js";
import {
  addStoryline, deleteStoryline, getStoryline, listStorylines, updateStoryline
} from "./storylines.js";
import {
  addImportedForeshadow, deleteEntry, listForeshadows, setShelved, updateForeshadowContent
} from "./foreshadow.js";
import {
  addManualChapter, addManualVolume, deleteChapter, deleteVolume, getChapter, getVolumes,
  updateChapter, updateVolume, type ChapterRow
} from "./outline.js";
import type { VolumeRow } from "./outline.js";
import { getChapterContent } from "./content.js";
import { getStoryboard } from "./storyboard.js";
import { getPlotPoints } from "./detail.js";
import { findConflict, launchJob, listJobs } from "./jobs.js";
import {
  isAiWritingEnabled, isWorkflowEnabled, resolveClientFor, type WorkflowName
} from "./settings.js";
import { startChapterWriteRun } from "./chapterWriteRun.js";
import { generateStoryboard } from "./storyboard.js";
import { runStoryReview } from "../review/storyReview.js";
import { runStoryReviewAuto } from "../review/storyReviewAuto.js";
import { clearPendingAI } from "./pendingAI.js";

export type AssistantActionKind = "mutation" | "workflow";

export interface RawAssistantAction {
  type: string;
  params: Record<string, unknown>;
}

export interface PreparedAssistantAction {
  type: string;
  params: Record<string, unknown>;
  summary: string;
  destructive: boolean;
  kind: AssistantActionKind;
}

export interface AssistantActionOutcome {
  type: string;
  summary: string;
  status: "ok" | "error";
  result?: string;
  error?: string;
}

export interface AssistantActionValidation {
  actions: PreparedAssistantAction[];
  errors: string[];
}

interface Context {
  storyId: string;
  story: NonNullable<ReturnType<typeof getStory>>;
  characters: ReturnType<typeof listCharacters>;
  characterById: Map<string, ReturnType<typeof listCharacters>[number]>;
  characterByName: Map<string, ReturnType<typeof listCharacters>[number]>;
  characterNames: Set<string>;
  storylines: ReturnType<typeof listStorylines>;
  storylineById: Map<string, ReturnType<typeof listStorylines>[number]>;
  storylineByName: Map<string, ReturnType<typeof listStorylines>[number]>;
  storylineIds: Set<string>;
  volumes: ReturnType<typeof getVolumes>;
  volumeById: Map<string, VolumeRow>;
  chapterById: Map<string, { chapter: ChapterRow; volume: VolumeRow }>;
  lockBusy: string | null;
}

function buildContext(storyId: string): Context {
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const characters = listCharacters(storyId);
  const characterById = new Map(characters.map((c) => [c.id, c]));
  const characterByName = new Map(characters.map((c) => [c.name.trim(), c]));
  const storylines = listStorylines(storyId);
  const storylineById = new Map(storylines.map((s) => [s.id, s]));
  const storylineByName = new Map(storylines.map((s) => [s.name.trim(), s]));
  const volumes = getVolumes(storyId);
  const volumeById = new Map(volumes.map((v) => [v.id, v]));
  const chapterById = new Map<string, { chapter: ChapterRow; volume: VolumeRow }>();
  for (const v of volumes) for (const c of v.chapters) chapterById.set(c.id, { chapter: c, volume: v });
  const running = listJobs().filter((j) => j.storyId === storyId);
  const lockBusy = running.length ? running.map((j) => `${j.label}（${j.model}）`).join("；") : null;
  return {
    storyId, story,
    characters, characterById, characterByName,
    characterNames: new Set(characters.map((c) => c.name.trim())),
    storylines, storylineById, storylineByName,
    storylineIds: new Set(storylines.map((s) => s.id)),
    volumes, volumeById, chapterById, lockBusy
  };
}

const idSchema = z.string().trim().min(1).max(120);
const attributesSchema = z.array(z.string().trim().min(1).max(40)).max(10);

const chapterFields = {
  attributes: attributesSchema.optional(),
  summary: z.string().max(3000).optional(),
  word_target: z.number().int().min(500).max(12000).optional(),
  reader_emotion: z.string().max(40).optional(),
  emotion_level: z.number().int().min(1).max(10).optional(),
  emotion_arc: z.string().max(200).optional(),
  beat_role: z.string().max(30).optional(),
  intensity: z.number().int().min(1).max(5).optional(),
  value_from: z.string().trim().max(60).optional(),
  value_to: z.string().trim().max(60).optional(),
  turn: z.string().max(500).optional(),
  cost: z.string().max(500).optional(),
  conflict_form: z.string().max(40).optional(),
  hook: z.string().max(400).optional()
} as const;

const chapterCreateBaseSchema = z.object({
  ...chapterFields,
  title: z.string().trim().min(1).max(100),
  before_chapter_no: z.number().int().min(1).max(9999).optional()
});

const chapterCreateSchema = chapterCreateBaseSchema.extend({
  volume_id: z.string().trim().min(1).max(120).optional()
});

const chapterUpdateSchema = z.object({
  ...chapterFields,
  id: idSchema,
  title: z.string().trim().min(1).max(100).optional(),
  lines: z.array(z.string().trim().min(1).max(120)).max(30).optional()
}).refine((v) => Object.keys(v).some((k) => k !== "id" && v[k as keyof typeof v] !== undefined), {
  message: "至少提供一个要修改的字段"
});

const relationListSchema = z.array(z.object({
  id: z.string().trim().min(1).max(120),
  note: z.string().max(300).default("")
})).max(50);

const characterCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  role: z.string().max(80).optional(),
  profile: z.string().max(1000).optional(),
  relations: z.string().max(1000).optional(),
  relations_list: relationListSchema.optional(),
  notes: z.string().max(4000).optional(),
  dna: z.string().max(4000).optional()
});

const characterUpdateSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120).optional(),
  role: z.string().max(80).optional(),
  profile: z.string().max(1000).optional(),
  relations: z.string().max(1000).optional(),
  relations_list: relationListSchema.optional(),
  notes: z.string().max(4000).optional(),
  dna: z.string().max(4000).optional()
}).refine((v) => Object.keys(v).some((k) => k !== "id" && v[k as keyof typeof v] !== undefined), {
  message: "至少提供一个要修改的字段"
});

const storylineFields = {
  kind: z.enum(["主线", "支线"]).optional(),
  desc: z.string().max(3000).optional(),
  characters: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
  goal: z.string().max(1500).optional(),
  state: z.enum(["进行中", "已收束", "搁置"]).optional(),
  vol_from: z.number().int().min(1).max(999).optional(),
  vol_to: z.number().int().min(1).max(999).nullable().optional()
} as const;

const storylineCreateSchema = z.object({
  ...storylineFields,
  name: z.string().trim().min(1).max(120)
});
const storylineUpdateSchema = z.object({
  ...storylineFields,
  id: idSchema,
  name: z.string().trim().min(1).max(120).optional()
}).refine((v) => Object.keys(v).some((k) => k !== "id" && v[k as keyof typeof v] !== undefined), {
  message: "至少提供一个要修改的字段"
});

const synopsisBeatSchema = z.object({
  seq: z.number().int().min(1).max(999),
  title: z.string().trim().min(1).max(100),
  actors: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  event: z.string().trim().min(1).max(1000),
  turn: z.string().max(1000).optional(),
  cost: z.string().max(1000).optional(),
  chapter_hint: z.number().int().min(1).max(9999).optional()
});

const volumeFields = {
  title: z.string().max(120).optional(),
  theme: z.string().max(1000).optional(),
  summary: z.string().max(10000).optional(),
  chapter_word_target: z.number().int().min(500).max(12000).optional(),
  word_target: z.number().int().min(1000).max(10000000).optional(),
  chapter_count: z.number().int().min(1).max(1000).optional(),
  synopsis_beats: z.array(synopsisBeatSchema).max(30).optional()
} as const;

const volumeCreateSchema = z.object({
  ...volumeFields,
  chapters: z.array(chapterCreateBaseSchema).max(30).optional()
});
const volumeUpdateSchema = z.object({
  ...volumeFields,
  id: idSchema
}).refine((v) => Object.keys(v).some((k) => k !== "id" && v[k as keyof typeof v] !== undefined), {
  message: "至少提供一个要修改的字段"
});

const foreshadowCreateSchema = z.object({
  chapter_id: idSchema,
  content: z.string().trim().min(1).max(1000),
  resolved_chapter_id: idSchema.optional()
});
const foreshadowUpdateSchema = z.object({ id: idSchema, content: z.string().trim().min(1).max(1000) });
const foreshadowSetShelvedSchema = z.object({ id: idSchema, shelved: z.boolean() });
const foreshadowDeleteSchema = z.object({ id: idSchema });

const workflowSchemas = {
  "chapter.write": z.object({
    chapter_id: idSchema,
    style: z.string().max(200).optional(),
    instruction: z.string().max(4000).optional()
  }),
  "chapter.storyboard.generate": z.object({
    chapter_id: idSchema,
    userIntent: z.string().max(4000).optional(),
    method: z.string().max(200).optional()
  }),
  "chapter.review.run": z.object({ chapter_id: idSchema }),
  "chapter.review.auto_fix": z.object({
    chapter_id: idSchema,
    style: z.string().max(200).optional()
  })
} as const;

function parseWith<T>(schema: z.ZodType<T>, params: Record<string, unknown>): { ok: true; value: T } | { ok: false; error: string } {
  const parsed = schema.safeParse(params);
  if (parsed.success) return { ok: true, value: parsed.data };
  const msg = parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("；");
  return { ok: false, error: msg || "参数格式不正确" };
}

function workflowClientProblem(name: WorkflowName): string | null {
  if (!isWorkflowEnabled(name)) return `工作流「${name}」未启用`;
  try {
    const c = resolveClientFor(name);
    const r = c.ready();
    if (!r.ok) return r.reason || `工作流「${name}」模型未配置`;
  } catch (e) {
    return (e as Error).message || `工作流「${name}」模型未配置`;
  }
  return null;
}

function conflictProblem(storyId: string, kind: "writer" | "storyboard" | "story_review", chapterId: string): string | null {
  const c = findConflict({ kind, storyId, chapterId });
  return c ? `「${c.label}」正在进行中，请等待完成后再启动` : null;
}

function chapterLabel(c: { chapter_no: number; title?: string }): string {
  return `第 ${c.chapter_no} 章《${c.title || "未命名"}》`;
}

function volumeLabel(v: { vol_no: number; title?: string }): string {
  return `第 ${v.vol_no} 卷《${v.title || "未命名"}》`;
}

function short(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function prepareOne(ctx: Context, raw: RawAssistantAction, index: number): PreparedAssistantAction | string {
  const prefix = `第 ${index + 1} 个动作（${raw.type || "未命名"}）：`;
  const type = raw.type;
  const P = raw.params ?? {};
  const fail = (msg: string) => `${prefix}${msg}`;

  switch (type) {
    case "character.create": {
      const r = parseWith(characterCreateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      if (ctx.characterNames.has(p.name)) return fail(`已有同名角色《${p.name}》，请改用 character.update 修改已有角色，不要重复创建。`);
      for (const rel of p.relations_list ?? []) {
        if (rel.id === "" || !ctx.characterById.has(rel.id)) return fail(`关系目标角色 id 不存在：${rel.id}`);
      }
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `新增角色《${p.name}》` };
    }
    case "character.update": {
      const r = parseWith(characterUpdateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const target = ctx.characterById.get(p.id);
      if (!target) return fail(`角色不存在：${p.id}`);
      if (p.name && p.name !== target.name && ctx.characterNames.has(p.name)) return fail(`已有同名角色《${p.name}》，不能重名。`);
      for (const rel of p.relations_list ?? []) {
        if (!ctx.characterById.has(rel.id)) return fail(`关系目标角色 id 不存在：${rel.id}`);
        if (rel.id === p.id) return fail("角色不能建立指向自己的关系。");
      }
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `修改角色《${target.name}》` };
    }
    case "character.delete": {
      const r = parseWith(z.object({ id: idSchema }), P); if (!r.ok) return fail(r.error);
      const target = ctx.characterById.get(r.value.id);
      if (!target) return fail(`角色不存在：${r.value.id}`);
      return { type, params: r.value, kind: "mutation", destructive: true, summary: `删除角色《${target.name}》` };
    }
    case "storyline.create": {
      const r = parseWith(storylineCreateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      if (ctx.storylineByName.has(p.name)) return fail(`已有同名故事线《${p.name}》，请改用 storyline.update。`);
      for (const c of p.characters ?? []) if (!ctx.characterNames.has(c)) return fail(`角色不存在：${c}`);
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `新增故事线《${p.name}》` };
    }
    case "storyline.update": {
      const r = parseWith(storylineUpdateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const target = ctx.storylineById.get(p.id);
      if (!target) return fail(`故事线不存在：${p.id}`);
      if (p.name && p.name !== target.name && ctx.storylineByName.has(p.name)) return fail(`已有同名故事线《${p.name}》，不能重名。`);
      for (const c of p.characters ?? []) if (!ctx.characterNames.has(c)) return fail(`角色不存在：${c}`);
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `修改故事线《${target.name}》` };
    }
    case "storyline.delete": {
      const r = parseWith(z.object({ id: idSchema }), P); if (!r.ok) return fail(r.error);
      const target = ctx.storylineById.get(r.value.id);
      if (!target) return fail(`故事线不存在：${r.value.id}`);
      return { type, params: r.value, kind: "mutation", destructive: true, summary: `删除故事线《${target.name}》` };
    }
    case "foreshadow.create": {
      const r = parseWith(foreshadowCreateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const ch = ctx.chapterById.get(p.chapter_id);
      if (!ch) return fail(`章节不存在：${p.chapter_id}`);
      if (ch.chapter.locked) return fail("锁定章节只能参考，不能新增伏笔；请让用户先解除锁定。");
      if (p.resolved_chapter_id) {
        const rch = ctx.chapterById.get(p.resolved_chapter_id);
        if (!rch) return fail(`呼应章节不存在：${p.resolved_chapter_id}`);
        if (rch.chapter.locked) return fail("锁定章节只能参考，不能新增伏笔呼应；请让用户先解除锁定。");
      }
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `新增伏笔（${chapterLabel(ch.chapter)}）：${short(p.content, 60)}` };
    }
    case "foreshadow.update": {
      const r = parseWith(foreshadowUpdateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const entry = listForeshadows(ctx.storyId).find((e) => e.id === p.id);
      if (!entry) return fail(`伏笔不存在：${p.id}`);
      if (ctx.chapterById.get(entry.chapter_id)?.chapter.locked) return fail("锁定章节只能参考，不能修改其伏笔；请让用户先解除锁定。");
      return { type, params: p, kind: "mutation", destructive: false, summary: `修改伏笔：${short(p.content, 60)}` };
    }
    case "foreshadow.set_shelved": {
      const r = parseWith(foreshadowSetShelvedSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const entry = listForeshadows(ctx.storyId).find((e) => e.id === p.id);
      if (!entry) return fail(`伏笔不存在：${p.id}`);
      if (ctx.chapterById.get(entry.chapter_id)?.chapter.locked) return fail("锁定章节只能参考，不能修改其伏笔；请让用户先解除锁定。");
      if (p.shelved && entry.replies.length > 0) return fail("该伏笔已有呼应记录，不能搁置。");
      return { type, params: p, kind: "mutation", destructive: false, summary: `${p.shelved ? "搁置" : "恢复"}伏笔：${short(entry.content, 60)}` };
    }
    case "foreshadow.delete": {
      const r = parseWith(foreshadowDeleteSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const entry = listForeshadows(ctx.storyId).find((e) => e.id === p.id);
      if (!entry) return fail(`伏笔不存在：${p.id}`);
      if (ctx.chapterById.get(entry.chapter_id)?.chapter.locked) return fail("锁定章节只能参考，不能删除其伏笔；请让用户先解除锁定。");
      if (entry.shelved !== true || entry.replies.length > 0) return fail("只有「已搁置且无呼应」的伏笔可以删除；可先用 foreshadow.set_shelved 搁置。");
      return { type, params: p, kind: "mutation", destructive: true, summary: `删除伏笔：${short(entry.content, 60)}` };
    }
    case "volume.create": {
      const r = parseWith(volumeCreateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      if (ctx.story.architecture === "flow") return fail("整篇架构不支持分卷。");
      const chapterCount = p.chapters?.length ?? 0;
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `新增卷${p.title ? `《${p.title}》` : ""}${chapterCount ? `，并新增 ${chapterCount} 章` : ""}` };
    }
    case "volume.update": {
      const r = parseWith(volumeUpdateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const target = ctx.volumeById.get(p.id);
      if (!target) return fail(`卷不存在：${p.id}`);
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `修改${volumeLabel(target)}` };
    }
    case "volume.delete": {
      const r = parseWith(z.object({ id: idSchema }), P); if (!r.ok) return fail(r.error);
      const target = ctx.volumeById.get(r.value.id);
      if (!target) return fail(`卷不存在：${r.value.id}`);
      if (target.chapters.some((c) => c.locked)) return fail("该卷含有锁定章节，不能删除；请让用户先解除锁定。");
      return { type, params: r.value, kind: "mutation", destructive: true, summary: `删除${volumeLabel(target)}` };
    }
    case "chapter.create": {
      const r = parseWith(chapterCreateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      if (ctx.story.architecture === "flow") return fail("整篇架构不支持分章。");
      if (p.volume_id) {
        const v = ctx.volumeById.get(p.volume_id);
        if (!v) return fail(`卷不存在：${p.volume_id}`);
      }
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `新增章节《${p.title}》` };
    }
    case "chapter.update": {
      const r = parseWith(chapterUpdateSchema, P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const found = ctx.chapterById.get(p.id);
      if (!found) return fail(`章节不存在：${p.id}`);
      if (found.chapter.locked) return fail("锁定章节只能参考，不能修改；请让用户先解除锁定。");
      if (found.chapter.settings_locked) return fail("本章章设定已锁定，不能由 AI 修改章设定；请让用户在章设定里手动修改或先解除章设定锁。");
      for (const lid of p.lines ?? []) if (!ctx.storylineIds.has(lid)) return fail(`故事线不存在：${lid}`);
      return { type, params: p as unknown as Record<string, unknown>, kind: "mutation", destructive: false, summary: `修改${chapterLabel(found.chapter)}` };
    }
    case "chapter.delete": {
      const r = parseWith(z.object({ id: idSchema }), P); if (!r.ok) return fail(r.error);
      const found = ctx.chapterById.get(r.value.id);
      if (!found) return fail(`章节不存在：${r.value.id}`);
      if (found.chapter.locked) return fail("锁定章节只能参考，不能删除；请让用户先解除锁定。");
      return { type, params: r.value, kind: "mutation", destructive: true, summary: `删除${chapterLabel(found.chapter)}` };
    }
    case "chapter.write": {
      const r = parseWith(workflowSchemas["chapter.write"], P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const found = ctx.chapterById.get(p.chapter_id);
      if (!found) return fail(`章节不存在：${p.chapter_id}`);
      if (found.chapter.locked) return fail("锁定章节只能参考，不能启动成章；请让用户先解除锁定。");
      if (!isAiWritingEnabled()) return fail("AI 成文开关未开启，请让用户先在设置页打开。");
      const wf = workflowClientProblem("writer"); if (wf) return fail(wf);
      const conf = conflictProblem(ctx.storyId, "writer", p.chapter_id); if (conf) return fail(conf);
      const content = getChapterContent(p.chapter_id);
      const hasContent = Boolean(content?.user_version?.trim() || content?.ai_draft?.trim());
      if (!getStoryboard(p.chapter_id) && !found.chapter.plan?.events?.length && getPlotPoints(p.chapter_id).length === 0) {
        return fail("本章还没有分镜细纲/章纲/剧情点，不能启动成章；请先生成分镜细纲。");
      }
      return { type, params: p as unknown as Record<string, unknown>, kind: "workflow", destructive: hasContent, summary: `启动成章：${chapterLabel(found.chapter)}` };
    }
    case "chapter.storyboard.generate": {
      const r = parseWith(workflowSchemas["chapter.storyboard.generate"], P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const found = ctx.chapterById.get(p.chapter_id);
      if (!found) return fail(`章节不存在：${p.chapter_id}`);
      if (found.chapter.locked) return fail("锁定章节只能参考，不能生成分镜；请让用户先解除锁定。");
      if (!(found.chapter.summary || "").trim()) return fail("本章剧情概要为空，无法生成分镜。");
      const wf = workflowClientProblem("chapterOutline"); if (wf) return fail(wf);
      const conf = conflictProblem(ctx.storyId, "storyboard", p.chapter_id); if (conf) return fail(conf);
      const hasStoryboard = Boolean(getStoryboard(p.chapter_id));
      return { type, params: p as unknown as Record<string, unknown>, kind: "workflow", destructive: hasStoryboard, summary: `生成分镜细纲：${chapterLabel(found.chapter)}` };
    }
    case "chapter.review.run": {
      const r = parseWith(workflowSchemas["chapter.review.run"], P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const found = ctx.chapterById.get(p.chapter_id);
      if (!found) return fail(`章节不存在：${p.chapter_id}`);
      if (!(getChapterContent(p.chapter_id)?.user_version?.trim() || getChapterContent(p.chapter_id)?.ai_draft?.trim())) return fail("本章还没有正文，无法复核。");
      const wf = workflowClientProblem("polisher"); if (wf) return fail(wf);
      const conf = conflictProblem(ctx.storyId, "story_review", p.chapter_id); if (conf) return fail(conf);
      return { type, params: p, kind: "workflow", destructive: false, summary: `运行文字与剧情复核：${chapterLabel(found.chapter)}` };
    }
    case "chapter.review.auto_fix": {
      const r = parseWith(workflowSchemas["chapter.review.auto_fix"], P); if (!r.ok) return fail(r.error);
      const p = r.value;
      const found = ctx.chapterById.get(p.chapter_id);
      if (!found) return fail(`章节不存在：${p.chapter_id}`);
      if (found.chapter.locked) return fail("锁定章节只能参考，不能自动修订；请让用户先解除锁定。");
      if (!(getChapterContent(p.chapter_id)?.user_version?.trim() || getChapterContent(p.chapter_id)?.ai_draft?.trim())) return fail("本章还没有正文，无法自动修订。");
      const wf = workflowClientProblem("polisher"); if (wf) return fail(wf);
      const conf = conflictProblem(ctx.storyId, "story_review", p.chapter_id); if (conf) return fail(conf);
      return { type, params: p as unknown as Record<string, unknown>, kind: "workflow", destructive: true, summary: `自动复核修订：${chapterLabel(found.chapter)}` };
    }
    default:
      return fail("不支持的动作类型。只能使用系统提示词里列出的动作。");
  }
}

export function validateAssistantActions(storyId: string, rawActions: RawAssistantAction[]): AssistantActionValidation {
  if (rawActions.length > 30) {
    return { actions: [], errors: ["一次回复最多允许 30 个动作，请拆成多次指令。"] };
  }
  const ctx = buildContext(storyId);
  const errors: string[] = [];
  const actions: PreparedAssistantAction[] = [];
  rawActions.forEach((raw, i) => {
    const prepared = prepareOne(ctx, raw, i);
    if (typeof prepared === "string") errors.push(prepared);
    else actions.push(prepared);
  });
  const workflows = actions.filter((a) => a.kind === "workflow");
  if (workflows.length > 1) {
    errors.push("一次回复最多只能启动 1 个工作流；请让用户分批发送（多个成章请使用「批量成章」页面）。");
  }
  const hasMutation = actions.some((a) => a.kind === "mutation");
  if (hasMutation && ctx.lockBusy) {
    errors.push(`当前有 AI 任务正在运行：${ctx.lockBusy}。为避免写入冲突，请等任务结束后再让助手修改故事内容。`);
  }
  // 先执行内容修改，再启动工作流
  const ordered = [...actions.filter((a) => a.kind === "mutation"), ...actions.filter((a) => a.kind === "workflow")];
  return { actions: errors.length ? [] : ordered, errors };
}

function requireClient(name: WorkflowName) {
  if (!isWorkflowEnabled(name)) throw new Error(`工作流「${name}」未启用`);
  const client = resolveClientFor(name);
  const ready = client.ready();
  if (!ready.ok) throw new Error(ready.reason || `工作流「${name}」模型未配置`);
  return client;
}

function volumePatchFrom(p: Record<string, unknown>): Partial<VolumeRow> {
  const out: Partial<VolumeRow> = { ...(p as Partial<VolumeRow>) };
  delete (out as Record<string, unknown>).id;
  delete (out as Record<string, unknown>).chapters;
  return out;
}

async function runOne(ctx: Context, action: PreparedAssistantAction): Promise<AssistantActionOutcome> {
  const { type, params } = action;
  try {
    if (type === "character.create") {
      const c = createCharacter(ctx.storyId, params as never);
      return { type, summary: action.summary, status: "ok", result: `id=${c.id}` };
    }
    if (type === "character.update") {
      const id = String(params.id);
      const patch = { ...params } as Record<string, unknown>;
      delete patch.id;
      const c = updateCharacter(id, patch as never);
      if (!c) throw new Error("角色更新失败");
      return { type, summary: action.summary, status: "ok", result: `id=${c.id}` };
    }
    if (type === "character.delete") {
      if (!deleteCharacter(String(params.id))) throw new Error("角色删除失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "storyline.create") {
      const s = addStoryline(ctx.storyId, params as never);
      return { type, summary: action.summary, status: "ok", result: `id=${s.id}` };
    }
    if (type === "storyline.update") {
      const id = String(params.id);
      const patch = { ...params } as Record<string, unknown>;
      delete patch.id;
      const s = updateStoryline(ctx.storyId, id, patch as never);
      if (!s) throw new Error("故事线更新失败");
      return { type, summary: action.summary, status: "ok", result: `id=${s.id}` };
    }
    if (type === "storyline.delete") {
      if (!deleteStoryline(ctx.storyId, String(params.id))) throw new Error("故事线删除失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "foreshadow.create") {
      const ok = addImportedForeshadow(ctx.storyId, {
        chapterId: String(params.chapter_id),
        content: String(params.content),
        resolvedChapterId: typeof params.resolved_chapter_id === "string" ? params.resolved_chapter_id : null
      });
      if (!ok) throw new Error("伏笔创建失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "foreshadow.update") {
      const r = updateForeshadowContent(String(params.id), String(params.content));
      if (!r.ok) throw new Error(r.reason || "伏笔修改失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "foreshadow.set_shelved") {
      if (!setShelved(String(params.id), Boolean(params.shelved))) throw new Error("伏笔状态更新失败（可能已有呼应，不能搁置）");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "foreshadow.delete") {
      const r = deleteEntry(String(params.id));
      if (!r.ok) throw new Error(r.reason || "伏笔删除失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "volume.create") {
      const raw = { ...params } as Record<string, unknown>;
      const chapters = Array.isArray(raw.chapters) ? raw.chapters as Record<string, unknown>[] : [];
      delete raw.chapters;
      const title = typeof raw.title === "string" ? raw.title : "";
      const vol = addManualVolume(ctx.storyId, { title });
      if (!vol) throw new Error("卷创建失败");
      const patch = volumePatchFrom(raw);
      if (Object.keys(patch).length) updateVolume(vol.id, patch);
      let added = 0;
      for (const chRaw of chapters) {
        const { volume_id: _ignored, ...rest } = chRaw;
        void _ignored;
        const ch = await addManualChapter(ctx.storyId, { ...rest, volumeId: vol.id } as Parameters<typeof addManualChapter>[1]);
        if (!ch) throw new Error(`卷已创建，但章节《${String(rest.title ?? "")}》创建失败`);
        added += 1;
      }
      return { type, summary: action.summary, status: "ok", result: `id=${vol.id}${added ? `，新增 ${added} 章` : ""}` };
    }
    if (type === "volume.update") {
      const id = String(params.id);
      const patch = volumePatchFrom(params);
      const vol = updateVolume(id, patch);
      if (!vol) throw new Error("卷更新失败");
      return { type, summary: action.summary, status: "ok", result: `id=${vol.id}` };
    }
    if (type === "volume.delete") {
      const vol = ctx.volumeById.get(String(params.id));
      if (!vol) throw new Error("卷不存在");
      if (vol.chapters.some((c) => c.locked)) throw new Error("该卷含有锁定章节，不能删除");
      if (!deleteVolume(vol.id)) throw new Error("卷删除失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "chapter.create") {
      const raw = { ...params } as Record<string, unknown>;
      const volumeId = typeof raw.volume_id === "string" ? raw.volume_id : undefined;
      delete raw.volume_id;
      const ch = await addManualChapter(ctx.storyId, { ...raw, volumeId } as Parameters<typeof addManualChapter>[1]);
      if (!ch) throw new Error("章节创建失败");
      return { type, summary: action.summary, status: "ok", result: `id=${ch.id}，第 ${ch.chapter_no} 章` };
    }
    if (type === "chapter.update") {
      const id = String(params.id);
      const cur = ctx.chapterById.get(id)?.chapter;
      if (cur?.settings_locked) throw new Error("本章章设定已锁定，不能由 AI 修改；请在章设定里手动修改或先解除锁定");
      const patch = { ...params } as Record<string, unknown>;
      delete patch.id;
      const ch = updateChapter(id, patch as never);
      if (!ch) throw new Error("章节更新失败");
      return { type, summary: action.summary, status: "ok", result: `id=${ch.id}` };
    }
    if (type === "chapter.delete") {
      const ch = ctx.chapterById.get(String(params.id))?.chapter;
      if (!ch) throw new Error("章节不存在");
      if (ch.locked) throw new Error("锁定章节不能删除");
      if (!deleteChapter(ch.id)) throw new Error("章节删除失败");
      return { type, summary: action.summary, status: "ok" };
    }
    if (type === "chapter.write") {
      const ch = ctx.chapterById.get(String(params.chapter_id))?.chapter;
      if (!ch) throw new Error("章节不存在");
      const client = requireClient("writer");
      const started = startChapterWriteRun(client, ch.id, {
        style: typeof params.style === "string" ? params.style : undefined,
        instruction: typeof params.instruction === "string" ? params.instruction : undefined
      });
      return { type, summary: action.summary, status: "ok", result: `已启动（jobId=${started.jobId}）` };
    }
    if (type === "chapter.storyboard.generate") {
      const ch = ctx.chapterById.get(String(params.chapter_id))?.chapter;
      if (!ch) throw new Error("章节不存在");
      const client = requireClient("chapterOutline");
      const launched = launchJob(
        {
          kind: "storyboard",
          storyId: ctx.storyId,
          chapterId: ch.id,
          label: `生成第 ${ch.chapter_no} 章《${ch.title || "未命名"}》分镜细纲`,
          workflow: "chapterOutline",
          model: client.model
        },
        (_u, signal) => generateStoryboard(client, ch.id, {
          userIntent: typeof params.userIntent === "string" ? params.userIntent : undefined,
          method: typeof params.method === "string" ? params.method : undefined,
          signal
        })
      );
      void launched.promise.catch((e) => console.error("[assistant] 分镜任务失败:", (e as Error).message));
      return { type, summary: action.summary, status: "ok", result: `已启动（jobId=${launched.job.id}）` };
    }
    if (type === "chapter.review.run") {
      const ch = ctx.chapterById.get(String(params.chapter_id))?.chapter;
      if (!ch) throw new Error("章节不存在");
      const client = requireClient("polisher");
      clearPendingAI(ch.id, "review_revision");
      const launched = launchJob(
        {
          kind: "story_review",
          storyId: ctx.storyId,
          chapterId: ch.id,
          label: `文字与剧情复核 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
          workflow: "polisher",
          model: client.model
        },
        (_u, signal) => runStoryReview(client, ch.id, signal)
      );
      void launched.promise.catch((e) => console.error("[assistant] 复核任务失败:", (e as Error).message));
      return { type, summary: action.summary, status: "ok", result: `已启动（jobId=${launched.job.id}）` };
    }
    if (type === "chapter.review.auto_fix") {
      const ch = ctx.chapterById.get(String(params.chapter_id))?.chapter;
      if (!ch) throw new Error("章节不存在");
      const client = requireClient("polisher");
      clearPendingAI(ch.id, "review_revision");
      const launched = launchJob(
        {
          kind: "story_review",
          action: "auto_fix",
          storyId: ctx.storyId,
          chapterId: ch.id,
          label: `自动复核修订 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
          workflow: "polisher",
          model: client.model
        },
        (update, signal) => runStoryReviewAuto(client, ch.id, {
          signal,
          style: typeof params.style === "string" ? params.style : undefined,
          onProgress: (p) => update({ label: p.label })
        })
      );
      void launched.promise.catch((e) => console.error("[assistant] 自动修订任务失败:", (e as Error).message));
      return { type, summary: action.summary, status: "ok", result: `已启动（jobId=${launched.job.id}）` };
    }
    throw new Error("不支持的动作类型");
  } catch (e) {
    return { type, summary: action.summary, status: "error", error: (e as Error).message || "执行失败" };
  }
}

export async function executePreparedActions(storyId: string, actions: PreparedAssistantAction[]): Promise<AssistantActionOutcome[]> {
  const ctx = buildContext(storyId);
  const ordered = [...actions.filter((a) => a.kind === "mutation"), ...actions.filter((a) => a.kind === "workflow")];
  const results: AssistantActionOutcome[] = [];
  for (const action of ordered) results.push(await runOne(ctx, action));
  return results;
}
