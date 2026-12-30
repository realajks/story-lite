/**
 * 章节分镜细纲（事件分镜）提示词。
 *
 * 方法论正文来自「分镜细纲方法论库」当前选中的方法（data/detail-methods/<套名>.md）；
 * 代码只负责数据上下文、方法头结构配置、固定输出 JSON 契约与校验。
 */

import type { StoryboardMethodConfig } from "../services/detailMethods.js";
import type { Storyboard } from "../services/storyboard.js";

export interface StoryboardPromptInput {
  storyTitle: string;
  genre: string;
  /** 故事设定与红线（不含故事总梗概/后续情节，避免跨章串戏） */
  storyNotes: string;
  chapter: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
    readerEmotion?: string;
    emotionLevel?: number;
    emotionArc?: string;
    turn?: string;
    cost?: string;
    hook?: string;
    targetWords: number;
    lines?: string[];
  };
  volume?: {
    no: number;
    title: string;
    theme: string;
    index: number;
    total: number;
    storylineText: string;
    storylineRoleHint: string;
  } | null;
  prevChapter?: {
    chapterNo: number;
    title: string;
    summary: string;
    attributes: string[];
  } | null;
  prevTail?: string;
  prevFrame?: string;
  castBlock?: string;
  foreshadowBlock?: string;
  lockedBlock?: string;
  userIntent?: string;
}

function block(title: string, body?: string | null): string {
  const text = (body ?? "").trim();
  return text ? `## ${title}\n${text}` : "";
}

