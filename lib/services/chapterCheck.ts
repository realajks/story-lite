import {
  getChapter,
  updateChapter,
  type ChapterRow,
  type ChapterValidation,
  type ChapterValidationIssue
} from "./outline.js";
import { getChapterContent, countWords } from "./content.js";
import { stripHtml, splitParagraphs } from "../review/stats.js";

/** 章级目标字数：优先章纲目标，其次章设定，最后 3000 */
export function chapterTargetWords(ch: Pick<ChapterRow, "plan" | "word_target">): number {
  const v = Number(ch.plan?.target_words) || Number(ch.word_target) || 3000;
  return Math.max(100, Math.round(v));
}

/** 正文/目标变了 → 旧体检结果过期 */
export function validationStale(ch: ChapterRow, contentUpdatedAt: number): boolean {
  const v = ch.validation;
  if (!v) return false;
  return v.content_at !== contentUpdatedAt || v.target_words !== chapterTargetWords(ch);
}

function sentenceCount(text: string): number {
  const parts = text.split(/[。！？!?…]+/).map((s) => s.replace(/\s/g, "")).filter(Boolean);
  return Math.max(1, parts.length);
}

function quoteIssues(plain: string): ChapterValidationIssue[] {
  const issues: ChapterValidationIssue[] = [];
  const pairs: [string, string, string][] = [
    ["“", "”", "中文双引号"],
    ["‘", "’", "中文单引号"],
    ["「", "」", "直角引号"]
  ];
  for (const [open, close, label] of pairs) {
    const l = (plain.match(new RegExp(open, "g")) ?? []).length;
    const r = (plain.match(new RegExp(close, "g")) ?? []).length;
    if (l !== r) {
      issues.push({
        code: "QUOTE",
        level: "warn",
        message: `${label}不配对（左 ${l} / 右 ${r}）`
      });
    }
  }
  const ascii = (plain.match(/"/g) ?? []).length;
  if (ascii % 2 === 1) {
    issues.push({ code: "QUOTE", level: "warn", message: `英文双引号数量为奇数（${ascii} 个，可能未闭合）` });
  }
  return issues;
}

/**
 * 纯规则体检（不调模型）：
 * - WORD_LOW 是唯一 fail 项（< 目标 90%）；其余均为 warn，不阻断阅读。
 * - 字数使用统一口径 countWords（去 HTML 标签）。
 */
export function validateChapterContent(
  html: string,
  target: number
): { word_count: number; pass: boolean; issues: ChapterValidationIssue[] } {
  const safeTarget = Number.isFinite(target) && target > 0 ? Math.round(target) : 3000;
  const minWords = Math.ceil(safeTarget * 0.9);
  const highWords = Math.round(safeTarget * 1.2);
  const word_count = countWords(html);
  const plain = stripHtml(html);
  const issues: ChapterValidationIssue[] = [];

  if (word_count < minWords) {
    issues.push({
      code: "WORD_LOW",
      level: "fail",
      message: `字数 ${word_count}，目标 ${safeTarget}（低于 90%，至少 ${minWords} 字）`
    });
  }
  if (word_count > highWords) {
    issues.push({
      code: "WORD_HIGH",
      level: "warn",
      message: `字数 ${word_count}，比目标 ${safeTarget} 高 ${Math.round((word_count / safeTarget - 1) * 100)}%`
    });
  }

  const meta = [...new Set(plain.match(/上一章|本章|前文|读者|作者/g) ?? [])];
  if (meta.length) {
    issues.push({
      code: "META",
      level: "warn",
      message: `正文出现元叙述：${meta.join("、")}`
    });
  }

  issues.push(...quoteIssues(plain));

  const paragraphs = splitParagraphs(html).filter((p) => p.replace(/\s/g, "").length > 0);
  const singles = paragraphs.filter((p) => sentenceCount(p) === 1).length;
  if (singles > 5) {
    issues.push({
      code: "PARA_SINGLE",
      level: "warn",
      message: `单句成段 ${singles} 处（建议 ≤5）`
    });
  }

  return {
    word_count,
    pass: !issues.some((i) => i.level === "fail"),
    issues
  };
}

/** 读当前正文并体检，结果写回 chapter.json；无正文时抛错 */
export function runChapterValidation(
  chapterId: string,
  opts: { source: ChapterValidation["source"]; round?: number }
): ChapterValidation {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const content = getChapterContent(chapterId);
  const html = content?.user_version || content?.ai_draft || "";
  if (!stripHtml(html).trim()) throw new Error("本章还没有正文，无法体检");

  const target = chapterTargetWords(ch);
  const r = validateChapterContent(html, target);
  const validation: ChapterValidation = {
    checked_at: Date.now(),
    content_at: content?.updated_at ?? 0,
    word_count: r.word_count,
    target_words: target,
    pass: r.pass,
    issues: r.issues,
    round: opts.round ?? ch.validation?.round ?? 0,
    source: opts.source
  };
  updateChapter(chapterId, { validation });
  return validation;
}
