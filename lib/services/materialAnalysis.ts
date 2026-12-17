import fs from "node:fs";
import path from "node:path";
import { storyDir, writeJSON, readJSON, ensureDir } from "./storage.js";
import { listMaterials, getMaterialText, findChapterMarkers, parseTitleLocation, type MaterialFile } from "./materials.js";
import { getFeatureMaxTokens, getFeatureTemperature, resolveClientFor } from "./settings.js";
import { localUnitPrompt, globalAnalysisPrompt } from "../prompts/material.js";
import type { AIClient } from "../ai/client.js";

/**
 * B2 分层分析引擎：绝不在单次请求里塞整包原文。
 * 流程：切块(章/块) → 局部扫描(每块独立小任务，逐个持久化、可续) → 全局整合(只喂浓缩物) → (定位复核预留)。
 * 状态持久化到 materials/analysis/analysis.json；中断后可续跑（已完成单元跳过）。
 */

export interface UnitPlotPoint { function: string; summary: string; word_estimate?: number; }
export interface UnitChar { name: string; role: string; }

export interface AnalysisUnit {
  no: number;
  title: string;
  fileId: string;
  volNo?: number;
  chNo?: number;
  status: "pending" | "ok" | "error";
  summary: string;
  plot_points: UnitPlotPoint[];
  foreshadow_candidates: string[];
  characters: UnitChar[];
  style_notes: string;
  error?: string;
}

export interface GlobalChar { name?: string; role?: string; profile?: string; }

export interface GlobalResult {
  core_idea?: string;
  genre_suggestion?: string;
  structure_note?: string;
  characters?: GlobalChar[];
  foreshadows?: { text: string; seeded_unit?: number | null; resolved_unit?: number | null; note?: string }[];
  open_hooks?: string[];
  style_notes?: string;
}

export interface AnalysisState {
  status: "idle" | "running" | "done" | "error";
  mode: "quick" | "faithful";
  units: AnalysisUnit[];
  global?: GlobalResult;
  error?: string;
  started_at: number;
  updated_at: number;
}

const CHUNK_CHARS = 6000;

function stateFile(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? path.join(dir, "materials", "analysis", "analysis.json") : null;
}

export function readAnalysis(storyId: string): AnalysisState | null {
  const f = stateFile(storyId);
  if (!f || !fs.existsSync(f)) return null;
  return readJSON<AnalysisState | null>(f, null);
}

function writeAnalysis(storyId: string, st: AnalysisState): void {
  const f = stateFile(storyId);
  if (!f) return;
  ensureDir(path.dirname(f));
  writeJSON(f, st);
}

export function resetAnalysis(storyId: string): boolean {
  const f = stateFile(storyId);
  if (f && fs.existsSync(f)) {
    fs.unlinkSync(f);
    return true;
  }
  return false;
}

/** 按段落把超长文本切成 ≤ 上限的小块（尽量在段落边界断） */
export function splitChunks(text: string, max = CHUNK_CHARS): string[] {
  const paras = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let buf = "";
  for (const p of paras) {
    if (buf && buf.length + p.length + 1 > max) {
      out.push(buf);
      buf = p;
    } else {
      buf = buf ? buf + "\n" + p : p;
    }
    if (buf.length >= max) {
      out.push(buf);
      buf = "";
    }
  }
  if (buf) out.push(buf);
  return out.length ? out : [text.slice(0, max)];
}

interface RawUnit {
  fileId: string;
  title: string;
  volNo?: number;
  chNo?: number;
  chunks: string[];
}

function buildUnits(storyId: string): RawUnit[] {
  const idx = listMaterials(storyId);
  const proseIds = idx.proseOrder.length ? idx.proseOrder : idx.files.filter((f) => f.category === "prose").map((f) => f.id);
  const units: RawUnit[] = [];
  for (const fid of proseIds) {
    const text = getMaterialText(storyId, fid);
    const file = idx.files.find((f) => f.id === fid);
    if (text === null) continue;
    const markers = findChapterMarkers(text);
    if (markers.length === 0) {
      units.push({ fileId: fid, title: file?.name ?? "未命名材料", chunks: splitChunks(text) });
    } else {
      const lines = text.split("\n");
      for (let i = 0; i < markers.length; i++) {
        const start = markers[i].line + 1;
        const end = i + 1 < markers.length ? markers[i + 1].line : lines.length;
        const body = lines.slice(start, end).join("\n");
        const loc = parseTitleLocation(markers[i].title);
        units.push({ fileId: fid, title: loc.clean, volNo: loc.volNo, chNo: loc.chNo, chunks: splitChunks(body) });
      }
    }
  }
  return units;
}

