/**
 * 润色前后对照（单栏 diff）
 *
 * 目标：在「原文」的基础上直接标出哪里被改、怎么改的——
 *  - 删除/被替换的字句：红色删除线（del）
 *  - 新增/替换后的字句：绿色底纹（ins）
 * 其余文字保持原文样式，不再并排显示两份稿子。
 *
 * 粒度：先按段落（<p>/<h*>/<li>/<blockquote>/<div>）对齐，再在段内做字符级 diff。
 * 章正文实际只有 <p> 标签，段内做纯文本 diff 足够；其它行内标签在对照视图里会被去掉，
 * 只有「应用润色」写回编辑器时才使用完整 HTML（编辑器窗口不受影响）。
 */

export type DiffSpanType = "same" | "del" | "ins";

export interface DiffSpan {
  type: DiffSpanType;
  text: string;
}

export interface DiffBlock {
  /** same=未改动；changed=段内有改动；del=整段删除；ins=整段新增 */
  kind: "same" | "changed" | "del" | "ins";
  spans: DiffSpan[];
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&#x2F;": "/"
};

function decodeEntities(s: string): string {
  return s.replace(/&(nbsp|amp|lt|gt|quot|#39|#x27|#x2F);/g, (m) => ENTITIES[m] ?? m);
}

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, "");
}

/** HTML → 段落文本数组（去标签、解实体、去首尾空白，丢弃空段） */
export function htmlToBlocks(html: string): string[] {
  const out: string[] = [];
  const re = /<\s*(p|h[1-6]|li|blockquote|div)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) out.push(m[2]);
  if (!out.length) {
    const parts = html.split(/<br\s*\/?>|\n+/i);
    for (const p of parts) out.push(p);
  }
  return out
    .map((s) => decodeEntities(stripTags(s)).replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

/** 字符二元组集合（中文按字切；用于衡量「同一段被改写」的相似度） */
function bigramSet(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** 两个集合的 Dice 系数（0..1） */
function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) hit++;
  return (2 * hit) / (a.size + b.size);
}

/**
 * 段落相似度：公共前后缀占比与二元组重合度取较大值。
 * 只改写半句、句首句尾都变了的段落，靠二元组仍能认出是「同一段」，
 * 从而用段内 diff 而不是整段删除+新增。
 */
function similarity(a: string, b: string, aSet?: Set<string>, bSet?: Set<string>): number {
  if (!a || !b) return 0;
  const max = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < max && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const edge = (pre + suf) / Math.max(a.length, b.length);
  return Math.max(edge, dice(aSet ?? bigramSet(a), bSet ?? bigramSet(b)));
}

type AlignOp =
  | { op: "pair"; ai: number; bi: number; changed: boolean }
  | { op: "del"; ai: number }
  | { op: "ins"; bi: number };

const GAP_COST = 0.45;
const MIN_PAIR_SIM = 0.35;

/** 段落序列对齐（带相似度的 LCS 变体）：把「改了字」和「整段增删」区分开 */
function alignBlocks(a: string[], b: string[]): AlignOp[] {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Float64Array((n + 1) * (m + 1));
  const choice = new Uint8Array((n + 1) * (m + 1)); // 1=pair 2=del 3=ins
  const aSets = a.map(bigramSet);
  const bSets = b.map(bigramSet);

  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n && j === m) continue;
      let best = -Infinity;
      let pick = 0;
      if (i < n && j < m) {
        const sim = similarity(a[i], b[j], aSets[i], bSets[j]);
        if (sim >= MIN_PAIR_SIM) {
          const v = sim - 0.4 + dp[(i + 1) * w + (j + 1)];
          if (v > best) { best = v; pick = 1; }
        }
      }
      if (i < n) {
        const v = dp[(i + 1) * w + j] - GAP_COST;
        if (v > best) { best = v; pick = 2; }
      }
      if (j < m) {
        const v = dp[i * w + (j + 1)] - GAP_COST;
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
      i++; j++;
    } else if (pick === 2) {
      ops.push({ op: "del", ai: i });
      i++;
    } else if (pick === 3) {
      ops.push({ op: "ins", bi: j });
      j++;
    } else {
      break;
    }
  }
  return ops;
}

function pushSpan(spans: DiffSpan[], type: DiffSpanType, text: string): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.type === type) last.text += text;
  else spans.push({ type, text });
}

/** 字符级 LCS diff（中文按字比较；先剥公共前后缀，控制 DP 规模） */
export function diffText(a: string, b: string): DiffSpan[] {
  const spans: DiffSpan[] = [];
  if (a === b) {
    pushSpan(spans, "same", a);
    return spans;
  }

  let pre = 0;
  const max = Math.min(a.length, b.length);
  while (pre < max && a[pre] === b[pre]) pre++;
  let sa = a.length;
  let sb = b.length;
  while (sa > pre && sb > pre && a[sa - 1] === b[sb - 1]) { sa--; sb--; }

  pushSpan(spans, "same", a.slice(0, pre));
  const A = a.slice(pre, sa);
  const B = b.slice(pre, sb);
  const suf = a.slice(sa);

  const n = A.length;
  const m = B.length;
  // 安全阀：超长段落不建大表（1000 字 × 1000 字 ≈ 4MB），直接整段替换
  if (n === 0 || m === 0 || n * m > 1_000_000) {
    pushSpan(spans, "del", A);
    pushSpan(spans, "ins", B);
  } else {
    const w = m + 1;
    const dp = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] =
          A[i] === B[j]
            ? dp[(i + 1) * w + (j + 1)] + 1
            : Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { pushSpan(spans, "same", A[i]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) { pushSpan(spans, "del", A[i]); i++; }
      else { pushSpan(spans, "ins", B[j]); j++; }
    }
    while (i < n) pushSpan(spans, "del", A[i++]);
    while (j < m) pushSpan(spans, "ins", B[j++]);
  }

  pushSpan(spans, "same", suf);
  return spans;
}

