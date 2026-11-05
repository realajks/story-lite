/**
 * 文风量化自检（规则式 AIGC 轻量检测）。
 * 基准来自《写作要求.md》量化基准表（通用区间 / 爽文放宽）。
 */

export interface TextStats {
  charCount: number;          // 去空白字符数
  sentenceCount: number;
  avgSentenceLen: number;
  medianSentenceLen: number;
  paragraphCount: number;
  avgParagraphLen: number;
  commaColonRatio: number;    // 逗号 : 句号
  leDensity: number;          // "了"/千字
  zheDensity: number;         // "着"/千字
  guoDensity: number;         // "过"/千字
  ellipsisDensity: number;    // "…"/千字
  dashDensity: number;        // "——"/千字
  exclamationDensity: number; // "！"/千字
}

export interface Baseline {
  sentenceLen: [number, number];      // 句长均值区间
  sentenceLenMedian: [number, number];
  paragraphLen: [number, number];     // 段长均值区间
  commaColonRatio: [number, number];
  leDensity: [number, number];
  zheDensity: [number, number];
  guoDensity: [number, number];       // 上限
  ellipsisDensity: [number, number];
  dashDensity: [number, number];      // 区间（题材相关）
  exclamationDensity: [number, number];
}

/** 通用基准（写作要求.md 量化基准表） */
export const BASELINE_GENERAL: Baseline = {
  sentenceLen: [15, 19],
  sentenceLenMedian: [12, 16],
  paragraphLen: [25, 33],
  commaColonRatio: [1.4, 1.5],
  leDensity: [10, 21],
  zheDensity: [5, 10],
  guoDensity: [0, 4],
  ellipsisDensity: [1.3, 4.0],
  dashDensity: [0, 0.4],
  exclamationDensity: [3, 6]
};

/** 爽文放宽基准（穿书/都市爽文：句长≤23、段长≤46、感叹号≤9、破折号 1.6–2.6） */
export const BASELINE_LENIENT: Baseline = {
  sentenceLen: [15, 23],
  sentenceLenMedian: [12, 21],
  paragraphLen: [25, 46],
  commaColonRatio: [1.4, 1.5],
  leDensity: [10, 21],
  zheDensity: [5, 10],
  guoDensity: [0, 4],
  ellipsisDensity: [2, 4],
  dashDensity: [1.6, 2.6],
  exclamationDensity: [3, 9]
};

export interface Deviation {
  metric: string;
  label: string;
  value: number;
  range: [number, number];
  unit: string;
  level: "warn" | "error";
}

