/**
 * 写作要求里的分镜标签写法段（兼容两种 H2 标题）：
 *   ## 分镜标签写作要求
 *   ## 四、分镜写作要求：
 * 下面用 `### 标签名` 分节：
 *   ### 反讽
 *   多写角色对话中的反问……
 *   ### 危机
 *   ……
 * 标签名与分镜 `end_beat.type` 对应；解析后按镜注入成章/扩写/修订。
 * 另兼容独立的「## 重头戏写作要求」段（不属于 11 个标签）：只对 highlight=true 的分镜额外注入。
 * 没有这一节时返回空表，原写作要求文本不变。
 */

export interface StyleTagRulesResult {
  rules: Record<string, string>;
  tags: string[];
  /** 重头戏写法（独立于分镜标签；没有该段时为空串） */
  highlightRule: string;
  /** 去掉标签段后的写作要求正文，避免与按镜注入重复 */
  cleanText: string;
}

// 兼容「## 分镜标签写作要求」与带序号、省略“标签”的「## 四、分镜写作要求：」。
const HEADING_RE = /^##\s*(?:[一二三四五六七八九十百0-9]+[、.．]\s*)?分镜(?:标签)?写作要求\s*[：:]?\s*$/;
// 重头戏是独立于 11 个标签的标记；兼容带序号、写作要求/写法等标题。
const HIGHLIGHT_HEADING_RE = /^##\s*(?:[一二三四五六七八九十百0-9]+[、.．]\s*)?重头戏(?:写作要求|写法要求|写法)?\s*[：:]?\s*$/;
const ANY_H2_RE = /^##\s+/;
const TAG_RE = /^###\s*(.+?)\s*$/;

function findSection(lines: string[], heading: RegExp): { start: number; end: number } | null {
  for (let i = 0; i < lines.length; i += 1) {
    if (!heading.test(lines[i].trim())) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (ANY_H2_RE.test(lines[j])) {
        end = j;
        break;
      }
    }
    return { start: i, end };
  }
  return null;
}

export function extractStyleTagRules(styleText: string): StyleTagRulesResult {
  const text = String(styleText ?? "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const tagRange = findSection(lines, HEADING_RE);
  const highlightRange = findSection(lines, HIGHLIGHT_HEADING_RE);
  if (!tagRange && !highlightRange) {
    return { rules: {}, tags: [], highlightRule: "", cleanText: text.trim() };
  }

  const rules: Record<string, string> = {};
  const tags: string[] = [];
  if (tagRange) {
    const section = lines.slice(tagRange.start + 1, tagRange.end);
    let current: string | null = null;
    let buf: string[] = [];
    const flush = () => {
      if (!current) return;
      const value = buf.join("\n").trim();
      if (value) {
        if (!tags.includes(current)) tags.push(current);
        rules[current] = rules[current] ? `${rules[current]}\n${value}` : value;
      }
    };
    for (const raw of section) {
      const tagMatch = raw.trim().match(TAG_RE);
      if (tagMatch) {
        flush();
        current = tagMatch[1].replace(/[#*]/g, "").trim();
        buf = [];
      } else if (current) {
        buf.push(raw);
      }
    }
    flush();
  }

  const highlightRule = highlightRange
    ? lines.slice(highlightRange.start + 1, highlightRange.end).join("\n").trim()
    : "";

  const ranges = [tagRange, highlightRange].filter(
    (r): r is { start: number; end: number } => Boolean(r)
  );
  const cleanLines = lines.filter((_, idx) => !ranges.some((r) => idx >= r.start && idx < r.end));
  const cleanText = cleanLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { rules, tags, highlightRule, cleanText };
}

/** 只保留本章实际用到的标签（保持标签写法原样；未命中的不注入）。 */
export function filterTagRules(
  rules: Record<string, string>,
  usedTags: Iterable<string>
): Record<string, string> {
  const used = new Set([...usedTags].map((t) => t.trim()).filter(Boolean));
  const out: Record<string, string> = {};
  for (const [tag, rule] of Object.entries(rules)) {
    if (used.has(tag)) out[tag] = rule;
  }
  return out;
}
