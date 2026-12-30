import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

interface QuoteState {
  doubleOpen: boolean;
  singleOpen: boolean;
}

const URL_RE = /(?:https?:\/\/[^\s]+|www\.[^\s]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function isAsciiDigit(ch: string | undefined): boolean {
  return Boolean(ch && ch >= "0" && ch <= "9");
}

function isAsciiLetter(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z]/.test(ch));
}

/**
 * 按中文习惯规范化一段文本里的标点：
 * - 「」→“”、『』→‘’；直双引号按出现顺序配成 “”
 * - 半角逗号/句号/问号/叹号/分号/冒号/括号/方括号 → 全角
 * - ... / -- → …… / ——；单个 … 补成 ……
 * - 去掉中文标点两侧的多余空格
 * - 保护 URL、邮箱、小数和 12:30 这类数字内部标点
 * 返回替换次数和当前直引号配对状态（同一段落内跨文本节点保持）。
 */
export function normalizePunctuationFragment(
  input: string,
  state: QuoteState,
  prevChar?: string,
  nextChar?: string
): { text: string; count: number } {
  if (!input) return { text: input, count: 0 };

  const protectedParts: string[] = [];
  let s = input.replace(URL_RE, (match) => {
    const token = `\uE000${protectedParts.length}\uE001`;
    protectedParts.push(match);
    return token;
  });

  let count = 0;
  s = s.replace(/\.{3,}/g, () => { count++; return "……"; });
  s = s.replace(/(^|[^…])…(?![…])/g, (_m, p1: string) => { count++; return `${p1}……`; });
  s = s.replace(/-{2,}/g, () => { count++; return "——"; });

  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = i > 0 ? s[i - 1] : prevChar;
    const next = i + 1 < s.length ? s[i + 1] : nextChar;
    let repl: string | null = null;

    switch (ch) {
      case "「": repl = "“"; break;
      case "」": repl = "”"; break;
      case "『": repl = "‘"; break;
      case "』": repl = "’"; break;
      case "\"":
        repl = state.doubleOpen ? "“" : "”";
        state.doubleOpen = !state.doubleOpen;
        break;
      case "'":
        // 英文缩写/所有格里的撇号不动；其它位置按直单引号配对
        if (!isAsciiLetter(prev) && !isAsciiLetter(next) && !isAsciiDigit(prev) && !isAsciiDigit(next)) {
          repl = state.singleOpen ? "‘" : "’";
          state.singleOpen = !state.singleOpen;
        }
        break;
      case ",":
        if (!(isAsciiDigit(prev) && isAsciiDigit(next))) repl = "，";
        break;
      case ".":
        // 小数、版本号或英文缩写里的点不动（英文句末点仍按中文习惯转）
        if (!isAsciiDigit(next) && !(isAsciiLetter(prev) && isAsciiLetter(next))) repl = "。";
        break;
      case "!": repl = "！"; break;
      case "?": repl = "？"; break;
      case ";": repl = "；"; break;
      case ":":
        if (!(isAsciiDigit(prev) && isAsciiDigit(next))) repl = "：";
        break;
      case "(": repl = "（"; break;
      case ")": repl = "）"; break;
      case "[": repl = "【"; break;
      case "]": repl = "】"; break;
      case "~": repl = "～"; break;
      default: break;
    }

    if (repl !== null && repl !== ch) {
      count++;
      out += repl;
    } else {
      out += ch;
    }
  }

  // 中文标点两侧不留空格；开括号后也不留空格
  const beforeSpace = out.length;
  out = out
    .replace(/\s+([，。！？；：、）】》〉”’…])/g, "$1")
    .replace(/([（《〈【“‘「『，。！？；：、])\s+/g, "$1");
  count += beforeSpace - out.length;

  out = out.replace(/\uE000(\d+)\uE001/g, (_m, index: string) => protectedParts[Number(index)] ?? "");
  return { text: out, count };
}

type TextSegment = { node: ProseMirrorNode; pos: number };

/**
 * 对编辑器整章遍历文本节点做标点规范化，保留现有格式标记，作为一次可 Ctrl+Z 的事务。
 * 只改文本节点，不会解析/重写 HTML，也不动属性。
 */
export function normalizeChinesePunctuation(editor: Editor): number {
  const blocks: TextSegment[][] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.name === "codeBlock") return false;
    const segments: TextSegment[] = [];
    node.descendants((child, childPos) => {
      if (child.isText) segments.push({ node: child, pos: pos + 1 + childPos });
      return true;
    });
    blocks.push(segments);
    return false;
  });

  const replacements: { segment: TextSegment; text: string }[] = [];
  let total = 0;

  for (const segments of blocks) {
    const state: QuoteState = { doubleOpen: true, singleOpen: true };
    const texts = segments.map((s) => s.node.text ?? "");
    const full = texts.join("");
    let offset = 0;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const prev = offset > 0 ? full[offset - 1] : undefined;
      const next = offset + texts[i].length < full.length ? full[offset + texts[i].length] : undefined;
      const result = normalizePunctuationFragment(texts[i], state, prev, next);
      total += result.count;
      if (result.text !== texts[i]) replacements.push({ segment, text: result.text });
      offset += texts[i].length;
    }
  }

  if (replacements.length === 0) return total;

  const tr = editor.state.tr;
  for (let i = replacements.length - 1; i >= 0; i--) {
    const { segment, text } = replacements[i];
    tr.replaceWith(
      segment.pos,
      segment.pos + segment.node.nodeSize,
      segment.node.type.schema.text(text, segment.node.marks)
    );
  }
  editor.view.dispatch(tr);
  return total;
}
