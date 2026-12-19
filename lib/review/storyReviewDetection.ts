import type { StoryReviewSeverity } from "../prompts/storyReview.js";

/**
 * 复核「检测标准」：评分权重、评分桶上限、本地扫描词/句式。
 * 来源：写作方法库 review.md 的「## 检测标准」段；该段可编辑，保存时校验。
 * 评分/扫描结果与标准快照保存进报告，UI 按报告快照展示，旧报告不会被新标准改写。
 */

export interface StoryReviewScoringConfig {
  severity: Record<StoryReviewSeverity, number>;
  existing_max: number;
  ex_post_max: number;
  ai_flavor_max: number;
  weak_hook_max: number;
  scan_allowed_per_1000: number;
  scan_penalty_per_excess: number;
}

export interface StoryReviewDetectionConfig {
  scoring: StoryReviewScoringConfig;
  /** 精确词频扫描词表 */
  words: string[];
  /** 句式模板；`…` 表示同一句内任意短文字，末尾 `…` 会自动忽略 */
  patterns: string[];
}

export const DEFAULT_SCAN_WORDS: string[] = [
  "于是", "随后", "紧接着", "接着", "然后", "因此", "所以", "因为", "虽然", "但是", "然而", "与此同时", "就在这时", "仿佛", "不禁",
  "不由得", "缓缓", "渐渐", "逐渐", "似乎", "深深", "悄然", "默默", "静静", "显然", "其实", "非常", "十分", "极其", "特别", "轻轻",
  "那股", "一丝", "一阵", "想了想", "顿了顿", "停顿片刻", "沉默了一会儿", "忍不住", "下意识", "微微", "稍稍", "隐隐", "最妙的是", "值得注意的是",
  "真正重要的是", "不可否认", "总而言之", "事实上", "严格来说", "从某种程度而言", "仿佛在诉说", "像是在提醒", "像是在告诉", "仿佛在告诉", "声音很平",
  "说得很轻", "语气淡淡", "感到一阵", "产生了一丝", "内心涌起", "心中涌起", "心中一凛", "心中一沉", "心中一紧", "心中一暖", "心中一凉", "心中一震",
  "心如刀绞", "心如死灰", "五味杂陈", "百感交集", "如释重负", "松了一口气", "倒吸一口凉气", "瞳孔骤缩", "瞳孔一缩", "浑身一震", "身体一僵", "呼吸一滞",
  "指尖发凉", "头皮发麻", "后背发凉", "脸色骤变", "脸色一沉", "脸色铁青", "脸色苍白", "神色复杂", "面无表情", "深吸一口气", "缓缓吐出一口气",
  "揉了揉眉心", "叹了口气", "苦笑一声", "冷笑一声", "冷哼一声", "微微一笑", "淡淡一笑", "嘴角微微上扬", "眼中闪过一丝", "眼中闪过一抹", "空气突然安静",
  "空气仿佛凝固", "气氛瞬间凝固", "空气中弥漫着", "时间仿佛静止", "时间仿佛凝固", "眼神深邃如海", "阳光洒在", "微风拂过", "月光如水", "夜幕降临", "这意味着",
  "这说明", "由此可见", "换句话说", "也就是说", "简而言之", "一言以蔽之", "归根结底", "他知道", "她知道", "他明白", "她明白", "他意识到", "她意识到",
  "他终于明白", "她终于明白", "他终于意识到", "她终于意识到", "他不知道的是", "她不知道的是", "殊不知", "谁也没有想到", "让人没想到的是", "令他没想到的是",
  "那一刻", "那一瞬间", "下一秒", "话音落下", "时间一分一秒", "良久", "片刻之后", "不知过了多久", "【叮】", "【系统提示】", "【恭喜】", "属性面板",
  "任务面板", "商城", "恭喜宿主", "绑定系统", "好感度", "攻略度", "等级提升"
];

export const DEFAULT_SCAN_PATTERNS: string[] = [
  "不是…而是…", "并非…只是…", "在这个…的时代", "随着…的发展", "没有…也没有…", "没有…只是…", "声音不高…却", "声音不高…但", "语气很轻…却",
  "语气很轻…但", "脸上看不出…却", "脸上看不出…但", "并非…而是…", "这不仅是…更是…", "这不仅仅是…更是…", "不仅…而且…", "不仅…还…", "既…又…",
  "一边…一边…", "一面…一面…", "有的…有的…", "有人…有人…", "没有…只有…", "与其…不如…", "之所以…是因为…", "像…一样", "当…的时候",
  "在…的同时", "越来越…", "获得…经验", "成功率高达…", "成功率只有…", "收益率为…", "的概率"
];

export const DEFAULT_REVIEW_SCORING: StoryReviewScoringConfig = {
  severity: { critical: 10, major: 6, minor: 3, suggestion: 1 },
  existing_max: 50,
  ex_post_max: 20,
  ai_flavor_max: 20,
  weak_hook_max: 10,
  scan_allowed_per_1000: 2,
  scan_penalty_per_excess: 2
};

