import { getChapter, getVolumes, updateChapter } from "./outline.js";
import { getChapterContent } from "./content.js";
import { listCharacters, setChapterEvents, createCharacter, updateCharacter, type ChapterEventResult, type CharRelation } from "./characters.js";
import { listStorylines, replaceChapterStorylinesProgress } from "./storylines.js";
import { listForeshadows, replaceChapterPendingForeshadows, type PendingForeshadow } from "./foreshadow.js";
import { getFeatureMaxTokens, getFeatureTemperature } from "./settings.js";
import { stripHtml } from "../review/stats.js";
import type { AIClient, ChatMessage } from "../ai/client.js";
import { digestPrompt } from "../prompts/reviewer.js";

/**
 * 定稿归纳（prose digest）：
 * 一次 AI 调用读某章正文 → 拆写四处统计（各自覆盖该章旧结果，正文为唯一事实源）：
 *   1. 章剧情摘要 prose_summary（存 chapter.json，单值覆盖）
 *   2. 人物经历（角色卡 story_events，覆盖该章同人记录）
 *   3. 故事线事件（线 events，覆盖该章全部旧事件）
 *   4. 正文伏笔候选（pending_foreshadows.json，覆盖该章 pending；确认建档后不重复）
 * 供后续规划注入的"定稿账本"（lockedDigestBlock）只取已锁定章的摘要链。
 */

export interface DigestAIResult {
  chapter_summary?: string;
  characters?: { name?: string; summaries?: string[] }[];
  /** 名单外的新人物（自动建卡：只写正文有依据的内容） */
  new_characters?: {
    name?: string;
    role?: string;
    profile?: string;
    notes?: string;
    dna?: string;
    relations_list?: { name?: string; note?: string }[];
  }[];
  /** 疑似与已建档角色同一人的名单外称谓（不自动合并，仅提示） */
  suspects?: { name?: string; maybe_same_as?: string }[];
  /** 只出现一次/戏份极少的新人物名（仍建卡，但要提示用户可自行删除） */
  minor_characters?: string[];
  storylines?: { line_id?: string; summary?: string }[];
  foreshadow_candidates?: { hint?: string }[];
  unknown_names?: string[];
}

export interface DigestResult {
  chapter_summary: string;
  characters_updated: number;
  /** 定稿归纳自动补齐的人物卡数量 + 名字（随定稿归纳固定执行） */
  characters_created: number;
  created_names: string[];
  /** 疑似与已有角色同一人的名单外称谓（仅提示，不自动合并） */
  suspects: { name: string; maybe_same_as: string }[];
  /** 只出现一次/戏份极少、已建卡但建议用户确认是否保留的新人物名 */
  minor_characters: string[];
  unknown_names: string[];
  lines_updated: number;
  candidates: PendingForeshadow[];
}

/** 正文取"头 + 尾"（剧情要旨/钩子多在尾部，防单取头丢尾部） */
function digestText(html: string): string {
  const text = stripHtml(html).replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return "";
  if (text.length <= 10000) return text;
  return `${text.slice(0, 3000)}\n\n……（中段省略）……\n\n${text.slice(-7000)}`;
}

