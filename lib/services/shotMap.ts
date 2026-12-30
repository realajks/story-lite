import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { AIClient } from "../ai/client.js";
import { getChapter } from "./outline.js";
import { getChapterContent } from "./content.js";
import { splitParagraphs } from "../review/stats.js";
import { chapterDirById, readJSON, storyDir, withWriteLock, writeJSON } from "./storage.js";
import {
  getStoryboard,
  type Storyboard,
  type StoryboardHighlightCriterion,
  type StoryboardHighlightRole
} from "./storyboard.js";

/**
 * 成章正文 → 分镜的段落归属映射。
 *
 * 这份映射只做“段落属于哪一镜”的判断，不决定重头戏角色。
 * 颜色/角色从当前分镜的 highlight_role 查；所以作者只改主/副角色时不需要重新映射。
 * 录入的映射不含 highlight_role；映射提示也不传角色，避免模型为了让重头戏“更像重头戏”而偏置。
 */

export interface ShotMapRange {
  shot_id: string;
  /** 0-based，闭区间 */
  from: number;
  to: number;
}

export interface ShotMap {
  schema_version: 1;
  chapter_id: string;
  content_hash: string;
  shot_structure_hash: string;
  generated_at: number;
  model?: string;
  ranges: ShotMapRange[];
  /** 映射时对应的段落原文，用于正文改动后的重新对齐；新增字段，旧 map 可能没有。 */
  paragraphs?: string[];
  rebased_at?: number;
}

export interface ShotMapRangeView extends ShotMapRange {
  seq: number;
  title: string;
  role: StoryboardHighlightRole;
  reason: string;
  criteria: StoryboardHighlightCriterion[];
}

export type ShotMapReason = "ready" | "stale" | "no_map" | "no_content" | "no_storyboard" | "no_highlight";

export interface ShotMapView {
  map: ShotMap | null;
  ranges: ShotMapRangeView[];
  stale: boolean;
  paragraph_count: number;
  can_generate: boolean;
  reason: ShotMapReason;
}

const MAP_FILE = "shot-map.json";
const inflight = new Map<string, Promise<ShotMapView>>();

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function mapFileForChapter(chapterId: string): string | null {
  const chapter = getChapter(chapterId);
  if (!chapter) return null;
  const dir = storyDir(chapter.story_id);
  if (!dir) return null;
  const cDir = chapterDirById(dir, chapterId);
  return cDir ? path.join(cDir, MAP_FILE) : null;
}

function paragraphSnapshot(chapterId: string): { paragraphs: string[]; hash: string } {
  const view = getChapterContent(chapterId);
  const html = (view?.user_version || view?.ai_draft || "") ?? "";
  const paragraphs = splitParagraphs(html);
  return { paragraphs, hash: sha256(JSON.stringify(paragraphs)) };
}

function hasHighlight(sb: Storyboard): boolean {
  return sb.shots.some((s) => s.highlight_role === "main" || s.highlight_role === "secondary");
}

function shotStructureHash(sb: Storyboard): string {
  return sha256(JSON.stringify(sb.shots.map((s) => ({
    id: s.id,
    seq: s.seq,
    title: s.title,
    where: s.where,
    time: s.time,
    cast: s.cast.map((c) => c.name),
    conflict_action: s.conflict_action,
    reveals: s.reveals.map((r) => r.fact),
    value: s.value,
    word_budget: s.word_budget
  }))));
}

function parseShotMap(raw: unknown): ShotMap | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.schema_version !== 1 || typeof o.chapter_id !== "string") return null;
  if (typeof o.content_hash !== "string" || typeof o.shot_structure_hash !== "string") return null;
  const ranges: ShotMapRange[] = [];
  if (Array.isArray(o.ranges)) {
    for (const item of o.ranges) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.shot_id !== "string") continue;
      const from = Number(r.from);
      const to = Number(r.to);
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
      ranges.push({ shot_id: r.shot_id, from: Math.max(0, Math.floor(from)), to: Math.max(0, Math.floor(to)) });
    }
  }
  if (!ranges.length) return null;
  const paragraphs = Array.isArray(o.paragraphs)
    ? o.paragraphs.filter((x): x is string => typeof x === "string")
    : undefined;
  return {
    schema_version: 1,
    chapter_id: o.chapter_id,
    content_hash: o.content_hash,
    shot_structure_hash: o.shot_structure_hash,
    generated_at: typeof o.generated_at === "number" ? o.generated_at : 0,
    ...(typeof o.model === "string" && o.model ? { model: o.model } : {}),
    ranges,
    ...(paragraphs?.length ? { paragraphs } : {}),
    ...(typeof o.rebased_at === "number" ? { rebased_at: o.rebased_at } : {})
  };
}