function buildExtraContext(storyId: string, idx: { files: MaterialFile[] }): string {
  const parts: string[] = [];
  let budget = 12000;
  for (const f of idx.files) {
    if (f.category === "prose") continue;
    if (budget <= 0) break;
    const text = getMaterialText(storyId, f.id);
    if (!text) continue;
    const part = text.slice(0, 3500);
    budget -= part.length;
    parts.push(`### ${f.name}\n${part}`);
  }
  return parts.join("\n\n").slice(0, 12000);
}

async function runLocal(
  client: AIClient,
  unit: RawUnit,
  no: number,
  light: boolean,
  temperature: number,
  maxTokens: number
): Promise<{ ok: boolean; unit?: AnalysisUnit; error?: string }> {
  let summary = "";
  const points: UnitPlotPoint[] = [];
  const cands = new Set<string>();
  const charMap = new Map<string, string>();
  const styles = new Set<string>();
  try {
    for (const [ci, chunk] of unit.chunks.entries()) {
      const raw = await client.chatJSON<{
        summary?: string; plot_points?: UnitPlotPoint[];
        foreshadow_candidates?: string[]; characters?: UnitChar[]; style_notes?: string;
      }>(
        [
          { role: "system", content: "你是小说内容分析器。严格按用户指令只输出 JSON。" },
          { role: "user", content: localUnitPrompt({ chapterNo: no, title: unit.title, chunkText: chunk, light }) }
        ],
        { temperature, maxTokens }
      );
      summary = summary ? summary + " " + (raw.summary ?? "") : (raw.summary ?? "");
      for (const p of raw.plot_points ?? []) if (p?.summary) points.push(p);
      for (const c of raw.foreshadow_candidates ?? []) if (c && c.trim()) cands.add(c.trim().slice(0, 200));
      for (const ch of raw.characters ?? []) {
        if (!ch?.name) continue;
        const prev = charMap.get(ch.name);
        if (!prev || prev === "?" || ch.role === "?" && prev !== "?") {
          // 保持首次非 '?' 的定位；后续覆盖仅当新定位非 '?'
          if (ch.role && ch.role !== "?") charMap.set(ch.name, ch.role);
          else if (!prev) charMap.set(ch.name, ch.role || "?");
        }
      }
      if (raw.style_notes) styles.add(raw.style_notes.trim());
      if (ci < unit.chunks.length - 1 && summary.length > 3000) summary = summary.slice(0, 3000) + "…";
    }
    return {
      ok: true,
      unit: {
        no,
        title: unit.title,
        fileId: unit.fileId,
        status: "ok",
        summary: summary.trim().slice(0, 800),
        plot_points: points.slice(0, 40),
        foreshadow_candidates: [...cands].slice(0, 30),
        characters: [...charMap.entries()].slice(0, 40).map(([name, role]) => ({ name, role })),
        style_notes: [...styles].slice(0, 4).join("\n")
      }
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 300) };
  }
}

