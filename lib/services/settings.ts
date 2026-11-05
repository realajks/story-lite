import { config, PROVIDER_MODELS, type ProviderName } from "../config.js";
import { AIClient, type ProviderSetting } from "../ai/client.js";
import { configFile, writeJSON, readJSON } from "./storage.js";

export const PROVIDER_NAMES: ProviderName[] = [
  "deepseek", "gemini", "kimi", "glm", "minimax", "doubao", "openrouter", "custom", "local"
];

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  deepseek: "DeepSeek",
  gemini: "Gemini (Google)",
  kimi: "Kimi (Moonshot)",
  glm: "GLM (智谱)",
  minimax: "MiniMax",
  doubao: "豆包 (火山方舟)",
  openrouter: "OpenRouter",
  custom: "自定义 (OpenAI 兼容)",
  local: "本地 AI（自动发现模型）"
};

/** 功能环节（温度/输出上限统一按工作流名做键，避免 detect/polish 与 UI 键错位的历史 bug） */
export type FeatureName = "planner" | "writer" | "reviewer" | "polisher" | "learner";

/** 工作流（每个工作流可指定不同大模型提供方） */
export type WorkflowName = "planner" | "writer" | "reviewer" | "polisher" | "learner";

export const WORKFLOW_NAMES: WorkflowName[] = ["planner", "writer", "reviewer", "polisher", "learner"];

export const WORKFLOW_LABELS: Record<WorkflowName, string> = {
  planner: "规划（大纲/细纲/提问）",
  writer: "成章（AI 写作）",
  reviewer: "文风审查",
  polisher: "润色",
  learner: "风格学习"
};

/** 各功能环节默认温度（InkOS 经验：执行型低温保确定性，创作型高温） */
export const DEFAULT_PER_FEATURE: Record<FeatureName, number> = {
  planner: 0.7,
  writer: 0.7,
  reviewer: 0.2,
  polisher: 0.4,
  learner: 0.2
};

// ===== 思考模式（模型思考开关）=====
export type ThinkingMode = "auto" | "on" | "off"; // auto=跟随模型默认；on=强制思考；off=关闭思考
export const THINKING_MODES: ThinkingMode[] = ["auto", "on", "off"];
export const THINKING_MODE_LABELS: Record<ThinkingMode, string> = {
  auto: "跟随模型默认",
  on: "开启思考",
  off: "关闭思考"
};
// ===== 输出上限（max_tokens）设置 =====
// 推理型模型（deepseek-v4-flash 等）先大量推理再给正文：预算太小会被截断成空输出。
// 五个工作流 + 两个非工作流 AI 调用（角色建议 / 便签标题）都可调；默认 = 此前代码里的经验值。
export type BudgetKey = WorkflowName | "characters" | "summarize";

export const BUDGET_KEYS: BudgetKey[] = [
  "planner", "writer", "reviewer", "polisher", "learner", "characters", "summarize"
];

export const DEFAULT_MAX_TOKENS: Record<BudgetKey, number> = {
  planner: 16384,   // 大纲/细纲/提问/卷重生成
  writer: 32000,    // 成章（整章 + 推理；推理模型思维也占额度）
  reviewer: 12000,  // 文风审查（逐段判定）
  polisher: 16000,  // 润色
  learner: 12000,   // 风格学习
  characters: 8000, // 角色建议（AI 出 4-10 个角色）
  summarize: 64     // 便签标题（本就只要一句话）
};

/** 下限保护：低于下限自动夹紧（避免推理未完成 → 空输出）；便签标题是小调用，保持灵活 */
export const MAX_TOKEN_MIN: Record<BudgetKey, number> = {
  planner: 4096,
  writer: 4096,
  reviewer: 4096,
  polisher: 4096,
  learner: 4096,
  characters: 4096,
  summarize: 64
};

export const MAX_TOKEN_MAX = 65536;

/** 老配置里的温度键（历史 bug：UI 一直存 reviewer/polisher，代码却读 detect/polish）→ 新键 */
const LEGACY_FEATURE_KEY: Record<string, FeatureName> = {
  detect: "reviewer",
  polish: "polisher"
};