function readMap(chapterId: string): ShotMap | null {
  const file = mapFileForChapter(chapterId);
  if (!file || !fs.existsSync(file)) return null;
  return parseShotMap(readJSON<unknown>(file, null));
}

function resolveRanges(sb: Storyboard, ranges: ShotMapRange[]): ShotMapRangeView[] {
  const byId = new Map(sb.shots.map((s) => [s.id, s]));
  const out: ShotMapRangeView[] = [];
  for (const r of ranges) {
    const s = byId.get(r.shot_id);
    if (!s) continue;
    out.push({
      ...r,
      seq: s.seq,
      title: s.title,
      role: s.highlight_role,
      reason: s.highlight_reason,
      criteria: [...s.highlight_criteria]
    });
  }
  return out;
}

/** 段落二元组相似度（与润色对照的段落对齐思路一致，中文按字切）。 */
function bigramSet(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) hit += 1;
  return (2 * hit) / (a.size + b.size);
}

function similarity(a: string, b: string, aSet?: Set<string>, bSet?: Set<string>): number {
  if (!a || !b) return 0;
  const max = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < max && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const edge = (pre + suf) / Math.max(a.length, b.length);
  return Math.max(edge, dice(aSet ?? bigramSet(a), bSet ?? bigramSet(b)));
}

type AlignOp =
  | { op: "pair"; ai: number; bi: number; changed: boolean }
  | { op: "del"; ai: number }
  | { op: "ins"; bi: number };

const ALIGN_GAP_COST = 0.45;
const ALIGN_MIN_PAIR_SIM = 0.35;

function alignParagraphs(a: string[], b: string[]): AlignOp[] {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Float64Array((n + 1) * (m + 1));
  const choice = new Uint8Array((n + 1) * (m + 1));
  const aSets = a.map(bigramSet);
  const bSets = b.map(bigramSet);
  for (let i = n; i >= 0; i -= 1) {
    for (let j = m; j >= 0; j -= 1) {
      if (i === n && j === m) continue;
      let best = -Infinity;
      let pick = 0;
      if (i < n && j < m) {
        const sim = similarity(a[i], b[j], aSets[i], bSets[j]);
        if (sim >= ALIGN_MIN_PAIR_SIM) {
          const v = sim - 0.4 + dp[(i + 1) * w + (j + 1)];
          if (v > best) { best = v; pick = 1; }
        }
      }
      if (i < n) {
        const v = dp[(i + 1) * w + j] - ALIGN_GAP_COST;
        if (v > best) { best = v; pick = 2; }
      }
      if (j < m) {
        const v = dp[i * w + (j + 1)] - ALIGN_GAP_COST;
        if (v > best) { best = v; pick = 3; }
      }
      dp[i * w + j] = best;
      choice[i * w + j] = pick;
    }
  }
  const ops: AlignOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const pick = choice[i * w + j];
    if (pick === 1) {
      ops.push({ op: "pair", ai: i, bi: j, changed: a[i] !== b[j] });
      i += 1;
      j += 1;
    } else if (pick === 2) {
      ops.push({ op: "del", ai: i });
      i += 1;
    } else if (pick === 3) {
      ops.push({ op: "ins", bi: j });
      j += 1;
    } else {
      break;
    }
  }
  return ops;
}

/**
 * 正文改动后尝试把旧区间重新落到新段落上：
 * 段落对齐（原文↔新文）→ 新段落继承所属镜头；新增段落并入相邻区间；压缩回连续区间。
 * 对齐失败（例如正文几乎整体换掉）返回 null，让调用方走重新映射。
 */
