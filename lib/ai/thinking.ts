/**
 * 思考模式能力与请求参数（纯函数，前后端共用；不要引入 Node/配置依赖）。
 *
 * 各家差异：
 * - OpenCode Go：统一走 OpenAI 兼容 reasoning_effort（off=none / on=high），不支持关闭的模型由 400 降级为 low。
 * - DeepSeek：用 thinking:{type:"disabled"|"enabled"}，部分模型固定思考，不能关闭。
 * - GLM：glm-5.2 及以下可 thinking:disabled；glm-5.3 系 / glm-5.4 固定思考，
 *   官方返回 1210「请使用 low、high 或 max」，因此「关闭思考」降级为 reasoning_effort=low。
 */
export type ThinkingMode = "auto" | "on" | "off";

const THINKING_DISABLE_UNSUPPORTED: Record<string, string[]> = {
  glm: ["glm-5.4", "glm-5.3"], // 5.3 / 5.3-flash / 5.3-flashx 均命中
  deepseek: [],
  gemini: [],
  opencode: [],
  custom: [],
  local: []
};

/** provider+model 是否支持真正关闭思考（unknown 端点按不支持处理：不注入、靠 UI 提示） */
export function canDisableThinking(provider: string, model: string): boolean {
  // OpenCode Go 走 OpenAI 兼容层：统一用 reasoning_effort 控制（none/low/high），逐个模型实测
  if (provider === "opencode") return true;
  if (!["deepseek", "glm"].includes(provider)) return false;
  const m = (model || "").toLowerCase();
  const blocked = THINKING_DISABLE_UNSUPPORTED[provider] ?? [];
  return !blocked.some((h) => m.includes(h.toLowerCase()));
}

/** GLM 固定思考模型可用 reasoning_effort: low 近似关闭思考 */
export function canUseLowEffort(provider: string, model: string): boolean {
  return provider === "glm" && !canDisableThinking(provider, model);
}

/** 发送给 OpenAI 兼容接口的思考控制字段；auto 不注入 */
export function thinkingRequestParams(
  provider: string,
  model: string,
  mode: ThinkingMode
): Record<string, unknown> | null {
  if (mode === "auto") return null;
  if (provider === "opencode") {
    return { reasoning_effort: mode === "off" ? "none" : "high" };
  }
  if (mode === "off") {
    if (canDisableThinking(provider, model)) return { thinking: { type: "disabled" } };
    if (canUseLowEffort(provider, model)) return { reasoning_effort: "low" };
    return null;
  }
  // on：开启思考——多数推理模型默认即开；若端点不认该参数，由调用方 400 降级兜底
  return { thinking: { type: "enabled" } };
}
