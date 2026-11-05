import fs from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { storyDir, writeJSON, readJSON, ensureDir } from "./storage.js";
import { uid } from "../db/index.js";

/**
 * 故事资料材料（B1：资料起稿的原料层）。
 * 每个故事独立：stories/<folder>/materials/
 *   sources/           原文留档（文本 .txt；docx 原文件另存 -raw 同目录）
 *   analysis/          分析中间产物（草稿确认前）
 *   index.json         文件清单/归类/顺序/状态
 *
 * 材料不与正文/大纲混存：落库后的主数据进各章/角色/大纲；materials 只保留"原料与过程"。
 */

export type MaterialCategory = "idea" | "setting" | "characters" | "prose" | "other";

export const CATEGORY_LABELS: Record<MaterialCategory, string> = {
  idea: "创作思路",
  setting: "设定资料",
  characters: "人物设定",
  prose: "正文",
  other: "其它"
};

export interface MaterialFile {
  id: string;
  name: string;
  category: MaterialCategory;
  kind: "paste" | "upload";
  ext: string;          // txt / md / docx（docx 内容已抽文本存 .txt）
  size: number;         // 原始文本字节
  words: number;        // 中文字数估算
  status: "parsed" | "error";
  error?: string;
  created_at: number;
}

interface MaterialsIndex {
  files: MaterialFile[];
  proseOrder: string[]; // 正文文件的顺序（章序）
}

function materialsDir(storyId: string): string | null {
  const dir = storyDir(storyId);
  return dir ? path.join(dir, "materials") : null;
}

function sourcesDir(storyId: string): string | null {
  const d = materialsDir(storyId);
  return d ? path.join(d, "sources") : null;
}

function indexFile(storyId: string): string | null {
  const d = materialsDir(storyId);
  return d ? path.join(d, "index.json") : null;
}

function readIndex(storyId: string): MaterialsIndex {
  const f = indexFile(storyId);
  if (!f || !fs.existsSync(f)) return { files: [], proseOrder: [] };
  const idx = readJSON<MaterialsIndex>(f, { files: [], proseOrder: [] });
  return { files: Array.isArray(idx.files) ? idx.files : [], proseOrder: Array.isArray(idx.proseOrder) ? idx.proseOrder : [] };
}

function writeIndex(storyId: string, idx: MaterialsIndex): void {
  const f = indexFile(storyId);
  if (!f) return;
  writeJSON(f, idx);
}

/** 估算字数（含标点近似按非空白字符计） */
export function countTextWords(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export function listMaterials(storyId: string): MaterialsIndex {
  const idx = readIndex(storyId);
  return idx;
}

export function getMaterialText(storyId: string, fileId: string): string | null {
  const idx = readIndex(storyId);
  const m = idx.files.find((x) => x.id === fileId);
  if (!m) return null;
  const src = sourcesDir(storyId);
  if (!src) return null;
  const p = path.join(src, `${m.id}.txt`);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, "utf-8");
}

export function getRawFilePath(storyId: string, fileId: string): string | null {
  const idx = readIndex(storyId);
  const m = idx.files.find((x) => x.id === fileId);
  if (!m) return null;
  const src = sourcesDir(storyId);
  if (!src) return null;
  const raw = path.join(src, `${m.id}-raw.${m.ext}`);
  return fs.existsSync(raw) ? raw : null;
}

