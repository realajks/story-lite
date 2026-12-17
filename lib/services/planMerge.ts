import { getChapter, updateChapter, type ChapterPlan, type ChapterPlanEvent } from "./outline.js";
import { getChapterBrief, getPlotPoints, updatePlotPoint } from "./detail.js";
import { listCharacters } from "./characters.js";

const STOP = new Set([
  "的人", "上的", "一个", "什么", "自己", "没有", "已经", "这个", "那个", "一下", "起来", "出来",
  "过来", "过去", "里的", "中的", "着的", "了的", "他的", "她的", "它的", "我们", "他们", "你们"
]);

function cleanText(s: string, names: string[]): string {
  let x = s || "";
  for (const n of names) x = x.split(n).join("");
  return x.replace(/[^\u4e00-\u9fa5]/g, "");
}

function bigrams(s: string): string[] {
  const out = new Set<string>();
  for (let i = 0; i + 2 <= s.length; i++) {
    const g = s.slice(i, i + 2);
    if (!STOP.has(g)) out.add(g);
  }
  return [...out];
}

function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}

/** 3-gram 覆盖率：a 有多少比例的 3-gram 出现在 b 里 */
function overlap(a: string, b: string): number {
  const A = trigrams(a);
  if (!A.size) return 0;
  const B = trigrams(b);
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / A.size;
}

function dedupeAnchors(list: string[]): { text: string; scenes: number }[] {
  const out: { text: string; scenes: number }[] = [];
  for (const raw of list) {
    const text = (raw || "").replace(/\s+/g, "").trim();
    if (text.length < 2) continue;
    const dup = out.find((x) => {
      const A = new Set(bigrams(cleanText(x.text, [])));
      const B = new Set(bigrams(cleanText(text, [])));
      let inter = 0;
      for (const g of A) if (B.has(g)) inter++;
      return inter / Math.max(1, A.size + B.size - inter) >= 0.4;
    });
    if (dup) {
      dup.scenes += 1;
      if (text.length < dup.text.length && text.length >= 2) dup.text = text;
    } else {
      out.push({ text, scenes: 1 });
    }
  }
  return out;
}

export interface MergeCardResult {
  plan: ChapterPlan;
  summary: {
    stakes: boolean;
    chapterProps: string[];
    eventProps: number;
    payoffs: number;
    midpoint: boolean;
  };
  warnings: string[];
}

/**
 * 把「本章策划卡」的骨架（三层赌注 / 价值翻转 / 章末落点 / 信息差 / 中点 / 读者回报）
 * 与「场次表」的锚点（道具/声音）并进章纲：
 * - 章级：stakes、props（3–6 个复用度高的物件）
 * - 事件级：props（每事件 ≤2）、midpoint 标记、payoff（可选）
 * 不导入 opening_hook.text / ending.text 这类成句，避免预写成章。
 */
