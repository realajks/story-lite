import type { Editor } from "@tiptap/core";

export type ProofCategory = "dedi" | "punctuation" | "space" | "wording" | "grammar" | "awkward" | "other";
export type ProofSeverity = "error" | "warning";
export type ProofSource = "local" | "ai";

/** 一处可直接应用到编辑器文本的可执行修复；from/to 为所在文本块内的字符偏移。 */
export interface ProofFix {
  blockIndex: number;
  from: number;
  to: number;
  find: string;
  replacement: string;
}

export interface ProofIssue {
  source: ProofSource;
  category: ProofCategory;
  severity: ProofSeverity;
  quote: string;
  reason: string;
  suggestion?: string;
  /** 本地问题的稳定标识，用于忽略与逐条操作 */
  key?: string;
  /** 有值时可在编辑器里直接修改这一条 */
  fix?: ProofFix;
  /** 一键修改只处理可确定改法的项目（空格、标点、常见错字等） */
  autoFix?: boolean;
}

/** 编辑器中的一个文本块（段落/标题等）；chars 记录每个文本字符对应的 ProseMirror 文档位置，硬换行记 -1。 */
export interface EditorProofBlock {
  text: string;
  chars: number[];
}

export function collectEditorProofBlocks(editor: Editor): EditorProofBlock[] {
  const blocks: EditorProofBlock[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.name === "codeBlock") return false;
    let text = "";
    const chars: number[] = [];
    node.forEach((child, offset) => {
      const docPos = pos + 1 + offset;
      if (child.isText) {
        const value = child.text ?? "";
        for (let i = 0; i < value.length; i++) chars.push(docPos + i);
        text += value;
      } else if (child.type.name === "hardBreak") {
        chars.push(-1);
        text += "\n";
      }
    });
    blocks.push({ text, chars });
    return false;
  });
  return blocks;
}

/** 把本地检查的修复批量应用到编辑器；一次事务完成，可 Ctrl+Z 撤销。 */
export function applyProofFixes(editor: Editor, fixes: ProofFix[]): { applied: number; skipped: number } {
  if (fixes.length === 0) return { applied: 0, skipped: 0 };
  const blocks = collectEditorProofBlocks(editor);
  const byBlock = new Map<number, ProofFix[]>();
  for (const fix of fixes) {
    const list = byBlock.get(fix.blockIndex);
    if (list) list.push(fix);
    else byBlock.set(fix.blockIndex, [fix]);
  }

  let applied = 0;
  let skipped = 0;
  const tr = editor.state.tr;
  // 从文档后面的块往前应用：替换长度变化不会影响前面块/本块更靠前的字符位置。
  const orderedBlocks = [...byBlock.entries()].sort((a, b) => b[0] - a[0]);
  for (const [blockIndex, group] of orderedBlocks) {
    const block = blocks[blockIndex];
    if (!block) {
      skipped += group.length;
      continue;
    }
    const ordered = group.slice().sort((a, b) => b.from - a.from);
    let cursor = Number.POSITIVE_INFINITY;
    for (const fix of ordered) {
      if (fix.from < 0 || fix.to > block.text.length || fix.from >= fix.to || fix.to > cursor) {
        skipped++;
        continue;
      }
      if (block.text.slice(fix.from, fix.to) !== fix.find) {
        skipped++;
        continue;
      }
      let valid = true;
      for (let i = fix.from; i < fix.to; i++) {
        if (block.chars[i] === undefined || block.chars[i] < 0) {
          valid = false;
          break;
        }
      }
      if (!valid) {
        skipped++;
        continue;
      }
      const fromPos = block.chars[fix.from];
      const toPos = block.chars[fix.to - 1] + 1;
      tr.insertText(fix.replacement, fromPos, toPos);
      cursor = fix.from;
      applied++;
    }
  }
  if (applied > 0) editor.view.dispatch(tr);
  return { applied, skipped };
}

const CATEGORY_SET = new Set<ProofCategory>(["dedi", "punctuation", "space", "wording", "grammar", "awkward", "other"]);

const CATEGORY_LABELS: Record<ProofCategory, string> = {
  dedi: "的/地/得",
  punctuation: "标点",
  space: "空格",
  wording: "用字/用词",
  grammar: "语病",
  awkward: "不通顺",
  other: "其他"
};