function storyboardOutputContract(config: StoryboardMethodConfig, opts: { keepShotIds?: boolean } = {}): string {
  const exampleTag = config.tags[0] || "悬念";
  const tags = config.tags.length ? config.tags.join("、") : "（方法头未定义）";
  const strong = config.strong_tags.length ? config.strong_tags.join("、") : "（不强制）";
  return `## 方法配置（系统按方法头注入；结构校验以此为准）
- 镜头数：${config.shots_min}–${config.shots_max}
- 可用落点标签：${tags}
- 最后一镜必须是强标签：${strong}
- 字数预算容差：±${Math.round(config.budget_tolerance * 100)}%

## 输出 JSON（严格按此结构）
{
  "frame": {
    "pov_plan": "全章 POV 方案（谁在哪些镜跟随；切换点在哪镜末）",
    "storylines_progress": [
      { "line_id": "输入里的故事线 id", "summary": "本章该线发生了什么/推进到哪（≤60字）" }
    ],
    "cross_chapter": {
      "from_prev": "承接上一章哪个事件结果（没有则空）",
      "to_next": true,
      "note": "哪一镜跨章、下一章从哪里接（没有则空）"
    }
  },
  "shots": [
    {
${opts.keepShotIds ? `      "id": "当前镜 id（保持与当前分镜完全一致）",\n` : ""}      "title": "2–8 字分镜标题",
      "where": "具体空间/地点",
      "time": "时间或与上一镜的衔接",
      "transition_from_prev": "第2镜起：上一镜留下什么结果/未完成目标/信息 → 什么触发进入本镜（第一镜为空；只写事件层，不写情绪余波、具体动作）",
      "cast": [
        { "name": "人物姓名", "purpose": "本镜为何在场（一句话）" }
      ],
      "pov": "本镜视角人物",
      "conflict_action": "事件链：谁做了什么客观行动 → 触发什么局面变化或反应（允许用 → 连多个节点；若方法论要求显隐分流，严禁写入心理推断/策略总结，统一收进 texture_goal）",
      "reveals": [
        { "fact": "被揭露/改变的事实或信息状态", "reader_knows": true, "known_by": ["角色名"], "misled_by": ["角色名"] }
      ],
      "value": { "from": "本镜入场状态", "to": "本镜离场状态" },
      "end_beat": { "type": "${exampleTag}" },
      "word_budget": 500,
      "forbidden": ["本镜禁写项（0–3条）"],
      "texture_goal": "一镜一句质感目标：只写要什么效果/潜台词，不写具体动作、表情、语气、台词或道具细节（没有则空）",
      "supplements": [
        { "text": "新增且会影响后文的剧情事实（只写 plot；没有则空）", "kind": "plot" }
      ],
      "lines": ["本镜推进的故事线 id"],
      "foreshadow": { "setup": "本镜新埋伏笔（没有则空）", "note": "埋设说明（没有则空）", "resolves": ["本镜回收的伏笔 id"] },
      "carries_to_next": false,
      "highlight_role": "none",
      "highlight_reason": "",
      "highlight_criteria": []
    }
  ],
  "self_check": {
    "passed": true,
    "issues": []
  }
}

补充：
- 分镜只写事件、因果、信息与效果，是写作意图，不是正文草稿。禁止写具体动作、表情、手势、语气、台词原句、台词语气、道具小动作、镜头运动或氛围描写；这些由成章自行决定。
- 'conflict_action' 是事件链，允许一镜内有多个节点；每个节点写清谁做了什么客观行动、触发了什么局面变化或反应。若当前分镜方法论要求“显隐分流 / 隐藏内心动机与策略总结”，则严禁把人物心理推演、动机分析或全知结论写进事件链，统一收进 texture_goal。只写事件，不写实现。
- 可按方法论补写必要的客观反应与过渡（若方法论要求隐藏动机与潜台词，则只把 why 收进 texture_goal，不写进事件链）；不得改变本章概要中的既有事实、结果、信息顺序或关键台词。
- 本章概要里的人物直接台词/专名/方案名是关键文本。分镜若引用，必须逐字一致；不得改写或另造台词。
- 'texture_goal' 只写“要什么质感/水面下潜台词/效果”（仅作幕后基调，成章时严禁说破），不写具体怎么演；不要把它写成正文旁白。
- 'supplements' 只保留 "plot"（新增且会影响后文、需作者确认的剧情事实）；质感不得放进 supplements。没有这类事实就给空数组。
- 'frame.storylines_progress' 每条被推进的线一条；纯过渡章可不写。
- ${opts.keepShotIds
    ? "本次必须保留原分镜 id，并逐镜写回 `id`（与当前分镜一一对应）；不要写 seq / is_chapter_hook，系统会补齐。"
    : "不要把 'is_chapter_hook'、'seq'、'id' 写进输出；系统会按顺序补齐。"}
- 'highlight_role' 是独立于 11 个分镜标签的本章重头戏角色，只能是 "main"（主重头戏）、"secondary"（副重头戏）或 "none"；'end_beat.type' 仍只能从方法头 tags 中选一个，绝不把“重头戏”写进标签。
- 每章必须有且仅有 1 个主重头戏（main），最多 1 个副重头戏（secondary），其余 none。任何章节属性都不能取消主重头戏；但重头戏不得改变章节属性：铺垫/过渡/推进/收尾章选本章量级下的“看点”，不要为了重头戏把过渡章写成高潮章，不得新增事件或改变章末落点。
- 先排除普通戏：单纯下属汇报、路人议论、背景铺垫、赶路筹备、以及“吵得很凶但改变不了任何结果”的发泄戏，一律普通分镜。
- 选择标准（照实判断，不凭热闹/情绪大）：irreversible = 格局发生不可逆变化；inescapable = 核心对立面被关进同一个逃不掉的现场；stakes = 筹码和代价亮在台面上。主重头戏优先选同时命中 2 条以上的；多个候选时选最强的一镜（不可逆变化和筹码/代价优先，再看现场是否不可逃）；如果全章没有镜头命中 2 条，选最有看点的一镜作为主，但至少命中 1 条，并在 highlight_reason 说明为什么它仍是本章看点。
- 副重头戏可选 1 个：必须是主重头戏的直接导火索或连锁反应，且自身至少命中 1 条标准；没有合适的不设。
- 篇幅：主重头戏 ≥ 本章目标字数的 40%；副重头戏（如有）≥ 25%；主+副合计 ≤ 70%；其余普通分镜每镜 ≥ 350 字。如果加入副重头戏会让普通分镜低于 350 字，就不设副（不要压低主重头戏的 40%）。预算合计仍须满足方法头容差。
- 'highlight_criteria' 只列实际命中的标准，取值只能是 "irreversible"、"inescapable"、"stakes"；'highlight_reason' 写选择理由 / 本镜必须写透的点（建议≤60字）；非重头戏留空。
- 完成全部分镜后回看再定主/副；不要因为某镜是最后一镜（章末钩子）或标签是「高潮」就自动选它。
- 如果信息/故事线/伏笔不需要，给空数组或空字符串，不要编造 id。
- 只输出一个 JSON 对象；不要输出解释、标题、Markdown 代码块。`;
}

