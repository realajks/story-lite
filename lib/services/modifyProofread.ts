import type { AIClient } from "../ai/client.js";
import { getChapter, type ChapterRow } from "./outline.js";
import { getFeatureMaxTokens } from "./settings.js";
import { modifyProofreadSystemPrompt, modifyProofreadUserPrompt } from "../prompts/modifyProofread.js";

export type ModifyProofreadCategory = "dedi" | "punctuation" | "space" | "wording" | "grammar" | "awkward" | "other";
export type ModifyProofreadSeverity = "error" | "warning";

export interface ModifyProofreadIssue {
  category: ModifyProofreadCategory;
  severity: ModifyProofreadSeverity;
  quote: string;
  reason: string;
  suggestion?: string;
}

export interface ModifyProofreadResult {
  issues: ModifyProofreadIssue[];
}

const CATEGORIES = new Set<ModifyProofreadCategory>(["dedi", "punctuation", "space", "wording", "grammar", "awkward", "other"]);

function normalizeCategory(raw: unknown): ModifyProofreadCategory {
  const s = String(raw ?? "").trim().toLowerCase();
  if (CATEGORIES.has(s as ModifyProofreadCategory)) return s as ModifyProofreadCategory;
  if (/[的地得]/.test(s)) return "dedi";
  if (s.includes("标点")) return "punctuation";
  if (s.includes("空格")) return "space";
  if (s.includes("语病") || s.includes("语法") || s.includes("搭配") || s.includes("成分")) return "grammar";
  if (s.includes("不通") || s.includes("病句") || s.includes("拗口") || s.includes("晦涩")) return "awkward";
  if (s.includes("用词") || s.includes("错字") || s.includes("错别字") || s.includes("常见")) return "wording";
  return "other";
}

function normalizeSeverity(raw: unknown): ModifyProofreadSeverity {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "error" || s.includes("错误") || s.includes("明确")) return "error";
  return "warning";
}

function clipText(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function normalizeModifyProofreadIssues(raw: unknown): ModifyProofreadIssue[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === "object" && Array.isArray((raw as { issues?: unknown }).issues)
      ? (raw as { issues: unknown[] }).issues
      : []);
  const out: ModifyProofreadIssue[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const quote = clipText(o.quote, 200);
    const reason = clipText(o.reason, 300);
    if (!quote || !reason) continue;
    const category = normalizeCategory(o.category);
    const key = `${category}|${quote}|${reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const suggestion = clipText(o.suggestion, 200);
    out.push({
      category,
      severity: normalizeSeverity(o.severity),
      quote,
      reason,
      ...(suggestion ? { suggestion } : {})
    });
    if (out.length >= 30) break;
  }
  return out;
}

export async function generateModifyProofread(
  client: AIClient,
  chapter: ChapterRow,
  input: { text: string; signal?: AbortSignal }
): Promise<ModifyProofreadResult> {
  const text = input.text.trim();
  if (!text) return { issues: [] };

  const messages = [
    { role: "system" as const, content: modifyProofreadSystemPrompt() },
    {
      role: "user" as const,
      content: modifyProofreadUserPrompt({
        chapterNo: chapter.chapter_no,
        title: chapter.title || "",
        text
      })
    }
  ];

  const raw = await client.chatJSON<unknown>(messages, {
    signal: input.signal,
    temperature: 0.2,
    maxTokens: getFeatureMaxTokens("modify")
  });
  const issues = normalizeModifyProofreadIssues(raw);
  // 只保留原文中真实出现的引文，丢弃模型误把系统提示/说明当成正文的报告。
  const haystack = text.replace(/\s+/g, " ");
  return { issues: issues.filter((issue) => haystack.includes(issue.quote)) };
}