export function proofCategoryLabel(category: ProofCategory): string {
  return CATEGORY_LABELS[category] ?? "其他";
}

export function normalizeProofCategory(raw: unknown): ProofCategory {
  const s = String(raw ?? "").trim();
  const lower = s.toLowerCase();
  if (CATEGORY_SET.has(lower as ProofCategory)) return lower as ProofCategory;
  if (/[的地得]/.test(s)) return "dedi";
  if (s.includes("标点")) return "punctuation";
  if (s.includes("空格")) return "space";
  if (s.includes("语病") || s.includes("语法") || s.includes("搭配") || s.includes("成分")) return "grammar";
  if (s.includes("不通") || s.includes("病句") || s.includes("拗口") || s.includes("晦涩")) return "awkward";
  if (s.includes("用词") || s.includes("错字") || s.includes("错别字") || s.includes("常见")) return "wording";
  return "other";
}

const ADVERBS = [
  "慢慢", "轻轻", "悄悄", "静静", "缓缓", "偷偷", "默默", "渐渐", "微微", "深深", "狠狠", "紧紧",
  "稳稳", "牢牢", "飞快", "迅速", "仔细", "认真", "大声", "小声", "轻声", "重重", "远远", "高高",
  "低低", "淡淡", "冷冷", "得意", "兴奋", "开心", "高兴", "生气", "愤怒", "焦急", "紧张", "温柔",
  "平静", "冷静", "用力", "使劲", "拼命"
].sort((a, b) => b.length - a.length);

const VERBS = [
  "走", "跑", "说", "问", "答", "喊", "叫", "笑", "哭", "看", "听", "望", "盯", "想", "做", "写",
  "读", "唱", "跳", "飞", "拿", "放", "拉", "推", "抓", "握", "拍", "摸", "擦", "洗", "穿", "戴",
  "吃", "喝", "睡", "坐", "站", "躺", "弯", "转", "抬", "低", "摇", "点", "皱", "睁", "闭", "瞪",
  "瞟", "叹", "哼", "劝", "求", "抱", "扶", "拖", "挡", "拦", "追", "逃", "躲", "藏", "冲", "奔",
  "扑", "退", "进", "出", "回", "来", "去", "起", "落", "停", "动", "晃", "抖", "颤", "挥", "敲",
  "砸", "踢", "踹", "踩", "踏", "迈", "跨", "挪", "长", "变", "过", "活", "死", "忙", "累", "急",
  "气", "学", "打", "干", "等", "找", "记", "忘", "讲", "谈", "聊"
].sort((a, b) => b.length - a.length);

const COMPLEMENTS = [
  "非常", "特别", "清楚", "明白", "干净", "漂亮", "好看", "开心", "高兴", "认真", "仔细",
  "舒服", "厉害", "不错", "很好", "要命", "不得了", "起来", "出来", "下来", "上去", "过来", "过去",
  "很", "太", "不", "挺", "真", "好", "快", "慢", "多", "少", "高", "大", "小", "远", "近", "深",
  "浅", "对", "错", "完", "到", "住"
].sort((a, b) => b.length - a.length);

const ADVERB_REGEX = new RegExp(`((?:${ADVERBS.join("|")})的)((?:${VERBS.join("|")}))`, "gu");
const COMPLEMENT_REGEX = new RegExp(`((?:${VERBS.join("|")})的)((?:${COMPLEMENTS.join("|")}))`, "gu");

const WORDING_TYPOS: [string, string, string][] = [
  ["既使", "即使", "常见错字"],
  ["即然", "既然", "常见错字"],
  ["以经", "已经", "常见错字"],
  ["做为", "作为", "常见错字"],
  ["按装", "安装", "常见错字"],
  ["渡假", "度假", "常见错字"],
  ["截止目前", "截至目前", "常见错字"]
];

const QUOTE_PAIRS: [string, string, string][] = [
  ["“", "”", "中文双引号"],
  ["‘", "’", "中文单引号"],
  ["（", "）", "圆括号"],
  ["《", "》", "书名号"],
  ["【", "】", "方头括号"],
  ["「", "」", "直角引号"],
  ["『", "』", "直角单引号"]
];

