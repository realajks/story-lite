export interface PlanChapterInput {
  chapter_no: number;
  title?: string;
  /** 作者已定的本章概要（章纲的最高优先级输入） */
  summary?: string;
  word_target?: number;
  attributes?: string[];
  /** 既有视角（旧细纲里的主 POV；仅作提示，不强制） */
  pov_hint?: string;
}

export interface ChapterPlanPromptInput {
  storyTitle: string;
  genre?: string;
  /** 全书设定与红线（最高优先级，逐章都要遵守） */
  storyNotes?: string;
  volNo: number;
  volTitle?: string;
  volTheme?: string;
  volSummary: string;
  beats?: string[];
  chapters: PlanChapterInput[];
  /** 人物表（name/role/profile 摘要），用于选 pov / who */
  characters?: { name: string; role?: string; profile?: string }[];
  /** 上一卷结尾/前情（可选，≤500 字） */
  prevTail?: string;
  /** 单章重推时的聚焦章号（可选） */
  focusNo?: number;
  /** 作者额外意图（可选） */
  userIntent?: string;
}

const RULES = `你是长篇小说的章纲策划。作者手写的卷纲与各章概要是事实来源，请把它们拆成逐章章纲与事件表。

【硬规则】
1. summary 120–180 字：只写因果链——谁要什么 → 怎么争 → 结果/代价。不得出现引号、台词、"他说/她问/道"；不写镜头、入场画面、道具清单、情绪轨迹。
2. events 5–8 条。what 20–35 字，写"谁做了什么 / 什么改变了"，不写台词、不写心理形容词。
3. 每章必须有 pov：若该章给了【既有视角】，pov 优先用它（除非卷纲明确换人）；没有提示时，从人物表里选本章戏份最重、处境被改变的人。至少两条事件的 who 包含 pov，pov 不在场的事件不要写。
3.1 若【既有视角】标了「可切」，而关键事件只发生在该人物身上（如车祸、审讯、交易），可以加一条事件并把 event.pov 填为他；全章最多切一次。
4. weight 只能是 重点 / 推进 / 过渡 / 钩子。重点 1–2 条；过渡 1–2 条；钩子 0–1 条且只放最后。
5. where ≤10 字；who 只列在场者姓名（用人物表里的名字）；切视角的事件才填 event.pov（最多一条）。
6. 只有"重点"事件可给 goal / obstacle / cost（各 ≤20 字），其余事件不要填。
7. summary 用"谁要什么"开头，不要用"公司/太始/三方"这类机构当主语；不分配字数；不写"读者会……"；不出现"本章/上一章/前文"等元叙述。
8. 严格按给定章号逐一输出：一章不多、一章不少，章号必须原样返回。
9. 章与章之间必须往前走；相邻章不要重复同一场面、同一冲突形式。
10. 忠于卷纲：不新增卷纲之外的大事件；需要补过程时只补过程，不改结果与代价。
11. 若某章给了【作者已定的本章概要】，该章必须落实其中的关键事件、结果与代价；与卷纲冲突时以本章概要为准，但不得越出卷纲的大结构。

【输出】只输出 JSON：
{"chapters":[{"chapter_no":1,"summary":"…","turn":"…","cost":"…","hook":"…","info_gap":"…","pov":"…","beat_ref":"…","events":[{"what":"…","where":"…","who":["…"],"weight":"重点","goal":"…","obstacle":"…","cost":"…"}]}]}

【示例（一章）】
{"chapter_no":1,"summary":"发布会记者追问工程师田野是否因赶工倒下，刘据当众承诺成立工时核查组并留下姓名；半小时后公司通稿把田野定性为突发疾病。返程车上李世民试探刘据会站哪一边；承乾独驾首批车在盘山路因领航误判、整车掉电撞上护栏。卫子夫发现研发签字页的项目负责人已填刘据。","turn":"刘据从被追问的继承人，变成签下承诺的责任人","cost":"刘据把自己的名字押进事故；卫子夫失去替他挡的余地","hook":"卫子夫看着签字页上刘据的名字，没有告诉他","info_gap":"读者知道签字页已填，刘据还不知道","pov":"卫子夫","beat_ref":"卷1·节点1 天马事故","events":[{"what":"记者追问田野倒下是否因赶工，刘据接过话筒","where":"发布会记者区","who":["刘据","卫子夫"],"weight":"重点","goal":"替母亲挡下问题","obstacle":"镜头与通稿口径","cost":"名字进入事件"},{"what":"刘据承诺成立工时核查组、写下姓名、报出田野信息","where":"发布会台上","who":["刘据"],"weight":"重点"},{"what":"公司通稿把田野定性为突发疾病，绕过专项组","where":"发布厅侧廊","who":["卫子夫","刘据"],"weight":"推进"},{"what":"李世民在返程车上试探刘据会站哪一边","where":"返程车内","who":["李世民","刘据","卫子夫"],"weight":"推进"},{"what":"承乾独驾首批车：领航误判、掉电、刹车失效、撞护栏","where":"盘山路","who":["承乾"],"weight":"重点","midpoint":true},{"what":"卫子夫发现研发签字页的项目负责人已填刘据","where":"车内","who":["卫子夫"],"weight":"钩子"}]}`;

export function chapterPlanPrompt(input: ChapterPlanPromptInput): string {
  const lines: string[] = [];
  lines.push(`【作品】${input.storyTitle}${input.genre ? `（${input.genre}）` : ""}`);
  if (input.storyNotes?.trim()) {
    lines.push(`【全书设定与红线（最高优先级，任何章都不得违背）】\n${input.storyNotes.trim().slice(0, 4000)}`);
  }
  lines.push(`【本卷】第 ${input.volNo} 卷《${input.volTitle || "未命名"}》${input.volTheme ? `｜主题：${input.volTheme}` : ""}`);
  if (input.prevTail) lines.push(`【前情（上一卷结尾，仅供衔接）】\n${input.prevTail.slice(-500)}`);
  lines.push(`【作者手写卷纲（唯一事实来源）】\n${input.volSummary}`);
  if (input.beats?.length) {
    lines.push(`【本卷关键节点（章纲需覆盖；beat_ref 填节点名）】\n${input.beats.map((b, i) => `${i + 1}. ${b}`).join("\n")}`);
  }
  if (input.characters?.length) {
    lines.push(`【人物表（pov / who 只能用这些名字）】\n${input.characters
      .map((c) => `- ${c.name}${c.role ? `（${c.role}）` : ""}${c.profile ? `：${c.profile}` : ""}`)
      .join("\n")}`);
  }
  const focus = input.focusNo ? input.chapters.filter((c) => c.chapter_no === input.focusNo) : input.chapters;
  lines.push(`【本次要拆的章】`);
  for (const c of focus) {
    lines.push(`- 第${c.chapter_no}章${c.title ? `《${c.title}》` : ""}${c.attributes?.length ? `｜标签：${c.attributes.join("/")}` : ""}${c.pov_hint ? `｜既有视角：${c.pov_hint}` : ""}｜目标约 ${c.word_target || 3000} 字`);
    const summary = (c.summary ?? "").replace(/\s+/g, " ").trim();
    if (summary) lines.push(`  作者已定的本章概要（最高优先级，必须覆盖其中事件/结果/代价，不得改写已定事实）：${summary.slice(0, 600)}`);
  }
  if (input.userIntent) lines.push(`【作者额外意图（优先满足）】\n${input.userIntent}`);
  lines.push(RULES);
  return lines.join("\n\n");
}
