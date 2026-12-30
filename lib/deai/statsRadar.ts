/**
 * 代码层词句统计分布预扫雷达（纯确定性，零 AI 消耗）。
 * 专补大模型“数不准跨段落词频与句长方差”的短板，输出客观统计热力图与逐段标签，
 * 辅助检测模型精准锁定朱雀高危统计区（桌面微动作阵、高频衔接词、均质长砖块段等）。
 */

export interface DeAIStatsRadarResult {
  summary: string;
  tags: string[];
}

const DESK_MICRO_RE =
  /茶盏|茶杯|紫砂壶|茶水壶|老花镜|签字笔|钢笔|签字夹|麦克风|矿泉水|瓶盖|保温杯|平板|手机|台账|档案袋|袖口|扣子|椅背|桌沿|桌面|杯沿|纸页|翻页|抬眼|垂眼|低眉|手停|停住|停在|拨弄|摩挲|合拢|摊开|推了半尺|推向|灌了一大口|抿了一口|冷哼|对视了一眼|揭了揭盖|摘下来|架上鼻梁|靠进|身子前倾|拧开|理了理|扣好|按灭|推开/g;

const TRANSITION_RE =
  /顺手|连忙|随即|紧接着|随后|只是|依旧|连[^，。！？]{1,8}都没|刚要[^，。！？]{1,10}(?:就|便|已经)|既[^，。！？]{1,10}又|不是[^，。！？]{1,12}(?:而是|是)|一边[^，。！？]{1,8}一边|仿佛|顿时|一时/g;

const SILENCE_TIMER_RE =
  /彻底静了|光剩.{0,14}(?:声|动静)|足足.{0,4}(?:分钟|秒|声)|过了足有|连半秒|删得干干净净|硬生生钉|沉默了一瞬|斩钉截铁|一格一格|响了[二两三四五六七八九十]声/g;

function countMatches(text: string, re: RegExp): number {
  const clone = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return (text.match(clone) ?? []).length;
}

function windowSum(counts: number[], idx: number, radius = 2): number {
  let sum = 0;
  const lo = Math.max(0, idx - radius);
  const hi = Math.min(counts.length - 1, idx + radius);
  for (let i = lo; i <= hi; i++) sum += counts[i];
  return sum;
}

function isPureDialogue(text: string): boolean {
  const t = text.trim();
  return t.startsWith("“") && t.endsWith("”") && !t.slice(1, -1).includes("”");
}

function maxQuoteLength(text: string): number {
  let maxLen = 0;
  const re = /“([^”]+)”/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1].length > maxLen) maxLen = m[1].length;
  }
  return maxLen;
}

function isUniformBrick(text: string): boolean {
  if (isPureDialogue(text)) return false;
  const parts = text
    .replace(/“[^”]*”/g, (q) => q.replace(/[，,]/g, "、"))
    .split(/[，,；;。！？]+/)
    .map((p) => p.replace(/\s+/g, "").length)
    .filter((n) => n > 0);
  if (parts.length < 4) return false;
  const mean = parts.reduce((a, b) => a + b, 0) / parts.length;
  if (mean < 12) return false;
  const variance = parts.reduce((a, b) => a + (b - mean) ** 2, 0) / parts.length;
  const cv = Math.sqrt(variance) / mean;
  return cv < 0.36;
}

function runUniformStreak(paragraphs: string[]): boolean[] {
  const n = paragraphs.length;
  const flag = new Array<boolean>(n).fill(false);
  const lens = paragraphs.map((p) => p.replace(/\s+/g, "").length);
  const isNarrLong = paragraphs.map((p, i) => !isPureDialogue(p) && lens[i] >= 70 && lens[i] <= 190);
  let i = 0;
  while (i < n) {
    if (!isNarrLong[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && isNarrLong[j]) j++;
    if (j - i >= 3) {
      const seg = lens.slice(i, j);
      const mean = seg.reduce((a, b) => a + b, 0) / seg.length;
      const variance = seg.reduce((a, b) => a + (b - mean) ** 2, 0) / seg.length;
      const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
      if (cv < 0.32) {
        for (let k = i; k < j; k++) flag[k] = true;
      }
    }
    i = j;
  }
  return flag;
}

export function analyzeDeAIStatsRadar(paragraphs: string[]): DeAIStatsRadarResult {
  const n = paragraphs.length;
  if (n === 0) return { summary: "", tags: [] };

  const deskCounts = paragraphs.map((p) => countMatches(p, DESK_MICRO_RE));
  const transCounts = paragraphs.map((p) => countMatches(p, TRANSITION_RE));
  const silenceCounts = paragraphs.map((p) => countMatches(p, SILENCE_TIMER_RE));
  const streakFlags = runUniformStreak(paragraphs);

  const tags: string[] = new Array<string>(n).fill("");
  const hitFlags: boolean[] = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const p = paragraphs[i];
    const len = p.replace(/\s+/g, "").length;
    const labels: string[] = [];

    const dc = deskCounts[i];
    const dw = windowSum(deskCounts, i, 2);
    if ((dc >= 2 && dw >= 6) || dc >= 3) {
      labels.push(`桌面微动作密集(段${dc}/窗${dw})`);
    }

    const tc = transCounts[i];
    const tw = windowSum(transCounts, i, 2);
    if ((tc >= 2 && tw >= 5) || tc >= 3) {
      labels.push(`高频衔接词复用(段${tc}/窗${tw})`);
    }

    if (streakFlags[i] || (len >= 75 && isUniformBrick(p))) {
      labels.push(`均质长砖块段(${len}字)`);
    }

    const qLen = maxQuoteLength(p);
    if (qLen > 50) {
      labels.push(`超长台词(${qLen}字)`);
    }

    if (silenceCounts[i] > 0) {
      labels.push("静音计时模具");
    }

    if (labels.length > 0) {
      tags[i] = labels.join("+");
      hitFlags[i] = true;
    }
  }

  // 按每 10 段一档生成客观热力图摘要
  const bucketSize = n <= 40 ? 10 : 12;
  const bucketLines: string[] = [];
  for (let start = 0; start < n; start += bucketSize) {
    const end = Math.min(n, start + bucketSize);
    let flagged = 0;
    let deskSum = 0;
    let transSum = 0;
    for (let i = start; i < end; i++) {
      if (hitFlags[i]) flagged++;
      deskSum += deskCounts[i];
      transSum += transCounts[i];
    }
    const level = flagged >= Math.ceil((end - start) * 0.45) || deskSum >= 12 ? "高危" : flagged >= 2 ? "中" : "低";
    bucketLines.push(`- P${start + 1}–P${end}：风险=${level}（标记段 ${flagged}/${end - start}｜桌面微动作词 ${deskSum} 次｜衔接词 ${transSum} 次）`);
  }

  const totalFlagged = hitFlags.filter(Boolean).length;
  const summary = [
    `全章 ${n} 段中共标记 ${totalFlagged} 段出现统计分布异常（仅作客观提示，不等于全部必改）：`,
    ...bucketLines,
    "请重点排查「高危」区段与带 [统计雷达:...] 标记的段落；对无标记且句长起伏自然的段落从宽放过，避免过度修改。"
  ].join("\n");

  return { summary, tags };
}