/** 系统提示：可编辑方法论正文 + 系统注入的方法配置 + 固定输出契约。 */
export function storyboardSystemPrompt(method: {
  name?: string;
  config: StoryboardMethodConfig;
  body: string;
}): string {
  const body = (method.body ?? "").trim();
  const name = (method.name ?? "").trim();
  return `${name ? `当前分镜方法论：${name}\n\n` : ""}${body}

${storyboardOutputContract(method.config)}`;
}

/** 重头戏位置调整后的全章校准：保留镜头结构/ID与作者选定的主/副，重写全部字段。 */
export function storyboardReanalyzeSystemPrompt(method: {
  name?: string;
  config: StoryboardMethodConfig;
  body: string;
}): string {
  const body = (method.body ?? "").trim();
  const name = (method.name ?? "").trim();
  return `${name ? `当前分镜方法论：${name}\n\n` : ""}${body}

${storyboardOutputContract(method.config, { keepShotIds: true })}

## 本次任务：重头戏位置调整后的全章校准

本次不是从零拆分章，而是作者已经手动调整了主/副重头戏的位置，要求以新的主/副为重心，对现有分镜做全章校准。

- 必须保持当前镜头数量、顺序与每镜 id；不得新增、删除、合并或重排镜头。
- 作者锁定的主/副重头戏角色不可更改；若你认为某镜不够格，只能在 self_check.issues 中提出。
- 可以重写 frame 与每镜的全部字段，不要只补缺失字段；预算、highlight_reason、highlight_criteria 都要按新的主/副重新计算。
- 不得改变本章剧情概要中的事实、结果、信息顺序、关键台词与专名，也不得搬入其他章节事件。
- 事件链、质感目标、禁写项等仍须遵守上面的分镜方法论与输出契约：只写事件/因果/信息/效果，不写具体动作、表情、语气、台词原句；不写比喻或评价性总结。
`;
}

