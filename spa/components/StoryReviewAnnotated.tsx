"use client";

import { useMemo } from "react";
import type { StoryReviewIssue } from "../types";
import {
  STORY_REVIEW_CATEGORY_LABEL,
  STORY_REVIEW_SEVERITY_LABEL,
  STORY_REVIEW_SEVERITY_STYLE
} from "../lib/storyReviewLabels";

interface TextRange {
  start: number;
  end: number;
}

/** 与后端 splitParagraphs 相同的段落口径：HTML 先按 <p> 切块，再去标签。 */
export function splitReviewParagraphs(htmlOrText: string): string[] {
  if (htmlOrText.includes("<")) {
    return htmlOrText.split(/<p[^>]*>/)
      .filter((block) => block.includes("</p>") || block.trim())
      .map(stripReviewHtml)
      .map((block) => block.trim())
      .filter(Boolean);
  }
  return htmlOrText.split(/\n\s*\n|\n/).map((line) => line.trim()).filter(Boolean);
}

function stripReviewHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** 在段落中定位复核引文；先精确匹配，失败后按“忽略空白/标点”的口径容错匹配。 */
export function locateReviewQuote(text: string, quote: string): TextRange | null {
  const q = quote.trim();
  if (!q) return null;
  const exact = text.indexOf(q);
  if (exact >= 0) return { start: exact, end: exact + q.length };
  const normalizeLoose = (value: string) => value.replace(/[\s\p{P}\p{S}]/gu, "").toLocaleLowerCase();
  const looseQuote = normalizeLoose(q);
  if (!looseQuote) return null;
  let looseText = "";
  const positions: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (/[\s\p{P}\p{S}]/u.test(ch)) continue;
    const normalized = ch.toLocaleLowerCase();
    looseText += normalized;
    for (let j = 0; j < normalized.length; j += 1) positions.push(i);
  }
  const found = looseText.indexOf(looseQuote);
  if (found < 0) return null;
  const start = positions[found];
  const end = positions[found + looseQuote.length - 1] + 1;
  return { start, end };
}