/** 新增一个文本材料（粘贴或 txt/md 上传）。返回该文件记录。 */
export function addTextMaterial(storyId: string, input: { name: string; content: string; category?: MaterialCategory; kind?: "paste" | "upload" }): MaterialFile {
  const dir = materialsDir(storyId);
  if (!dir) throw new Error("故事不存在");
  const src = sourcesDir(storyId)!;
  ensureDir(path.join(dir, "sources"));
  ensureDir(path.join(dir, "analysis"));
  const id = uid("mt");
  const ext = (() => {
    const n = (input.name || "").toLowerCase();
    const m = n.match(/\.([a-z0-9]+)$/);
    return m && ["md", "markdown", "txt", "doc"].includes(m[1]) ? (m[1] === "markdown" ? "md" : m[1]) : "txt";
  })();
  const content = input.content ?? "";
  fs.writeFileSync(path.join(src, `${id}.txt`), content, "utf-8");
  const rec: MaterialFile = {
    id,
    name: input.name || (input.kind === "paste" ? "粘贴文本" : `材料-${id.slice(-6)}.${ext}`),
    category: input.category ?? "idea",
    kind: input.kind ?? "paste",
    ext,
    size: Buffer.byteLength(content, "utf-8"),
    words: countTextWords(content),
    status: "parsed",
    created_at: Date.now()
  };
  const idx = readIndex(storyId);
  idx.files.push(rec);
  if (rec.category === "prose") idx.proseOrder.push(rec.id);
  writeIndex(storyId, idx);
  return rec;
}

/** 新增 docx：先保存原文件，再抽取文本存 .txt。 */
export function addDocxMaterial(storyId: string, name: string, buffer: Buffer): MaterialFile {
  const dir = materialsDir(storyId);
  if (!dir) throw new Error("故事不存在");
  const src = sourcesDir(storyId)!;
  ensureDir(path.join(dir, "sources"));
  ensureDir(path.join(dir, "analysis"));
  const id = uid("mt");
  fs.writeFileSync(path.join(src, `${id}-raw.docx`), buffer);
  const text = parseDocxText(buffer) ?? "（未能解析该 docx 的正文）";
  fs.writeFileSync(path.join(src, `${id}.txt`), text, "utf-8");
  const rec: MaterialFile = {
    id,
    name: name || `材料-${id.slice(-6)}.docx`,
    category: "other",
    kind: "upload",
    ext: "docx",
    size: Buffer.byteLength(text, "utf-8"),
    words: countTextWords(text),
    status: "parsed",
    created_at: Date.now()
  };
  const idx = readIndex(storyId);
  idx.files.push(rec);
  writeIndex(storyId, idx);
  return rec;
}

/** 删除材料（原文与清单同步清） */
export function deleteMaterial(storyId: string, fileId: string): boolean {
  const idx = readIndex(storyId);
  const before = idx.files.length;
  idx.files = idx.files.filter((x) => x.id !== fileId);
  idx.proseOrder = idx.proseOrder.filter((x) => x !== fileId);
  if (idx.files.length === before) return false;
  writeIndex(storyId, idx);
  const src = sourcesDir(storyId);
  if (src) {
    for (const f of fs.readdirSync(src)) {
      if (f.startsWith(fileId)) {
        try { fs.unlinkSync(path.join(src, f)); } catch { /* ignore */ }
      }
    }
  }
  return true;
}

/** 改归类 / 文件名 */
export function updateMaterial(storyId: string, fileId: string, patch: { name?: string; category?: MaterialCategory }): MaterialFile | null {
  const idx = readIndex(storyId);
  const m = idx.files.find((x) => x.id === fileId);
  if (!m) return null;
  if (patch.name !== undefined) m.name = patch.name;
  if (patch.category !== undefined && m.category !== patch.category) {
    const oldCat = m.category;
    m.category = patch.category;
    if (patch.category === "prose" && !idx.proseOrder.includes(m.id)) idx.proseOrder.push(m.id);
    if (oldCat === "prose") idx.proseOrder = idx.proseOrder.filter((x) => x !== m.id);
  }
  writeIndex(storyId, idx);
  return m;
}

/** 调整正文文件顺序（传入新顺序 id 数组） */
export function reorderProse(storyId: string, order: string[]): boolean {
  const idx = readIndex(storyId);
  const set = new Set(idx.proseOrder);
  const next = order.filter((x) => set.has(x));
  for (const id of idx.proseOrder) if (!next.includes(id)) next.push(id);
  idx.proseOrder = next;
  writeIndex(storyId, idx);
  return true;
}