export async function runChapterDigest(
  client: AIClient,
  chapterId: string,
  opts?: { signal?: AbortSignal }
): Promise<DigestResult> {
  const ch = getChapter(chapterId);
  if (!ch) throw new Error("章节不存在");
  const storyId = ch.story_id;
  const vol = ch.volume_id ? getVolumes(storyId).find((v) => v.id === ch.volume_id) : null;
  const content = getChapterContent(chapterId);
  const body = digestText(content?.user_version || content?.ai_draft || "");
  if (!body) throw new Error("本章还没有正文，先写正文或成章后再「定稿归纳」");

  // 名单/线/该章已建档伏笔（供 AI 对齐与防重复）
  const roster = listCharacters(storyId).map((c) => c.name || "?").filter(Boolean).join("、") || "（无角色卡）";
  const lines = listStorylines(storyId);
  const lineRoster = lines.length
    ? lines.map((l) => `[${l.id}] ${l.name}（${l.kind}）`).join("\n")
    : "（本故事无故事线）";
  const chapterForeshadows = listForeshadows(storyId)
    .filter((f) => f.chapter_id === chapterId)
    .map((f) => f.content)
    .join("；");

  const userContent = `你是小说剧情记录员，只做事实摘录蒸馏，不评价不改写。请读下面的正文，输出四个部分的 JSON：

【本章】第 ${vol?.vol_no ?? "?"} 卷 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》

输出要求：
1. chapter_summary：本章剧情要旨 2–3 句（这章把剧情/局势推进到了什么状态、埋下/推进了什么，供后续章节承接；不要逐人物流水账）
2. characters：本章实际出场并"发生了事"的角色（名字必须取自下面角色名单；名单外放进 unknown_names）。每人 1–3 条，每条一句话（≤60 字），只写事实
3. storylines：本章推进了哪些故事线（line_id 从下面清单原样取）；每线 1 条进展（≤60 字）；没推进任何线就空数组
4. foreshadow_candidates：本章疑似**新埋设**的伏笔候选（暗示/物件/秘密/信息差/人物隐瞒，将来可能要回收的"扣"），每条一句话（≤60 字）；【该章已建档伏笔】里已列出的不要重复
5. new_characters：本章正文里出现、但**角色名单里没有**的新人物（有名字或固定称谓的人，**包括只出现一次/戏份很少的人**——这章只出现1次不代表以后不出现，统一建卡）。每人按正文有依据的内容给：name、role（定位；戏份极少可填「背景」）、profile（一句话：是谁+当下最想要或最怕什么）、notes（性格/说话方式，尽量引用原文）、dna（只写正文有依据的来历/执念/秘密/底线，不能推断就留空，禁止编造）、relations_list（能确认与名单内或本批新人的关系时填：name=对方确切姓名，note=关系；不确定就不写）。**不得改写已有角色的任何设定**。最多 15 人。只出现一次或戏份极少的新人，除照常填写外，还要把名字放进 minor_characters 供作者确认是否保留。
6. suspects：若怀疑某个名单外称谓与角色名单里某位是同一人（如"老钱"≈已建档"钱师傅"），放进 suspects（name=正文称谓，maybe_same_as=已建档卡名）。这类不要放进 new_characters。
7. 对角色名单里的已有角色：characters 里只写"本章经历"（发生在谁身上的事实），**不要**改他们的设定。
8. minor_characters：只出现一次或戏份极少、已放进 new_characters 的新人名字数组（不要漏掉，也不要放戏份正常的角色）。

角色名单：${roster}
故事线清单：${lineRoster}
该章已建档伏笔：${chapterForeshadows || "（无）"}

正文：
${body}

只输出 JSON：{"chapter_summary":"…","characters":[{"name":"…","summaries":["…"]}],"new_characters":[{"name":"","role":"","profile":"","notes":"","dna":"","relations_list":[{"name":"","note":""}]}],"suspects":[{"name":"","maybe_same_as":""}],"minor_characters":["…"],"storylines":[{"line_id":"…","summary":"…"}],"foreshadow_candidates":[{"hint":"…"}],"unknown_names":["…"]}`;

  const fromSkill = digestPrompt({
    volNo: String(vol?.vol_no ?? "?"),
    chapterNo: String(ch.chapter_no ?? "?"),
    title: ch.title || "未命名",
    roster,
    lineRoster,
    chapterForeshadows: chapterForeshadows || "（无）",
    body
  });
  const messages: ChatMessage[] = [
    { role: "system", content: "你是小说剧情记录员（蒸馏助手）。只做摘录，不创作、不评价。对已有角色只写本章经历、不改其设定；名单外新人物按正文有依据的内容建档，禁止编造；疑似与已有角色同一人的称谓只进 suspects，不新建卡。" },
    { role: "user", content: fromSkill ?? userContent }
  ];
  // 定稿归纳与规划共用「规划 / 定稿归纳」工作流的模型与参数（客户端由路由按 planner 解析）
  const r = await client.chatJSON<DigestAIResult>(messages, {
    temperature: getFeatureTemperature("planner"),
    maxTokens: getFeatureMaxTokens("planner"),
    signal: opts?.signal
  });

  const chapterSummary = (r.chapter_summary ?? "").trim();
  // 1) 章摘要（单值覆盖）
  if (chapterSummary) {
    await updateChapter(chapterId, { prose_summary: chapterSummary.slice(0, 600), digested_at: Date.now() });
  }
  // 2) 人物经历（覆盖该章同人记录）
  const entries = (Array.isArray(r.characters) ? r.characters : [])
    .map((e) => ({
      name: (e?.name ?? "").trim(),
      summaries: (Array.isArray(e?.summaries) ? e.summaries : []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 120))
    }))
    .filter((e) => e.name && e.summaries.length);
  const castRes: ChapterEventResult = entries.length
    ? setChapterEvents(storyId, chapterId, {
        vol_no: vol?.vol_no ?? 0,
        chapter_no: ch.chapter_no,
        chapter_title: ch.title || ""
      }, entries)
    : { updated: [], unknown: [] };
  const unknown = [...new Set([...(castRes.unknown ?? []), ...(Array.isArray(r.unknown_names) ? r.unknown_names.filter((x) => typeof x === "string" && x.trim()).map((x) => x.slice(0, 40)) : [])])].slice(0, 8);

  // 2b) 新人物自动建卡（已与定稿归纳合并：每次归纳都补齐，原 digestCreateCharacters 开关取消）：
  //     只写正文有依据的内容；已有名单里的名字绝不新建；疑似同名（suspects）只提示、不合并。
  const createdNames: string[] = [];
  const suspectsRaw = (Array.isArray(r.suspects) ? r.suspects : [])
    .map((x) => ({ name: (x?.name ?? "").trim(), maybe_same_as: (x?.maybe_same_as ?? "").trim() }))
    .filter((x) => x.name && x.maybe_same_as && x.name !== x.maybe_same_as)
    .slice(0, 8);
  const knownNames = new Set(listCharacters(storyId).map((c) => (c.name || "").trim()).filter(Boolean));
  const suspects = suspectsRaw.filter((x) => knownNames.has(x.maybe_same_as)).slice(0, 8);
  // 只出现一次/戏份极少的新人：照常建卡，但把名字放进 minor_characters 提示作者可自行删除
  const minorRaw = new Set(
    (Array.isArray(r.minor_characters) ? r.minor_characters : [])
      .map((x) => String(x ?? "").trim())
      .filter(Boolean)
  );
  const fresh = (Array.isArray(r.new_characters) ? r.new_characters : [])
    .map((c) => ({
      name: String(c?.name ?? "").trim().slice(0, 20),
      role: String(c?.role ?? "").trim().slice(0, 20),
      profile: String(c?.profile ?? "").trim().slice(0, 200),
      notes: String(c?.notes ?? "").trim().slice(0, 400),
      dna: String(c?.dna ?? "").trim().slice(0, 1200),
      relations_list: (Array.isArray(c?.relations_list) ? c.relations_list : [])
        .map((x) => ({ name: String(x?.name ?? "").trim(), note: String(x?.note ?? "").trim() }))
        .filter((x) => x.name && x.note)
        .slice(0, 8)
    }))
    .filter((c) => c.name && !knownNames.has(c.name) && !suspects.some((sp) => sp.name === c.name));
  // 名字→id：已有卡 + 本批新卡
  const allCards = listCharacters(storyId);
  const idByName = new Map<string, string>();
  for (const c of allCards) { const n = (c.name || "").trim(); if (n && !idByName.has(n)) idByName.set(n, c.id); }
  const batch = fresh.filter((c, i, arr) => arr.findIndex((x) => x.name === c.name) === i).slice(0, 15);
  for (const c of batch) {
    const rels: CharRelation[] = [];
    for (const rel of c.relations_list) {
      const tid = idByName.get(rel.name);
      if (tid && !rels.some((x) => x.id === tid)) rels.push({ id: tid, note: rel.note });
    }
    const char = createCharacter(storyId, { name: c.name, role: c.role, profile: c.profile, notes: c.notes, dna: c.dna, relations_list: rels });
    createdNames.push(c.name);
    knownNames.add(c.name);
    idByName.set(c.name, char.id);
  }
  // 给本批新卡补本批内的关系（需要新卡 id 已生成）
  for (const c of batch) {
    const self = idByName.get(c.name);
    if (!self) continue;
    const rels: CharRelation[] = [];
    for (const rel of c.relations_list) {
      const tid = idByName.get(rel.name);
      if (tid && tid !== self && !rels.some((x) => x.id === tid)) rels.push({ id: tid, note: rel.note });
    }
    if (rels.length) updateCharacter(self, { relations_list: rels });
  }
  const minorCharacters = createdNames.filter((n) => minorRaw.has(n));
  // 3) 线事件（覆盖该章全部旧事件）
  const lineEntries = (Array.isArray(r.storylines) ? r.storylines : [])
    .filter((e) => e && typeof e.line_id === "string" && e.line_id && lines.some((l) => l.id === e.line_id))
    .map((e) => ({ line_id: e.line_id as string, summary: (e.summary ?? "").trim().slice(0, 120) }))
    .filter((e) => e.summary);
  const linesUpdated = await replaceChapterStorylinesProgress(storyId, chapterId, lineEntries);
  // 4) 伏笔候选（覆盖该章 pending）
  const hints = (Array.isArray(r.foreshadow_candidates) ? r.foreshadow_candidates : [])
    .map((c) => (c?.hint ?? "").trim())
    .filter(Boolean);
  const candidates = replaceChapterPendingForeshadows(storyId, chapterId, hints);

  return {
    chapter_summary: chapterSummary,
    characters_updated: castRes.updated.length,
    characters_created: createdNames.length,
    created_names: createdNames,
    suspects,
    minor_characters: minorCharacters,
    unknown_names: unknown,
    lines_updated: linesUpdated,
    candidates
  };
}