function shortText(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function noteText(issue: StoryReviewIssue): string {
  return `〔${STORY_REVIEW_CATEGORY_LABEL[issue.category]}·${STORY_REVIEW_SEVERITY_LABEL[issue.severity]}：${shortText(issue.reason, 70)}（建议：${shortText(issue.suggestion, 50)}）〕`;
}

function fullNoteTitle(issue: StoryReviewIssue): string {
  return `${STORY_REVIEW_CATEGORY_LABEL[issue.category]}·${STORY_REVIEW_SEVERITY_LABEL[issue.severity]}\n原因：${issue.reason}\n建议：${issue.suggestion}`;
}

/**
 * “只分析”的正文标注：按原段落渲染全文，在引文底下铺底色加粗，并在引文后
 * 用〔〕直接写出问题类别、严重度、原因与建议。只读，不修改正文。
 */
export default function StoryReviewAnnotated({
  contentHtml,
  issues
}: {
  contentHtml: string;
  issues: StoryReviewIssue[];
}) {
  const paragraphs = useMemo(() => splitReviewParagraphs(contentHtml), [contentHtml]);
  const { grouped, unlocated } = useMemo(() => {
    const map = new Map<number, StoryReviewIssue[]>();
    const lost: StoryReviewIssue[] = [];
    const add = (index: number, issue: StoryReviewIssue) => {
      const list = map.get(index);
      if (list) list.push(issue);
      else map.set(index, [issue]);
    };
    for (const issue of issues) {
      if (issue.paragraph_index) {
        if (issue.paragraph_index >= 1 && issue.paragraph_index <= paragraphs.length) {
          add(issue.paragraph_index - 1, issue);
        } else {
          lost.push(issue);
        }
        continue;
      }
      if (issue.quote) {
        const index = paragraphs.findIndex((p) => locateReviewQuote(p, issue.quote as string));
        if (index >= 0) {
          add(index, issue);
          continue;
        }
      }
      lost.push(issue);
    }
    return { grouped: map, unlocated: lost };
  }, [issues, paragraphs]);

  if (!paragraphs.length) {
    return <div className="ed-stat">本章没有可标注的正文。</div>;
  }

  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 6, lineHeight: 1.7 }}>
        底色加粗 = 问题引文；红色 严重 / 橙色 重要 / 蓝色 一般 / 灰色 建议；〔〕= 问题类别、原因与建议。
        这是只读标注，不会修改正文，请到上方编辑器手动修改。
      </div>
      <div style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "10px 12px", background: "var(--bg)" }}>
        {paragraphs.map((text, index) => {
          const list = grouped.get(index) ?? [];
          const located: { issue: StoryReviewIssue; range: TextRange }[] = [];
          const unplaced: StoryReviewIssue[] = [];
          for (const issue of list) {
            const range = issue.quote ? locateReviewQuote(text, issue.quote) : null;
            if (range) located.push({ issue, range });
            else unplaced.push(issue);
          }
          located.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
          const chosen: { issue: StoryReviewIssue; range: TextRange }[] = [];
          let lastEnd = -1;
          for (const item of located) {
            if (item.range.start < lastEnd) {
              unplaced.push(item.issue); // 引文重叠：仍展示问题，只是不再重复铺底色
            } else {
              chosen.push(item);
              lastEnd = item.range.end;
            }
          }
          const nodes: React.ReactNode[] = [];
          let cursor = 0;
          chosen.forEach((item) => {
            const style = STORY_REVIEW_SEVERITY_STYLE[item.issue.severity];
            if (item.range.start > cursor) nodes.push(text.slice(cursor, item.range.start));
            nodes.push(
              <mark
                key={`mark-${item.issue.id}`}
                title={fullNoteTitle(item.issue)}
                style={{
                  backgroundColor: style.bg,
                  borderBottom: `2px solid ${style.border}`,
                  color: "inherit",
                  fontWeight: 700,
                  padding: "0 1px",
                  borderRadius: 3
                }}
              >
                {text.slice(item.range.start, item.range.end)}
              </mark>
            );
            nodes.push(
              <span
                key={`note-${item.issue.id}`}
                title={fullNoteTitle(item.issue)}
                style={{ color: style.fg, fontSize: 12, fontWeight: 600, marginLeft: 2, marginRight: 2 }}
              >
                {noteText(item.issue)}
              </span>
            );
            cursor = item.range.end;
          });
          if (cursor < text.length) nodes.push(text.slice(cursor));
          unplaced.forEach((issue) => {
            const style = STORY_REVIEW_SEVERITY_STYLE[issue.severity];
            nodes.push(
              <span
                key={`unplaced-${issue.id}`}
                title={fullNoteTitle(issue)}
                style={{ color: style.fg, fontSize: 12, fontWeight: 600, marginLeft: 2, marginRight: 2 }}
              >
                {noteText(issue)}
              </span>
            );
          });
          return (
            <p key={index} style={{ margin: "0 0 10px", lineHeight: 1.95, fontSize: 15, whiteSpace: "pre-wrap" }}>
              <span style={{ color: "var(--text-faint)", fontSize: 11, marginRight: 6, userSelect: "none" }}>
                {index + 1}
              </span>
              {nodes}
            </p>
          );
        })}
      </div>
      {unlocated.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 4 }}>
            未能定位到正文段落的问题（{unlocated.length} 条）：
          </div>
          <ul style={{ margin: "0 0 0 18px", padding: 0, fontSize: 12 }}>
            {unlocated.map((issue) => (
              <li key={issue.id} style={{ marginTop: 3, color: STORY_REVIEW_SEVERITY_STYLE[issue.severity].fg }}>
                {noteText(issue)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