/** 用户提示：注入本章上下文与本次要求（方法论/输出契约在系统提示）。 */
export function storyboardUserPrompt(input: StoryboardPromptInput): string {
  const c = input.chapter;
  const vol = input.volume;
  const parts: string[] = [];

    parts.push(`# 任务
请为故事《${input.storyTitle || "未命名"}》（题材：${input.genre || "未提供"}）第 ${c.chapterNo} 章《${c.title || "未命名"}》生成事件分镜细纲。只输出 JSON。

## 本章设定
- 章号/章名：第 ${c.chapterNo} 章《${c.title || "未命名"}》
- 目标字数：${c.targetWords}
- 章节属性：${c.attributes?.length ? c.attributes.join("、") : "（未标注）"}`);

  const chapterMeta: string[] = [];
  if (c.readerEmotion || c.emotionLevel || c.emotionArc) {
    chapterMeta.push(
      `- 读者情绪目标：${c.readerEmotion || "未定"}${c.emotionLevel ? `（情绪强度 ${c.emotionLevel}/10）` : ""}${c.emotionArc ? `；走向：${c.emotionArc}` : ""}`
    );
  }
  if (c.turn) chapterMeta.push(`- 章纲局面变化（参考）：${c.turn}`);
  if (c.cost) chapterMeta.push(`- 章级代价（参考）：${c.cost}`);
  if (c.hook) chapterMeta.push(`- 章末钩子（参考）：${c.hook}`);
  if (c.lines?.length) chapterMeta.push(`- 本章须推进的故事线 id：${c.lines.join("、")}`);
  if (chapterMeta.length) parts.push(chapterMeta.join("\n"));

  parts.push(`### 本章剧情概要（唯一主输入）
${c.summary || "（空）"}`);

  parts.push(`> **范围边界**：上面的「本章剧情概要」是唯一剧情来源。下面的故事设定、本卷信息、上一章、人物、故事线、伏笔、锁定定稿都只是背景资料，只用于核对专名、既有事实、人物关系与衔接；不得把其中发生在其他章节（尤其是后续章节）的事件搬进本章，也不得提前使用后续事件。若背景资料与本章概要范围冲突，以本章概要为准。`);

  if (input.storyNotes) parts.push(block("故事设定与红线", input.storyNotes));

  if (vol) {
    parts.push(block(
      "本卷信息",
      [
        `- 第${vol.no}卷《${vol.title || "未命名"}》｜卷内位置：第 ${vol.index} 章 / 共 ${vol.total} 章`,
        vol.theme ? `- 卷主题：${vol.theme}` : "",
        "（本卷总纲不注入本章分镜，避免把后续章节事件提前；如需宏观判断以本卷主题与故事线为准。）"
      ].filter(Boolean).join("\n")
    ));
  }

  if (input.prevChapter) {
    const p = input.prevChapter;
    parts.push(block(
      "上一章回顾",
      [
        `- 第${p.chapterNo}章《${p.title}》`,
        p.attributes?.length ? `- 属性：${p.attributes.join("、")}` : "",
        p.summary ? `- 概要：${p.summary}` : "",
        input.prevTail ? `\n### 上一章正文结尾（只作势能与边界，不可重演）\n${input.prevTail}` : "",
        input.prevFrame ? `\n### 上一章分镜框架（如已有）\n${input.prevFrame}` : ""
      ].filter(Boolean).join("\n")
    ));
  }

  if (input.castBlock) parts.push(block("人物档案（本章可能出场者）", input.castBlock));
  if (vol && (vol.storylineText || vol.storylineRoleHint)) {
    parts.push(block("故事线", [vol.storylineText, vol.storylineRoleHint].filter(Boolean).join("\n")));
  }
  if (input.foreshadowBlock) parts.push(block("待呼应伏笔", input.foreshadowBlock));
  if (input.lockedBlock) parts.push(block("已锁定定稿的事实边界（不得违背）", input.lockedBlock));
  if (input.userIntent?.trim()) parts.push(block("作者本次要求（最高优先级，必须优先采纳）", input.userIntent.trim()));

  parts.push(`## 最后提醒
- 按系统里的分镜方法论与方法头配置工作，不沿用旧剧情点模板。
- 所有分镜事件都必须能由【本章剧情概要】直接支持，禁止搬用其他章事件；若方法论要求显隐分流，心理推断与潜台词一律收进 texture_goal；新增且会影响后文的剧情事实进入 plot 类 supplements。
- 分镜只写事件与意图，不写具体动作、表情、语气、台词原句或道具细节；质感目标写 texture_goal，不写实现。
- 本章概要里的人物直接台词、专名和方案名是关键文本；分镜若引用必须逐字一致。
- 故事线/伏笔只使用输入中给出的 id；目标字数 ${c.targetWords}。
- 只输出合法 JSON；字段结构以系统输出契约为准。`);

  return parts.join("\n\n");
}

export interface StoryboardReanalyzePromptInput {
  storyTitle: string;
  genre: string;
  storyNotes: string;
  chapterNo: number;
  chapterTitle: string;
  chapterSummary: string;
  targetWords: number;
  storyboard: Storyboard;
}

