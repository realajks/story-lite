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
    kimi: {
      apiKey: process.env.KIMI_API_KEY || "",
      baseUrl: "https://api.moonshot.cn/v1",
      model: process.env.KIMI_MODEL || "kimi-k3.1-pro"
    },
    glm: {
      apiKey: process.env.GLM_API_KEY || "",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: process.env.GLM_MODEL || "glm-5.4"
    },
    minimax: {
      apiKey: process.env.MINIMAX_API_KEY || "",
      baseUrl: "https://api.minimax.chat/v1",
      model: process.env.MINIMAX_MODEL || "MiniMax-M4"
    },
    doubao: {
      apiKey: process.env.DOUBAO_API_KEY || "",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      model: process.env.DOUBAO_MODEL || "doubao-seed-2-1-pro-260915"
    },
    // OpenCode（Go 订阅 / Console 通用端点）：OpenAI 兼容
    // Go 订阅必须走 /inference/go/...（走 /inference/... 会按 Console 余额计费）
    // 注意：Go 端点要求 x-opencode-session 请求头，否则 400 MissingSessionID（见 ai/client.ts）
    opencode: {
      apiKey: process.env.OPENCODE_API_KEY || "",
      baseUrl: process.env.OPENCODE_BASE_URL || "https://opencode.ai/inference/go/openai/v1",
      model: process.env.OPENCODE_MODEL || "deepseek-v4.1-flash"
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

/** 各家当前支持模型清单（设置页下拉用；豆包/OpenCode 以控制台为准可追加） */
export const PROVIDER_MODELS: Record<ProviderName, string[]> = {
  // 2026-12 官方 /models 实测：deepseek-flash = DeepSeek-V4.1-Flash；旧别名仍可用
  deepseek: ["deepseek-v4-pro", "deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"],
  gemini: [
    // latest 别名（自动跟随最新版，Gemini CLI 等工具常用）
    "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest",
    // 2026-12 /models 实测的对话模型
    "gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon",
    "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite",
    "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-3-flash-preview",
    "gemini-2.5-pro", "gemini-2.5-flash"
  ],
  // 2026-12 官方模型列表：K3.1 Pro（旗舰）/ 高速版 / K3（上一代）
  kimi: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"],
  // 2026-12 官方 /models 实测
  glm: ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.2", "glm-5.1", "glm-5",
    "glm-4.7", "glm-4.6", "glm-4.5-air"],
  // 2026-12 官方发布记录：M4（旗舰）/ M3.1 Flash（日常主力）/ M3 / M2.7 / M2.5
  minimax: [
    "MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3",
    "MiniMax-M2.7", "MiniMax-M2.7-highspeed", "MiniMax-M2.5"
  ],
  // 2026-12 火山方舟模型列表（文本）：Seed-Evolving / 2.1 系列 / 2.0 LTS
  doubao: [
    "doubao-seed-evolving", "doubao-seed-2-1-pro-260915", "doubao-seed-2-1-lite-260915",
    "doubao-seed-2-1-turbo-260628", "doubao-seed-2-0-lite-260428", "doubao-seed-2-0-mini-260428"
  ],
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
  custom: [],
  local: [] // 本地服务模型不预设，由设置页「拉取可用模型」从 Base URL 的 /models 实时获取
};