interface StoredSettings {
  provider?: string;
  providers?: Record<string, Partial<ProviderSetting>>;
  temperature?: number;
  perFeature?: Partial<Record<FeatureName, number>>;
  maxTokens?: Partial<Record<BudgetKey, number>>;
  aiWriting?: boolean;   // AI 成文开关（默认关，延续"用户自己写正文"工作流）
  workflowProvider?: Partial<Record<WorkflowName, string>>; // 各工作流指定提供方（缺省=全局默认）
  workflowEnabled?: Partial<Record<WorkflowName, boolean>>; // 各工作流参与开关（缺省 true）
  planAsk?: boolean;     // 生成前引导问答总开关（默认开 = 现状弹窗问答）
  thinking?: Partial<Record<WorkflowName, ThinkingMode>>;    // 各工作流模型思考模式（缺省 auto）
  // "破除限制"全局 Skill：开启后其内容作为第一条 system 注入每一次 AI 调用（默认关）
  globalSkill?: { enabled?: boolean; content?: string };
  /** 定稿归纳（📋）：成章后自动执行 + 编辑器显示按钮。关闭=完全回到无此功能（数据保留，可再开）。默认开 */
  digestEnabled?: boolean;
}

export function getSettings(): StoredSettings {
  return readJSON<StoredSettings>(configFile, {});
}

/** 提供方字段级合并：部分更新（如只改 baseUrl）不会误删该提供方的 apiKey/model */
function mergeProviders(
  current: Record<string, Partial<ProviderSetting>>,
  patch: Record<string, Partial<ProviderSetting>>
): Record<string, Partial<ProviderSetting>> {
  const out: Record<string, Partial<ProviderSetting>> = {};
  for (const name of new Set([...Object.keys(current), ...Object.keys(patch)])) {
    out[name] = { ...(current[name] ?? {}), ...(patch[name] ?? {}) };
  }
  return out;
}

/** 温度 map 归一化：legacy detect/polish → reviewer/polisher，丢弃未知键/非法值 */
function normalizeFeatureMap(raw: Record<string, unknown> | undefined): Partial<Record<FeatureName, number>> {
  const out: Partial<Record<FeatureName, number>> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    const nk = LEGACY_FEATURE_KEY[k] ?? (k as FeatureName);
    if (nk in DEFAULT_PER_FEATURE && typeof v === "number" && Number.isFinite(v)) {
      out[nk as FeatureName] = v;
    }
  }
  return out;
}

/** 输出上限夹紧到 [下限, 上限] */
function clampBudget(key: BudgetKey, v: number): number {
  const min = MAX_TOKEN_MIN[key] ?? 64;
  return Math.min(Math.max(Math.round(v), min), MAX_TOKEN_MAX);
}

export function saveSettings(patch: StoredSettings): StoredSettings {
  const current = getSettings();
  const perFeature = normalizeFeatureMap(current.perFeature as Record<string, unknown>);
  if (patch.perFeature) {
    Object.assign(perFeature, normalizeFeatureMap(patch.perFeature as Record<string, unknown>));
  }
  const maxTokens: Partial<Record<BudgetKey, number>> = { ...(current.maxTokens ?? {}) };
  if (patch.maxTokens) {
    for (const [k, v] of Object.entries(patch.maxTokens)) {
      if (BUDGET_KEYS.includes(k as BudgetKey) && typeof v === "number" && Number.isFinite(v)) {
        maxTokens[k as BudgetKey] = clampBudget(k as BudgetKey, v);
      }
    }
  }
  const merged: StoredSettings = {
    provider: patch.provider ?? current.provider,
    providers: mergeProviders(current.providers ?? {}, patch.providers ?? {}),
    temperature: patch.temperature ?? current.temperature,
    perFeature,
    maxTokens,
    aiWriting: patch.aiWriting ?? current.aiWriting,
    // 整体替换：缺省键 = 清除该工作流的指定（回落全局默认）
    workflowProvider: patch.workflowProvider ?? current.workflowProvider,
    workflowEnabled: patch.workflowEnabled ?? current.workflowEnabled,
    // 生成前问答总开关（缺省开）
    planAsk: patch.planAsk ?? current.planAsk ?? true,
    // 各工作流思考模式：仅接受合法三态
    thinking: {
      ...(current.thinking ?? {}),
      ...Object.fromEntries(
        Object.entries(patch.thinking ?? {}).filter(
          ([k, v]) => WORKFLOW_NAMES.includes(k as WorkflowName) && THINKING_MODES.includes(v as ThinkingMode)
        )
      )
    },
    // 字段级合并：只改开关不会清空内容，只改内容不动开关
    globalSkill: { ...(current.globalSkill ?? {}), ...(patch.globalSkill ?? {}) },
    digestEnabled: patch.digestEnabled ?? current.digestEnabled
  };
  writeJSON(configFile, merged);
  return merged;
}