/** 全章校准的用户消息：带上当前分镜与锁定的主/副角色。 */
export function storyboardReanalyzeUserPrompt(input: StoryboardReanalyzePromptInput): string {
  const sb = input.storyboard;
  const main = sb.shots.find((s) => s.highlight_role === "main");
  const secondary = sb.shots.find((s) => s.highlight_role === "secondary");
  const current = {
    frame: sb.frame,
    shots: sb.shots.map((s) => ({ ...s }))
  };

  const parts: string[] = [];
  parts.push(`# 任务
请对故事《${input.storyTitle || "未命名"}》（题材：${input.genre || "未提供"}）第 ${input.chapterNo} 章《${input.chapterTitle || "未命名"}》的当前分镜做全章校准：这是作者调整重头戏位置后的重排，不是从零拆分章。本章目标约 ${input.targetWords} 字。只输出 JSON。`);

  parts.push(`### 本章剧情概要（事实边界）
${input.chapterSummary || "（空）"}`);

  if (input.storyNotes.trim()) parts.push(block("故事设定与红线", input.storyNotes));

  parts.push(`## 当前分镜（作者已调整重头戏位置）
\`\`\`json
${JSON.stringify(current, null, 1)}
\`\`\``);

  const locked = [
    main ? `- 主重头戏：第 ${main.seq} 镜《${main.title}》（id=${main.id}）` : "- 主重头戏：当前缺失（不可发生；请检查）",
    secondary ? `- 副重头戏：第 ${secondary.seq} 镜《${secondary.title}》（id=${secondary.id}）` : "- 副重头戏：无（保持无副重头戏）",
    `- 必须保持 ${sb.shots.length} 个分镜、原顺序与原 id；不得新增、删除、合并或重排镜头。`,
    "- 锁定角色的位置不可更改；若认为某镜不够格，只能在 self_check.issues 说明，不得暗改。",
    "- 不得改变本章概要的事实、结果、信息顺序、关键台词和专名；不得搬入其他章节事件。"
  ];
  parts.push(`## 锁定（不可变）\n${locked.join("\n")}`);

  parts.push(`## 全章校准要求
- 以新的主/副重头戏为重心，重新审查并改写全部分镜元素：frame、每镜 title、where、time、transition_from_prev、cast、pov、conflict_action（事件链）、reveals、value、end_beat.type、word_budget、texture_goal、supplements、forbidden、lines、foreshadow、carries_to_next，以及主/副的 highlight_reason、highlight_criteria。
- 不要只补空字段，也不要沿用旧稿中不合适的重点、预算、理由或标准；全部重新判断。
- 重新分配预算，必须符合方法头与输出契约的主/副 40%/25%、主+副≤70%、普通每镜≥350、总预算容差要求。
- 锁定主/副的 highlight_reason 要说明为什么它是重头戏、要写透什么；highlight_criteria 只选实际命中的 irreversible / inescapable / stakes。
- 事件链只写客观事件与局面反应（若方法论要求显隐分流，严禁写入心理推断/策略总结，统一收进 texture_goal）；不写具体动作、表情、语气、台词原句、比喻、评价性总结或作者判断。
- texture_goal 只写效果/潜台词，不写具体演法。
- 输出必须符合 system 中的 JSON 契约，并为每镜写回原 id。`);

  parts.push("## 最后提醒\n- 只输出合法 JSON；不要解释。\n- 镜头数、顺序、id 与锁定角色不得变化。\n- 本章概要是唯一事实来源；关键台词和专名逐字保留。");
  return parts.join("\n\n");
}

/** 一次修复重试的用户消息 */
export function storyboardRepairMessage(issues: string[]): string {
  return `上一版分镜未通过检查，请针对以下问题修改，并重新输出**完整** JSON（不要解释，不要只输出修改部分）：

${issues.map((x, i) => `${i + 1}. ${x}`).join("\n")}

要求：不改变事实，不新增事件；只修复分镜结构/字段/预算/信息/落点/连续性/重头戏主副与标准。`;
}