export async function runAnalysis(storyId: string, mode: "quick" | "faithful"): Promise<AnalysisState> {
  const existing = readAnalysis(storyId);
  if (existing && existing.status === "running") return existing;
  const st: AnalysisState = existing && existing.status === "done"
    ? existing
    : { status: "running", mode, units: [], started_at: Date.now(), updated_at: Date.now() };
  st.status = "running";
  st.mode = mode;
  st.updated_at = Date.now();
  writeAnalysis(storyId, st);

  const client = resolveClientFor("material");
  const temperature = getFeatureTemperature("material");
  const maxTokens = getFeatureMaxTokens("material");
  const idx = listMaterials(storyId);
  const proseUnits = buildUnits(storyId);
  // 续跑：保留已有 ok 单元，重跑剩余（no 重排）
  const prevOk = new Map<string, AnalysisUnit>();
  for (const u of st.units) if (u.status === "ok") prevOk.set(`${u.fileId}|${u.title}`, u);
  const units: AnalysisUnit[] = [];

  let anyOk = false;
  for (let i = 0; i < proseUnits.length; i++) {
    const rawU = proseUnits[i];
    const key = `${rawU.fileId}|${rawU.title}`;
    const cached = prevOk.get(key);
    if (cached) { units.push({ ...cached, no: i + 1 }); anyOk = true; continue; }
    const r = await runLocal(client, rawU, i + 1, mode === "quick", temperature, maxTokens);
    if (r.ok && r.unit) { units.push(r.unit); anyOk = true; }
    else units.push({ no: i + 1, title: rawU.title, fileId: rawU.fileId, status: "error", summary: "", plot_points: [], foreshadow_candidates: [], characters: [], style_notes: "", error: r.error });
    st.units = units;
    st.updated_at = Date.now();
    writeAnalysis(storyId, st);
  }

  if (units.every((u) => u.status === "error")) {
    st.status = "error";
    st.error = "局部扫描全部失败，请检查 AI 配置后重试";
    writeAnalysis(storyId, st);
    return st;
  }

  // 全局整合
  try {
    const okUnits = units.filter((u) => u.status === "ok");
    const candidates = okUnits.flatMap((u) => u.foreshadow_candidates.map((text) => ({ no: u.no, text })));
    const charNames = [...new Set(okUnits.flatMap((u) => u.characters.map((c) => c.name)))];
    const global = await client.chatJSON<GlobalResult>(
      [
        { role: "system", content: "你是小说结构分析师。严格按指令只输出 JSON。" },
        { role: "user", content: globalAnalysisPrompt({
          units: okUnits.map((u) => ({
            no: u.no,
            title: u.title,
            summary: u.summary.slice(0, 300),
            plotPoints: u.plot_points.slice(0, 15).map((p) => `${p.function} ${p.summary.slice(0, 80)}`)
          })),
          candidates: candidates.slice(0, 60).map((c) => ({ no: c.no, text: c.text.slice(0, 80) })),
          characterNames: charNames.slice(0, 60),
          extraContext: buildExtraContext(storyId, idx),
          light: mode === "quick"
        }) }
      ],
      { temperature, maxTokens }
    );
    st.global = global;
    st.status = anyOk || okUnits.length > 0 ? "done" : "done";
    st.error = undefined;
  } catch (e) {
    st.status = "error";
    st.error = `全局整合失败：${(e as Error).message.slice(0, 300)}`;
  }
  st.updated_at = Date.now();
  writeAnalysis(storyId, st);
  return st;
}

/** B4 落库用：按同一规则重算正文单元（含正文原文，不持久化到 analysis.json） */
export function buildUnitBodies(storyId: string): { no: number; fileId: string; title: string; body: string; volNo?: number; chNo?: number }[] {
  const idx = listMaterials(storyId);
  const proseIds = idx.proseOrder.length ? idx.proseOrder : idx.files.filter((f) => f.category === "prose").map((f) => f.id);
  const out: { no: number; fileId: string; title: string; body: string; volNo?: number; chNo?: number }[] = [];
  let no = 0;
  for (const fid of proseIds) {
    const text = getMaterialText(storyId, fid);
    const file = idx.files.find((f) => f.id === fid);
    if (text === null) continue;
    const markers = findChapterMarkers(text);
    if (markers.length === 0) {
      no += 1;
      out.push({ no, fileId: fid, title: file?.name ?? "未命名材料", body: text.trim() });
    } else {
      const lines = text.split("\n");
      for (let i = 0; i < markers.length; i++) {
        const start = markers[i].line + 1;
        const end = i + 1 < markers.length ? markers[i + 1].line : lines.length;
        no += 1;
        const loc = parseTitleLocation(markers[i].title);
        out.push({ no, fileId: fid, title: loc.clean, volNo: loc.volNo, chNo: loc.chNo, body: lines.slice(start, end).join("\n").trim() });
      }
    }
  }
  return out;
}