const CORNER_QUOTES: Record<string, string> = { "「": "“", "」": "”", "『": "‘", "』": "’" };
const HALF_TO_FULL: Record<string, string> = { ",": "，", ";": "；", ":": "：", "!": "！", "?": "？", ".": "。" };

function clip(text: string, max = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

interface AddOptions {
  blockIndex?: number;
  from?: number;
  to?: number;
  find?: string;
  replacement?: string;
  suggestion?: string;
  autoFix?: boolean;
}

/**
 * 本地快速校对（按编辑器文本块检查，不调用 AI）。
 * 可确定性修复的项目带 fix：多余空格、连续/半角标点、直角引号、省略号、常见错字等。
 * 的/地/得常见模式只作为疑似项（逐条修改，不进一键修改）；段末漏标点、引号括号配对只提醒不改。
 */
export function localProofreadBlocks(blocks: string[]): ProofIssue[] {
  const issues: ProofIssue[] = [];
  const seen = new Set<string>();
  const MAX_ISSUES = 80;

  const add = (
    category: ProofCategory,
    severity: ProofSeverity,
    quote: string,
    reason: string,
    opts: AddOptions = {}
  ) => {
    if (issues.length >= MAX_ISSUES) return;
    const q = clip(quote);
    if (!q) return;
    const key = opts.blockIndex !== undefined && opts.from !== undefined && opts.to !== undefined
      ? `${opts.blockIndex}:${opts.from}:${opts.to}:${category}:${reason}`
      : `${category}:${q}:${reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    const fix = opts.blockIndex !== undefined && opts.from !== undefined && opts.to !== undefined
      && opts.find !== undefined && opts.replacement !== undefined
      ? { blockIndex: opts.blockIndex, from: opts.from, to: opts.to, find: opts.find, replacement: opts.replacement }
      : undefined;
    const suggestion = opts.suggestion ?? opts.replacement;
    issues.push({
      source: "local",
      category,
      severity,
      quote: q,
      reason,
      key,
      ...(suggestion ? { suggestion: clip(suggestion) } : {}),
      ...(fix ? { fix } : {}),
      ...(opts.autoFix !== undefined ? { autoFix: opts.autoFix } : {})
    });
  };

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const p = blocks[blockIndex];
    if (!p.trim()) continue;

    // 的 → 地：常见副词在动词前（疑似，逐条确认）
    for (const m of p.matchAll(ADVERB_REGEX)) {
      const start = m.index ?? 0;
      const match = m[0];
      add("dedi", "warning", match, "副词修饰动词时通常用「地」，这里疑似用了「的」。", {
        blockIndex, from: start, to: start + match.length, find: match,
        replacement: match.replace("的", "地"), autoFix: false
      });
    }

    // 的 → 得：动词后接程度/结果补语（疑似，逐条确认）
    for (const m of p.matchAll(COMPLEMENT_REGEX)) {
      const start = m.index ?? 0;
      const match = m[0];
      add("dedi", "warning", match, "动词后接程度或结果补语时通常用「得」，这里疑似用了「的」。", {
        blockIndex, from: start, to: start + match.length, find: match,
        replacement: match.replace("的", "得"), autoFix: false
      });
    }

    // 中文之间多余空格
    for (const m of p.matchAll(/([\u3400-\u9fff])[ \t\u3000]+([\u3400-\u9fff])/gu)) {
      const start = m.index ?? 0;
      const replacement = `${m[1]}${m[2]}`;
      add("space", "warning", m[0], "中文之间出现了多余空格；中文正文通常不留这种空格。", {
        blockIndex, from: start, to: start + m[0].length, find: m[0], replacement, autoFix: true
      });
    }

    // 标点前多余空格
    for (const m of p.matchAll(/[ \t\u3000]+([，。！？；：、])/gu)) {
      const start = m.index ?? 0;
      const replacement = m[1];
      add("punctuation", "warning", m[0], "中文标点前不应留空格。", {
        blockIndex, from: start, to: start + m[0].length, find: m[0], replacement, autoFix: true
      });
    }

    // 连续中文标点
    for (const m of p.matchAll(/([，。！？；：、])\1+/gu)) {
      const start = m.index ?? 0;
      const replacement = m[1];
      add("punctuation", "warning", m[0], "同一个中文标点连续重复使用。", {
        blockIndex, from: start, to: start + m[0].length, find: m[0], replacement, autoFix: true
      });
    }

    // 连续半角标点
    for (const m of p.matchAll(/([,;:!?])\1+/gu)) {
      const start = m.index ?? 0;
      const replacement = HALF_TO_FULL[m[1]] ?? m[1];
      add("punctuation", "warning", m[0], "半角标点连续重复使用。", {
        blockIndex, from: start, to: start + m[0].length, find: m[0], replacement, autoFix: true
      });
    }

    // 中文语境中的半角标点
    for (const m of p.matchAll(/(?:[\u3400-\u9fff][.,;:!?]|[,;:!?][\u3400-\u9fff])/gu)) {
      const match = m[0];
      const start = m.index ?? 0;
      const punctIndex = /[.,;:!?]/.test(match[0]) ? 0 : 1;
      const punct = match[punctIndex];
      const replacement = HALF_TO_FULL[punct] ?? punct;
      const suggestion = `${match.slice(0, punctIndex)}${replacement}${match.slice(punctIndex + 1)}`;
      add("punctuation", "warning", match, "中文语境里使用了半角标点，建议按中文习惯使用全角标点。", {
        blockIndex, from: start + punctIndex, to: start + punctIndex + 1, find: punct, replacement,
        suggestion, autoFix: true
      });
    }

    // 直角引号（每条单独可改，显示上下文便于定位）
    for (const m of p.matchAll(/[「」『』]/gu)) {
      const idx = m.index ?? 0;
      const ch = m[0];
      const replacement = CORNER_QUOTES[ch] ?? ch;
      const quote = p.slice(Math.max(0, idx - 8), idx + 9);
      add("punctuation", "warning", quote, "正文使用了「」/『』，按中文习惯应改为 “”/‘’。", {
        blockIndex, from: idx, to: idx + 1, find: ch, replacement, autoFix: true
      });
    }

    // 直双引号：同一段内按出现顺序配对
    let doubleCount = 0;
    for (const m of p.matchAll(/"/g)) {
      const idx = m.index ?? 0;
      const ch = m[0];
      const replacement = doubleCount % 2 === 0 ? "“" : "”";
      doubleCount++;
      const quote = p.slice(Math.max(0, idx - 8), idx + 9);
      add("punctuation", "warning", quote, "正文使用了半角双引号，建议改为中文引号 “”。", {
        blockIndex, from: idx, to: idx + 1, find: ch, replacement, autoFix: true
      });
    }

    // ASCII 省略号
    for (const m of p.matchAll(/\.{3,}/g)) {
      const start = m.index ?? 0;
      add("punctuation", "warning", m[0], "ASCII 省略号建议改为中文省略号「……」。", {
        blockIndex, from: start, to: start + m[0].length, find: m[0], replacement: "……", autoFix: true
      });
    }

    // 单个中文省略号
    for (const m of p.matchAll(/(^|[^…])…(?![…])/gu)) {
      const prefix = m[1] ?? "";
      const idx = (m.index ?? 0) + prefix.length;
      const quote = p.slice(Math.max(0, idx - 6), idx + 7);
      add("punctuation", "warning", quote, "中文省略号标准写法是两个省略号字符「……」。", {
        blockIndex, from: idx, to: idx + 1, find: "…", replacement: "……", autoFix: true
      });
    }

    // 常见错字
    for (const [wrong, right, reason] of WORDING_TYPOS) {
      let idx = p.indexOf(wrong);
      while (idx >= 0) {
        const quote = p.slice(Math.max(0, idx - 8), idx + wrong.length + 8);
        add("wording", "error", quote, `${reason}：“${wrong}”通常应写作“${right}”。`, {
          blockIndex, from: idx, to: idx + wrong.length, find: wrong, replacement: right, autoFix: true
        });
        idx = p.indexOf(wrong, idx + wrong.length);
      }
    }

    // 段末是否缺少标点（只提醒，不自动补）
    if (p.length >= 8) {
      const last = p[p.length - 1];
      if (/[\u3400-\u9fffA-Za-z0-9]$/.test(last)) {
        add("punctuation", "warning", p.slice(Math.max(0, p.length - 30)), "段落末尾可能缺少标点。");
      }
    }
  }

  // 引号/括号成对检查（跨文本块，只提醒）
  const full = blocks.join("\n");
  for (const [open, close, label] of QUOTE_PAIRS) {
    const opens = full.split(open).length - 1;
    const closes = full.split(close).length - 1;
    if (opens !== closes) {
      add("punctuation", "warning", `${open}${close}`, `${label}数量不配对（${opens} 个左、${closes} 个右）。`);
    }
  }
  const straight = full.split("\"").length - 1;
  if (straight % 2 === 1) {
    add("punctuation", "warning", "\"", "半角双引号数量为奇数，可能有一处没有闭合。");
  }

  return issues;
}

/** 兼容纯文本调用（无编辑器位置信息时只做展示，fix 的 blockIndex 按段落序号）。 */
export function localProofread(text: string): ProofIssue[] {
  return localProofreadBlocks(text.split(/\n+/).map((p) => p.replace(/\r/g, "").trim()).filter(Boolean));
}

/** 在编辑器里定位一个问题：优先用扫描时的 fix 坐标；否则按引文在文本块中查找。 */
export function locateProofIssue(editor: Editor, issue: ProofIssue): { from: number; to: number } | null {
  const blocks = collectEditorProofBlocks(editor);
  const toPositions = (blockIndex: number, from: number, to: number): { from: number; to: number } | null => {
    const block = blocks[blockIndex];
    if (!block || from < 0 || to > block.text.length || from >= to) return null;
    for (let i = from; i < to; i++) {
      if (block.chars[i] === undefined || block.chars[i] < 0) return null;
    }
    return { from: block.chars[from], to: block.chars[to - 1] + 1 };
  };

  if (issue.fix) {
    const block = blocks[issue.fix.blockIndex];
    if (block && block.text.slice(issue.fix.from, issue.fix.to) === issue.fix.find) {
      const found = toPositions(issue.fix.blockIndex, issue.fix.from, issue.fix.to);
      if (found) return found;
    }
  }

  // 先按原引文找，再尝试去掉外层引号/省略截断符后的写法，避免误删正文自带的引号。
  const candidates: string[] = [];
  const push = (value: string) => {
    const v = value.trim();
    if (v && !candidates.includes(v)) candidates.push(v);
  };
  push(issue.quote);
  let unquoted = issue.quote.trim();
  if (unquoted.startsWith("“") && unquoted.endsWith("”")) unquoted = unquoted.slice(1, -1).trim();
  push(unquoted);
  if (unquoted.endsWith("…")) push(unquoted.slice(0, -1).trim());
  const quotes = candidates.filter((q) => q.length > 0);
  if (quotes.length === 0) return null;
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    for (const quote of quotes) {
      let idx = block.text.indexOf(quote);
      let length = quote.length;
      if (idx < 0) {
        // 引文可能被压缩了空白：忽略空白再找，同时保留原字符映射。
        const compact: string[] = [];
        const map: number[] = [];
        for (let i = 0; i < block.text.length; i++) {
          if (!/\s/.test(block.text[i])) { compact.push(block.text[i]); map.push(i); }
        }
        const compactQuote = quote.replace(/\s+/g, "");
        const ci = compactQuote ? compact.join("").indexOf(compactQuote) : -1;
        if (ci >= 0) {
          idx = map[ci];
          length = map[ci + compactQuote.length - 1] - idx + 1;
        }
      }
      if (idx >= 0) {
        const found = toPositions(bi, idx, idx + length);
        if (found) return found;
      }
      // 引文是截断后的长句时，退而使用前半段定位。
      if (idx < 0 && quote.length > 24) {
        const prefix = quote.slice(0, 24);
        const pi = block.text.indexOf(prefix);
        if (pi >= 0) {
          const found = toPositions(bi, pi, pi + prefix.length);
          if (found) return found;
        }
      }
    }
  }
  return null;
}
