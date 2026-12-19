/**
 * 章级体量体检已退役（2026-12-18）。
 * 旧数据里的 chapter.validation 字段仍可能被历史文件保留，但不再由本模块读写；
 * 需要质量判断时使用「文字与剧情复核」（只读报告 + 综合评分）。
 */
export function chapterTargetWords(ch: { plan?: { target_words?: number }; word_target?: number }): number {
  const v = Number(ch.plan?.target_words) || Number(ch.word_target) || 3000;
  return Math.max(100, Math.round(v));
}

export function validationStale(): boolean {
  return false;
}
