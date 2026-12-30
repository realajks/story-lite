import { config, PROVIDER_MODELS, type ProviderName } from "../config.js";
import { AIClient, type ProviderSetting } from "../ai/client.js";
import { configFile, writeJSON, readJSON } from "./storage.js";

export const PROVIDER_NAMES: ProviderName[] = [
  "deepseek", "gemini", "gemini_wenyunai", "glm", "opencode", "openai", "custom", "local"
];

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  deepseek: "DeepSeek",
  gemini: "Gemini (Google)",
  gemini_wenyunai: "Gemini（wenyunai）",
  glm: "GLM (智谱)",
  opencode: "OpenCode（Go 订阅）",
  openai: "OpenAI",
  custom: "自定义 (OpenAI 兼容)",
  local: "本地 AI（自动发现模型）"
};

/** 功能环节（温度/输出上限统一按工作流名做键，避免 detect/polish 与 UI 键错位的历史 bug） */
export type FeatureName = "material" | "planner" | "chapterOutline" | "writer" | "modify" | "polisher" | "deai" | "deaiRevise" | "storyReview" | "assistant";

/** 工作流（每个工作流可指定不同大模型提供方） */
export type WorkflowName = "material" | "planner" | "chapterOutline" | "writer" | "modify" | "polisher" | "deai" | "deaiRevise" | "storyReview" | "assistant";

export const WORKFLOW_NAMES: WorkflowName[] = ["material", "planner", "chapterOutline", "writer", "modify", "polisher", "deai", "deaiRevise", "storyReview", "assistant"];

export const WORKFLOW_LABELS: Record<WorkflowName, string> = {
  material: "资料分析",
  planner: "规划 / 定稿归纳",
  chapterOutline: "章纲 / 细纲",
  writer: "成章",
  modify: "正文修改",
  polisher: "润色 / 文字与剧情复核",
  deai: "去AI味 · 检测",
  deaiRevise: "去AI味 · 改写",
  storyReview: "文字与剧情复核（旧）",
  assistant: "AI 辅助"
};