function rebaseRanges(
  oldParagraphs: string[],
  newParagraphs: string[],
  oldRanges: ShotMapRange[]
): ShotMapRange[] | null {
  if (!oldParagraphs.length || !newParagraphs.length) return null;
  const oldOwner: string[] = new Array(oldParagraphs.length).fill("");
  for (const r of oldRanges) {
    const from = Math.max(0, Math.min(oldParagraphs.length - 1, r.from));
    const to = Math.max(0, Math.min(oldParagraphs.length - 1, r.to));
    for (let i = from; i <= to; i += 1) oldOwner[i] = r.shot_id;
  }
  if (!oldOwner.some(Boolean)) return null;
  const ops = alignParagraphs(oldParagraphs, newParagraphs);
  const newOwner: string[] = new Array(newParagraphs.length).fill("");
  let paired = 0;
  for (const op of ops) {
    if (op.op === "pair") {
      paired += 1;
      if (oldOwner[op.ai]) newOwner[op.bi] = oldOwner[op.ai];
    }
  }
  if (!paired) return null;
  let prev = "";
  for (let i = 0; i < newOwner.length; i += 1) {
    if (newOwner[i]) prev = newOwner[i];
    else if (prev) newOwner[i] = prev;
  }
  let next = "";
  for (let i = newOwner.length - 1; i >= 0; i -= 1) {
    if (newOwner[i]) next = newOwner[i];
    else if (next) newOwner[i] = next;
  }
  if (!newOwner.some(Boolean)) return null;
  const out: ShotMapRange[] = [];
  for (let i = 0; i < newOwner.length; ) {
    const id = newOwner[i];
    let j = i;
    while (j + 1 < newOwner.length && newOwner[j + 1] === id) j += 1;
    out.push({ shot_id: id, from: i, to: j });
    i = j + 1;
  }
  return out;
}

function viewFor(chapterId: string): {
  view: ShotMapView;
  sb: Storyboard | null;
  paragraphs: string[];
  parHash: string;
  rawMap: ShotMap | null;
  shotHash: string;
} {
  const { paragraphs, hash } = paragraphSnapshot(chapterId);
  const sb = getStoryboard(chapterId);
  const map = readMap(chapterId);
  const shotHash = sb ? shotStructureHash(sb) : "";
  const valid = Boolean(map && sb && map.content_hash === hash && map.shot_structure_hash === shotHash);
  const stale = Boolean(map && !valid);
  const hasContent = paragraphs.length > 0;
  const hl = Boolean(sb && hasHighlight(sb));
  let reason: ShotMapReason;
  if (!hasContent) reason = "no_content";
  else if (!sb) reason = "no_storyboard";
  else if (!hl) reason = "no_highlight";
  else if (!map) reason = "no_map";
  else if (!valid) reason = "stale";
  else reason = "ready";
  const view: ShotMapView = {
    map: valid ? map : null,
    ranges: valid && map && sb ? resolveRanges(sb, map.ranges) : [],
    stale,
    paragraph_count: paragraphs.length,
    can_generate: hasContent && Boolean(sb) && hl && !valid,
    reason
  };
  return { view, sb, paragraphs, parHash: hash, rawMap: map, shotHash };
}

/**
 * 读取当前映射。
 * - 映射有效但旧文件没有 paragraphs：补存一次，供下次正文改动时对齐；
 * - 正文改了但镜头结构没改：先按旧段落↔新段落对齐重落区间（不再调用 AI），成功即更新 map；
 * - 镜头结构变了/对不齐：返回 stale，由调用方决定重新映射。
 */
export async function getShotMapView(chapterId: string): Promise<ShotMapView> {
  const info = viewFor(chapterId);
  const { view, sb, paragraphs, parHash, rawMap, shotHash } = info;
  if (!sb || !rawMap) return view;
  const file = mapFileForChapter(chapterId);

  if (view.map && !rawMap.paragraphs?.length && file) {
    const migrated: ShotMap = { ...rawMap, paragraphs };
    await withWriteLock(() => writeJSON(file, migrated));
    view.map = migrated;
    return view;
  }

  if (view.stale && rawMap.paragraphs?.length && rawMap.shot_structure_hash === shotHash && file) {
    const ranges = rebaseRanges(rawMap.paragraphs, paragraphs, rawMap.ranges);
    if (ranges) {
      const rebased: ShotMap = {
        ...rawMap,
        content_hash: parHash,
        paragraphs,
        ranges,
        rebased_at: Date.now()
      };
      await withWriteLock(() => writeJSON(file, rebased));
      return viewFor(chapterId).view;
    }
  }
  return view;
}

