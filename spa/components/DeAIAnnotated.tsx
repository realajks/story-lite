"use client";

import { useMemo } from "react";
import type { DeAIIssue, DeAISeverity } from "../types";
import { splitReviewParagraphs, locateReviewQuote } from "./StoryReviewAnnotated";
import { STORY_REVIEW_SEVERITY_STYLE } from "../lib/storyReviewLabels";

interface TextRange {
  start: number;
  end: number;
}

const SEVERITY_LABEL: Record<DeAISeverity, string> = {
  major: "重要",
  minor: "一般",
  suggestion: "建议"
};

function shortText(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function noteText(issue: DeAIIssue): string {
  return `〔${issue.rule_id} ${issue.rule_name}·${SEVERITY_LABEL[issue.severity]}：${shortText(issue.reason, 60)}（建议：${shortText(issue.suggestion, 45)}）〕`;
}

function fullNoteTitle(issue: DeAIIssue): string {
  return `规则 ${issue.rule_id} ${issue.rule_name}·${SEVERITY_LABEL[issue.severity]}\n原因：${issue.reason}\n建议：${issue.suggestion}`;
}

/** 去AI味检测结果的只读正文标注：按原段落渲染，给引文铺底色并在后面用〔〕标原因与建议。 */
export default function DeAIAnnotated({
  contentHtml,
  issues
}: {
  contentHtml: string;
  issues: DeAIIssue[];
}) {
  const paragraphs = useMemo(() => splitReviewParagraphs(contentHtml), [contentHtml]);
  const { grouped, unlocated } = useMemo(() => {
    const map = new Map<number, DeAIIssue[]>();
    const lost: DeAIIssue[] = [];
    const add = (index: number, issue: DeAIIssue) => {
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
        底色加粗 = 问题引文；橙色 重要 / 蓝色 一般 / 灰色 建议；〔〕= 规则编号、原因与建议。
        这是只读问题标注，不会修改正文；请用下方修改对照勾选要采用的修改块，点应用后才会写回正文。
      </div>
      <div style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "10px 12px", background: "var(--bg)" }}>
        {paragraphs.map((text, index) => {
          const list = grouped.get(index) ?? [];
          const located: { issue: DeAIIssue; range: TextRange }[] = [];
          const unplaced: DeAIIssue[] = [];
          for (const issue of list) {
            const range = issue.quote ? locateReviewQuote(text, issue.quote) : null;
            if (range) located.push({ issue, range });
            else unplaced.push(issue);
          }
          located.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
          const chosen: { issue: DeAIIssue; range: TextRange }[] = [];
          let lastEnd = -1;
          for (const item of located) {
            if (item.range.start < lastEnd) {
              unplaced.push(item.issue);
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
