import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { uid } from "../db/index.js";
import { getStory } from "./story.js";
import { listCharacters } from "./characters.js";
import { listStorylines } from "./storylines.js";
import { listForeshadows } from "./foreshadow.js";
import { getVolumes } from "./outline.js";
import { isWorkflowEnabled, resolveClientFor } from "./settings.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { assistantSnapshotMessage, assistantSystemPrompt } from "../prompts/assistant.js";
import {
  executePreparedActions, validateAssistantActions,
  type AssistantActionOutcome, type PreparedAssistantAction, type RawAssistantAction
} from "./assistantActions.js";

const CHAT_DIR = path.join(config.dataDir, "assistant-chat");
const MAX_MESSAGES = 200;
const HISTORY_FOR_MODEL = 16;
const MAX_FIELD = 4000;

export interface AssistantChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  at: number;
  actions?: AssistantActionOutcome[];
  pending?: boolean;
}

export interface AssistantPendingStored {
  id: string;
  createdAt: number;
  messageId: string;
  reply: string;
  actions: PreparedAssistantAction[];
}

interface AssistantChatStore {
  version: 1;
  messages: AssistantChatMessage[];
  pending?: AssistantPendingStored;
}

export interface AssistantPendingView {
  id: string;
  createdAt: number;
  reply: string;
  actions: { type: string; summary: string; destructive: boolean }[];
}

export interface AssistantStatus {
  enabled: boolean;
  ready: boolean;
  model?: string;
  reason?: string;
}

export interface AssistantChatResponse {
  messages: AssistantChatMessage[];
  pending: AssistantPendingView | null;
  changed: boolean;
  status: AssistantStatus;
}

export class AssistantChatError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AssistantChatError";
    this.status = status;
  }
}

const activeChats = new Set<string>();

async function withChatLock<T>(storyId: string, fn: () => Promise<T>): Promise<T> {
  if (activeChats.has(storyId)) {
    throw new AssistantChatError("上一条 AI 助手指令仍在处理中，请稍候再发送。", 409);
  }
  activeChats.add(storyId);
  try {
    return await fn();
  } finally {
    activeChats.delete(storyId);
  }
}

export function assistantStatus(): AssistantStatus {
  if (!isWorkflowEnabled("assistant")) {
    return { enabled: false, ready: false, reason: "AI 辅助工作流未启用，请到 AI 设置 → AI 辅助中开启并填写模型。" };
  }
  try {
    const client = resolveClientFor("assistant");
    const ready = client.ready();
    return ready.ok
      ? { enabled: true, ready: true, model: client.model }
      : { enabled: true, ready: false, model: client.model, reason: ready.reason || "AI 辅助模型暂不可用" };
  } catch (e) {
    return { enabled: true, ready: false, reason: (e as Error).message || "AI 辅助模型未配置" };
  }
}

function chatFile(storyId: string): string {
  return path.join(CHAT_DIR, `${encodeURIComponent(storyId)}.json`);
}

function emptyStore(): AssistantChatStore {
  return { version: 1, messages: [] };
}

function loadStore(storyId: string): AssistantChatStore {
  try {
    const raw = fs.readFileSync(chatFile(storyId), "utf8");
    const parsed = JSON.parse(raw) as AssistantChatStore;
    if (!parsed || !Array.isArray(parsed.messages)) return emptyStore();
    return { version: 1, messages: parsed.messages, pending: parsed.pending };
  } catch {
    return emptyStore();
  }
}

function saveStore(storyId: string, store: AssistantChatStore): void {
  fs.mkdirSync(CHAT_DIR, { recursive: true });
  // 只保留最近 200 条，避免文件无限增长
  if (store.messages.length > MAX_MESSAGES) {
    store.messages = store.messages.slice(store.messages.length - MAX_MESSAGES);
  }
  const file = chatFile(storyId);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, file);
}

function pendingView(pending: AssistantPendingStored | undefined): AssistantPendingView | null {
  if (!pending) return null;
  return {
    id: pending.id,
    createdAt: pending.createdAt,
    reply: pending.reply,
    actions: pending.actions.map((a) => ({ type: a.type, summary: a.summary, destructive: a.destructive }))
  };
}

function messageForModel(m: AssistantChatMessage): string {
  let content = m.content;
  if (m.actions?.length) {
    content += `\n\n[服务器记录：本轮动作执行结果]\n${m.actions.map((a) => `- ${a.summary}：${a.status === "ok" ? "成功" + (a.result ? `（${a.result}）` : "") : "失败（" + (a.error || "未知错误") + "）"}`).join("\n")}`;
  }
  return content.length > MAX_FIELD ? `${content.slice(0, MAX_FIELD)}…` : content;
}