/** 按工作流解析客户端：工作流指定了提供方则用该提供方，否则回落全局默认；并挂载该工作流的思考模式 */
export function resolveClientFor(workflow: WorkflowName, override?: string): AIClient {
  const mode = getThinkingMode(workflow);
  if (override) {
    // 本次操作临时指定提供方（编辑器 A/B 对比）——思考模式仍按该工作流配置生效
    const client = resolveClient(override);
    client.setThinking(mode);
    return client;
  }
  const s = getSettings();
  const provider = s.workflowProvider?.[workflow];
  const client = provider ? resolveClient(provider) : resolveClient();
  client.setThinking(mode);
  return client;
}

/** 工作流是否参与（默认参与） */
export function isWorkflowEnabled(w: WorkflowName): boolean {
  const s = getSettings();
  return s.workflowEnabled?.[w] !== false;
}

/** AI 成文是否开启（默认关） */
export function isAiWritingEnabled(): boolean {
  return getSettings().aiWriting === true;
}

/** 按功能环节取温度（未配置回落内置默认；兼容老 detect/polish 键） */
export function getFeatureTemperature(feature: FeatureName): number {
  const map = normalizeFeatureMap(getSettings().perFeature as Record<string, unknown>);
  return map[feature] ?? DEFAULT_PER_FEATURE[feature];
}

/** 按功能环节取输出上限（未配置回落内置默认；已夹紧到合法区间） */
export function getFeatureMaxTokens(key: BudgetKey): number {
  const v = getSettings().maxTokens?.[key];
  if (typeof v === "number" && Number.isFinite(v)) {
    return clampBudget(key, v);
  }
  return DEFAULT_MAX_TOKENS[key];
}

/** 生成前引导问答是否开启（默认开 = 弹窗问答；关 = 点生成直接生成） */
export function isPlanAskEnabled(): boolean {
  return getSettings().planAsk !== false;
}

/** 某工作流思考模式（缺省 auto = 跟随模型默认） */
export function getThinkingMode(workflow: WorkflowName): ThinkingMode {
  const m = getSettings().thinking?.[workflow];
  return THINKING_MODES.includes(m as ThinkingMode) ? (m as ThinkingMode) : "auto";
}

/** 按用户配置构建 AI 客户端；未配置的项回落环境变量 */
export function resolveClient(providerOverride?: string): AIClient {
  const s = getSettings();
  const provider = (providerOverride ?? s.provider ?? config.defaultProvider) as ProviderName;
  const base = config.providers[provider] ?? config.providers.custom;
  const userCfg = s.providers?.[provider] ?? {};
  const setting: ProviderSetting = {
    apiKey: userCfg.apiKey ?? base.apiKey,
    baseUrl: userCfg.baseUrl ?? base.baseUrl,
    model: userCfg.model ?? base.model,
    temperature: s.temperature ?? 0.8
  };
  const client = new AIClient(provider, setting);
  // "破除限制"：开启且内容非空 → 每次调用最优先注入
  const gs = s.globalSkill;
  if (gs?.enabled && gs.content?.trim()) client.setGlobalSkill(gs.content);
  return client;
}

