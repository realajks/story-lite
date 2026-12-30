import type { StoryReviewIssue, StoryReviewReport } from "./storyReview.js";

const CATEGORY_LABEL: Record<StoryReviewIssue["category"], string> = {
  event_coverage: "事件覆盖",
  causality: "因果衔接",
  motivation: "人物动机",
  pov: "视角连续",
  emotion_arc: "情绪弧线",
  scene_transition: "场景转场",
  scene_pacing: "场景与节奏",
  ending: "结尾落点（本章承诺）",
  ex_post_emotion: "事后旁白总结情绪",
  ai_flavor: "AI味/套路化表达",
  weak_hook: "章尾钩子软弱（追读牵引）",
  other: "其他"
};

const SEVERITY_LABEL: Record<StoryReviewIssue["severity"], string> = {
  critical: "严重",
  major: "重要",
  minor: "一般",
  suggestion: "建议"
};

function locationText(issue: StoryReviewIssue): string {
  const parts: string[] = [];
  if (issue.paragraph_index) parts.push(`第${issue.paragraph_index}段`);
  if (issue.quote) parts.push(`引文“${issue.quote.length > 70 ? `${issue.quote.slice(0, 70)}…` : issue.quote}”`);
  if (issue.shot_id) parts.push(`镜头${issue.shot_id}`);
  if (issue.scene_index) parts.push(`场景${issue.scene_index}`);
  if (issue.source_field) parts.push(`来源${issue.source_field}`);
  return parts.join("；");
}

function issueLines(issues: StoryReviewIssue[]): string {
  if (!issues.length) return "（无）";
  return issues.map((issue, index) =>
    `${index + 1}. [${SEVERITY_LABEL[issue.severity]} / ${CATEGORY_LABEL[issue.category]}] ${locationText(issue)}\n` +
    `   问题：${issue.reason}\n` +
    `   建议：${issue.suggestion}`
  ).join("\n");
}

/** 复核修订的输出契约（字段固定；修订要求由 review.md「复核修订」模式提供）。 */
export function reviewRevisionOutputContract(): string {
  return `只输出一个 JSON 对象：{"revised":"修订后的完整 HTML 正文","note":"简短改动说明（≤200字）"}。不要输出 Markdown 代码块、解释或其他字段。`;
}

export function reviewRevisionSystemPrompt(revisionRequirements: string): string {
  return `${(revisionRequirements ?? "").trim() || "你是小说修订编辑。根据复核报告对当前章节做定点修订与润色；只输出修订后的完整 HTML 与简短说明。"}

${reviewRevisionOutputContract()}`;
}

export function reviewRevisionUserPrompt(input: {
  chapterNo: number;
  title: string;
  content: string;
  report: StoryReviewReport;
  rules: string;
  tagRules?: Record<string, string>;
  highlightRule?: string;
  highlightShots?: { seq: number; title: string; reason?: string; role?: string }[];
}): string {
  const { chapterNo, title, content, report, rules, tagRules, highlightRule, highlightShots } = input;
  const narrativeIssues = report.issues.filter((i) =>
    i.category !== "ex_post_emotion" && i.category !== "weak_hook" && i.category !== "ai_flavor"
  );
  const exPostIssues = report.issues.filter((i) => i.category === "ex_post_emotion");
  const aiFlavorIssues = report.issues.filter((i) => i.category === "ai_flavor");
  const weakHookIssues = report.issues.filter((i) => i.category === "weak_hook");
  const scan = report.toxic_scan;
  const connectorScore = report.score?.toxic.mechanical_connectors;
  const max = report.score ? report.score.existing.max + report.score.toxic.max : 100;

  const connectorLines = scan
    ? [
        `命中 ${scan.total_connector_hits} 次 / 每千字 ${scan.hits_per_1000.toFixed(2)} 次` +
          (connectorScore ? `（允许 ${connectorScore.allowed_hits} 次，当前扣 ${connectorScore.deduction} 分）` : ""),
        scan.words.length ? `词频：${scan.words.map((w) => `${w.word}×${w.count}`).join("、")}` : "词频：无",
        scan.examples.length
          ? `代表句：\n${scan.examples.map((e) => `- 第${e.paragraph_index}段第${e.sentence_index}句：${e.text}`).join("\n")}`
          : "代表句：无"
      ].join("\n")
    : "本次没有 AI 味/机械表达扫描数据；仍按默认润色要求控制连接词和 AI 腔。";

  const tagLines = tagRules && Object.keys(tagRules).length
    ? Object.entries(tagRules).map(([tag, rule]) => `### ${tag}\n${rule}`).join("\n\n")
    : "（本故事的写作要求里没有对应分镜标签写法，或报告未提供标签。）";
  const highlightLines = highlightShots?.length
    ? highlightShots.map((s) => {
        const role = s.role === "main" ? "主重头戏" : s.role === "secondary" ? "副重头戏" : "重头戏";
        return `- ${role}：镜${s.seq}《${s.title}》${s.reason ? `：${s.reason}` : ""}`;
      }).join("\n")
    : "（本章未标记重头戏）";
  const highlightSection =
    highlightShots?.length
      ? `\n\n## 本章重头戏（修订时保持其展开程度与写法）\n${highlightLines}` +
        (highlightRule?.trim() ? `\n\n## 重头戏写作要求\n${highlightRule.trim()}` : "")
      : "";

  return `请根据复核报告修订以下章节正文。

## 章节
第 ${chapterNo} 章《${title}》

## 当前正文（HTML）
${content}

## 复核报告
评分：${report.score ? `${report.score.total}/${max}（现有叙事 ${report.score.existing.score}/${report.score.existing.max}；三毒瘤 ${report.score.toxic.score}/${report.score.toxic.max}）` : "（旧报告无评分，仅供修订参考）"}

### 现有叙事问题
${issueLines(narrativeIssues)}

### 事后旁白总结情绪（ex_post_emotion）
${issueLines(exPostIssues)}

### AI味/套路化表达（ai_flavor）
${issueLines(aiFlavorIssues)}

### 章尾钩子软弱（weak_hook）
${issueLines(weakHookIssues)}

### AI味/机械表达扫描（由系统逐句统计词汇与固定句式，含对话）
${connectorLines}

## 写作要求与默认润色要求
${rules || "（无）"}

## 分镜标签写作要求（供修订时对照）
${tagLines}${highlightSection}`;
}
