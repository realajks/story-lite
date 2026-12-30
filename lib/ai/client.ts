import { config, type ProviderName } from "../config.js";
import { appendAILog, getLogJob, getLogStory, getLogWorkflow } from "../services/aiLog.js";
import { thinkingRequestParams, type ThinkingMode } from "./thinking.js";
export type { ThinkingMode } from "./thinking.js";
export { canDisableThinking, canUseLowEffort, thinkingRequestParams } from "./thinking.js";

export interface ProviderSetting {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

/**
 * 单次 AI 请求的用量统计（来自 OpenAI 兼容响应的 usage 字段；流式若服务端未下发则缺失）。
 * 用于 lib/services/aiLog.ts 的 token 消耗日志（模型、吞吐量、耗时）。
 */
export interface AIUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** 推理（reasoning / thinking）token，若提供方返回 */
  reasoningTokens?: number;
  /** 缓存命中的输入 token，若提供方返回 */
  cachedTokens?: number;
}

/** 最近一次成功请求的用量（调用方在 chat/chatStream/chatJSON 返回后读取） */
let lastUsage: AIUsage | null = null;

/** 最近一次成功请求的用量；未拿到 usage（无该字段）时为 null */
export function getLastUsage(): AIUsage | null {
  return lastUsage;
}

/** 从 OpenAI 兼容响应（或流式 chunk）的 usage 对象提取统一用量结构；无有效字段返回 null */
export function normalizeUsage(u: unknown): AIUsage | null {
  if (!u || typeof u !== "object") return null;
  const o = u as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const prompt = num(o.prompt_tokens ?? o.input_tokens);
  const completion = num(o.completion_tokens ?? o.output_tokens);
  const total = num(o.total_tokens) || prompt + completion;
  const reasoning = num(o.reasoning_tokens) || num((o.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens);
  const cached = num(o.prompt_cache_hit_tokens) || num((o.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
  if (!prompt && !completion && !total) return null;
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
    ...(reasoning ? { reasoningTokens: reasoning } : {}),
    ...(cached ? { cachedTokens: cached } : {})
  };
}

/**
 * OpenCode（Go）要求请求带会话标识，否则直接 400 MissingSessionID：
 * 每个进程用同一个 id（路由与 prompt cache 都更稳），跨重启变化无妨。
 */
const OPENCODE_SESSION_ID = `story-lite-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Node fetch 的 "fetch failed" 常带真正原因（如 UND_ERR_HEADERS_TIMEOUT），尽量拼出来便于排查 */
function fetchFailureDetail(e: unknown): string {
  const err = e as { message?: string; name?: string; cause?: { code?: string; message?: string } } | undefined;
  const base = err?.message || "网络请求失败";
  const cause = err?.cause;
  const detail = cause ? [cause.code, cause.message].filter(Boolean).join("：") : "";
  return detail && detail !== base ? `${base}（${detail}）` : base;
}

/** 统一 OpenAI 兼容 Chat Completions 客户端（各家官方均提供兼容端点） */
export class AIClient {
  private provider: ProviderName;
  private setting: ProviderSetting;
  /** 全局 Skill（"破除限制"）：开启时作为第一条 system 消息注入每一次调用（最优先） */
  private globalSkill = "";
  /** 思考模式：auto=不注入（跟随模型默认）；on/off=显式注入 thinking 参数 */
  private thinking: ThinkingMode = "auto";

  constructor(provider: ProviderName, setting?: ProviderSetting) {
    this.provider = provider;
    this.setting = setting ?? (config.providers[provider] as ProviderSetting);
  }

  /** 设置全局注入内容（由 resolveClient 按当前配置挂载；空串 = 不注入） */
  setGlobalSkill(text: string): void {
    this.globalSkill = (text ?? "").trim();
  }

  /** 设置思考模式（由 resolveClientFor 按工作流配置挂载） */
  setThinking(mode: ThinkingMode): void {
    this.thinking = mode;
  }

  /** 设置工作流默认温度（由 resolveClientFor 挂载；单次调用的 opts.temperature 仍可覆盖） */
  setTemperature(value: number): void {
    if (Number.isFinite(value)) this.setting = { ...this.setting, temperature: value };
  }

  get thinkingMode(): ThinkingMode {
    return this.thinking;
  }

  /** 工作流标签（planner/writer/…），用于 AI 日志；由 resolveClientFor 挂载 */
  private workflow = "";
  setWorkflow(w: string): void {
    this.workflow = w || "";
  }

  /** 写一条 AI 请求日志（token 用量 / 耗时 / 吞吐）；任何异常吞掉，不影响业务 */
  private logCall(input: {
    ok: boolean;
    aborted?: boolean;
    durationMs: number;
    usage: AIUsage | null;
    error?: string;
  }): void {
    const u = input.usage;
    const tps = u && input.ok && input.durationMs > 0
      ? Math.round((u.completionTokens / (input.durationMs / 1000)) * 10) / 10
      : undefined;
    appendAILog({
      ts: Date.now(),
      workflow: this.workflow || getLogWorkflow(),
      provider: this.provider,
      model: this.setting.model,
      durationMs: input.durationMs,
      ok: input.ok,
      ...(input.aborted ? { aborted: true } : {}),
      ...(u ? {
        promptTokens: u.promptTokens,
        completionTokens: u.completionTokens,
        totalTokens: u.totalTokens,
        ...(u.reasoningTokens ? { reasoningTokens: u.reasoningTokens } : {}),
        ...(u.cachedTokens ? { cachedTokens: u.cachedTokens } : {})
      } : {}),
      ...(tps !== undefined ? { tps } : {}),
      ...(input.error ? { error: input.error.slice(0, 300) } : {}),
      ...(this.jobId ? { jobId: this.jobId } : {}),
      ...(!this.jobId && getLogJob() ? { jobId: getLogJob() } : {}),
      ...(getLogStory() ? { storyId: getLogStory() } : {})
    });
  }

  /** 关联任务 id（route 层 withJob 后挂载，日志里可对上任务条） */
  private jobId = "";
  setJobId(id: string): void {
    this.jobId = id || "";
  }


  /** 注入全局 Skill：非空时前置为第一条 system 消息 */
  private withGlobal(messages: ChatMessage[]): ChatMessage[] {
    if (!this.globalSkill) return messages;
    return [{ role: "system", content: this.globalSkill }, ...messages];
  }

  get providerName(): ProviderName {
    return this.provider;
  }

  get model(): string {
    return this.setting.model;
  }

  /** 校验配置是否可用（local/custom 走 OpenAI 兼容本地/中转服务，允许免 Key） */
  ready(): { ok: boolean; reason?: string } {
    const keyless = this.provider === "local" || this.provider === "custom";
    if (!keyless && !this.setting.apiKey) return { ok: false, reason: `提供方 ${this.provider} 未配置 API Key` };
    if (!this.setting.baseUrl) return { ok: false, reason: `提供方 ${this.provider} 未配置 Base URL` };
    if (!this.setting.model) return { ok: false, reason: `提供方 ${this.provider} 未配置模型名` };
    return { ok: true };
  }

  /** 请求头：没配 Key 就不带 Authorization（本地服务如 LM Studio/Ollama 常免 Key，空 Bearer 会被拒） */
  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "story-lite/0.1 (novel-writing)" };
    if (this.setting.apiKey) h.Authorization = `Bearer ${this.setting.apiKey}`;
    // OpenCode Go 必需：缺少会话头会返回 400 MissingSessionID
    if (this.provider === "opencode") h["x-opencode-session"] = OPENCODE_SESSION_ID;
    // OpenAI（wenyunai 中转）来源配置要求：固定请求头（与 Codex 配置里的 http_headers 一致）
    if (this.provider === "openai") h["x-openai-actor-authorization"] = "local-image-extension";
    return h;
  }

  /**
   * 思考控制参数。
   * - OpenCode Go：用 OpenAI 兼容的 reasoning_effort（off=none / on=high）；
   * - DeepSeek / GLM 官方：用 thinking:{type:"disabled"|"enabled"}；
   *   GLM 固定思考模型（5.3 系 / 5.4）不能 disabled，off 时降级为 reasoning_effort=low。
   * - auto 不注入，跟随模型默认。
   */
  private thinkingBody(): Record<string, unknown> | null {
    return thinkingRequestParams(this.provider, this.setting.model, this.thinking);
  }

  /** 400 时的降级：先去掉 thinking / 把 reasoning_effort 从 none 降到 low，再考虑全去掉 */
  private degradeBody(b: Record<string, unknown>): Record<string, unknown> | null {
    if (b.reasoning_effort === "none") {
      return { ...b, reasoning_effort: "low" };
    }
    if (b.reasoning_effort || b.thinking) {
      const { reasoning_effort: _e, thinking: _t, ...rest } = b;
      return rest;
    }
    return null;
  }

  /** 非流式对话，返回完整文本 */
  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
    const startedAt = Date.now();
    const msgs = this.withGlobal(messages);
    const think = this.thinkingBody();
    const body: Record<string, unknown> = {
      model: this.setting.model,
      messages: msgs,
      temperature: opts.temperature ?? this.setting.temperature ?? 0.8,
      max_tokens: opts.maxTokens ?? this.setting.maxTokens ?? 16384,
      stream: false
    };
    if (think) Object.assign(body, think);
    const doFetch = async (b: Record<string, unknown>) => {
      const res = await fetch(`${this.setting.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(b),
        signal: opts.signal
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        // 端点不认思考参数（400）→ 降级重试：none→low，再去掉参数
        if (res.status === 400) {
          let degraded = this.degradeBody(b);
          for (let i = 0; degraded && i < 2; i++) {
            const res2 = await fetch(`${this.setting.baseUrl.replace(/\/$/, "")}/chat/completions`, {
              method: "POST",
              headers: this.headers(),
              body: JSON.stringify(degraded),
              signal: opts.signal
            });
            if (res2.ok) return { raw: await res2.text(), resp: res2 };
            const t2 = await res2.text().catch(() => "");
            if (res2.status !== 400) {
              throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res2.status}: ${t2.slice(0, 500)}`);
            }
            degraded = this.degradeBody(degraded);
          }
        }
        throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res.status}: ${text.slice(0, 500)}`);
      }
      return { raw: await res.text(), resp: res };
    };
    let raw = "";
    try {
      ({ raw } = await doFetch(body));
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      const detail = fetchFailureDetail(e);
      this.logCall({ ok: false, aborted, durationMs: Date.now() - startedAt, usage: null, error: detail });
      if (aborted) throw e;
      throw new Error(`AI 请求网络失败 [${this.provider} ${this.setting.model}]：${detail}`);
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* 空体等 */
    }
    const data = parsed as { choices?: { message?: { content?: string }; finish_reason?: string }[] } | null;
    // 用量：OpenAI 兼容响应带 usage；没有就记 null（日志里记为「无用量」）
    lastUsage = normalizeUsage((parsed as { usage?: unknown } | null)?.usage);
    this.logCall({ ok: true, durationMs: Date.now() - startedAt, usage: lastUsage });
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      const fr = data?.choices?.[0]?.finish_reason;
      const hint = fr === "length"
        ? "（finish_reason=length：推理型模型的思考占满了输出上限，正文没来得及写——请调大输出上限或换模型）"
        : "（HTTP 200 无内容）";
      throw new Error(`AI 响应为空或格式异常 [${this.provider} ${this.setting.model}]${hint}，请重试或换模型`);
    }
    return content;
  }

  /**
   * 流式对话。onDelta 每收到一段增量文本调用一次，onDone 结束时调用（传完整文本）。
   */
  async chatStream(
    messages: ChatMessage[],
    onDelta: (delta: string) => void,
    opts: ChatOptions = {},
    onReason?: (reasonDelta: string) => void
  ): Promise<string> {
    const startedAt = Date.now();
    const msgs = this.withGlobal(messages);
    const think = this.thinkingBody();
    const base = (dropThinking: boolean): Record<string, unknown> => {
      const b: Record<string, unknown> = {
        model: this.setting.model,
        messages: msgs,
        temperature: opts.temperature ?? this.setting.temperature ?? 0.8,
        max_tokens: opts.maxTokens ?? this.setting.maxTokens ?? 16384,
        stream: true
      };
      if (think && !dropThinking) Object.assign(b, think);
      return b;
    };

    const open = async (b: Record<string, unknown>) => {
      const res = await fetch(`${this.setting.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(b),
        signal: opts.signal
      });
      return res;
    };

    let res: Response;
    try {
      res = await open(base(false));
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      const detail = fetchFailureDetail(e);
      this.logCall({ ok: false, aborted, durationMs: Date.now() - startedAt, usage: null, error: detail });
      if (aborted) throw e;
      throw new Error(`AI 请求网络失败 [${this.provider} ${this.setting.model}]：${detail}`);
    }
    if (!res.ok && think && res.status === 400) {
      // 端点不认思考参数 → 降级重试：none→low，再去掉参数
      let degraded = this.degradeBody(base(false));
      for (let i = 0; degraded && i < 2; i++) {
        res = await open(degraded);
        if (res.ok) break;
        degraded = this.degradeBody(degraded);
      }
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      this.logCall({ ok: false, durationMs: Date.now() - startedAt, usage: null, error: `HTTP ${res.status}: ${text.slice(0, 300)}` });
      throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res.status}: ${text.slice(0, 500)}`);
    }
    if (!res.body) throw new Error("AI 响应无流");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = "";
    let buffer = "";
    let streamUsage: AIUsage | null = null;

    const parseLine = (line: string) => {
      if (!line.startsWith("data:")) return;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const json = JSON.parse(payload) as {
          choices?: { delta?: { content?: string; reasoning_content?: string } }[];
          usage?: unknown;
        };
        // 流式 usage：部分提供方（OpenAI 兼容）在最后一个 chunk 带 usage（需 include_usage）
        const u = normalizeUsage(json.usage);
        if (u) streamUsage = u;
        const delta = json.choices?.[0]?.delta;
        if (delta?.content) {
          full += delta.content;
          onDelta(delta.content);
        }
        if (delta?.reasoning_content && onReason) {
          onReason(delta.reasoning_content);
        }
      } catch {
        /* 忽略不完整 JSON 行 */
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) parseLine(line.trim());
      }
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      const detail = fetchFailureDetail(e);
      this.logCall({ ok: false, aborted, durationMs: Date.now() - startedAt, usage: null, error: detail });
      if (aborted) throw e;
      throw new Error(`AI 流式响应中断 [${this.provider} ${this.setting.model}]：${detail}`);
    }
    if (buffer.trim()) parseLine(buffer.trim());
    lastUsage = streamUsage;
    this.logCall({ ok: true, durationMs: Date.now() - startedAt, usage: lastUsage });
    return full;
  }

  /** 请求结构化 JSON 输出：附带指令要求模型只返回 JSON，并尝试提取首个 {...} 块。
   *  onRaw 可选：每次模型原始返回都会回调一次（含自动重试），供失败诊断保存原文。 */
  async chatJSON<T>(messages: ChatMessage[], opts: ChatOptions = {}, onRaw?: (raw: string) => void): Promise<T> {
    const jsonMessages: ChatMessage[] = [
      ...messages,
      {
        role: "system",
        content:
          "你必须只输出一个合法的 JSON 对象，不要输出任何其他文字、解释、markdown 代码块标记或前后缀。"
      }
    ];
    // 推理型模型（如 deepseek-v4-flash）会先写大量内部推理再给正文：
    // 预算不足时可能在推理阶段就被截断 → HTTP 200 但 content 为空。
    // 首轮失败（空输出或 JSON 解析失败）自动用翻倍预算重试一次（封顶 65536）。
    const budgetFor = (opts.maxTokens ?? this.setting.maxTokens ?? 16384);
    // 用流式请求收集完整内容：部分提供方非流式会等到整段生成完才回响应头，
    // Node fetch 默认 300 秒 headersTimeout 会直接报 "fetch failed"；流式可随生成持续收 chunk。
    const tryOnce = async (budget: number): Promise<string> =>
      this.chatStream(jsonMessages, () => {}, { ...opts, temperature: opts.temperature ?? 0.3, maxTokens: budget });

    let budget = budgetFor;
    let raw = "";
    let parsed: { ok: true; value: T } | { ok: false } = { ok: false };
    try {
      raw = await tryOnce(budget);
      onRaw?.(raw);
      parsed = tryExtractJSON<T>(raw);
      if (!parsed.ok) {
        const doubled = Math.min(budget * 2, 65536);
        if (doubled > budget) {
          budget = doubled;
          raw = await tryOnce(budget);
          onRaw?.(raw);
          parsed = tryExtractJSON<T>(raw);
        }
      }
    } catch (e) {
      // 中断（用户点「工作中断」）属于正常取消：把错误信息改为可读中文，向上层透传
      if ((e as Error).name === "AbortError") throw new Error("已中断：用户取消了本次生成");
      const message = (e as Error).message || "";
      const doubled = Math.min(budget * 2, 65536);
      if (doubled > budget && /AI 响应为空|finish_reason=length|未返回任何内容/.test(message)) {
        // 推理型模型可能把预算全花在思考上导致 content 为空；按注释承诺翻倍重试一次
        budget = doubled;
        raw = await tryOnce(budget);
        onRaw?.(raw);
        parsed = tryExtractJSON<T>(raw);
      } else {
        throw e;
      }
    }
    if (parsed.ok) return parsed.value;
    if (!raw || !raw.trim()) {
      throw new Error(
        "模型未返回任何内容（可能是推理型模型在 token 上限内未完成输出），已自动重试一次仍为空。请重试，或在 AI 设置里调大输出上限。"
      );
    }
    throw new Error(`AI 输出无法解析为 JSON：${raw.slice(0, 300)}`);
  }
}

function tryExtractJSON<T>(raw: string): { ok: true; value: T } | { ok: false } {
  try {
    return { ok: true, value: extractJSON<T>(raw) };
  } catch {
    return { ok: false };
  }
}

/** 从模型回复中稳健提取 JSON（容忍 ```json 包裹与前后杂讯） */
export function extractJSON<T>(raw: string): T {
  let text = (raw ?? "").trim();
  if (!text) {
    throw new Error("AI 输出为空：模型未返回任何内容（可能是推理型模型在输出上限内未完成）");
  }
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    text = text.slice(start, end + 1);
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`AI 输出无法解析为 JSON：${raw.slice(0, 300)}`);
  }
}
