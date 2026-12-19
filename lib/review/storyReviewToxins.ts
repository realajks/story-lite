import type {
  StoryReviewIssue,
  StoryReviewScore,
  StoryReviewToxicScan
} from "../prompts/storyReview.js";
import {
  DEFAULT_REVIEW_DETECTION,
  DEFAULT_REVIEW_SCORING,
  patternToRegExp,
  type StoryReviewDetectionConfig
} from "./storyReviewDetection.js";

/**
 * 词汇/句式扫描的默认清单（档案种子与旧报告兼容用）。
 * 实际复核以 review.md「## 检测标准」为准；本文件只负责执行扫描与评分。
 */
export const STORY_REVIEW_CONNECTOR_WORDS = DEFAULT_REVIEW_DETECTION.words;
export const STORY_REVIEW_SCORE_RULES = DEFAULT_REVIEW_SCORING;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function splitSentences(paragraph: string): string[] {
  const text = paragraph.trim();
  if (!text) return [];
  const out: string[] = [];
  const re = /[^。！？!?]+[。！？!?]*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const sentence = match[0].trim();
    if (sentence) out.push(sentence);
  }
  return out.length ? out : [text];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function connectorPattern(words: string[]): RegExp {
  // 长词优先：避免“紧接着”再被“接着”重复计数
  const sorted = [...words].filter(Boolean).sort((a, b) => b.length - a.length);
  return new RegExp(sorted.map(escapeRegExp).join("|"), "g");
}

/** 逐句扫描词汇类 AI 味与套路句式；只保留代表句与词频，控制输出体积。 */
export function scanStoryReviewConnectors(
  paragraphs: string[],
  detection: StoryReviewDetectionConfig = DEFAULT_REVIEW_DETECTION
): StoryReviewToxicScan {
  const re = detection.words.length ? connectorPattern(detection.words) : null;
  const patterns = detection.patterns.map((label) => ({ label, re: patternToRegExp(label) }));
  const wordCounts = new Map<string, number>();
  const examples: { example: StoryReviewToxicScan["examples"][number]; hits: number }[] = [];
  let sentenceCount = 0;
  let totalHits = 0;

  paragraphs.forEach((paragraph, paragraphIndex) => {
    const sentences = splitSentences(paragraph);
    sentences.forEach((sentence, sentenceIndex) => {
      sentenceCount += 1;
      const exactMatches = re ? (sentence.match(re) ?? []) : [];
      const patternMatches: string[] = [];
      for (const pattern of patterns) {
        const matched = sentence.match(pattern.re);
        if (matched?.length) patternMatches.push(...matched.map(() => pattern.label));
      }
      const matches = [...exactMatches, ...patternMatches];
      if (!matches.length) return;
      totalHits += matches.length;
      for (const word of matches) wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
      const uniqueWords = [...new Set(matches)];
      examples.push({
        hits: matches.length,
        example: {
          paragraph_index: paragraphIndex + 1,
          sentence_index: sentenceIndex + 1,
          text: sentence.length > 180 ? `${sentence.slice(0, 180)}…` : sentence,
          words: uniqueWords.slice(0, 10)
        }
      });
    });
  });

  const charCount = paragraphs.join("").replace(/\s+/g, "").length;
  const sortedWords = [...wordCounts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word, "zh-CN"))
    .slice(0, 80);

  // 先按命中密度挑代表句；同分按段落/句序稳定排序
  const topExamples = examples
    .sort((a, b) => b.hits - a.hits || a.example.paragraph_index - b.example.paragraph_index || a.example.sentence_index - b.example.sentence_index)
    .slice(0, 20)
    .map(({ example }) => example);

  return {
    sentence_count: sentenceCount,
    char_count: charCount,
    total_connector_hits: totalHits,
    hits_per_1000: charCount > 0 ? round2(totalHits / (charCount / 1000)) : 0,
    words: sortedWords,
    examples: topExamples
  };
}

