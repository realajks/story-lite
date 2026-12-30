import fs from "node:fs";
import path from "node:path";
import type { ZodError } from "zod";
import type { AIClient } from "../ai/client.js";
import { getChapter } from "../services/outline.js";
import { getStory } from "../services/story.js";
import { countWords, getChapterContent } from "../services/content.js";
import { chapterDirById, readJSON, storyDir, withWriteLock, writeJSON } from "../services/storage.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "../services/settings.js";
import { readActiveRules } from "../review/styles.js";
import { splitParagraphs, stripHtml } from "../review/stats.js";
import {
  DEAI_MAX_ISSUES,
  DEAI_MODEL_MAX_ISSUES,
  deaiReportSchema,
  deaiResultSchema,
  deaiPatchRevisionSchema,
  deaiRevisionSystemPrompt,
  deaiRevisionUserPrompt,
  deaiSystemPrompt,
  deaiUserPrompt,
  sha256,
  type DeAIFailureStage,
  type DeAIIssue,
  type DeAIModelIssue,
  type DeAIPatchTarget,
  type DeAIReport
} from "../prompts/deai.js";
import {
  DEFAULT_DEAI_TEMPLATE,
  getDeAITemplateContent,
  readActiveDeAITemplate,
  resolveDeAITemplateName
} from "./templates.js";
import { analyzeDeAIStatsRadar } from "./statsRadar.js";

export interface DeAIView {
  report: DeAIReport | null;
  stale: boolean;
}

export interface DeAIRevisionResult {
  original: string;
  revised: string;
  note: string;
  content_updated_at: number;
  word_count: number;
  deai_scanned_at: number;
  template_name: string;
  applied: { id: string; rule_id: string; rule_name: string }[];
  skipped: { id: string; reason: string }[];
}

type FailureExtra = {
  failure_stage?: DeAIFailureStage;
  validation_errors?: string[];
  raw_output?: string;
  raw_output_truncated?: boolean;
};

function reportFileForChapter(chapterId: string): string | null {
  const chapter = getChapter(chapterId);
  if (!chapter) return null;
  const dir = storyDir(chapter.story_id);
  if (!dir) return null;
  const chapterDir = chapterDirById(dir, chapterId);
  return chapterDir ? path.join(chapterDir, "deai-report.json") : null;
}

function snapshotOf(chapterId: string): { html: string; hash: string; updated_at: number } {
  const view = getChapterContent(chapterId);
  const html = (view?.user_version || view?.ai_draft || "") ?? "";
  return { html, hash: sha256(html), updated_at: view?.updated_at ?? 0 };
}

function templateHash(name: string): string {
  return sha256(getDeAITemplateContent(name));
}

async function persistReport(chapterId: string, report: DeAIReport): Promise<void> {
  const file = reportFileForChapter(chapterId);
  if (!file) throw new Error("找不到章节目录");
  await withWriteLock(() => writeJSON(file, report));
}

function rawOutputMeta(raw: string): Pick<FailureExtra, "raw_output" | "raw_output_truncated"> {
  if (!raw) return {};
  const limit = 20000;
  if (raw.length <= limit) return { raw_output: raw, raw_output_truncated: false };
  return { raw_output: raw.slice(0, limit), raw_output_truncated: true };
}

function formatZodErrors(error: ZodError): string[] {
  return error.issues.slice(0, 19).map((issue) => {
    const at = issue.path.length ? issue.path.join(".") : "根对象";
    return `${at}：${issue.message.slice(0, 240)}`;
  });
}

function incompleteReport(
  chapterId: string,
  reason: string,
  extra: FailureExtra = {},
  templateName?: string
): DeAIReport {
  const snap = snapshotOf(chapterId);
  const name = templateName ?? DEFAULT_DEAI_TEMPLATE;
  const errors = extra.validation_errors?.map((item) => item.slice(0, 800)).slice(0, 20);
  const raw = extra.raw_output ? extra.raw_output.slice(0, 20000) : "";
  return deaiReportSchema.parse({
    schema_version: 1,
    status: "incomplete",
    scanned_at: Date.now(),
    content_updated_at: snap.updated_at,
    content_hash: snap.hash,
    template_name: name,
    template_hash: templateHash(name),
    issues: [],
    failure_reason: reason.slice(0, 1200),
    ...(extra.failure_stage ? { failure_stage: extra.failure_stage } : {}),
    ...(errors?.length ? { validation_errors: errors } : {}),
    ...(raw ? { raw_output: raw, raw_output_truncated: Boolean(extra.raw_output_truncated) || raw.length > 20000 } : {})
  });
}

