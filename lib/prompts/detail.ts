import { genreGuideFor } from "../review/genres.js";
import { methodGuideFor } from "../services/detailMethods.js";
import type { StoryInput } from "../services/story.js";
import { storyBrief } from "./outline.js";
import type { ChapterCard } from "./detailCard.js";

export interface ChapterContext {
  chapterNo: number;
  title: string;
  attributes: string[];
  summary: string;
  wordTarget: number;
  /** 本章推进的故事线 id（多线规划；章纲标注） */
  lines?: string[];
  /** 读者情绪目标（章级规划；与冲突强度 intensity 分开） */
  readerEmotion?: string;
  emotionLevel?: number;
  emotionArc?: string;
}

/** 细纲生成用户提示词：为单章生成剧情点（上下文现算，伏笔在细纲层声明/呼应） */
function detailUserPromptImpl(args: {
  story: StoryInput;
  brief: string;
  chapter: ChapterContext;
  prevChapter?: ChapterContext | null;
  carriedPlotPoint?: string | null; // 上一章标记为跨章、需在本章承接的剧情点
  volumeTheme: string;
  /** 卷总纲（本卷剧情梗概；本章必须服务其中） */
  volumeSummary?: string;
  /** 本章在本卷中的位置（第 index 章 / 共 total 章） */
  volumePos?: { index: number; total: number } | null;
  /** 本章严格字数区间（服务端按章目标字数计算） */
  wordRange?: { min: number; max: number };
  /** 三幕目标字数（第一/二/三幕，合计≈目标字数） */
  actTargets?: number[];
  /** 上一章实际正文结尾（800 字内；接势能，不只是接事件） */
  prevTail?: string | null;
  /** 上一章的视角/基调（保持全书叙事视角连续） */
  prevBrief?: { pov?: string; tone?: string } | null;
  openForeshadows: string; // 待呼应伏笔清单（实时现算）
  plan: { min: number; max: number; word: number }; // 细纲规划：剧情点数范围 / 单点参考字数
  storylineBlock?: string; // 故事线全集 + 本章推进线要求（多线规划；服务层注入）
  /** 本章策划卡（第一段调用产出；第二段必须按卡拆拍） */
  card?: ChapterCard | null;
}): string {
  const { story, chapter, prevChapter, carriedPlotPoint, volumeTheme, volumeSummary, volumePos, wordRange, actTargets, prevTail, prevBrief, openForeshadows, plan, storylineBlock, card } = args;
  const range = wordRange ?? { min: chapter.wordTarget, max: Math.max(chapter.wordTarget + 300, Math.round((chapter.wordTarget * 1.17) / 50) * 50) };
  const acts = (actTargets && actTargets.length === 3)
    ? actTargets
    : [Math.round(range.min * 0.25), Math.round(range.min * 0.5), Math.max(0, range.min - Math.round(range.min * 0.25) - Math.round(range.min * 0.5))];
  const lines: string[] = [];

  lines.push(`请为下面的故事生成第 ${chapter.chapterNo} 章《${chapter.title}》的章节细纲。${storyBrief(story)}`);

  lines.push(`
## 本章信息
- 章名：${chapter.title}
- 章节属性：${chapter.attributes.join("、") || "（未标注）"}
- 卷主题：${volumeTheme || "（未标注）"}
- 本章在卷内的位置：${volumePos ? `第 ${volumePos.index} 章 / 共 ${volumePos.total} 章` : "（未标注）"}
- 本章剧情概括：${chapter.summary}
- 读者情绪目标：${chapter.readerEmotion || "（未定）"}${chapter.emotionLevel ? `（情绪强度 ${chapter.emotionLevel}/10）` : ""}${chapter.emotionArc ? `；情绪走向：${chapter.emotionArc}` : ""}
- 目标字数：${range.min}–${range.max} 字（严格区间）${chapter.lines?.length ? `\n- 本章推进的故事线（章纲标注）：见下方【故事线】段` : ""}`);

  if (card) {
    lines.push(`
## 本章策划卡（本章最高优先级；剧情点必须服务它，不得改写卡上的判断）
- 本章功能：${card.role}
- 即时目标：${card.goal}
- 赌注：${[card.stakes.personal, card.stakes.relational, card.stakes.mainline].filter(Boolean).join("；") || "（未填）"}
- 价值轴：${card.value.from} → ${card.value.to}（全章必须走完这个翻转，不能停在中间）
- 章首钩子：${card.opening_hook.type}｜${card.opening_hook.text}（第一拍必须落在这里）
- 读者回报：${card.payoff.join("；")}（至少一拍要打上 payoff 标记，并在正文里兑现）
- 章尾落点：${card.ending.type}｜${card.ending.text}
- 对抗力量：${card.opposition.join("、")}
- 信息差：${card.info_mode}${card.midpoint ? `
- 中点反转（约 40–60% 位置）：${card.midpoint}` : ""}

拆拍要求：
1. 第一拍 = 章首钩子；中点反转必须落在全章 **40–60%** 的位置（按 seq 占比算），并把该点标 \`midpoint: true\`。
2. 至少一拍在 \`payoff\` 字段写明它兑现的是卡上哪一条回报（原文照抄那一条的类型与内容）。
3. 最后一拍必须符合卡上的结尾类型：
   - 行动悬崖 / 信息悬崖 → hook 必须是具体的威胁、损失、承诺或新疑问；
   - 平稳收束 → 最后一拍 function 用「收尾」，hook 写一句余韵或收束句（不硬安威胁），且必须兑现本章问题。
4. 价值轴要能沿剧情点走出来：前半段处在 from，越接近结尾越靠 to；不允许全程停在 from。`);
  }

  lines.push(`
## 本章硬性规格（细纲与成章都以此为准，不可偏离）
- 目标字数：**严格 ${range.min}–${range.max} 字**。全章剧情点 word_estimate 合计应≈${range.min} 字（允许 ±10%）；必须靠具体动作、细节、对话撑足，严禁大纲体/流水账/总结腔。
- 叙事视角：${prevBrief?.pov ? `上一章视角：${prevBrief.pov}（仅供参考，群像题材可以换人）` : "未指定"}。按上方方法论决定本章的 POV 方案，写入 brief.pov，格式：［主POV：X（第a–b拍｜因为…）｜次POV：Y（第c–d拍｜因为…）｜切换点：第b拍末，…］。同一场景内不得换视角；切换只能落在幕/场景边界，且切换后的第一拍要交代时间、地点、在场人（三者至少两样）。若本章确为单人视角，写明理由。
- 核心基调：结合章节属性、卷主题与前后章判断本章基调（如"压抑、步步紧逼的悬疑感"/"表面客套实则暗藏杀机的交锋"）${prevBrief?.tone ? `；上一章基调为「${prevBrief.tone}」，本章可延续或按剧情需要推进，但要在 brief.tone 写明` : ""}。
- 强度：全章必须有至少一拍 **intensity ≥ 4 且 function 属于 冲突/转折/反转/高潮/决战**——这一拍要有人被逼到必须做选择，局面从此不可逆（丢人、丢钱、丢退路、丢底牌、关系破裂、身份暴露，任选其一且当场兑现）。全章 intensity 均值 ≥ 3。
  例外：本章属性含「过渡」「铺垫」且确实不宜强峰时，最强拍可降到 3；但仍要有一拍写成"暗流"（期限、威胁、把柄、损失悬在头顶），并在 cross_chapter_note 写明理由。
- 读者情绪：${chapter.readerEmotion ? `本章目标主情绪为「${chapter.readerEmotion}」${chapter.emotionLevel ? `（读者情绪强度 ${chapter.emotionLevel}/10）` : ""}${chapter.emotionArc ? `，情绪走向「${chapter.emotionArc}」` : ""}` : "章级未指定；仍需设计一条有起伏的读者情绪曲线"}。剧情点序列要服务这条情绪曲线，并让章末落在目标情绪上；不要把 intensity（冲突/剧力强度）与读者情绪强度当成同一个指标。
- 钩子：**最后一拍必须填 hook**，写成 威胁/损失/承诺 之一的具体一句；"数字刷新了""回执来了""电话响了"这类信息变化不算钩子。${card?.ending.type === "平稳收束" ? `\n  本章策划卡的结尾类型是「平稳收束」：hook 写一句收束/余韵即可，不要硬安威胁或反转；但仍要让读者感到"这一章完整了"。` : ""}
- 全章只写"本章该发生的事"：不提前写后续章揭示，不复述上一章已写内容。`);

  if (volumeSummary && volumeSummary.trim()) {
    lines.push(`
## 本卷总纲（本章必须服务其中；不得抢用后续卷/后段事件）
${volumeSummary.trim()}

使用规则：
1. 本章剧情点必须推进卷总纲中属于本章位置的事件；事件顺序、人物动机、已定事实不得与总纲冲突。
2. 若本章概要（章纲）与卷总纲冲突，**以卷总纲为准**，并在 cross_chapter_note 里说明你如何调整。
3. 不得提前写出总纲后段的揭示/反转；本卷后段事件留给后续章节。`);
  }

  if (prevChapter) {
    lines.push(`
## 上一章回顾（第 ${prevChapter.chapterNo} 章《${prevChapter.title}》）
- 属性：${prevChapter.attributes.join("、") || "—"}
- 概括：${prevChapter.summary}${prevBrief?.pov ? `\n- 上一章视角：${prevBrief.pov}` : ""}${prevBrief?.tone ? `\n- 上一章基调：${prevBrief.tone}` : ""}`);
  }

  if (prevTail && prevTail.trim()) {
    lines.push(`
## 上一章正文结尾（只作势能与边界，不可重演）
${prevTail.trim()}

本章的第一拍要接着这个结尾的处境、情绪和未解决的张力往下推；不要复述、回放它已经写过的动作、句子或意象。`);
  }

  if (carriedPlotPoint) {
    lines.push(`
## ⚠️ 跨章剧情点（必须承接！）
上一章有一个剧情点被标记为"可能跨章"，本章细纲的【第 1 个剧情点】必须自动承接它：
${carriedPlotPoint}
承接方式：直接续写该剧情点的后续发展，保证连续性；并在该剧情点上设置 carried_from: true。`);
  }

  lines.push(`
## 待呼应的伏笔（本书尚未回收的伏笔清单，按出现位置列出）
${openForeshadows}

规则：
1. 若本章某个剧情点**明确是在回收**清单里的某个伏笔 → 在该剧情点上写 resolves_foreshadow: ["对应 id"]（id 用清单里方括号内的原始 id，如 fs_xxx），不要自己新造 id。
2. 若你判断清单里某个伏笔本应在这附近回收、但本章并不合适 → 不要强行回收，可在 cross_chapter_note 里说明。
3. 回收伏笔要自然：呼应发生时读者应能回忆起埋设，但不要机械复述原文。`);

  if (storylineBlock) {
    lines.push(`
${storylineBlock}`);
  }

  lines.push(`
## 本章出场人物与当前状态（写入 brief.cast）
从下方人物档案、上一章内容与本章剧情判断，只列**本章实际出场**的 2–6 人（不要罗列无关人物）：
- name：姓名（用档案里的名字）
- state：此刻的处境/伤势/隐藏目的/情绪起点（必须承接上一章与本卷总纲）
- want：本章他/她想要什么（具体诉求，没有则省略）
- style：说话与行为风格（如"话少、先听后说""客气话里带刺"，没有则省略）
人物状态要能被成章直接使用，不写"他很复杂"这类空话。

## 本章场次设计（写入 brief.scenes，2–4 场；剧情点用 act 字段标场号）

先排场、再排事件。**场**是"有空间、有对抗、有变化"的写作单元；一章 2–4 场，不要按字数平均切成 7 拍。每场必须给全：
- name：场名（4–8 字，如"发布会散场""地下车库"）
- location / time：具体地点与时间（承接上一章；写"当天傍晚""接上一场十分钟后"这类可拍的时间）
- cast：本场在场人（2–5 人，用档案姓名）
- pov：本场跟谁的视角（群像章按方法论）
- spine：戏眼，一句——谁要什么 → 谁用什么挡 → **这场结束时什么变了**
- entrance：入场画面，1–2 句——先给空间里的一个具体东西/声音 + 人物站位，**不许从对话开始**
- anchors：3 个锚点（道具/动作/声音各一；优先用前文出现过的物件）
- emotion：情绪轨迹——从什么到什么，靠哪个动作/物件完成（不许写"气氛紧张""暗流涌动"）
- exit：出场画面/停在哪个动作或画面上（章末场给钩子）
- mode：dramatize（实写，占全章约 70%）或 summary（虚写，1–2 段带过，只交代必要信息）
- words：约多少字（只作参考，成章不按它分配）

场的规则：
1. 场与场之间可以跳时间、换地点；**叙事顺序不必等于事件顺序**（可以从结果/中途切入）。
2. 至少一场是实写的对抗场；summary 场只交代必要信息，不铺开。
3. 一场只能有一个"变化"，不要在一场里塞两个转折。
4. 入场画面与出场画面必须具体到能被拍摄。

另外写 brief.emotional_task（本章情绪任务：读者读完该留下什么感觉 + 最该被扎一下的那个瞬间）与 brief.entry（叙事切口：从哪一刻进入、第一句给什么）。

## 本章专属要求与禁令（写入 brief）
1. **must_include（2–4 条）**：本章必须写到的具体细节——道具去向、环境变化（如"窗外雨声由急转缓"）、一句关键台词、一个动作。从卷总纲/上一章/伏笔清单里提取，要具体可执行，不写"注意氛围"这类空话。
2. **forbidden（1–3 条）**：本章绝对禁止出现的情节——如 OOC、反派降智、提前揭露底牌、无铺垫反转、用巧合推进、大段回忆灌水、主角一章内解决核心矛盾。要具体到本章人物/事件。
3. **expansion**：本章怎么写足篇幅——在对话之间穿插微表情、环境光影变化与心理博弈，把节奏放慢、写透当下张力；禁止靠回忆/旁白/复述灌水。
4. **ending_image**：本章结尾定格的具体画面或悬念（一句，成章最后一句要落在它附近）。

## 细纲输出规则
1. 细纲 = 章内剧情点列表。每个剧情点包含：
   - function：功能标注，**只能取以下稳定词之一**（必选其一，别用其它词）：开端、铺垫、推进、过渡、冲突、转折、高潮、反转、决战、收尾
   - summary：**交锋句**，不超过 100 字：谁要什么 → 谁用什么挡 → 谁退谁进 → 局面变成什么。只写"位置、道具、动作、氛围"这类镜头而不写胜负的，视为不合格；镜头细节放进 must_include。
   - goal：这一拍**谁的什么诉求**，具体到"要拿到/逼出/掩盖/拖住什么"
   - obstacle：**谁用什么挡**。必须是人的主动施压（出招、逼问、抬价、扣款、翻旧账、搬出规则）或制度/期限的硬约束；写"他很为难""局势复杂""气氛紧张"视为未填。
   - cost：这一拍结束**谁付出了什么**——钱、脸、人、退路、时间、把柄，任选其一，要具体。
   - pov：这一拍跟谁的视角（写姓名；不填视为跟随主 POV）。多视角章必须逐拍标注。
   - intensity：1–5 的整数。1=过场（只交代必要信息）；2=铺垫（埋扣、蓄势）；3=常规交锋（有来有回但可逆）；4=强峰（有人被逼到做选择，局面不可逆）；5=卷级爆发（只给卷末/决战）。
   - hook：**仅最后一拍必填**，本章结尾留给读者的一句（威胁/损失/承诺三选一）。
   - payoff：可选。本点兑现的是策划卡上哪一条"读者回报"——把那条原文照抄过来（如"认知回报：确认证人给的是删节版记录"）。全章至少一拍要有。
   - midpoint：可选。boolean，本章中点反转是否落在本点；全章最多一处 true，位置应在 40–60%。
   - word_estimate：预计字数
   - crosses_chapter：boolean，是否可能跨章（重要剧情需要更多篇幅展开、或明显要到下一章才收束时，置 true）
   - foreshadow：boolean，可选。这个剧情点是否**埋设一个新伏笔**（埋新的扣）→ true
   - foreshadow_note：可选。埋设伏笔的说明（埋的什么扣、打算何时呼应）；不给则系统默认用该剧情点的 summary
   - resolves_foreshadow：string[]，可选。本章回收的伏笔 id（从上面【待呼应的伏笔】清单取）
   - lines：string[]，可选（多线规划）。这个剧情点在推进哪些故事线（id 从上面【故事线】段取；一个剧情点可推进 1 条线，也可同时推进多条——两线事件在同一剧情点交汇是设计亮点；过渡/铺垫等纯衔接剧情可不标）
   - act：1–3 的整数，标明该剧情点属于第几幕（第一/二/三幕）
   - mode：可选。**写法模式**——若上方注入的细纲方法论声明了 mode 链（形如【mode 链】撩拨 / 进入 / …，有序链），则：
     · 按方法论判定：该剧情点正文会进入"方法论指定的特殊写法"时标对应 mode；
     · 方法论声明的是**有序完整链**时，特殊戏份必须按链从首到末完整推进、不许跳环节（链上每一环都要有剧情点承载或并入相邻点）；单点承载整场时标主阶段、摘要体现全弧。
     · 不适用或方法论未声明则省略。mode 与 function 正交：function 决定剧情点在全章的位置与张力方向，mode 决定该段正文内部怎么写。
2. 多线要求（若上方注入了【故事线】段）：本章标注要推进的每条线都必须有剧情点承载（该点 lines 含该线 id），并在顶层 storylines_progress 里为每条被推进的线写一句"本章该线发生了什么/推进到什么"（≤60 字，只写事实）。
3. 配比（硬性，成章前校验）：
   - 至少一拍 intensity ≥ 4 且 function ∈ {冲突, 转折, 反转, 高潮, 决战}
   - 最后一拍 hook 非空（卡上结尾类型为「平稳收束」时写收束句）
   - 不得连续三拍同一 function
   - 全章 intensity 均值 ≥ 3（过渡/铺垫章见上文例外）
   - 至少一拍 payoff 非空；策划卡有中点时，必须有一拍 midpoint: true 且落在 40–60%
4. 密度：本章目标约 ${chapter.wordTarget} 字，通常 5–8 个剧情点（每场 1–3 个；过渡少、强峰多）。word_estimate 可选，只作作者参考，**成章不按字数分配**——篇幅由场次的实写/虚写（mode）决定。
5. 若识别到某个剧情点可能跨章，必须 crosses_chapter: true。下一章会自动承接。
6. 冲突形式轮换：给本章标一个"主冲突形式"（会议/谈判、文件与流程、传话与试探、审讯、交易、追杀、对峙、宴席、家事、舆情……）。同一卷内连续两章不得使用同一种主冲突形式；若章纲已限定场景，就在同一场里换"谁跟谁私下交锋"来制造差异。

## 强度曲线（写进 brief.intensity_curve）
先定曲线再填拍：给 3–8 个整数，表示本章强度走向（例：[2,3,4,3,5]）。曲线峰值处必须是你的强峰拍；曲线不能是一条平线，也不能一上来就 5。

## 输出格式（严格 JSON，不要输出其他内容）
{
  "brief": {
    "logline": "本章一句话（可选）",
    "pov": "POV 方案（主POV：X（第a–b场｜因为…）｜次POV：Y｜切换点：…）",
    "tone": "核心基调",
    "emotional_task": "本章情绪任务：读者读完该留下什么感觉 + 最该被扎一下的那个瞬间",
    "entry": "叙事切口：从哪一刻进入、第一句给什么",
    "scenes": [
      {
        "name": "场名（4–8 字）",
        "location": "地点",
        "time": "时间（承接上一章）",
        "cast": ["在场人1", "在场人2"],
        "pov": "本场视角人物",
        "spine": "谁要什么 → 谁用什么挡 → 这场结束时什么变了",
        "entrance": "入场画面：空间里的一个具体东西/声音 + 人物站位（不许从对话开始）",
        "anchors": ["道具", "动作", "声音"],
        "emotion": "从什么情绪到什么情绪，靠哪个动作/物件完成",
        "exit": "出场画面/停在哪个动作或画面上",
        "mode": "dramatize 或 summary",
        "words": 800
      }
    ],
    "cast": [ { "name": "姓名", "state": "此刻处境/伤势/隐藏目的", "want": "本章诉求（可选）", "style": "说话/行为风格（可选）" } ],
    "must_include": ["必须写到的具体细节1", "细节2"],
    "forbidden": ["绝对禁止出现的情节1"],
    "expansion": "扩写策略（如何撑足篇幅）",
    "ending_image": "结尾定格画面/悬念",
    "intensity_curve": [2, 3, 4, 3, 5]
  },
  "plot_points": [
    { "seq": 1, "function": "冲突", "act": 1, "summary": "谁要什么→谁用什么挡→谁退谁进→局面变成什么（≤100字交锋句）", "goal": "这一拍谁的什么诉求", "obstacle": "谁用什么挡（人的主动施压/制度硬约束）", "cost": "谁付出了什么", "pov": "跟谁的视角", "intensity": 4, "hook": "（仅最后一拍）威胁/损失/承诺", "payoff": "（可选）认知回报：……", "midpoint": false, "word_estimate": 400, "crosses_chapter": false, "foreshadow": true, "foreshadow_note": "埋什么扣、打算何时收（可选）", "resolves_foreshadow": [], "lines": ["sl_a"], "mode": "（可选：方法论声明的写法模式，无则省略）" }
  ],
  "storylines_progress": [ { "line_id": "sl_a", "summary": "本章该线发生了什么/推进到什么（每被推进线一条，≤60 字）" } ],
  "cross_chapter_note": "如果本章有剧情点跨章，说明它会在下一章如何继续（1–2 句）；没有则空字符串"
}`);

  return lines.join("\n");
}

export function detailUserPrompt(...args: [Parameters<typeof detailUserPromptImpl>[0], (string | undefined)?]): string {
  const req = args[0];
  const userIntent = args[1];
  const st = (req ?? {}) as { story?: { genre?: string; story_template?: string; detail_method?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  // 细纲方法论 = 故事选定的套（story.detail_method），未选/不存在回落内置默认「默认细纲模版」
  const method = st.story ? methodGuideFor(st.story.detail_method) : "";
  return (
    (method ? method + "\n\n### 本次任务\n" : "") +
    detailUserPromptImpl(req) +
    (guide ? "\n\n【故事模板 · 细纲结构指导】\n" + guide : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}