// ===== 定稿账本：已锁定章的剧情摘要链（供卷章纲/细纲/整书规划注入） =====

export interface LockedDigestLine {
  volNo: number;
  chapterNo: number;
  title: string;
  summary: string;
  hasSummary: boolean;
}

/** 已锁定章（按卷/章序）：volumeNo 给出时只取该卷，否则全书 */
export function lockedDigestLines(storyId: string, volumeNo?: number): LockedDigestLine[] {
  const out: LockedDigestLine[] = [];
  for (const v of getVolumes(storyId)) {
    if (volumeNo !== undefined && v.vol_no !== volumeNo) continue;
    for (const c of v.chapters) {
      if (!c.locked) continue;
      out.push({
        volNo: v.vol_no,
        chapterNo: c.chapter_no,
        title: c.title || "未命名章",
        summary: c.prose_summary || "",
        hasSummary: Boolean(c.prose_summary)
      });
    }
  }
  return out;
}

/** 注入文本（非空才追加）：已锁定章是"已写定稿"——后续规划必须承接、不得重写或与之冲突 */
export function lockedDigestBlock(storyId: string, volumeNo?: number, maxChars = 4000): string {
  const lines = lockedDigestLines(storyId, volumeNo);
  if (!lines.length) return "";
  const head = volumeNo !== undefined
    ? `本卷已有 ${lines.length} 章被作者锁定为定稿（以下为各章剧情要旨/正文已定稿，新章纲只能规划它们**之后**的章节，必须自然承接，不得重写或与已写内容冲突）：`
    : `全书已有 ${lines.length} 章被作者锁定为定稿（剧情要旨如下；生成后续卷/章必须承接已写内容，不得重写或冲突）：`;
  const rows: string[] = [];
  let used = head.length;
  for (const l of lines) {
    const tag = volumeNo !== undefined ? `第${l.chapterNo}章` : `第${l.volNo}卷·第${l.chapterNo}章`;
    const row = l.hasSummary
      ? `- 【锁定定稿】${tag}《${l.title}》：${l.summary}`
      : `- 【锁定定稿】${tag}《${l.title}》：（正文已锁定，尚未运行「定稿归纳」，无剧情要旨）`;
    if (used + row.length > maxChars && rows.length) break;
    rows.push(row);
    used += row.length;
  }
  const tail = volumeNo !== undefined
    ? "\n要求：只输出锁定章**之后**的新章节（锁定章已定稿，不重写）；新章序号自定，落库会接在锁定章后连续编号。"
    : "";
  return `## 已锁定定稿章（作者已写内容 = 事实依据，规划必须承接、不得重写或冲突）\n${rows.join("\n")}${tail}`;
}
