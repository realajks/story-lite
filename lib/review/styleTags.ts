/**
 * 写作要求里的「## 分镜标签写作要求」段：
 *   ### 反讽
 *   多写角色对话中的反问……
 *   ### 危机
 *   ……
 * 标签名与分镜 `end_beat.type` 对应；解析后按镜注入成章/扩写/修订。
 * 没有这一节时返回空表，原写作要求文本不变。
 */

export interface StyleTagRulesResult {
  rules: Record<string, string>;
  tags: string[];
  /** 去掉标签段后的写作要求正文，避免与按镜注入重复 */
  cleanText: string;
}

const HEADING_RE = /^##\s*分镜标签写作要求\s*$/;
const ANY_H2_RE = /^##\s+/;
const TAG_RE = /^###\s*(.+?)\s*$/;

export function extractStyleTagRules(styleText: string): StyleTagRulesResult {
  const text = String(styleText ?? "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    if (HEADING_RE.test(lines[i].trim())) {
      start = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (ANY_H2_RE.test(lines[j])) {
          end = j;
          break;
        }
      }
      break;
    }
  }
  if (start < 0) return { rules: {}, tags: [], cleanText: text.trim() };

  const section = lines.slice(start + 1, end);
  const rules: Record<string, string> = {};
  const tags: string[] = [];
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

  const cleanLines = [...lines.slice(0, start), ...lines.slice(end)];
  const cleanText = cleanLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { rules, tags, cleanText };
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
