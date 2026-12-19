"use client";

import type { StoryReviewIssue } from "../types";
import {
  STORY_REVIEW_CATEGORY_LABEL,
  STORY_REVIEW_SEVERITY_LABEL,
  STORY_REVIEW_SEVERITY_STYLE
} from "../lib/storyReviewLabels";

interface IssueGroup {
  paragraph: number | null;
  issues: StoryReviewIssue[];
}

/** 同一段的多个问题合并成一组显示；没有段落号的归入“未标注段落”。 */
export function groupStoryReviewIssues(issues: StoryReviewIssue[]): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const issue of issues) {
    const key = issue.paragraph_index ? `p:${issue.paragraph_index}` : "none";
    const existing = groups.get(key);
    if (existing) existing.issues.push(issue);
    else groups.set(key, { paragraph: issue.paragraph_index ?? null, issues: [issue] });
  }
  return [...groups.values()].sort((a, b) => {
    if (a.paragraph === null && b.paragraph === null) return 0;
    if (a.paragraph === null) return 1;
    if (b.paragraph === null) return -1;
    return a.paragraph - b.paragraph;
  });
}

export default function StoryReviewIssueGroups({ issues }: { issues: StoryReviewIssue[] }) {
  if (!issues.length) return <div className="ed-stat">未记录问题。</div>;
  return (
    <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
      {groupStoryReviewIssues(issues).map((group) => (
        <div key={group.paragraph === null ? "none" : group.paragraph} style={{ fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>
            {group.paragraph === null ? "未标注段落" : `第 ${group.paragraph} 段`}
            <span className="ed-stat"> · {group.issues.length} 个问题</span>
          </div>
          <ul style={{ margin: "2px 0 0 18px", padding: 0 }}>
            {group.issues.map((issue) => (
              <li key={issue.id} style={{ marginTop: 2 }}>
                <b style={{ color: STORY_REVIEW_SEVERITY_STYLE[issue.severity].fg }}>
                  {STORY_REVIEW_CATEGORY_LABEL[issue.category]} · {STORY_REVIEW_SEVERITY_LABEL[issue.severity]}
                </b>
                ：{issue.reason}
                {issue.suggestion ? (
                  <span style={{ color: "var(--text-dim)" }}>（建议：{issue.suggestion}）</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
