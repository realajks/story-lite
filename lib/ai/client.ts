import { config, type ProviderName } from "../config.js";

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

export type ThinkingMode = "auto" | "on" | "off";

/**
 * 各提供方对「关闭思考」的支持情况。三家参数形态统一为顶层 {"thinking":{"type":"disabled"}}
 * （DeepSeek v4 / 智谱 GLM / Kimi 官方 OpenAI 兼容端点均认可），差异在哪些模型允许 disabled。
 * 不支持硬传会被忽略或 400 —— 故注入前必须判定，避免开关弄坏请求。
 */
const THINKING_DISABLE_UNSUPPORTED: Record<string, string[]> = {
  glm: ["glm-5.3"],      // glm-5.3 / 5.3-flash 始终思考，实测拒绝改档
  kimi: ["k2.7-code"],   // kimi-k2.7-code 固定思考
  deepseek: [],
  gemini: [],
  minimax: [],
  doubao: [],
  openrouter: [],
  custom: [],
  local: []
};

/** provider+model 是否支持关闭思考（unknown 端点按不支持处理：不注入、靠 UI 提示） */
export function canDisableThinking(provider: string, model: string): boolean {
  if (!["deepseek", "glm", "kimi"].includes(provider)) return false;
  const m = (model || "").toLowerCase();
  const blocked = THINKING_DISABLE_UNSUPPORTED[provider] ?? [];
  return !blocked.some((h) => m.includes(h.toLowerCase()));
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

  get thinkingMode(): ThinkingMode {
    return this.thinking;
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
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.setting.apiKey) h.Authorization = `Bearer ${this.setting.apiKey}`;
    return h;
  }

  /** 是否应注入 thinking 参数：on/off 且模型支持关闭思考（unknown/不支持一律不注入） */
  private thinkingBody(): Record<string, unknown> | null {
    if (this.thinking === "auto") return null;
    if (this.thinking === "off" && !canDisableThinking(this.provider, this.setting.model)) return null;
    // on：开启思考——多数推理模型默认即开；若端点不认该参数，下面由 400 自动降级兜底
    return { thinking: { type: this.thinking === "off" ? "disabled" : "enabled" } };
  }

  /** 非流式对话，返回完整文本 */
  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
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
        // 端点不认 thinking 参数（400）→ 去掉该参数重试一次
        if (think && res.status === 400 && b.thinking) {
          const { thinking: _drop, ...rest } = b;
          const res2 = await fetch(`${this.setting.baseUrl.replace(/\/$/, "")}/chat/completions`, {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify(rest),
            signal: opts.signal
          });
          if (res2.ok) return { raw: await res2.text(), resp: res2 };
          const t2 = await res2.text().catch(() => "");
          throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res2.status}: ${t2.slice(0, 500)}`);
        }
        throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res.status}: ${text.slice(0, 500)}`);
      }
      return { raw: await res.text(), resp: res };
    };
    const { raw } = await doFetch(body);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* 空体等 */
    }
    const data = parsed as { choices?: { message?: { content?: string }; finish_reason?: string }[] } | null;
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

    let res = await open(base(false));
    if (!res.ok && think && res.status === 400) {
      // 端点不认 thinking 参数 → 去掉重试一次
      res = await open(base(true));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`AI 请求失败 [${this.provider} ${this.setting.model}] HTTP ${res.status}: ${text.slice(0, 500)}`);
    }
    if (!res.body) throw new Error("AI 响应无流");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = "";
    let buffer = "";

    const parseLine = (line: string) => {
      if (!line.startsWith("data:")) return;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const json = JSON.parse(payload) as {
          choices?: { delta?: { content?: string; reasoning_content?: string } }[];
        };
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

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) parseLine(line.trim());
    }
    if (buffer.trim()) parseLine(buffer.trim());
    return full;
  }

  /** 请求结构化 JSON 输出：附带指令要求模型只返回 JSON，并尝试提取首个 {...} 块 */
  async chatJSON<T>(messages: ChatMessage[], opts: ChatOptions = {}): Promise<T> {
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
    const tryOnce = async (budget: number): Promise<string> =>
      this.chat(jsonMessages, { ...opts, temperature: opts.temperature ?? 0.3, maxTokens: budget });

    let budget = budgetFor;
    let raw = await tryOnce(budget);
    let parsed = tryExtractJSON<T>(raw);
    if (!parsed.ok) {
      const doubled = Math.min(budget * 2, 65536);
      if (doubled > budget) {
        budget = doubled;
        raw = await tryOnce(budget);
        parsed = tryExtractJSON<T>(raw);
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