/** 返回给前端的配置（API Key 打码，避免回显明文） */
export function settingsForClient(): Record<string, unknown> {
  const s = getSettings();
  const provider = (s.provider ?? config.defaultProvider) as ProviderName;
  const masked: Record<string, Record<string, unknown>> = {};
  for (const name of PROVIDER_NAMES) {
    const base = config.providers[name];
    const userCfg = s.providers?.[name] ?? {};
    const apiKey = userCfg.apiKey ?? base.apiKey;
    masked[name] = {
      baseUrl: userCfg.baseUrl ?? base.baseUrl,
      model: userCfg.model ?? base.model,
      apiKey: apiKey || "",   // 完整 Key 回显（单用户内网工具，用户明确要求设置页可见可切换明码）
      key_set: Boolean(apiKey),
      key_masked: apiKey ? `${apiKey.slice(0, 3)}...${apiKey.slice(-4)}` : ""
    };
  }
  const featMap = normalizeFeatureMap(s.perFeature as Record<string, unknown>);
  const tokMap = s.maxTokens ?? {};
  const maxTokens: Record<string, number> = {};
  for (const k of BUDGET_KEYS) {
    const v = tokMap[k];
    maxTokens[k] = typeof v === "number" && Number.isFinite(v) ? clampBudget(k, v) : DEFAULT_MAX_TOKENS[k];
  }
  return {
    provider,
    providers: masked,
    temperature: s.temperature ?? 0.8,
    perFeature: {
      planner: featMap.planner ?? DEFAULT_PER_FEATURE.planner,
      writer: featMap.writer ?? DEFAULT_PER_FEATURE.writer,
      reviewer: featMap.reviewer ?? DEFAULT_PER_FEATURE.reviewer,
      polisher: featMap.polisher ?? DEFAULT_PER_FEATURE.polisher,
      learner: featMap.learner ?? DEFAULT_PER_FEATURE.learner
    },
    maxTokens,
    maxTokenDefaults: { ...DEFAULT_MAX_TOKENS },
    maxTokenMin: { ...MAX_TOKEN_MIN },
    maxTokenMax: MAX_TOKEN_MAX,
    aiWriting: s.aiWriting === true,
    workflowProvider: s.workflowProvider ?? {},
    workflowEnabled: {
      planner: s.workflowEnabled?.planner !== false,
      writer: s.workflowEnabled?.writer !== false,
      reviewer: s.workflowEnabled?.reviewer !== false,
      polisher: s.workflowEnabled?.polisher !== false,
      learner: s.workflowEnabled?.learner !== false
    },
    // 生成前引导问答总开关（缺省开）
    planAsk: s.planAsk !== false,
    // 各工作流思考模式（缺省 auto）
    thinking: Object.fromEntries(
      WORKFLOW_NAMES.map((w) => [w, getThinkingMode(w)])
    ),
    thinkingModeLabels: THINKING_MODE_LABELS,
    thinkingModes: THINKING_MODES,
    workflowLabels: WORKFLOW_LABELS,
    modelOptions: PROVIDER_MODELS,
    defaultProvider: config.defaultProvider,
    labels: PROVIDER_LABELS,
    globalSkill: {
      enabled: s.globalSkill?.enabled === true,
      content: s.globalSkill?.content ?? ""
    },
    digestEnabled: s.digestEnabled !== false
  };
}

/**
 * 测试某提供方连通性。
 * 注意：推理型模型（gemini-flash-latest / glm-5.3-flash / deepseek 等）会先"思考"再出正文，
 * 预算过小会导致 finish_reason=length 而正文为空 → 误报"响应为空"。故这里用较大预算，并在空输出时翻倍重试一次。
 */
export async function testProvider(name: ProviderName): Promise<{ ok: boolean; message: string }> {
  try {
    const client = resolveClient(name);
    const ready = client.ready();
    if (!ready.ok) return { ok: false, message: ready.reason ?? "未配置" };
    const probe = (maxTokens: number) =>
      client.chat([{ role: "user", content: "回复两个字：正常" }], { maxTokens });
    let text = "";
    try {
      text = await probe(2048);
    } catch (first) {
      // 空输出常见于推理模型思考占满预算 → 再给一次大预算
      const msg = (first as Error).message;
      if (!msg.includes("响应为空") && !msg.includes("无内容")) throw first;
      text = await probe(16384);
    }
    if (!text.trim()) return { ok: false, message: `连通成功但模型未输出正文（${client.model}）：推理型模型思考耗尽预算，建议换非推理模型或重试` };
    return { ok: true, message: `连通成功（${client.model}）：${text.slice(0, 30)}` };
  } catch (e) {
    return { ok: false, message: `连通失败：${(e as Error).message.slice(0, 200)}` };
  }
}

/** 供迁移模块写入 config.json */
export function writeSettingsDirect(s: StoredSettings): void {
  writeJSON(configFile, s);
}