export const DEFAULT_REVIEW_DETECTION: StoryReviewDetectionConfig = {
  scoring: DEFAULT_REVIEW_SCORING,
  words: [...DEFAULT_SCAN_WORDS],
  patterns: [...DEFAULT_SCAN_PATTERNS]
};

export interface ParsedReviewDetection {
  config: StoryReviewDetectionConfig;
  errors: string[];
  warnings: string[];
  hasSection: boolean;
}

function sectionBody(content: string, title: string): string | null {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (new RegExp(`^##\\s*${title}\\s*$`).test(lines[i].trim())) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  const out: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

function parseNum(
  key: string,
  value: string,
  errors: string[],
  opts: { integer?: boolean; min?: number; max?: number } = {}
): number | null {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    errors.push(`检测标准 ${key} 不是数字：${value || "（空）"}`);
    return null;
  }
  if (opts.integer && !Number.isInteger(n)) {
    errors.push(`检测标准 ${key} 必须是整数：${value}`);
    return null;
  }
  if (opts.min !== undefined && n < opts.min) {
    errors.push(`检测标准 ${key} 不能小于 ${opts.min}：${value}`);
    return null;
  }
  if (opts.max !== undefined && n > opts.max) {
    errors.push(`检测标准 ${key} 不能大于 ${opts.max}：${value}`);
    return null;
  }
  return n;
}

/** 解析写作方法库 review.md 的「## 检测标准」段。 */
export function parseReviewDetection(content: string): ParsedReviewDetection {
  const errors: string[] = [];
  const warnings: string[] = [];
  const body = sectionBody(content, "检测标准");
  const scoring: StoryReviewScoringConfig = {
    severity: { ...DEFAULT_REVIEW_SCORING.severity },
    existing_max: DEFAULT_REVIEW_SCORING.existing_max,
    ex_post_max: DEFAULT_REVIEW_SCORING.ex_post_max,
    ai_flavor_max: DEFAULT_REVIEW_SCORING.ai_flavor_max,
    weak_hook_max: DEFAULT_REVIEW_SCORING.weak_hook_max,
    scan_allowed_per_1000: DEFAULT_REVIEW_SCORING.scan_allowed_per_1000,
    scan_penalty_per_excess: DEFAULT_REVIEW_SCORING.scan_penalty_per_excess
  };
  const words: string[] = [];
  const patterns: string[] = [];
  if (!body) {
    return {
      config: { scoring, words, patterns },
      errors: ["缺少「## 检测标准」段；请保留该段并写入评分与扫描词表"],
      warnings,
      hasSection: false
    };
  }

  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const idx = line.indexOf(":");
    const sep = idx >= 0 ? idx : line.indexOf("：");
    if (sep < 0) {
      errors.push(`检测标准行格式无法识别（应为 key: value 或 word/pattern: 内容）：${line.slice(0, 80)}`);
      continue;
    }
    const key = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();
    if (!value) {
      errors.push(`检测标准 ${key} 的值为空`);
      continue;
    }
    switch (key) {
      case "severity_critical": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.severity.critical = n;
        break;
      }
      case "severity_major": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.severity.major = n;
        break;
      }
      case "severity_minor": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.severity.minor = n;
        break;
      }
      case "severity_suggestion": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.severity.suggestion = n;
        break;
      }
      case "existing_max": {
        const n = parseNum(key, value, errors, { integer: true, min: 1, max: 1000 });
        if (n !== null) scoring.existing_max = n;
        break;
      }
      case "ex_post_max": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.ex_post_max = n;
        break;
      }
      case "ai_flavor_max": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.ai_flavor_max = n;
        break;
      }
      case "weak_hook_max": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.weak_hook_max = n;
        break;
      }
      case "scan_allowed_per_1000": {
        const n = parseNum(key, value, errors, { min: 0, max: 1000 });
        if (n !== null) scoring.scan_allowed_per_1000 = n;
        break;
      }
      case "scan_penalty_per_excess": {
        const n = parseNum(key, value, errors, { integer: true, min: 0, max: 1000 });
        if (n !== null) scoring.scan_penalty_per_excess = n;
        break;
      }
      case "word":
      case "词": {
        if (!words.includes(value)) words.push(value);
        break;
      }
      case "pattern":
      case "句式": {
        if (!patterns.includes(value)) patterns.push(value);
        break;
      }
      default:
        errors.push(`检测标准包含未知字段：${key}`);
    }
  }
  if (scoring.existing_max + scoring.ex_post_max + scoring.ai_flavor_max + scoring.weak_hook_max <= 0) {
    errors.push("检测标准的总分上限必须大于 0");
  }
  if (!words.length && !patterns.length) {
    warnings.push("检测标准没有 word / pattern；本地词汇与句式扫描将不会命中");
  }
  return {
    config: { scoring, words, patterns },
    errors,
    warnings,
    hasSection: true
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 句式模板 → 正则；`…` 匹配同一句内的任意短文字；末尾 `…` 忽略。 */
export function patternToRegExp(label: string): RegExp {
  const normalized = label.trim().replace(/…+$/, "");
  const parts = normalized.split("…").map((part) => escapeRegExp(part));
  const body = parts.join("[^。！？!?]{1,80}?");
  return new RegExp(body || escapeRegExp(label.trim()), "g");
}