function sumSeverityDeduction(
  issues: StoryReviewIssue[],
  max: number,
  weights: Record<string, number>
): number {
  return Math.min(max, issues.reduce((sum, issue) => sum + (weights[issue.severity] ?? 0), 0));
}

/**
 * 按 review.md「检测标准」动态评分；默认仍为 100 分制：
 * - 现有叙事 50 分：critical -10 / major -6 / minor -3 / suggestion -1，封顶 -50。
 * - 三毒瘤 50 分：事后旁白 20 分（同级扣分，封顶 -20）；AI味/机械表达 20 分（每千字允许 2 次，
 *   超出部分每次 -2，AI味条目按同级扣分，合并封顶 -20）；章尾钩子 10 分（同级扣分，封顶 -10）。
 */
export function scoreStoryReview(
  issues: StoryReviewIssue[],
  scan: StoryReviewToxicScan,
  detection: StoryReviewDetectionConfig = DEFAULT_REVIEW_DETECTION
): StoryReviewScore {
  const sc = detection.scoring;
  const weights = sc.severity;
  const existingIssues = issues.filter((issue) =>
    issue.category !== "ex_post_emotion" && issue.category !== "weak_hook" && issue.category !== "ai_flavor"
  );
  const exPostIssues = issues.filter((issue) => issue.category === "ex_post_emotion");
  const weakHookIssues = issues.filter((issue) => issue.category === "weak_hook");
  const aiFlavorIssues = issues.filter((issue) => issue.category === "ai_flavor");

  const existingDeduction = sumSeverityDeduction(existingIssues, sc.existing_max, weights);
  const existingScore = sc.existing_max - existingDeduction;
  const exPostDeduction = sumSeverityDeduction(exPostIssues, sc.ex_post_max, weights);
  const exPostScore = sc.ex_post_max - exPostDeduction;
  const weakHookDeduction = sumSeverityDeduction(weakHookIssues, sc.weak_hook_max, weights);
  const weakHookScore = sc.weak_hook_max - weakHookDeduction;

  const allowedHits = Math.ceil(Math.max(0, Math.ceil(scan.char_count / 1000) * sc.scan_allowed_per_1000));
  const overHits = Math.max(0, scan.total_connector_hits - allowedHits);
  const scanDeduction = Math.min(sc.ai_flavor_max, overHits * sc.scan_penalty_per_excess);
  const aiFlavorDeduction = sumSeverityDeduction(aiFlavorIssues, sc.ai_flavor_max, weights);
  const connectorDeduction = Math.min(sc.ai_flavor_max, scanDeduction + aiFlavorDeduction);
  const connectorScore = sc.ai_flavor_max - connectorDeduction;

  const toxicScore = exPostScore + connectorScore + weakHookScore;
  return {
    total: existingScore + toxicScore,
    existing: {
      max: sc.existing_max,
      score: existingScore,
      deduction: existingDeduction,
      issue_count: existingIssues.length
    },
    toxic: {
      max: sc.ex_post_max + sc.ai_flavor_max + sc.weak_hook_max,
      score: toxicScore,
      ex_post_emotion: {
        max: sc.ex_post_max,
        score: exPostScore,
        deduction: exPostDeduction,
        issue_count: exPostIssues.length
      },
      mechanical_connectors: {
        max: sc.ai_flavor_max,
        score: connectorScore,
        deduction: connectorDeduction,
        total_hits: scan.total_connector_hits,
        hits_per_1000: scan.hits_per_1000,
        allowed_hits: allowedHits,
        ai_flavor_issue_count: aiFlavorIssues.length,
        ai_flavor_deduction: aiFlavorDeduction,
        scan_deduction: scanDeduction
      },
      weak_hook: {
        max: sc.weak_hook_max,
        score: weakHookScore,
        deduction: weakHookDeduction,
        weak: weakHookIssues.length > 0
      }
    }
  };
}