/** 从正文文本里识别"章标题"行（宽容匹配：第X卷 第Y章/回/节、卷N 第M章、第一章、数字编号等） */
export function findChapterMarkers(text: string): { line: number; title: string }[] {
  const lines = text.split("\n");
  const re = [
    /^\s*(?:第\s*[0-9一二三四五六七八九十百千万零]+\s*卷[^0-9一二三四五六七八九十]{0,6}?)?第\s*[0-9一二三四五六七八九十百千万零]+\s*[章回节]/,
    /^\s*卷\s*[0-9一二三四五六七八九十百千万零]+[\s、:：.．-]*第\s*[0-9一二三四五六七八九十百千万零]+\s*[章回节]/,
    /^\s*(?:[0-9一二三四五六七八九十]+)[、.．]\s*\S/
  ];
  const out: { line: number; title: string }[] = [];
  lines.forEach((ln, i) => {
    const t = ln.trim();
    if (t && t.length <= 60 && re.some((r) => r.test(t))) out.push({ line: i, title: t });
  });
  return out;
}

const CN = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function cnToNum(str: string): number | null {
  const t = str.trim();
  if (/^\d+$/.test(t)) return Number(t);
  if (!t || !/^[零一二三四五六七八九十百]+$/.test(t)) return null;
  if (t === "十") return 10;
  if (t.includes("十")) {
    const [a, b] = t.split("十");
    return ((a ? CN[a as keyof typeof CN] : 1) || 1) * 10 + (b ? CN[b as keyof typeof CN] ?? 0 : 0);
  }
  if (t.includes("百")) {
    const [a, b] = t.split("百");
    const base = (a ? CN[a as keyof typeof CN] : 1) || 1;
    const rest = b ? cnToNum(b) ?? 0 : 0;
    return base * 100 + rest;
  }
  return CN[t as keyof typeof CN] ?? null;
}

/** 从章标题解析目标位置：返回卷号/章号（可能为空）与去除编号后的干净标题 */
export function parseTitleLocation(title: string): { volNo?: number; chNo?: number; clean: string } {
  const t = (title || "").trim();
  let volNo: number | undefined;
  let chNo: number | undefined;
  const vm = t.match(/第\s*([0-9一二三四五六七八九十百千万零]+)\s*卷|卷\s*([0-9一二三四五六七八九十百千万零]+)/);
  if (vm) volNo = cnToNum(vm[1] ?? vm[2]) ?? undefined;
  const cm = t.match(/第\s*([0-9一二三四五六七八九十百千万零]+)\s*[章回节]/);
  if (cm) chNo = cnToNum(cm[1]) ?? undefined;
  let clean = t.replace(/^(?:第\s*[0-9一二三四五六七八九十百千万零]+\s*卷|卷\s*[0-9一二三四五六七八九十百千万零]+)[\s、:：.．-]*/, "")
    .replace(/^第\s*[0-9一二三四五六七八九十百千万零]+\s*[章回节][\s、:：.．-]*/, "")
    .trim();
  if (!clean) clean = title;
  return { volNo, chNo, clean };
}

/** docx → 纯文本：word/document.xml 抽取（段落按 </w:p> 分行，去 XML 标签与常见实体） */
export function parseDocxText(buffer: Buffer): string | null {
  try {
    const zip = new AdmZip(buffer);
    const entry = zip.getEntry("word/document.xml");
    if (!entry) return null;
    let xml = entry.getData().toString("utf-8");
    xml = xml.replace(/<w:tab\/>/g, " ");
    xml = xml.replace(/<\/w:p>/g, "\n");
    xml = xml.replace(/<[^>]+>/g, "");
    xml = xml
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
    return xml.replace(/\n{3,}/g, "\n\n").trim();
  } catch (e) {
    console.error("[materials] docx 解析失败:", (e as Error).message);
    return null;
  }
}