/** 把失败落成明确的 incomplete 报告，绝不把空结果当作“没有AI味”。 */
export async function markDeAIIncomplete(
  chapterId: string,
  reason: string,
  extra: FailureExtra = {},
  templateName?: string
): Promise<DeAIView> {
  const report = incompleteReport(chapterId, reason, extra, templateName);
  await persistReport(chapterId, report);
  return { report, stale: false };
}

function isStale(report: DeAIReport, chapterId: string): boolean {
  const snap = snapshotOf(chapterId);
  return report.content_hash !== snap.hash || report.template_hash !== templateHash(report.template_name);
}

export function getDeAIReport(chapterId: string): DeAIView {
  const file = reportFileForChapter(chapterId);
  if (!file) throw new Error("找不到章节目录");
  if (!fs.existsSync(file)) return { report: null, stale: false };
  const parsed = deaiReportSchema.safeParse(readJSON<unknown>(file, null));
  if (!parsed.success) {
    return { report: incompleteReport(chapterId, "保存的去AI味报告格式无效，请重新检测。", { failure_stage: "other" }), stale: false };
  }
  return { report: parsed.data, stale: isStale(parsed.data, chapterId) };
}

const SEVERITY_PRIORITY: Record<DeAIModelIssue["severity"], number> = {
  major: 0,
  minor: 1,
  suggestion: 2
};