function normalizeAssignments(raw: unknown, sb: Storyboard, paragraphCount: number): ShotMapRange[] {
  const validIds = new Set(sb.shots.map((s) => s.id));
  const obj = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const rawAssign = Array.isArray(obj.assign) ? obj.assign : [];
  const ranges = rawAssign
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const a = item as Record<string, unknown>;
      const shot_id = typeof a.shot_id === "string" ? a.shot_id : "";
      const from = Number(a.from);
      const to = Number(a.to);
      if (!validIds.has(shot_id) || !Number.isFinite(from) || !Number.isFinite(to)) return null;
      return {
        shot_id,
        from: Math.max(0, Math.min(paragraphCount - 1, Math.floor(from))),
        to: Math.max(0, Math.min(paragraphCount - 1, Math.floor(to)))
      };
    })
    .filter((x): x is ShotMapRange => Boolean(x && x.from <= x.to))
    .sort((a, b) => a.from - b.from);
  if (!ranges.length) throw new Error("段落映射模型没有返回有效的分镜区间");

  const owner: string[] = new Array(paragraphCount).fill("");
  let cur = 0;
  for (const r of ranges) {
    const start = Math.max(cur, r.from);
    for (let j = cur; j < start; j += 1) owner[j] = r.shot_id;
    for (let j = start; j <= r.to; j += 1) owner[j] = r.shot_id;
    cur = Math.max(cur, r.to + 1);
  }
  const lastId = ranges[ranges.length - 1].shot_id;
  for (let j = cur; j < paragraphCount; j += 1) owner[j] = lastId;
  let prev = ranges[0].shot_id;
  for (let i = 0; i < paragraphCount; i += 1) {
    if (owner[i]) prev = owner[i];
    else owner[i] = prev;
  }
  const out: ShotMapRange[] = [];
  for (let i = 0; i < paragraphCount; ) {
    const id = owner[i];
    let j = i;
    while (j + 1 < paragraphCount && owner[j + 1] === id) j += 1;
    out.push({ shot_id: id, from: i, to: j });
    i = j + 1;
  }
  return out;
}

function buildMappingPrompt(sb: Storyboard, paragraphs: string[]): { system: string; user: string } {
  const shots = sb.shots.map((s) => {
    const cast = s.cast.map((c) => c.name).join("、");
    const reveals = s.reveals.map((r) => r.fact).join("；");
    return [
      `[${s.seq}] id=${s.id}`,
      `标题：${s.title}`,
      `地点：${s.where}`,
      cast ? `人物：${cast}` : "",
      `事件链：${s.conflict_action}`,
      `价值：${s.value.from} → ${s.value.to}`,
      reveals ? `信息：${reveals}` : "",
      s.texture_goal ? `质感目标：${s.texture_goal}` : "",
      `预算：${s.word_budget} 字`
    ].filter(Boolean).join(" ｜ ").slice(0, 900);
  }).join("\n");
  const paras = paragraphs.map((p, i) => `[${i}] ${p.slice(0, 120)}`).join("\n");
  const user = `分镜（按章内顺序；id 是唯一标识）：
${shots}

正文段落（按出现顺序编号，下标从 0 开始；只显示开头预览）：
${paras}

请把上面全部 ${paragraphs.length} 个正文段落归属到上面的分镜，输出 JSON：
{"assign":[{"shot_id":"分镜 id","from":起始段落下标,"to":结束段落下标}]}

要求：
- from/to 是闭区间；各区间按 from 升序、互不重叠、尽量连续；覆盖全部段落。
- 一个段落只能归给一个分镜；不要新增、改写、评价或补写正文。
- 只使用上面列出的 shot_id；不要输出 JSON 之外的文字。`;
  return {
    system: "你是小说编辑助手，只负责判断已写好的正文段落分别属于哪个分镜。不要改写、评价或补写正文。",
    user
  };
}

/** 生成/重新生成段落映射；映射模型与写作模型分开，固定走 chapterOutline。 */
export async function generateShotMap(
  chapterId: string,
  client: AIClient,
  opts?: { force?: boolean; signal?: AbortSignal }
): Promise<ShotMapView> {
  if (inflight.has(chapterId)) return inflight.get(chapterId) as Promise<ShotMapView>;
  const task = (async () => {
    const { view, sb, paragraphs, parHash } = viewFor(chapterId);
    if (!sb || paragraphs.length === 0) return view;
    if (!hasHighlight(sb)) return view;
    if (view.map && !view.stale && !opts?.force) return view;

    const prompt = buildMappingPrompt(sb, paragraphs);
    const raw = await client.chatJSON<unknown>(
      [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ],
      { temperature: 0.1, maxTokens: 4096, signal: opts?.signal }
    );
    const ranges = normalizeAssignments(raw, sb, paragraphs.length);
    const map: ShotMap = {
      schema_version: 1,
      chapter_id: chapterId,
      content_hash: parHash,
      shot_structure_hash: shotStructureHash(sb),
      generated_at: Date.now(),
      ...(client.model ? { model: client.model } : {}),
      ranges,
      paragraphs
    };
    const file = mapFileForChapter(chapterId);
    if (!file) throw new Error("找不到章节目录");
    await withWriteLock(() => writeJSON(file, map));
    return await getShotMapView(chapterId);
  })();
  inflight.set(chapterId, task);
  try {
    return await task;
  } finally {
    inflight.delete(chapterId);
  }
}