export function mergeCardAndAnchors(chapterId: string): MergeCardResult {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const plan = ch.plan;
  if (!plan) throw new Error("本章还没有实验章纲，先推演章纲");
  const brief = getChapterBrief(chapterId);
  const card = brief?.card;
  const names = listCharacters(ch.story_id).map((c) => c.name).filter(Boolean).sort((a, b) => b.length - a.length);
  const warnings: string[] = [];

  const next: ChapterPlan = JSON.parse(JSON.stringify(plan));
  // 1) 三层赌注（价值最大、剧情点不覆盖的部分）
  if (card?.stakes) {
    const s = {
      personal: (card.stakes.personal || "").trim().slice(0, 200) || undefined,
      relational: (card.stakes.relational || "").trim().slice(0, 200) || undefined,
      mainline: (card.stakes.mainline || "").trim().slice(0, 200) || undefined
    };
    if (s.personal || s.relational || s.mainline) next.stakes = s;
  } else {
    warnings.push("旧策划卡没有 stakes，本章只有章级 cost");
  }

  // 2) 锚点：去重后按"出现在几场"排序，章级留 3–6 个
  const anchors = dedupeAnchors((brief?.scenes ?? []).flatMap((s) => s.anchors ?? []));
  const sorted = [...anchors].sort((a, b) => b.scenes - a.scenes || a.text.length - b.text.length);
  next.props = sorted.slice(0, 8).map((x) => cleanText(x.text, names).slice(0, 14)).filter(Boolean);
  if (anchors.length > 8) warnings.push(`锚点 ${anchors.length} 个，章级只保留 8 个，其余分配到事件`);

  // 3) 事件级 props：按 2-gram 相似度分配给最相关的事件，每事件 ≤2
  const events: ChapterPlanEvent[] = next.events.map((e) => ({ ...e, props: [] as string[] }));
  for (const a of anchors) {
    const ga = bigrams(cleanText(a.text, names));
    if (!ga.length) continue;
    let best = -1;
    let bestScore = 0;
    events.forEach((e, i) => {
      const text = cleanText(`${e.what} ${e.where ?? ""} ${(e.who ?? []).join("")}`, names);
      const gb = new Set(bigrams(text));
      let score = ga.filter((g) => gb.has(g)).length;
      if (e.where && a.text.includes(e.where)) score += 2;
      if (names.some((n) => a.text.includes(n) && (e.pov === n || (e.who ?? []).includes(n)))) score += 2;
      if (score > bestScore) { bestScore = score; best = i; }
    });
    if (best >= 0 && bestScore >= 2 && (events[best].props?.length ?? 0) < 2) {
      events[best].props!.push(a.text);
    }
  }
  for (const e of events) if (!e.props?.length) delete e.props;
  next.events = events;

  // 4) 中点反转：找 3-gram 最重合的事件并标记
  let midpoint = false;
  if (card?.midpoint) {
    let bi = -1;
    let bs = 0;
    events.forEach((e, i) => {
      const s = overlap(card.midpoint, `${e.what} ${e.goal ?? ""} ${e.obstacle ?? ""} ${e.cost ?? ""}`);
      if (s > bs) { bs = s; bi = i; }
    });
    if (bi >= 0 && bs >= 0.1) {
      events[bi].midpoint = true;
      midpoint = true;
    }
  }

  // 5) 读者回报：挂到最重合的事件（每条最多 1 个事件，事件最多 1 条）
  let payoffs = 0;
  if (card?.payoff?.length) {
    for (const p of card.payoff) {
      let bi = -1;
      let bs = 0;
      events.forEach((e, i) => {
        if (e.payoff) return;
        const s = overlap(p, `${e.what} ${e.goal ?? ""} ${e.cost ?? ""}`);
        if (s > bs) { bs = s; bi = i; }
      });
      if (bi >= 0 && bs >= 0.08) {
        events[bi].payoff = p.trim().slice(0, 160);
        payoffs += 1;
      }
    }
  }

  updateChapter(chapterId, { plan: next });
  return {
    plan: next,
    summary: {
      stakes: Boolean(next.stakes),
      chapterProps: next.props ?? [],
      eventProps: events.reduce((n, e) => n + (e.props?.length ?? 0), 0),
      payoffs,
      midpoint
    },
    warnings
  };
}

/**
 * 把章纲事件表拆散并进既有剧情点：
 * - 事件 props / 场次锚点 → 最相似的剧情点 props（每点 ≤2）
 * - 事件 where → 该点 where
 * - 事件 payoff → 该点 payoff（不覆盖已有）
 * - 事件 midpoint → 该点 midpoint=1
 * - 章级只保留 turn/stakes/hook/info_gap（清空 plan.events / plan.props / plan.summary）
 * 不修改剧情点的 goal/obstacle/cost/intensity/summary。
 */
