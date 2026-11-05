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
      model: process.env.DEEPSEEK_MODEL || "deepseek-v4-flash"
    },
    gemini: {
      apiKey: process.env.GEMINI_API_KEY || "",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: process.env.GEMINI_MODEL || "gemini-3.7-flash"
    },
    kimi: {
      apiKey: process.env.KIMI_API_KEY || "",
      baseUrl: "https://api.moonshot.cn/v1",
      model: process.env.KIMI_MODEL || "kimi-k3"
    },
    glm: {
      apiKey: process.env.GLM_API_KEY || "",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: process.env.GLM_MODEL || "glm-5.3-flash"
    },
    minimax: {
      apiKey: process.env.MINIMAX_API_KEY || "",
      baseUrl: "https://api.minimax.chat/v1",
      model: process.env.MINIMAX_MODEL || "MiniMax-M3"
    },
    doubao: {
      apiKey: process.env.DOUBAO_API_KEY || "",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      model: process.env.DOUBAO_MODEL || "doubao-seed-1-6-250615"
    },
    openrouter: {
      apiKey: process.env.OPENROUTER_API_KEY || "",
      baseUrl: "https://openrouter.ai/api/v1",
      model: process.env.OPENROUTER_MODEL || "deepseek/deepseek-v4-flash"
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

/** 各家当前支持模型清单（2026-09 官方文档核实；设置页下拉用；豆包/OpenRouter 以控制台为准可追加） */
export const PROVIDER_MODELS: Record<ProviderName, string[]> = {
  deepseek: ["deepseek-v4-flash", "deepseek-v4-pro", "deepseek-v4-flash-vision-exp"],
  gemini: [
    // latest 别名（自动跟随最新版，Gemini CLI 等工具常用）
    "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest",
    // 具体稳定版本
    "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-2.5-pro"
  ],
  kimi: ["kimi-k3", "kimi-k2.7-code", "kimi-k2.6", "kimi-latest"],
  glm: ["glm-5.3", "glm-5.3-flash", "glm-5.2", "glm-4.7", "glm-4.7-flash", "glm-4.5-air"],
  minimax: [
    "MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.7-highspeed",
    "MiniMax-M2.5", "MiniMax-M2.5-highspeed", "MiniMax-M2.1"
  ],
  doubao: [
    "doubao-seed-1-6-250615", "doubao-seed-1-6-flash-250615",
    "doubao-1-5-pro-32k-250115", "doubao-1-5-flash-32k-250115"
  ],
  openrouter: [
    "deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-pro",
    "google/gemini-3.7-flash", "google/gemini-3.5-flash"
  ],
  custom: [],
  local: [] // 本地服务模型不预设，由设置页「拉取可用模型」从 Base URL 的 /models 实时获取
};
