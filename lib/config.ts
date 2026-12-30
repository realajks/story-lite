import "dotenv/config";
import path from "node:path";
import fs from "node:fs";

const port = Number(process.env.PORT || 8777);

// 数据目录：默认 <工程目录>/data，Docker 里用 /data 挂卷
const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });

export const config = {
  port,
  dataDir,
  defaultProvider: process.env.DEFAULT_PROVIDER || "deepseek",
  providers: {
    deepseek: {
      apiKey: process.env.DEEPSEEK_API_KEY || "",
      baseUrl: "https://api.deepseek.com/v1",
      model: process.env.DEEPSEEK_MODEL || "deepseek-flash"
    },
    gemini: {
      apiKey: process.env.GEMINI_API_KEY || "",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: process.env.GEMINI_MODEL || "gemini-flash-latest"
    },
    // Gemini（wenyunai 中转）：与官方 Gemini 完全分开保存，互不影响。
    // 走同一中转的 OpenAI 兼容 /v1 端点；其 /v1beta 是原生 Gemini 协议（@ai-sdk/google），
    // story-lite 的 OpenAI 兼容客户端不能直接用它（实测 /v1beta/openai 与 /v1beta/chat/completions 均 404）。
    gemini_wenyunai: {
      apiKey: process.env.GEMINI_WENYUNAI_API_KEY || "",
      baseUrl: process.env.GEMINI_WENYUNAI_BASE_URL || "https://api.wenyunai.top/v1",
      model: process.env.GEMINI_WENYUNAI_MODEL || "gemini-3.8-flash"
    },
    glm: {
      apiKey: process.env.GLM_API_KEY || "",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: process.env.GLM_MODEL || "glm-5.4"
    },
    // OpenCode（Go 订阅 / Console 通用端点）：OpenAI 兼容
    // Go 订阅必须走 /inference/go/...（走 /inference/... 会按 Console 余额计费）
    // 注意：Go 端点要求 x-opencode-session 请求头，否则 400 MissingSessionID（见 ai/client.ts）
    opencode: {
      apiKey: process.env.OPENCODE_API_KEY || "",
      baseUrl: process.env.OPENCODE_BASE_URL || "https://opencode.ai/inference/go/openai/v1",
      model: process.env.OPENCODE_MODEL || "deepseek-v4.1-flash"
    },
    // OpenAI（wenyunai 中转）：OpenAI 兼容 Chat Completions，默认 gpt-6.1-sol。
    // 来源配置里的 wire_api=responses 不适用于本程序；实测同域名 /chat/completions 可用。
    // 请求自动带 x-openai-actor-authorization 头（见 ai/client.ts）。
    openai: {
      apiKey: process.env.OPENAI_API_KEY || "",
      baseUrl: process.env.OPENAI_BASE_URL || "https://api.wenyunai.top/v1",
      model: process.env.OPENAI_MODEL || "gpt-6.1-sol"
    },
    custom: {
      apiKey: process.env.CUSTOM_API_KEY || "",
      baseUrl: process.env.CUSTOM_BASE_URL || "",
      model: process.env.CUSTOM_MODEL || ""
    },
    local: {
      // 本地/局域网 OpenAI 兼容服务（LM Studio / Ollama / llama.cpp 等），通常免 Key，模型列表由 /models 自动发现
      apiKey: process.env.LOCAL_API_KEY || "",
      baseUrl: process.env.LOCAL_BASE_URL || "",
      model: process.env.LOCAL_MODEL || ""
    }
  }
};

export type ProviderName = keyof typeof config.providers;

/** 各家当前支持模型清单（工作流「具体模型」候选；OpenCode 以控制台为准可追加） */
export const PROVIDER_MODELS: Record<ProviderName, string[]> = {
  // 2026-12-19 官方 /models 实测仅这两个：deepseek-flash = DeepSeek-V4.1-Flash；旧别名已下线
  deepseek: ["deepseek-v4-pro", "deepseek-flash"],
  gemini: [
    // latest 别名（自动跟随最新版，Gemini CLI 等工具常用）
    "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest",
    // 2026-12 /models 实测的对话模型
    "gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon",
    "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite",
    "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-3-flash-preview",
    "gemini-2.5-pro", "gemini-2.5-flash"
  ],
  // wenyunai /v1/models 实测（2026-12-27）：该 key 的 Gemini 分组当前可用 5 个；
  // /models 里还列出 gemini-3.6-flash，但实际生成返回 404，暂不作为预设。
  gemini_wenyunai: [
    "gemini-3.8-flash", "gemini-4-carbon", "gemini-4-helium", "gemini-4-hydrogen", "gemini-4-neon"
  ],
  // 2026-12 官方 /models 实测
  glm: ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.2", "glm-5.1", "glm-5",
    "glm-4.7", "glm-4.6", "glm-4.5-air"],
  // OpenCode Go 实际可用清单（2026-12 从 /inference/go/v1/models 实测；已排除 embedding/decision）
  opencode: [
    "deepseek-v4.1-flash", "deepseek-v4-pro",
    "glm-5.4", "glm-5.3", "glm-5.3-flash",
    "kimi-k3.1-pro", "kimi-k3",
    "qwen4-max", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus",
    "minimax-m4", "minimax-m3", "minimax-m3.1-flash",
    "claude-haiku-5-5", "gpt-6-luna", "gpt-5.6-luna",
    "gemini-4-argon", "grok-4.7",
    "mimo-v2.6-pro", "mimo-v2.6-flash",
    "step-5", "longcat-2.5",
    "hy4", "hy4-flash", "hy4-preview", "hy3",
    "muse-spark-1.3-contributor", "muse-spark-1.2-contributor",
    "iceman-contributor-free", "beam-contributor"
  ],
  // wenyunai /v1/models 实测（2026-12-27）：gpt-5.6/6/6.1/6.2/6.3 系列
  openai: [
    "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.2-astra",
    "gpt-6-sol", "gpt-6-astra", "gpt-5.6-sol"
  ],
  custom: [],
  local: [] // 本地服务模型不预设；在对应工作流的「具体模型」里手填模型名
};