function trimForModel(content: string): string {
  return content.length > MAX_FIELD ? `${content.slice(0, MAX_FIELD)}…` : content;
}

function shortText(value: string | undefined, max: number): string {
  const t = (value ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function architectureLabel(a: string | undefined): string {
  return a === "flow" ? "整篇（不分章）" : a === "chapters" ? "单一章节（只有章，无卷）" : "卷/章";
}

/** 给助手的只读故事快照。所有字段都标明 id；锁定章节带 [锁定] 标记。 */
function buildSnapshot(storyId: string): string {
  const story = getStory(storyId);
  if (!story) throw new AssistantChatError("故事不存在", 404);
  const chars = listCharacters(storyId);
  const lines = listStorylines(storyId);
  const foreshadows = listForeshadows(storyId);
  const volumes = getVolumes(storyId);
  const lineNames = new Map(lines.map((s) => [s.id, s.name]));
  const out: string[] = [];
  out.push(`当前故事：id=${storyId}`);
  out.push(`标题：${story.title || "未命名"}`);
  out.push(`架构：${architectureLabel(story.architecture)}`);
  if (story.genre) out.push(`题材：${story.genre}`);
  if (story.style) out.push(`风格基调：${story.style}`);
  if (story.story_template) out.push(`故事模板：${story.story_template}`);
  if (story.core_idea) out.push(`核心创意：${shortText(story.core_idea, 1000)}`);
  if (story.ending) out.push(`故事结局：${shortText(story.ending, 1000)}`);
  if (story.story_brief) out.push(`剧情构想：${shortText(story.story_brief, 1500)}`);
  if (story.story_notes) out.push(`设定与红线：${shortText(story.story_notes, 1500)}`);
  if (story.default_style) out.push(`默认写作要求：${story.default_style}`);

  out.push(`\n## 角色卡（${chars.length}）`);
  if (!chars.length) out.push("（暂无角色卡）");
  for (const c of chars) {
    out.push(`- [${c.id}] ${c.name || "未命名"} | 定位：${c.role || "未定"} | 简介：${shortText(c.profile, 220)}${c.relations ? ` | 关系：${shortText(c.relations, 160)}` : ""}${c.notes ? ` | 特点：${shortText(c.notes, 200)}` : ""}${c.dna ? ` | DNA：${shortText(c.dna, 200)}` : ""}`);
  }

  out.push(`\n## 故事线（${lines.length}）`);
  if (!lines.length) out.push("（暂无故事线）");
  for (const s of lines) {
    out.push(`- [${s.id}] ${s.name || "未命名"} | ${s.kind} | ${s.state} | 第 ${s.vol_from}${s.vol_to == null ? " 卷起贯穿" : `–${s.vol_to} 卷`} | 描述：${shortText(s.desc, 220)}${s.goal ? ` | 目标：${shortText(s.goal, 160)}` : ""}${s.characters?.length ? ` | 人物：${s.characters.join("、")}` : ""}`);
  }

  out.push(`\n## 伏笔（${foreshadows.length}）`);
  if (!foreshadows.length) out.push("（暂无伏笔）");
  for (const e of foreshadows) {
    const ch = volumes.flatMap((v) => v.chapters).find((c) => c.id === e.chapter_id);
    const status = e.replies.length > 0 ? "已收" : e.shelved ? "已搁置" : "待回收";
    out.push(`- [${e.id}] ${status} | 第 ${e.chapter_no} 章《${e.chapter_title || ch?.title || "未命名"}》${ch?.locked ? "[锁定章]" : ""} | ${shortText(e.content, 200)}`);
  }

  out.push(`\n## 卷与章节（${volumes.length} 卷）`);
  if (!volumes.length) out.push("（暂无卷章）");
  for (const v of volumes) {
    out.push(`\n### [${v.id}] 第 ${v.vol_no} 卷《${v.title || "未命名"}》 状态：${v.status}`);
    if (v.theme) out.push(`主题：${shortText(v.theme, 300)}`);
    if (v.summary) out.push(`卷总纲：${shortText(v.summary, 1200)}`);
    if (v.chapter_word_target) out.push(`每章目标字数：约 ${v.chapter_word_target}`);
    if (v.word_target) out.push(`本卷总目标字数：约 ${v.word_target}`);
    if (v.chapter_count) out.push(`计划章数：${v.chapter_count}`);
    if (v.synopsis_beats?.length) {
      out.push(`关键节点：${v.synopsis_beats.map((b) => `${b.seq}. 【${b.title}】${b.event}${b.turn ? ` → ${b.turn}` : ""}${b.cost ? `（代价：${b.cost}）` : ""}`).join("；")}`);
    }
    if (!v.chapters.length) {
      out.push("（本卷暂无章节）");
      continue;
    }
    for (const c of v.chapters) {
      const lineTxt = c.lines?.length ? ` | 故事线：${c.lines.map((id) => lineNames.get(id) || id).join("、")}` : "";
      out.push(`- [${c.id}] 第 ${c.chapter_no} 章《${c.title || "未命名"}》${c.locked ? " [锁定]" : ""}${c.settings_locked ? " [章设定锁定]" : ""} | 概要：${shortText(c.summary, 260)}${c.prose_summary ? ` | 定稿要旨：${shortText(c.prose_summary, 220)}` : ""}${lineTxt}`);
    }
  }
  return out.join("\n");
}

function buildModelMessages(
  storyId: string,
  store: AssistantChatStore,
  userMessage: string
): { role: "system" | "user" | "assistant"; content: string }[] {
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: assistantSystemPrompt() },
    { role: "system", content: assistantSnapshotMessage(buildSnapshot(storyId)) }
  ];
  const recent = store.messages.slice(-HISTORY_FOR_MODEL);
  for (const m of recent) {
    messages.push({ role: m.role, content: m.role === "assistant" ? trimForModel(messageForModel(m)) : trimForModel(m.content) });
  }
  messages.push({ role: "user", content: userMessage });
  return messages;
}