export interface PolishDiffResult {
  blocks: DiffBlock[];
  /** 有改动的段落数 */
  changedBlocks: number;
  /** 删除字数 / 新增字数 */
  deletedChars: number;
  insertedChars: number;
}

/** 生成单栏对照：原文为骨，删除线与绿底标出改动 */
export function buildPolishDiff(originalHtml: string, polishedHtml: string): PolishDiffResult {
  const a = htmlToBlocks(originalHtml);
  const b = htmlToBlocks(polishedHtml);
  const ops = alignBlocks(a, b);
  const blocks: DiffBlock[] = [];
  let changedBlocks = 0;
  let deletedChars = 0;
  let insertedChars = 0;

  for (const op of ops) {
    if (op.op === "del") {
      blocks.push({ kind: "del", spans: [{ type: "del", text: a[op.ai] }] });
      changedBlocks++;
      deletedChars += a[op.ai].length;
    } else if (op.op === "ins") {
      blocks.push({ kind: "ins", spans: [{ type: "ins", text: b[op.bi] }] });
      changedBlocks++;
      insertedChars += b[op.bi].length;
    } else if (!op.changed) {
      blocks.push({ kind: "same", spans: [{ type: "same", text: a[op.ai] }] });
    } else {
      const spans = diffText(a[op.ai], b[op.bi]);
      for (const s of spans) {
        if (s.type === "del") deletedChars += s.text.length;
        if (s.type === "ins") insertedChars += s.text.length;
      }
      blocks.push({ kind: "changed", spans });
      changedBlocks++;
    }
  }

  return { blocks, changedBlocks, deletedChars, insertedChars };
}


/** 可独立接受/放弃的改动块（按段落对齐后，一段原文 ↔ 一段新文） */
export interface SelectableDiffBlock {
  id: string;
  kind: "same" | "changed" | "del" | "ins";
  /** 该块的展示 spans（仅用于 UI 渲染） */
  spans: DiffSpan[];
  /** 该块的纯文本（去标签、解实体、去空白） */
  text: string;
  /** 对应原文块（same/changed/del 有；ins 无） */
  originalText: string;
  /** 对应新文块（same/changed/ins 有；del 无） */
  revisedText: string;
}

export interface SelectableDiffResult {
  blocks: SelectableDiffBlock[];
  changedBlocks: number;
  deletedChars: number;
  insertedChars: number;
}

function escapeHtmlBlock(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 生成可逐块选择的对照：按段落对齐，每个块可独立采用/放弃。 */
export function buildSelectableDiff(originalHtml: string, polishedHtml: string): SelectableDiffResult {
  const a = htmlToBlocks(originalHtml);
  const b = htmlToBlocks(polishedHtml);
  const ops = alignBlocks(a, b);
  const blocks: SelectableDiffBlock[] = [];
  let changedBlocks = 0;
  let deletedChars = 0;
  let insertedChars = 0;
  let id = 0;
  for (const op of ops) {
    if (op.op === "del") {
      blocks.push({
        id: "blk-" + (id++),
        kind: "del",
        spans: [{ type: "del", text: a[op.ai] }],
        text: a[op.ai],
        originalText: a[op.ai],
        revisedText: ""
      });
      changedBlocks++;
      deletedChars += a[op.ai].length;
    } else if (op.op === "ins") {
      blocks.push({
        id: "blk-" + (id++),
        kind: "ins",
        spans: [{ type: "ins", text: b[op.bi] }],
        text: b[op.bi],
        originalText: "",
        revisedText: b[op.bi]
      });
      changedBlocks++;
      insertedChars += b[op.bi].length;
    } else if (!op.changed) {
      blocks.push({
        id: "blk-" + (id++),
        kind: "same",
        spans: [{ type: "same", text: a[op.ai] }],
        text: a[op.ai],
        originalText: a[op.ai],
        revisedText: a[op.ai]
      });
    } else {
      const spans = diffText(a[op.ai], b[op.bi]);
      for (const sp of spans) {
        if (sp.type === "del") deletedChars += sp.text.length;
        if (sp.type === "ins") insertedChars += sp.text.length;
      }
      blocks.push({
        id: "blk-" + (id++),
        kind: "changed",
        spans,
        text: b[op.bi],
        originalText: a[op.ai],
        revisedText: b[op.bi]
      });
      changedBlocks++;
    }
  }
  return { blocks, changedBlocks, deletedChars, insertedChars };
}

/** 按 accepted 子集拼出最终 HTML：未接受的改动保留原文块。 */
export function applySelectedDiffBlocks(
  result: SelectableDiffResult,
  accepted: Record<string, boolean>
): string {
  const parts: string[] = [];
  for (const b of result.blocks) {
    // accepted 缺省 = 接受（默认全部采用）；只有明确 false 才保留原文
    const isAccepted = accepted[b.id] !== false;
    let text = "";
    if (b.kind === "same") text = b.text;
    else if (b.kind === "del") text = isAccepted ? "" : b.originalText;
    else if (b.kind === "ins") text = isAccepted ? b.revisedText : "";
    else text = isAccepted ? b.revisedText : b.originalText;
    if (text.trim()) parts.push("<p>" + escapeHtmlBlock(text) + "</p>");
  }
  return parts.join("");
}