/** 各功能环节默认温度（InkOS 经验：执行型低温保确定性，创作型高温） */
export const DEFAULT_PER_FEATURE: Record<FeatureName, number> = {
  material: 0.3,
  planner: 0.7,
  chapterOutline: 0.7,
  writer: 0.7,
  modify: 0.8,
  polisher: 0.4,
  deai: 0.3,
  deaiRevise: 0.35,
  storyReview: 0.2,
  assistant: 0.4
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
// 七个工作流 + 两个非工作流 AI 调用（角色建议 / 便签标题）都可调；默认 = 此前代码里的经验值。
export type BudgetKey = WorkflowName | "characters" | "summarize";

export const BUDGET_KEYS: BudgetKey[] = [
  "material", "planner", "chapterOutline", "writer", "modify", "polisher", "deai", "deaiRevise", "storyReview", "assistant", "characters", "summarize"
];

export const DEFAULT_MAX_TOKENS: Record<BudgetKey, number> = {
  material: 12000,  // 资料分层分析（逐块 JSON + 全局整合）
  planner: 16384,   // 整书/卷级大纲、卷纲、提问、卷重生成
  chapterOutline: 32000, // 章纲/分镜细纲生成与章级 AI 分析（推理模型思考也占额度）
  writer: 32000,    // 成章（整章 + 推理；推理模型思维也占额度）
  modify: 12000,    // 修改模式 · AI 插入一段剧情
  polisher: 16000,  // 润色
  deai: 32000,      // 去AI味检测（全章扫描问题清单 JSON；推理也占额度）
  deaiRevise: 16000, // 去AI味局部贴片改写（仅勾选病灶段落）
  storyReview: 32000, // 结构化文字与剧情复核报告（推理型模型的思考也占输出额度）
  assistant: 16384, // AI 助手对话 + 动作 JSON（复杂内容调整留足输出）
  characters: 8000, // 角色建议（AI 出 4-10 个角色）
  summarize: 64     // 便签标题（本就只要一句话）
};

/** 下限保护：低于下限自动夹紧（避免推理未完成 → 空输出）；便签标题是小调用，保持灵活 */
export const MAX_TOKEN_MIN: Record<BudgetKey, number> = {
  material: 4096,
  planner: 4096,
  chapterOutline: 4096,
  writer: 4096,
  modify: 4096,
  polisher: 4096,
  deai: 4096,
  deaiRevise: 4096,
  storyReview: 4096,
  assistant: 4096,
  characters: 4096,
  summarize: 64
};

export const MAX_TOKEN_MAX = 65536;

/** 老配置里的温度键（历史 bug：UI 一直存 reviewer/polisher，代码却读 detect/polish）→ 新键 */
const LEGACY_FEATURE_KEY: Record<string, FeatureName> = {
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
  /** 各工作流指定具体模型（必填；不再回落提供方默认模型） */
  workflowModel?: Partial<Record<WorkflowName, string>>;
  workflowEnabled?: Partial<Record<WorkflowName, boolean>>; // 各工作流参与开关（缺省 true）
  planAsk?: boolean;     // 生成前引导问答总开关（默认开 = 现状弹窗问答）
  thinking?: Partial<Record<WorkflowName, ThinkingMode>>;    // 各工作流模型思考模式（缺省 auto）
  // "破除限制"全局 Skill：开启后其内容作为第一条 system 注入每一次 AI 调用（默认关）
  globalSkill?: { enabled?: boolean; content?: string };
  /** 定稿归纳（📋）：成章后自动执行 + 编辑器显示按钮；含自动补齐新人物卡。关闭=完全回到无此功能（数据保留，可再开）。默认开 */
  digestEnabled?: boolean;
  /** 已废弃：定稿归纳固定自动补齐新人物卡，此字段仅保留兼容旧配置，不再影响行为 */
  digestCreateCharacters?: boolean;
  /** 成章后自动文字与剧情复核（只读报告，不改正文）。默认关 */
  autoStoryReview?: boolean;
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

/** 工作流模型映射归一化：只留已知工作流 + 非空字符串 */
function normalizeWorkflowModel(raw: Partial<Record<WorkflowName, string>> | undefined): Partial<Record<WorkflowName, string>> | undefined {
  if (!raw) return undefined;
  const out: Partial<Record<WorkflowName, string>> = {};
  for (const w of WORKFLOW_NAMES) {
    const v = raw[w];
    if (typeof v === "string" && v.trim()) out[w] = v.trim();
  }
  return Object.keys(out).length ? out : undefined;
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
  const nextWorkflowProvider = patch.workflowProvider ?? current.workflowProvider;
  const nextWorkflowModel = normalizeWorkflowModel(patch.workflowModel ?? current.workflowModel);
  // 切换全局提供方时，清理「跟随全局」工作流的旧模型覆盖，避免把 A 家的模型名带到 B 家
  if (patch.provider && patch.provider !== current.provider && !patch.workflowModel && nextWorkflowModel) {
    for (const w of WORKFLOW_NAMES) {
      if (!nextWorkflowProvider?.[w]) delete nextWorkflowModel[w];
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
    workflowProvider: nextWorkflowProvider,
    // 同提供方下的按工作流模型：整体替换；空串视为清除
    workflowModel: nextWorkflowModel && Object.keys(nextWorkflowModel).length ? nextWorkflowModel : undefined,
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
    digestEnabled: patch.digestEnabled ?? current.digestEnabled,
    digestCreateCharacters: patch.digestCreateCharacters ?? current.digestCreateCharacters,
    autoStoryReview: patch.autoStoryReview ?? current.autoStoryReview
  };
  writeJSON(configFile, merged);
  return merged;
}

/** 按工作流解析客户端：工作流指定了提供方则用该提供方，否则回落全局默认；并挂载该工作流的思考模式 */
export function resolveClientFor(workflow: WorkflowName, override?: string): AIClient {
  const mode = getThinkingMode(workflow);
  const temperature = getFeatureTemperature(workflow);
  if (override) {
    // 本次操作临时指定提供方（编辑器 A/B 对比）——思考模式仍按该工作流配置生效
    const client = resolveClient(override);
    client.setThinking(mode);
    client.setTemperature(temperature);
    client.setWorkflow(workflow);
    return client;
  }
  const s = getSettings();
  const fallbackWf: WorkflowName | null = workflow === "deaiRevise" && !s.workflowModel?.deaiRevise?.trim() ? "deai" : null;
  const rawProvider = (fallbackWf ? s.workflowProvider?.[fallbackWf] : undefined) ?? s.workflowProvider?.[workflow];
  // 每个工作流未显式指定提供方时默认 DeepSeek，不再“跟随全局提供方”。
  const provider: ProviderName = rawProvider && PROVIDER_NAMES.includes(rawProvider as ProviderName)
    ? (rawProvider as ProviderName)
    : "deepseek";
  const model = (fallbackWf ? s.workflowModel?.[fallbackWf]?.trim() : undefined) || s.workflowModel?.[workflow]?.trim();
  if (!model) {
    throw new Error(`工作流「${WORKFLOW_LABELS[workflow] ?? workflow}」未配置具体模型，请先在 AI 设置中填写模型。`);
  }
  const client = resolveClient(provider, model);
  client.setThinking(mode);
  client.setTemperature(temperature);
  client.setWorkflow(workflow);
  return client;
}

/** 工作流是否参与（默认参与） */
export function isWorkflowEnabled(w: WorkflowName): boolean {
  const s = getSettings();
  if (w === "deaiRevise" && s.workflowEnabled?.deaiRevise === undefined) {
    return s.workflowEnabled?.deai !== false;
  }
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
export function resolveClient(providerOverride?: string, modelOverride?: string): AIClient {
  const s = getSettings();
  // 已删除的提供方（如旧的 openrouter）残留在配置里时回落到默认，避免解析到不存在的端点
  const wanted = (providerOverride ?? s.provider ?? config.defaultProvider) as string;
  const provider = (PROVIDER_NAMES.includes(wanted as ProviderName) ? wanted : config.defaultProvider) as ProviderName;
  const base = config.providers[provider] ?? config.providers.custom;
  const userCfg = s.providers?.[provider] ?? {};
  const setting: ProviderSetting = {
    apiKey: userCfg.apiKey ?? base.apiKey,
    baseUrl: userCfg.baseUrl ?? base.baseUrl,
    model: (modelOverride ?? "").trim() || userCfg.model || base.model,
    temperature: s.temperature ?? 0.8
  };
  const client = new AIClient(provider, setting);
  if (providerOverride) {
    // 直接按提供方解析时没有工作流上下文：交给调用方用 setWorkflow 标注
  }
  // "破除限制"：开启且内容非空 → 每次调用最优先注入
  const gs = s.globalSkill;
  if (gs?.enabled && gs.content?.trim()) client.setGlobalSkill(gs.content);
  return client;
}

/** 返回给前端的配置（API Key 打码，避免回显明文） */
export function settingsForClient(): Record<string, unknown> {
  const s = getSettings();
  const wanted = (s.provider ?? config.defaultProvider) as string;
  const provider = (PROVIDER_NAMES.includes(wanted as ProviderName) ? wanted : config.defaultProvider) as ProviderName;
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
      material: featMap.material ?? DEFAULT_PER_FEATURE.material,
      planner: featMap.planner ?? DEFAULT_PER_FEATURE.planner,
      chapterOutline: featMap.chapterOutline ?? DEFAULT_PER_FEATURE.chapterOutline,
      writer: featMap.writer ?? DEFAULT_PER_FEATURE.writer,
      modify: featMap.modify ?? DEFAULT_PER_FEATURE.modify,
      polisher: featMap.polisher ?? DEFAULT_PER_FEATURE.polisher,
      deai: featMap.deai ?? DEFAULT_PER_FEATURE.deai,
      deaiRevise: featMap.deaiRevise ?? DEFAULT_PER_FEATURE.deaiRevise,
      storyReview: featMap.storyReview ?? DEFAULT_PER_FEATURE.storyReview,
      assistant: featMap.assistant ?? DEFAULT_PER_FEATURE.assistant
    },
    maxTokens,
    maxTokenDefaults: { ...DEFAULT_MAX_TOKENS },
    maxTokenMin: { ...MAX_TOKEN_MIN },
    maxTokenMax: MAX_TOKEN_MAX,
    aiWriting: s.aiWriting === true,
    workflowProvider: Object.fromEntries(
      Object.entries(s.workflowProvider ?? {}).filter(([, v]) => PROVIDER_NAMES.includes(v as ProviderName))
    ),
    workflowModel: normalizeWorkflowModel(s.workflowModel) ?? {},
    workflowEnabled: {
      material: s.workflowEnabled?.material !== false,
      planner: s.workflowEnabled?.planner !== false,
      chapterOutline: s.workflowEnabled?.chapterOutline !== false,
      writer: s.workflowEnabled?.writer !== false,
      modify: s.workflowEnabled?.modify !== false,
      assistant: s.workflowEnabled?.assistant !== false,
      polisher: s.workflowEnabled?.polisher !== false,
      deai: s.workflowEnabled?.deai !== false,
      deaiRevise: s.workflowEnabled?.deaiRevise === undefined ? s.workflowEnabled?.deai !== false : s.workflowEnabled?.deaiRevise !== false,
      // 复核已并入「润色 / 文字与剧情复核」工作流，旧字段跟随 polisher 供旧页面兼容
      storyReview: s.workflowEnabled?.polisher !== false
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
    digestEnabled: s.digestEnabled !== false,
    // 已合并：定稿归纳固定自动补齐人物卡；保留字段只为兼容尚未刷新的旧前端
    digestCreateCharacters: true,
    autoStoryReview: s.autoStoryReview === true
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
