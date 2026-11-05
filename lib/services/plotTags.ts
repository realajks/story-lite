/**
 * 细纲剧情点「功能标注」稳定词表（模块 A）。
 * 三处共用：细纲生成提示词（只产这些词）、细纲编辑下拉、成章类型法则匹配。
 */
export const PLOT_TAG_LIST = [
  "开端",
  "铺垫",
  "推进",
  "过渡",
  "冲突",
  "转折",
  "高潮",
  "反转",
  "决战",
  "收尾"
] as const;

export type PlotTag = (typeof PLOT_TAG_LIST)[number];

/** 历史自由标签 → 稳定词（宽松同义词），未知回退通用词 */
const PLOT_TAG_SYNONYMS: Record<string, string> = {
  开场: "开端",
  引入: "开端",
  起: "开端",
  伏笔: "铺垫",
  埋伏笔: "铺垫",
  渲染: "铺垫",
  日常: "铺垫",
  展开: "推进",
  发展: "推进",
  推动: "推进",
  承接: "过渡",
  衔接: "过渡",
  场景转换: "过渡",
  对峙: "冲突",
  冲突升级: "冲突",
  争吵: "冲突",
  大战: "决战",
  打斗: "决战",
  战斗: "决战",
  追杀: "决战",
  对决: "决战",
  变局: "转折",
  突变: "转折",
  意外: "转折",
  爆发: "高潮",
  收束: "收尾",
  结尾: "收尾",
  尾声: "收尾",
  余韵: "收尾",
  揭晓: "反转",
  真相: "反转",
  揭秘: "反转"
};

/** 把任意标签规范到 10 词；未知返回 '推进'（通用节奏） */
export function canonicalizePlotTag(tag?: string): string {
  const t = (tag ?? "").trim();
  if (!t) return "推进";
  if ((PLOT_TAG_LIST as readonly string[]).includes(t)) return t;
  const hit = Object.keys(PLOT_TAG_SYNONYMS).find((k) => k === t);
  if (hit) return PLOT_TAG_SYNONYMS[hit];
  // 包含式匹配：如 "高潮·伏笔" 取第一个命中的稳定词
  for (const k of PLOT_TAG_LIST) {
    if (t.includes(k)) return k;
  }
  for (const [k, v] of Object.entries(PLOT_TAG_SYNONYMS)) {
    if (t.includes(k)) return v;
  }
  return "推进";
}

/** 编辑下拉用：给定当前值，是否属于稳定词表（不属于=历史自定义） */
export function isStablePlotTag(tag?: string): boolean {
  return (PLOT_TAG_LIST as readonly string[]).includes((tag ?? "").trim());
}