function extractEnvelope(result: unknown): { reply: string; actions: RawAssistantAction[] } {
  const obj = (result && typeof result === "object" ? result : {}) as { reply?: unknown; actions?: unknown };
  const reply = typeof obj.reply === "string" ? obj.reply.trim() : "";
  const rawList = Array.isArray(obj.actions) ? obj.actions : obj.actions && typeof obj.actions === "object" ? [obj.actions] : [];
  const actions: RawAssistantAction[] = [];
  for (const item of rawList) {
    if (typeof item === "string") {
      actions.push({ type: item, params: {} });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const type = typeof o.type === "string" ? o.type.trim() : "";
    const params = o.params && typeof o.params === "object" && !Array.isArray(o.params)
      ? o.params as Record<string, unknown>
      : {};
    actions.push({ type, params });
  }
  return { reply, actions };
}

export function getAssistantChat(storyId: string): AssistantChatResponse {
  if (!getStory(storyId)) throw new AssistantChatError("故事不存在", 404);
  const store = loadStore(storyId);
  return {
    messages: store.messages,
    pending: pendingView(store.pending),
    changed: false,
    status: assistantStatus()
  };
}

export async function sendAssistantMessage(storyId: string, message: string, signal?: AbortSignal): Promise<AssistantChatResponse> {
  if (!getStory(storyId)) throw new AssistantChatError("故事不存在", 404);
  return withChatLock(storyId, async () => {
    const status = assistantStatus();
    if (!status.ready) throw new AssistantChatError(status.reason || "AI 辅助模型未配置", 400);
    const store = loadStore(storyId);
    if (store.pending) throw new AssistantChatError("还有待确认的操作，请先确认或取消。", 409);
    const client = resolveClientFor("assistant");
    const modelMessages = buildModelMessages(storyId, store, message);
    const raw = await client.chatJSON<unknown>(modelMessages, {
      temperature: getFeatureTemperature("assistant"),
      maxTokens: getFeatureMaxTokens("assistant"),
      signal
    });
    const { reply, actions: rawActions } = extractEnvelope(raw);
    const now = Date.now();
    const userMsg: AssistantChatMessage = { id: uid("amsg"), role: "user", content: message, at: now };
    const validation = validateAssistantActions(storyId, rawActions);

    if (validation.errors.length) {
      const text = `这次没有执行任何操作：\n${validation.errors.slice(0, 10).join("\n")}${validation.errors.length > 10 ? "\n…" : ""}`;
      const assistantMsg: AssistantChatMessage = { id: uid("amsg"), role: "assistant", content: text, at: now + 1 };
      store.messages.push(userMsg, assistantMsg);
      saveStore(storyId, store);
      return { messages: store.messages, pending: null, changed: false, status };
    }

    if (!reply && validation.actions.length === 0) {
      throw new AssistantChatError("AI 没有返回可用的回复，请重试。", 502);
    }

    if (validation.actions.length === 0) {
      const assistantMsg: AssistantChatMessage = { id: uid("amsg"), role: "assistant", content: reply, at: now + 1 };
      store.messages.push(userMsg, assistantMsg);
      saveStore(storyId, store);
      return { messages: store.messages, pending: null, changed: false, status };
    }

    const needsConfirm = validation.actions.some((a) => a.destructive);
    if (needsConfirm) {
      const content = reply || "以下操作需要你确认后才会执行。";
      const assistantMsg: AssistantChatMessage = {
        id: uid("amsg"), role: "assistant", content, at: now + 1, pending: true
      };
      store.messages.push(userMsg, assistantMsg);
      store.pending = {
        id: uid("apend"),
        createdAt: now + 1,
        messageId: assistantMsg.id,
        reply: content,
        actions: validation.actions
      };
      saveStore(storyId, store);
      return { messages: store.messages, pending: pendingView(store.pending), changed: false, status };
    }

    const outcomes = await executePreparedActions(storyId, validation.actions);
    const hadError = outcomes.some((o) => o.status === "error");
    let content = reply || "操作已执行。";
    if (hadError) content += "\n\n（部分操作未成功，详情见下方动作结果。）";
    const assistantMsg: AssistantChatMessage = {
      id: uid("amsg"), role: "assistant", content, at: now + 1, actions: outcomes
    };
    store.messages.push(userMsg, assistantMsg);
    saveStore(storyId, store);
    return { messages: store.messages, pending: null, changed: outcomes.some((o) => o.status === "ok"), status };
  });
}

export async function confirmAssistantPending(storyId: string, pendingId?: string): Promise<AssistantChatResponse> {
  if (!getStory(storyId)) throw new AssistantChatError("故事不存在", 404);
  return withChatLock(storyId, async () => {
    const store = loadStore(storyId);
    const pending = store.pending;
    if (!pending) throw new AssistantChatError("没有待确认的操作。", 409);
    if (pendingId && pending.id !== pendingId) throw new AssistantChatError("待确认操作已变化，请刷新页面后重试。", 409);
    const status = assistantStatus();
    const validation = validateAssistantActions(storyId, pending.actions.map((a) => ({ type: a.type, params: a.params })));
    const target = store.messages.find((m) => m.id === pending.messageId);
    if (validation.errors.length) {
      const text = `${pending.reply || "以下操作需要确认。"}\n\n操作未执行：\n${validation.errors.slice(0, 10).join("\n")}`;
      if (target) {
        target.content = text;
        target.actions = [];
        target.pending = false;
      } else {
        store.messages.push({ id: uid("amsg"), role: "assistant", content: text, at: Date.now() });
      }
      store.pending = undefined;
      saveStore(storyId, store);
      return { messages: store.messages, pending: null, changed: false, status };
    }

    const outcomes = await executePreparedActions(storyId, validation.actions);
    const content = `${pending.reply || "以下操作已确认。"}\n\n（已确认，执行结果见下）`;
    if (target) {
      target.content = content;
      target.actions = outcomes;
      target.pending = false;
    } else {
      store.messages.push({ id: uid("amsg"), role: "assistant", content, at: Date.now(), actions: outcomes });
    }
    store.pending = undefined;
    saveStore(storyId, store);
    return { messages: store.messages, pending: null, changed: outcomes.some((o) => o.status === "ok"), status };
  });
}

export async function cancelAssistantPending(storyId: string, pendingId?: string): Promise<AssistantChatResponse> {
  if (!getStory(storyId)) throw new AssistantChatError("故事不存在", 404);
  return withChatLock(storyId, async () => {
    const store = loadStore(storyId);
    const pending = store.pending;
    const status = assistantStatus();
    if (!pending) return { messages: store.messages, pending: null, changed: false, status };
    if (pendingId && pending.id !== pendingId) throw new AssistantChatError("待确认操作已变化，请刷新页面后重试。", 409);
    const target = store.messages.find((m) => m.id === pending.messageId);
    if (target) {
      target.content = "已取消待确认的操作，未执行任何更改。";
      target.actions = [];
      target.pending = false;
    } else {
      store.messages.push({ id: uid("amsg"), role: "assistant", content: "已取消待确认的操作，未执行任何更改。", at: Date.now() });
    }
    store.pending = undefined;
    saveStore(storyId, store);
    return { messages: store.messages, pending: null, changed: false, status };
  });
}