/** 按题材选基准：含"爽"字 → 爽文放宽；体育/市井 → 省略号上限放宽到 6 */
export function pickBaseline(genre: string): Baseline {
  const base = genre.includes("爽") ? BASELINE_LENIENT : BASELINE_GENERAL;
  if (genre.includes("体育") || genre.includes("市井") || genre.includes("现实")) {
    return { ...base, ellipsisDensity: [1.3, 6] };
  }
  return base;
}

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** 按段落切分（空行/换行分隔）；HTML 输入先按 <p> 块切 */
export function splitParagraphs(htmlOrText: string): string[] {
  if (htmlOrText.includes("<")) {
    const blocks = htmlOrText.split(/<p[^>]*>/).filter((b) => b.includes("</p>") || b.trim());
    return blocks
      .map((b) => stripHtml(b))
      .map((b) => b.trim())
      .filter(Boolean);
  }
  return htmlOrText
    .split(/\n\s*\n|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function computeStats(text: string): TextStats {
  const clean = stripHtml(text);
  const charCount = clean.replace(/\s/g, "").length;

  // 分句：句号/感叹号/问号（省略号视为句内停顿，不拆）
  const sentences = clean
    .split(/[。！？]+/)
    .map((s) => s.replace(/[。！？…]/g, "").trim())
    .filter(Boolean);
  const sentenceLens = sentences.map((s) => s.replace(/\s/g, "").length);
  const sentenceCount = sentenceLens.length;

  const paragraphs = splitParagraphs(text).map((p) => p.replace(/\s/g, "").length);
  const paragraphCount = paragraphs.length;

  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const avgSentenceLen = sentenceCount ? sum(sentenceLens) / sentenceCount : 0;
  const sorted = [...sentenceLens].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianSentenceLen = sorted.length
    ? sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    : 0;
  const avgParagraphLen = paragraphCount ? sum(paragraphs) / paragraphCount : 0;

  const commaCount = (clean.match(/[，,]/g) ?? []).length;
  const periodCount = (clean.match(/[。]/g) ?? []).length;
  const commaColonRatio = periodCount ? commaCount / periodCount : commaCount > 0 ? commaCount : 0;

  const density = (re: RegExp) => (charCount ? ((clean.match(re) ?? []).length * 1000) / charCount : 0);

  return {
    charCount,
    sentenceCount,
    avgSentenceLen: round2(avgSentenceLen),
    medianSentenceLen: round2(medianSentenceLen),
    paragraphCount,
    avgParagraphLen: round2(avgParagraphLen),
    commaColonRatio: round2(commaColonRatio),
    leDensity: round2(density(/了/g)),
    zheDensity: round2(density(/着/g)),
    guoDensity: round2(density(/过/g)),
    ellipsisDensity: round2(density(/…|\.{3}/g)),
    dashDensity: round2(density(/——|—{2}/g)),
    exclamationDensity: round2(density(/！/g))
  };
}

/** 对照基准，输出偏差清单 */
export function checkBaseline(stats: TextStats, baseline: Baseline): Deviation[] {
  const out: Deviation[] = [];
  const inRange = (v: number, [lo, hi]: [number, number]) => v >= lo && v <= hi;
  const push = (
    metric: string, label: string, value: number, range: [number, number],
    unit: string, level: Deviation["level"]
  ) => out.push({ metric, label, value, range, unit, level });

  if (stats.sentenceCount >= 2 && !inRange(stats.avgSentenceLen, baseline.sentenceLen))
    push("sentenceLen", "句长均值", stats.avgSentenceLen, baseline.sentenceLen, "字", "warn");
  if (stats.sentenceCount >= 2 && !inRange(stats.medianSentenceLen, baseline.sentenceLenMedian))
    push("sentenceLenMedian", "句长中位数", stats.medianSentenceLen, baseline.sentenceLenMedian, "字", "warn");
  if (stats.paragraphCount >= 2 && !inRange(stats.avgParagraphLen, baseline.paragraphLen))
    push("paragraphLen", "段长均值", stats.avgParagraphLen, baseline.paragraphLen, "字", "warn");
  if (stats.paragraphCount >= 2 && !inRange(stats.commaColonRatio, baseline.commaColonRatio))
    push("commaColonRatio", "逗号:句号", stats.commaColonRatio, baseline.commaColonRatio, "", "warn");
  if (stats.charCount >= 100) {
    if (!inRange(stats.leDensity, baseline.leDensity))
      push("leDensity", "\"了\"密度", stats.leDensity, baseline.leDensity, "/千字", "warn");
    if (!inRange(stats.zheDensity, baseline.zheDensity))
      push("zheDensity", "\"着\"密度", stats.zheDensity, baseline.zheDensity, "/千字", "warn");
    if (stats.guoDensity > baseline.guoDensity[1])
      push("guoDensity", "\"过\"密度", stats.guoDensity, baseline.guoDensity, "/千字", "warn");
    if (stats.ellipsisDensity > baseline.ellipsisDensity[1])
      push("ellipsisDensity", "省略号密度", stats.ellipsisDensity, baseline.ellipsisDensity, "/千字", "warn");
    if (stats.dashDensity > baseline.dashDensity[1])
      push("dashDensity", "破折号密度", stats.dashDensity, baseline.dashDensity, "/千字", "warn");
    if (stats.exclamationDensity > baseline.exclamationDensity[1])
      push("exclamationDensity", "感叹号密度", stats.exclamationDensity, baseline.exclamationDensity, "/千字", "warn");
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