export function mergePlanIntoPoints(chapterId: string): {
  plan: ChapterPlan;
  props: number;
  where: number;
  payoffs: number;
  midpoint: boolean;
  warnings: string[];
} {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  if (!ch.plan) throw new Error("本章还没有实验章纲");
  const points = getPlotPoints(chapterId);
  if (!points.length) throw new Error("本章还没有剧情点，先走旧版细纲或手动建点");
  const brief = getChapterBrief(chapterId);
  const names = listCharacters(ch.story_id).map((c) => c.name).filter(Boolean).sort((a, b) => b.length - a.length);
  const warnings: string[] = [];

  const clean = (s: string) => cleanText(s || "", names);
  const scorePoint = (text: string, p: (typeof points)[number]): number => {
    const a = bigrams(clean(text));
    if (!a.length) return 0;
    const b = new Set(bigrams(clean(`${p.summary} ${p.goal ?? ""} ${p.obstacle ?? ""} ${p.cost ?? ""}`)));
    let score = 0;
    for (const g of a) if (b.has(g)) score++;
    if (p.pov && text.includes(p.pov)) score += 2;
    if (p.where && text.includes(p.where)) score += 2;
    return score;
  };
  const bestPoint = (text: string): number => {
    let bi = -1;
    let bs = 0;
    points.forEach((p, i) => {
      const s = scorePoint(text, p);
      if (s > bs) { bs = s; bi = i; }
    });
    return bi;
  };

  // 先按"场次"分配：每场找最相似的 2 个剧情点，再把该场锚点分给这 2 个点
  points.forEach((p) => { p.props = []; });
  const scenes = brief?.scenes ?? [];
  const pText = (p: (typeof points)[number]) => clean(`${p.summary} ${p.goal ?? ""} ${p.obstacle ?? ""} ${p.cost ?? ""}`);
  let propsAdded = 0;
  for (const s of scenes) {
    const sceneText = `${s.spine} ${s.location} ${s.name} ${(s.anchors ?? []).join(" ")}`;
    const ranked = points
      .map((p, i) => ({ i, sc: overlap(sceneText, pText(p)) + (s.pov && p.pov === s.pov ? 0.2 : 0) }))
      .sort((a, b) => b.sc - a.sc);
    const top = ranked.slice(0, 2).map((x) => x.i);
    for (const anchor of s.anchors ?? []) {
      let bi = top[0] ?? -1;
      let bs = -1;
      for (const idx of top) {
        const sc = scorePoint(anchor, points[idx]) + (points[idx].pov && anchor.includes(points[idx].pov!) ? 2 : 0);
        if (sc > bs) { bs = sc; bi = idx; }
      }
      if (bi < 0) continue;
      const p = points[bi];
      const cur = p.props ?? [];
      if (cur.includes(anchor) || cur.length >= 3) continue;
      p.props = [...cur, anchor];
      propsAdded++;
    }
    if (top.length && !points[top[0]].where) points[top[0]].where = (s.name || s.location).slice(0, 20);
  }
  // 章纲事件里剩余 props（没有场次归属的）再兜底分配
  for (const a of dedupeAnchors([...(ch.plan.props ?? []), ...ch.plan.events.flatMap((e) => e.props ?? [])])) {
    if (points.some((p) => p.props?.includes(a.text))) continue;
    const i = bestPoint(a.text);
    if (i < 0) continue;
    const p = points[i];
    const cur = p.props ?? [];
    if (cur.length >= 2) continue;
    p.props = [...cur, a.text];
    propsAdded++;
  }

  let whereAdded = 0;
  let payoffs = 0;
  let midpoint = false;
  for (const e of ch.plan.events) {
    const i = bestPoint(e.what);
    if (i < 0) continue;
    const p = points[i];
    if (e.where && !p.where) { p.where = e.where.slice(0, 20); whereAdded++; }
    if (e.payoff && !p.payoff) { p.payoff = e.payoff.slice(0, 200); payoffs++; }
    if (e.midpoint && !p.midpoint) { p.midpoint = 1; midpoint = true; }
  }
  for (const p of points) {
    updatePlotPoint(p.id, { props: p.props, where: p.where, payoff: p.payoff, midpoint: p.midpoint });
  }

  const head: ChapterPlan = {
    ...ch.plan,
    summary: "",
    props: [],
    events: [],
    edited_at: Date.now()
  };
  updateChapter(ch.id, { plan: head });
  if (!head.turn) warnings.push("章级缺少 turn（局面翻转）");
  if (!head.stakes) warnings.push("章级缺少 stakes（三层赌注）");
  return { plan: head, props: propsAdded, where: whereAdded, payoffs, midpoint, warnings };
}
