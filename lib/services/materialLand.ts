import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON } from "./storage.js";
import { uid } from "../db/index.js";
import { getStory, saveStoryInternal } from "./story.js";
import { readAnalysis, buildUnitBodies, type AnalysisState } from "./materialAnalysis.js";
import { listCharacters, createCharacter } from "./characters.js";
import { saveChapterContent, backupContentFile, getChapterContent, htmlFromPlain } from "./content.js";
import { setDetailRowsFromImport } from "./detail.js";
import { addImportedForeshadow } from "./foreshadow.js";
import { getVolumes, getVolume } from "./outline.js";
import { listChapterDirs } from "./storage.js";

export interface LandResult {
  chaptersCreated: number;
  contentSaved: number;
  charactersAdded: number;
  flowPoints: number;
  foreshadowsAdded: number;
  notes: string[];
}

/**
 * B4 落库：把分析结果按架构落到主数据。
 * - 卷/章、单一章节：正文逐"单元/章"建章写入 content.user_version（=你的已定稿，仍可润色修改）
 * - 整篇：正文合并进隐藏全文章；faithful 模式另把剧情点链写入其细纲
 * - 角色/故事信息（仅填空）/伏笔（faithful 且能定位埋设章）/分析摘要→extra.material_analysis
 */
export async function landAnalysis(storyId: string): Promise<LandResult> {
  const state = readAnalysis(storyId) as AnalysisState | null;
  if (!state || state.status !== "done" || !state.global) {
    throw new Error("请先完成分析（分析状态未就绪）");
  }
  const story = getStory(storyId);
  if (!story) throw new Error("故事不存在");
  const global = state.global;
  const notes: string[] = [];
  const res: LandResult = { chaptersCreated: 0, contentSaved: 0, charactersAdded: 0, flowPoints: 0, foreshadowsAdded: 0, notes };

  const okUnits = state.units.filter((u) => u.status === "ok");
  if (okUnits.length === 0) throw new Error("没有可落库的分析单元（请检查分析结果）");

  // ---- 正文落章 ----
  const dir = storyDir(storyId);
  if (!dir) throw new Error("故事目录不存在");
  const bodies = buildUnitBodies(storyId);
  const arch = story.architecture ?? "volumes";
  const createdIds: string[] = [];

  if (arch === "flow") {
    // 全文章（创建故事时已建）合并全部正文
    const vols = getVolumes(storyId);
    const ch = vols[0]?.chapters[0];
    if (!ch) throw new Error("整篇架构缺少全文文档章节");
    const full = htmlFromPlain(bodies.map((b) => b.body).join("\n\n"));
    if (full) saveChapterContent(ch.id, full);
    res.contentSaved = 1;
    if (state.mode === "faithful") {
      const points = okUnits.flatMap((u) => u.plot_points.map((p) => ({ function: p.function, summary: p.summary, word_estimate: p.word_estimate })));
      res.flowPoints = setDetailRowsFromImport(storyId, ch.id, points);
    }
    createdIds.push(ch.id);
  } else {
    // 卷/章 与 单一章节：按材料里解析出的 卷号/章号 归位；匹配到已有章 → 直接写入其 user_version；无编号 → 追加新章
    const volumes = getVolumes(storyId);
    const ensureVolume = (volNo: number | undefined): { id: string; dir: string } => {
      let v = volumes.find((x) => x.vol_no === volNo);
      if (!v && volNo === undefined && volumes.length > 0) v = volumes[0];
      if (!v) {
        const no = volNo ?? (volumes.length ? Math.max(...volumes.map((x) => x.vol_no)) + 1 : 1);
        const nid = uid("vol");
        const ndir = path.join(dir, `卷${no}`);
        fs.mkdirSync(ndir, { recursive: true });
        writeJSON(path.join(ndir, "volume.json"), {
          id: nid, story_id: storyId, vol_no: no, title: "", chapter_from: 1, chapter_to: 0,
          theme: "", summary: "", status: "draft", created_at: Date.now(), updated_at: Date.now()
        });
        notes.push(`已新建卷${no}承载导入章节`);
        volumes.push({ id: nid, story_id: storyId, vol_no: no, title: "", chapter_from: 1, chapter_to: 0, theme: "", summary: "", status: "draft", created_at: Date.now(), updated_at: Date.now(), chapters: [] } as never);
        return { id: nid, dir: ndir };
      }
      return { id: v.id, dir: path.join(dir, `卷${v.vol_no}`) };
    };
    const touched: Record<string, number> = {};
    for (const b of bodies) {
      const vol = ensureVolume(b.volNo);
      const cur = getVolume(vol.id);
      const chs = cur?.chapters ?? [];
      let target = b.chNo !== undefined ? chs.find((c) => c.chapter_no === b.chNo) : undefined;
      const t = Date.now();
      let cid: string;
      let chNo: number;
      if (target) {
        cid = target.id;
        chNo = target.chapter_no;
        res.chaptersCreated += 0;
      } else {
        cid = uid("ch");
        chNo = b.chNo ?? (chs.reduce((m, c) => Math.max(m, c.chapter_no), 0) + 1);
        const unit = okUnits.find((u) => u.title === b.title) ?? okUnits.find((u) => u.no === b.no);
        writeJSON(path.join(vol.dir, `第${chNo}章`, "chapter.json"), {
          id: cid, story_id: storyId, volume_id: vol.id, chapter_no: chNo,
          title: b.title || `第${chNo}章`, attributes: [], summary: unit?.summary ?? "",
          word_target: 0, status: "draft", created_at: t, updated_at: t
        });
        res.chaptersCreated += 1;
      }
      // 直写正文 = 你的已写正文（user_version）；目标已有正文先留档再写
      const body = htmlFromPlain(b.body || "");
      if (body) {
        const existing = getChapterContentSafe(cid);
        if (existing && existing.user_version) backupContentFile(cid);
        saveChapterContent(cid, body);
        res.contentSaved += 1;
      }
      touched[vol.dir] = Math.max(touched[vol.dir] ?? 0, chNo);
      createdIds.push(cid);
    }
    for (const [vdir, maxNo] of Object.entries(touched)) {
      const mp = path.join(vdir, "volume.json");
      const meta = JSON.parse(fs.readFileSync(mp, "utf-8") || "{}");
      meta.chapter_to = Math.max(meta.chapter_to ?? 0, maxNo);
      meta.updated_at = Date.now();
      writeJSON(mp, meta);
    }
  }

  // ---- 角色 ----
  for (const c of global.characters ?? []) {
    const name = (c.name ?? "").trim();
    if (!name) continue;
    const exist = listCharacters(storyId).some((x) => x.name === name);
    if (exist) continue;
    createCharacter(storyId, {
      name, role: c.role ?? "", profile: c.profile ?? "", notes: ""
    });
    res.charactersAdded += 1;
  }

  // ---- 伏笔（faithful 且能定位到章）----
  if (state.mode === "faithful" && Array.isArray(global.foreshadows)) {
    const byNo = new Map<number, string>();
    createdIds.forEach((id, i) => byNo.set(i + 1, id));
    for (const f of global.foreshadows) {
      const text = (f.text ?? "").trim();
      if (!text) continue;
      const seededId = typeof f.seeded_unit === "number" ? byNo.get(f.seeded_unit) : null;
      const resolvedId = typeof f.resolved_unit === "number" ? byNo.get(f.resolved_unit) : null;
      if (!seededId && !resolvedId) {
        notes.push(`伏笔「${text.slice(0, 30)}」未能定位到章，已跳过（可在分析结果中查看）`);
        continue;
      }
      if (seededId && addImportedForeshadow(storyId, { chapterId: seededId, content: text, resolvedChapterId: resolvedId })) {
        res.foreshadowsAdded += 1;
      } else if (resolvedId) {
        notes.push(`伏笔「${text.slice(0, 30)}」无埋设章，已跳过`);
      }
    }
  }

  // ---- 故事信息（仅填空）+ 分析摘要 ----
  const patch: Record<string, unknown> = {};
  if (!story.core_idea && global.core_idea) patch.core_idea = global.core_idea;
  if (!story.genre && global.genre_suggestion) patch.genre = global.genre_suggestion;
  const extra = { ...(story.extra ?? {}) };
  extra.material_analysis = {
    mode: state.mode,
    core_idea: global.core_idea ?? "",
    structure_note: global.structure_note ?? "",
    style_notes: global.style_notes ?? "",
    open_hooks: global.open_hooks ?? [],
    foreshadows: global.foreshadows ?? [],
    analyzed_at: state.updated_at
  };
  patch.extra = extra;
  await saveStoryInternal({ ...story, ...patch, updated_at: Date.now() });

  if (!Array.isArray(state.units) || state.units.length === 0) notes.push("注意：未生成卷/章元数据与细纲（材料为整篇且未做 faithful 剧情点分析）");
  return res;
}



function getChapterContentSafe(cid: string): { user_version: string } | null {
  try { return getChapterContent(cid); } catch { return null; }
}