function selectIssues(issues: DeAIModelIssue[]): DeAIModelIssue[] {
  if (issues.length <= DEAI_MAX_ISSUES) return issues;
  const selected = [...issues]
    .sort((a, b) =>
      SEVERITY_PRIORITY[a.severity] - SEVERITY_PRIORITY[b.severity] ||
      b.confidence - a.confidence ||
      (a.paragraph_index ?? 0) - (b.paragraph_index ?? 0)
    )
    .slice(0, DEAI_MAX_ISSUES);
  console.warn(`[deai] 模型返回 ${issues.length} 条问题，已按严重度截取前 ${DEAI_MAX_ISSUES} 条。`);
  return selected;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLocaleLowerCase();
const loose = (text: string) => normalize(text).replace(/[\s\p{P}\p{S}]/gu, "");

function findQuoteIndex(paragraphs: string[], quote: string): number {
  const q = normalize(quote);
  const lq = loose(quote);
  if (!lq) return -1;
  const exact = paragraphs.findIndex((p) => normalize(p).includes(q));
  if (exact >= 0) return exact;
  return paragraphs.findIndex((p) => loose(p).includes(lq));
}

function locateIssues(issues: DeAIModelIssue[], paragraphs: string[]): {
  located: DeAIModelIssue[];
  errors: string[];
} {
  const errors: string[] = [];
  const located: DeAIModelIssue[] = [];
  issues.forEach((issue, index) => {
    const label = `issues[${index}]（第 ${index + 1} 条）`;
    let next: DeAIModelIssue = { ...issue };
    if (next.paragraph_index && next.paragraph_index > paragraphs.length) {
      errors.push(`${label}：paragraph_index=${next.paragraph_index} 超过正文段落数 ${paragraphs.length}`);
    }
    if (next.quote) {
      const target = next.paragraph_index && next.paragraph_index <= paragraphs.length ? [paragraphs[next.paragraph_index - 1]] : [];
      const inTarget = target.length > 0 && findQuoteIndex(target, next.quote) === 0;
      if (!inTarget) {
        const any = findQuoteIndex(paragraphs, next.quote);
        if (any >= 0) {
          next.paragraph_index = any + 1;
        } else if (!next.paragraph_index) {
          errors.push(`${label}：quote 未在任何正文段落中找到（忽略空白/标点后仍未找到）；需逐字引用或改用 paragraph_index`);
        } else {
          // 有段落索引时保留问题，只丢弃无法定位的引文；避免一条引文偏差导致整份报告作废。
          const { quote: _quote, ...rest } = next;
          next = rest;
        }
      }
    }
    located.push(next);
  });
  return { located, errors };
}

function storyRulesFor(style?: string): string {
  try {
    return readActiveRules(style, 6000);
  } catch {
    return "";
  }
}

/** 第一阶段：只检测、只报告，不修改正文。 */
export async function runDeAIDetection(
  client: AIClient,
  chapterId: string,
  opts?: { templateName?: string; style?: string; signal?: AbortSignal }
): Promise<DeAIView> {
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  const snap = snapshotOf(chapterId);
  const paragraphs = splitParagraphs(snap.html);
  const templateName = resolveDeAITemplateName(opts?.templateName);
  const template = readActiveDeAITemplate(templateName, 20000);
  if (!stripHtml(snap.html).trim() || paragraphs.length === 0) {
    return markDeAIIncomplete(chapterId, "本章还没有正文，去AI味检测未完成。", { failure_stage: "no_content" }, templateName);
  }

  let rawOutput = "";
  try {
    const story = getStory(chapter.story_id);
    const radar = analyzeDeAIStatsRadar(paragraphs);
    const raw = await client.chatJSON<unknown>(
      [
        { role: "system", content: deaiSystemPrompt(template) },
        {
          role: "user",
          content: deaiUserPrompt({
            chapterNo: chapter.chapter_no,
            title: chapter.title || "未命名",
            genre: story?.genre,
            rules: storyRulesFor(opts?.style),
            paragraphs,
            radarSummary: radar.summary,
            radarTags: radar.tags
          })
        }
      ],
      {
        temperature: getFeatureTemperature("deai"),
        maxTokens: getFeatureMaxTokens("deai"),
        signal: opts?.signal
      },
      (text) => { rawOutput = text; }
    );

    const parsed = deaiResultSchema.safeParse(raw);
    if (!parsed.success) {
      const errors = formatZodErrors(parsed.error);
      return markDeAIIncomplete(
        chapterId,
        `去AI味检测结果格式校验未通过：${errors[0] ?? "未知格式错误"}`,
        { failure_stage: "schema", validation_errors: errors, ...rawOutputMeta(rawOutput) },
        templateName
      );
    }
    const selected = selectIssues(parsed.data.issues);
    const { located, errors } = locateIssues(selected, paragraphs);
    if (errors.length) {
      return markDeAIIncomplete(
        chapterId,
        `去AI味检测结果定位校验未通过：${errors[0]}（共 ${errors.length} 项）`,
        { failure_stage: "location", validation_errors: errors, ...rawOutputMeta(rawOutput) },
        templateName
      );
    }
    const issues: DeAIIssue[] = located.map((issue, index) => ({
      id: `issue-${index + 1}`,
      ...issue
    }));
    const report = deaiReportSchema.parse({
      schema_version: 1,
      status: "completed",
      scanned_at: Date.now(),
      content_updated_at: snap.updated_at,
      content_hash: snap.hash,
      template_name: templateName,
      template_hash: sha256(template),
      issues
    });
    await persistReport(chapterId, report);
    return { report, stale: isStale(report, chapterId) };
  } catch (e) {
    const message = (e as Error)?.message || "去AI味检测失败";
    const aborted = Boolean(opts?.signal?.aborted) || /已中断|Abort/.test(message);
    const parseFailure = !aborted && /JSON|解析|未返回任何内容/.test(message);
    const stage: DeAIFailureStage = aborted ? "request" : parseFailure ? "parse" : "request";
    const reason = aborted
      ? "去AI味检测已中断，未完成。"
      : parseFailure
        ? "模型输出为空或不是合法 JSON，去AI味检测未完成。"
        : `去AI味检测请求失败，未完成。${message ? `原因：${message.slice(0, 300)}` : ""}`;
    return markDeAIIncomplete(
      chapterId,
      reason,
      {
        failure_stage: stage,
        ...(message ? { validation_errors: [message.slice(0, 800)] } : {}),
        ...rawOutputMeta(rawOutput)
      },
      templateName
    );
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtmlText(html: string): string {
  return stripHtml(html)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .trim();
}

function splitHtmlBlocks(html: string): { rawHtml: string; plain: string }[] {
  const blocks: { rawHtml: string; plain: string }[] = [];
  const re = /<\s*(p|h[1-6]|li|blockquote|div)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const rawHtml = m[0];
    const plain = decodeHtmlText(rawHtml);
    if (plain) blocks.push({ rawHtml, plain });
  }
  if (blocks.length > 0) return blocks;
  return splitParagraphs(html).map((plain) => ({
    rawHtml: `<p>${escapeHtml(plain)}</p>`,
    plain
  }));
}

function normalizeChineseQuotes(line: string): string {
  const positions: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' || ch === "\u201c" || ch === "\u201d") positions.push(i);
  }
  if (positions.length === 0) return line;
  const chars = line.split("");
  if (positions.length % 2 === 0) {
    for (let k = 0; k < positions.length; k++) {
      chars[positions[k]] = k % 2 === 0 ? "\u201c" : "\u201d";
    }
  } else {
    for (let k = 0; k < positions.length; k++) {
      const pos = positions[k];
      if (k === 0 && pos === 0) chars[pos] = "\u201c";
      else if (k === positions.length - 1 && pos === line.length - 1) chars[pos] = "\u201d";
      else chars[pos] = k % 2 === 0 ? "\u201c" : "\u201d";
    }
  }
  return chars.join("");
}

function cleanPatchTextToHtml(text: string): string {
  const trimmed = text.replace(/<\s*\/?\s*p\b[^>]*>/gi, "").trim();
  if (!trimmed) return "";
  const lines = trimmed
    .split(/\r?\n+/)
    .map((line) => normalizeChineseQuotes(line.trim()))
    .filter(Boolean);
  if (lines.length === 0) return "";
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
}

/** 第二阶段：局部段落贴片（Patch 模式）——只对勾选的病灶段落动刀，未勾选段落物理隔离一字不动。 */
export async function reviseChapterFromDeAI(
  client: AIClient,
  chapterId: string,
  opts?: { issueIds?: string[]; style?: string; signal?: AbortSignal }
): Promise<DeAIRevisionResult> {
  const chapter = getChapter(chapterId);
  if (!chapter) throw new Error("章节不存在");
  const view = getDeAIReport(chapterId);
  const report = view.report;
  if (!report || report.status !== "completed") throw new Error("请先完成去AI味检测，再按建议修改正文");
  if (view.stale) throw new Error("去AI味检测报告已过期；请先重新检测，再按最新建议修改正文");

  let selectedIssues: DeAIIssue[];
  if (opts?.issueIds && opts.issueIds.length > 0) {
    const selectedSet = new Set(opts.issueIds);
    selectedIssues = report.issues.filter((issue) => selectedSet.has(issue.id));
  } else {
    const majors = report.issues.filter((issue) => issue.severity === "major");
    selectedIssues = majors.length > 0 ? majors : report.issues;
  }
  if (selectedIssues.length === 0) throw new Error("没有勾选任何去AI味建议");

  const snap = snapshotOf(chapterId);
  if (!snap.html.trim()) throw new Error("本章还没有正文，无法生成修订稿");
  const blocks = splitHtmlBlocks(snap.html);
  if (blocks.length === 0) throw new Error("未能切分出有效正文段落，无法生成局部贴片修订");
  const plains = blocks.map((b) => b.plain);

  const grouped = new Map<number, DeAIIssue[]>();
  const skippedMap = new Map<string, string>();
  const issueToParagraph = new Map<string, number>();

  for (const issue of selectedIssues) {
    let pIdx = issue.paragraph_index && issue.paragraph_index >= 1 && issue.paragraph_index <= blocks.length
      ? issue.paragraph_index
      : 0;
    if (!pIdx && issue.quote) {
      const found = findQuoteIndex(plains, issue.quote);
      if (found >= 0) pIdx = found + 1;
    }
    if (!pIdx) {
      skippedMap.set(issue.id, "无法在当前正文中定位该建议对应的段落，已保留原文");
      continue;
    }
    issueToParagraph.set(issue.id, pIdx);
    const list = grouped.get(pIdx) ?? [];
    list.push(issue);
    grouped.set(pIdx, list);
  }

  const allTargets: DeAIPatchTarget[] = [...grouped.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([paragraph_index, issues]) => ({
      paragraph_index,
      text: blocks[paragraph_index - 1].plain,
      prev_text: paragraph_index > 1 ? blocks[paragraph_index - 2].plain : undefined,
      next_text: paragraph_index < blocks.length ? blocks[paragraph_index].plain : undefined,
      issues
    }));

  if (allTargets.length === 0) {
    throw new Error("所选建议均无法定位到有效段落，已取消改写");
  }

  const template = readActiveDeAITemplate(report.template_name, 20000);
  const story = getStory(chapter.story_id);
  const rules = storyRulesFor(opts?.style);
  const systemPrompt = deaiRevisionSystemPrompt(template);
  const targetIndexSet = new Set(allTargets.map((t) => t.paragraph_index));

  const BATCH_SIZE = 15;
  const batches: DeAIPatchTarget[][] = [];
  for (let i = 0; i < allTargets.length; i += BATCH_SIZE) {
    batches.push(allTargets.slice(i, i + BATCH_SIZE));
  }

  const patchMap = new Map<number, string>();
  const explicitlyAppliedIds = new Set<string>();
  const notes: string[] = [];

  for (const batch of batches) {
    const batchIndexSet = new Set(batch.map((t) => t.paragraph_index));
    const raw = await client.chatJSON<unknown>(
      [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: deaiRevisionUserPrompt({
            chapterNo: chapter.chapter_no,
            title: chapter.title || "未命名",
            genre: story?.genre,
            rules,
            targets: batch
          })
        }
      ],
      {
        temperature: getFeatureTemperature("deaiRevise"),
        maxTokens: getFeatureMaxTokens("deaiRevise"),
        signal: opts?.signal
      }
    );

    const parsed = deaiPatchRevisionSchema.safeParse(raw);
    if (!parsed.success) {
      const errors = formatZodErrors(parsed.error);
      throw new Error(`局部贴片修订格式校验未通过：${errors[0] ?? "未知格式错误"}`);
    }
    if (parsed.data.note?.trim()) notes.push(parsed.data.note.trim());
    for (const sk of parsed.data.skipped ?? []) {
      skippedMap.set(sk.id, sk.reason || "模型判断无需修改或跳过");
    }
    for (const patch of parsed.data.patches) {
      // 物理隔离：只接受本次明确勾选的段落索引，丢弃任何越界贴片
      if (!batchIndexSet.has(patch.paragraph_index) || !targetIndexSet.has(patch.paragraph_index)) {
        continue;
      }
      patchMap.set(patch.paragraph_index, patch.text);
      const ids = patch.applied_ids?.length
        ? patch.applied_ids
        : (grouped.get(patch.paragraph_index) ?? []).map((i) => i.id);
      for (const id of ids) explicitlyAppliedIds.add(id);
    }
  }

  // 未勾选段落 100% 字节级原样保留；仅替换 patchMap 中的目标段落
  const rebuiltParts: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const pIdx = i + 1;
    if (!patchMap.has(pIdx)) {
      rebuiltParts.push(blocks[i].rawHtml);
    } else {
      const nextHtml = cleanPatchTextToHtml(patchMap.get(pIdx) ?? "");
      if (nextHtml) rebuiltParts.push(nextHtml);
    }
  }
  const revised = rebuiltParts.join("");
  if (!revised.trim()) throw new Error("模型未返回有效的局部贴片正文，请重试或换模型");

  const originalChars = stripHtml(snap.html).replace(/\s+/g, "").length;
  const revisedChars = stripHtml(revised).replace(/\s+/g, "").length;
  if (originalChars > 0 && revisedChars < originalChars * 0.5) {
    throw new Error(`修订稿字数异常缩短（原文 ${originalChars} 字，修订稿 ${revisedChars} 字），已拒绝；请重试或换模型`);
  }

  const applied: { id: string; rule_id: string; rule_name: string }[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const issue of selectedIssues) {
    if (skippedMap.has(issue.id)) {
      skipped.push({ id: issue.id, reason: skippedMap.get(issue.id) || "已跳过" });
      continue;
    }
    const pIdx = issueToParagraph.get(issue.id);
    if (pIdx && patchMap.has(pIdx) && (explicitlyAppliedIds.size === 0 || explicitlyAppliedIds.has(issue.id))) {
      applied.push({ id: issue.id, rule_id: issue.rule_id, rule_name: issue.rule_name });
    } else if (pIdx && !patchMap.has(pIdx)) {
      skipped.push({ id: issue.id, reason: "模型未返回该段贴片，已保留原文" });
    } else {
      applied.push({ id: issue.id, rule_id: issue.rule_id, rule_name: issue.rule_name });
    }
  }

  const lockedCount = blocks.length - patchMap.size;
  const noteSummary = [
    `局部贴片：仅动 ${patchMap.size} 段，物理锁定 ${lockedCount} 段原样未碰`,
    ...notes
  ].join("；").slice(0, 1000);

  return {
    original: snap.html,
    revised,
    note: noteSummary,
    content_updated_at: snap.updated_at,
    word_count: countWords(revised),
    deai_scanned_at: report.scanned_at,
    template_name: report.template_name,
    applied,
    skipped
  };
}

export { DEAI_MODEL_MAX_ISSUES };
