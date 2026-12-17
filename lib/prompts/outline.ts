import { readSkill } from "../skills/skills.js";
import { genreGuideFor } from "../review/genres.js";
import type { StoryInput } from "../services/story.js";

/** 组装给 AI 的故事简报（初始输入汇总） */
export function storyBrief(s: StoryInput): string {
  const chars = Array.isArray(s.characters) && s.characters.length
    ? s.characters.map((c) => `${c.name ?? "?"}（${c.role ?? ""}）：${c.note ?? ""}`).join("；")
    : "（未提供，可自行设计）";
  const brief = s.story_brief?.trim()
    ? `\n\n## 作者构想的剧情走向（总体剧情梗概——规划的重要参考，按此节奏与顺序推演，可在此基础上细化）\n${s.story_brief.trim()}`
    : "";
  const notes = s.story_notes?.trim()
    ? `\n\n## 设定与红线（作者定下的规矩与重要事实，最高优先级——绝对不得违背；碎片想法同样尽量采纳融合，不要丢弃）\n${s.story_notes.trim()}`
    : "";
  return [
    `题材/类型：${s.genre || "（未提供）"}`,
    `风格基调：${s.style || "（未提供，可自行判断）"}`,
    `核心创意：${s.core_idea || "（未提供）"}`,
    `主要人物：${chars}`,
    `故事结局：${s.ending || "（未提供，可先给出方向性预设）"}`,
    `结构架构：${s.architecture === "flow" ? "整篇（不分章）" : s.architecture === "chapters" ? "单一章节（只有章，无卷）" : "卷/章（分卷分章）"}（全书字数不由作者设定：卷/章层按需规划，勿自行推断全书体量）`,
    `分卷想法：${s.volume_idea || "（未提供）"}`
  ].join("\n") + brief + notes;
}

/** 章节属性标签体系说明（开放体系，由 AI 自行划分） */
export const ATTRIBUTE_GUIDE = `章节属性/功能标签：不预设固定体系，由你根据小说题材和自身理解自行划分，例如「开端、铺垫、过渡、推进、冲突、转折、高潮、反转、决战、收尾、情怀、捏他、群像、独白……」等（远不限于此）。
- 一章可以同时有多个标签（用数组表示，1–4 个）。
- 标签要能体现章节间的节奏感：松弛与紧张交替，不能每章都"高潮"。

节奏推演依据：网络小说惯例节奏。开篇紧凑、信息量大；收尾迅速、不拖泥带水；中段有张弛变化。

每章结构（JSON）：
{ "chapter_no": 卷内章号（每卷从 1 开始编号，见下方说明）, "title": "章名（要有记忆点/有梗，简短）", "attributes": ["标签1","标签2"], "summary": "本章剧情概括（150–300 字，写清本章推进了卷总纲哪个事件、结果与代价；本卷章数超过 24 时压到 120–200 字，保证一次输出完整）", "word_target": 该章目标字数（默认 2500–3500）, "lines": 本章推进的故事线 id 数组（多线规划：主线每章必推进；支线隔章冒头；无故事线配置或本章纯过渡时可省略）, "beat_role": "本章在卷结构中的功能（建置/发展/转折/中点/高潮/收束 之一）", "value": { "from": "本章开场时的价值状态（如 信任/安全/掌控）", "to": "本章结束时的价值状态（必须与 from 不同，如 怀疑/危机/失控）" }, "turn": "本章局面从什么变成什么（一句，不能写\"推进了一点\"）", "cost": "这一章谁付出了什么（钱/脸/人/退路/把柄）", "intensity": 1–5 的整数（4–5 = 强峰章，冲突/剧力强度）, "reader_emotion": "本章读者主情绪（好奇/期待/紧张/不安/愤怒/心疼/爽/震撼/释然/憋屈/温暖 之一）", "emotion_level": 1–10 的整数（读者情绪强度；与 intensity 分开看）, "emotion_arc": "情绪走向（如 不安→紧张→松一口气，结尾留钩；2–4 个阶段）", "conflict_form": "本章主冲突形式（会议/文件/传话/审讯/交易/对峙/宴席/家事/舆情…）", "hook": "章末钩子（威胁/损失/承诺/新疑问 之一，一句）" }`;

/** 章与章之间的节奏规则（章纲层） */
export const CHAPTER_RHYTHM_GUIDE = `## 章与章之间的节奏（硬性）
1. **价值必须逐章变化**：每章都要给出 value.from → value.to，且 from ≠ to。连续三章 value 方向相同（都往坏走、或都往好走）时，第三章必须反向或给出回升/喘息。
2. **主冲突形式不得连用**：conflict_form 相邻两章不能相同（会议接会议、文件接文件最伤读感）。场景被总纲锁死时，换"谁跟谁私下交锋"作为次级形式，并如实写在 conflict_form 里。
3. **强度要有回落**：intensity 不得连续三章 ≥4；强峰之后至少给一章 2–3 的喘息，否则读者疲劳。
4. **每 3–5 章一个小高点**：卷内每 3–5 章必须有一章的 beat_role 是「转折」或「高潮」。
5. **中点必须翻盘**：本卷 50% 位置的那一章，beat_role 必须是「中点」，且 turn 要写出"以为 A，结果 B"的翻盘。
6. **功能分布**：建置/发展为主，转折与高潮要稀疏而重；连续两章都是「收束」等于拖沓。
7. 节奏表里已经出现过的写法（形式、强度、价值方向）要主动避开，不要重复上一章的模板。
8. **读者情绪要有曲线**：reader_emotion 不要连续三章相同；emotion_level 必须有高有低，强峰章的主情绪要够强（建议 ≥7），过渡章也不能没有情绪目标（≥3）。emotion_arc 要与 beat_role 匹配：转折/高潮章要写出明显的情绪翻转，过渡章可以让情绪回落但保留暗流。intensity 是冲突强度，emotion_level 是读者感受强度，两者不能互相替代。`;

export function outlineSystemPrompt(): string {
  return `你是一位资深网络小说架构规划师。你只负责"全书结构 + 各卷总纲 + 章节大纲"的规划，绝不写正文。

## 你的产出规则
1. 全书字数不由作者设定，不要自行推断或假设全书体量；卷数与各卷章数按任务给出的约束推进（作者设定了计划卷数时优先遵守）。
2. 先定"三幕/多阶段"的卷结构：每卷是一个完整故事阶段（起承转合闭环），卷末把全局推到下一卷起点。
3. 卷层任务：给出卷名、卷主题、本卷中纲（400–700 字）、5–8 个关键节点、计划章数。按任务要求决定是否展开章节——结构任务只要卷级，章纲任务才逐章展开。
4. 章纲任务：按任务给出的章节范围逐章输出，每章必须写清结构功能、价值变化、代价、冲突强度、读者情绪/情绪强度、主冲突形式与章末钩子；只写"发生了什么事"而不写"什么变了"的章不合格。
5. 中纲要写清：本卷从什么局面开始、关键事件链（谁想要什么·怎么争·付出什么代价）、本卷高潮/转折、卷末落点与给下一卷的钩子。禁止"经过一番博弈"式概述。
6. 结局要呼应核心立意，防止烂尾；最后一卷的中纲要收束全书主线。
7. 章号一律卷内编号。
8. 节奏优先于完整：宁可让某条支线晚一章推进，也不要连续两章用同一种冲突形式、同一种强度。`;
}

export interface OutlineRequest {
  story: StoryInput;
  brief: string;
}

/** 结构生成用户提示词：故事级信息 + 各卷中纲（不含章节） */
function outlineStructurePromptImpl({ story, brief }: OutlineRequest): string {
  return `请为下面的故事生成"全书结构 + 各卷总纲中纲"。${storyBrief(story)}

## 输出格式（严格 JSON，不要输出其他内容）
{
  "story_title": "故事暂定名（从核心创意提炼，没有就用题材占位）",
  "core": "核心立意一句话（全书灵魂）",
  "world": "核心设定（世界观/金手指/边界，200 字内）",
  "structure_note": "整体结构说明（卷章划分/结构安排理由，150 字内）",
  "volumes": [
    {
      "vol_no": 1,
      "title": "卷名（有记忆点）",
      "theme": "卷主题（一句话，完成哪个故事阶段）",
      "summary": "本卷中纲（400–700 字）：起点局面 + 关键事件链（谁·想要什么·怎么争·代价）+ 高潮/转折 + 卷末落点与下一卷钩子",
      "beats": [
        {"seq": 1, "title": "事件短名（6–10 字）", "actors": ["姓名"], "event": "一句话事件", "turn": "改变了什么", "cost": "谁的什么代价"}
      ],
      "chapter_count": 12
    }
  ],
  "characters_note": "主要人物一句话定位（每人一句，供后续细纲参考）",
  "hooks": "全书伏笔/钩子登记（埋什么、大概什么时候收，150 字内）",
  "extra": { "assumptions": ["我替你补的设定假设，请人工确认"] }
}

## 卷与章的数量约束
- 卷/章架构：volumes 卷数按题材与剧情容量自行划分（作者设定了计划分卷数则严格遵守下方约束）。
- 每卷 chapter_count 给 8–15 的整数（按题材节奏与剧情容量；每章默认约 3000 字），作为后续按卷展开章纲的计划章数参考。
- beats 每卷 5–8 条，覆盖本卷最重要的"改变局面"事件（后续详细总纲会扩到 8–15 条）。
${plannedVolumesNote(story)}

## 注意
- 第一卷中纲要"开篇紧凑、信息量大"：主角处境、核心矛盾与最大阻碍尽快亮出。
- 卷与卷之间要有节奏变化，别每卷都是同强度的决战。`;
}

export function outlineStructurePrompt(...args: [Parameters<typeof outlineStructurePromptImpl>[0], (string | undefined)?]): string {
  const req = args[0];
  const userIntent = args[1];
  const st = (req ?? {}) as { story?: { genre?: string; story_template?: string; architecture?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  const archNote = archInstruction(st.story?.architecture);
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    outlineStructurePromptImpl(req) +
    (guide ? "\n\n【故事模板 · 大纲结构指导】\n" + guide : "") +
    (archNote ? "\n\n" + archNote : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}

/** 用户计划分卷数：有设定时输出强制约束，没有输出空串 */
function plannedVolumesNote(s: StoryInput): string {
  const n = typeof s.planned_volumes === "number" && s.planned_volumes > 0 ? s.planned_volumes : 0;
  if (!n) return "";
  return `\n- 用户已设定全书计划分 ${n} 卷（最高优先级，必须严格遵守）：volumes 数组必须恰好输出 ${n} 卷，不得多不得少。各卷规模请按题材与剧情容量自行划分。`;
}

// ===== 卷级草案生成：基于卷总纲和上下文，给用户一个可调整的草案 =====

export interface VolumeDraftContext {
  story: StoryInput;
  brief: string;
  volume: {
    vol_no: number;
    title: string;
    theme: string;      // 卷主题
    summary: string;    // 卷总纲（用户可修改的剧情梗概）
    chapter_from: number;
    chapter_to: number;
  };
  prevVolume?: { vol_no: number; title: string; theme: string; summary: string } | null;
  nextVolume?: { vol_no: number; title: string; theme: string; summary: string } | null;
}

/** 卷级草案生成的用户提示词 */
function volumeDraftPromptImpl(ctx: VolumeDraftContext): string {
  const { story, volume, prevVolume, nextVolume } = ctx;
  const lines: string[] = [];

  lines.push(`请为下面的故事生成【第 ${volume.vol_no} 卷】的剧情规划草案。${storyBrief(story)}`);

  lines.push(`
## 本卷信息（卷总纲由作者确认/修改过，必须以它为准）
- 卷名：${volume.title || "（未命名）"}
- 卷主题：${volume.theme || "（未标注）"}
- 卷总纲（本卷剧情梗概）：${volume.summary || "（未提供，请根据整体结构合理规划本卷剧情）"}
- 本卷对应章节范围：第 ${volume.chapter_from}–${volume.chapter_to} 章`);

  if (prevVolume) {
    lines.push(`
## 上一卷（衔接起点，本卷开头要自然承接）
第 ${prevVolume.vol_no} 卷《${prevVolume.title}》主题：${prevVolume.theme}
梗概：${prevVolume.summary || "（无）"}`);
  }
  if (nextVolume) {
    lines.push(`
## 下一卷（衔接终点，本卷结尾要为它埋伏笔/留钩子）
第 ${nextVolume.vol_no} 卷《${nextVolume.title}》主题：${nextVolume.theme}
梗概：${nextVolume.summary || "（无）"}`);
  }

  lines.push(`
## 输出规则
1. 只输出本卷的剧情规划草案，不要输出其他卷。
2. 草案需要包含以下五个部分，每个部分都要给用户的建议，但不要写成最终结论，要给用户修改空间：
   - 核心冲突草案（基于上一卷钩子和本卷总纲，推测本卷的核心冲突）
   - 起合点建议（本卷从什么状态开始、卷末达到什么结果）
   - 高潮事件推测（本卷最大的冲突爆发点）
   - 副线/配角定位建议（列出当前主要角色，建议他们在本卷的作用）
   - 钩子建议（给下一卷留的伏笔，1-2 条）
3. 草案要符合"持续冲突设计原则"（冲突叠加、三级升级），但不要写成具体的章节安排。
4. 措辞要用"建议/推测"等词，给用户明确感知这是草案。

## 输出格式（严格 JSON，不要输出其他内容）
{
  "core_conflict_draft": "核心冲突草案（基于上一卷钩子和本卷总纲，推测本卷的核心冲突）",
  "start_end_suggestion": "起合点建议（本卷从什么状态开始、卷末达到什么结果）",
  "climax_speculation": "高潮事件推测（本卷最大的冲突爆发点）",
  "subplot_suggestion": "副线/配角定位建议（列出当前主要角色，建议他们在本卷的作用）",
  "hooks_suggestion": "钩子建议（给下一卷留的伏笔，1-2 条）"
}`);

  return lines.join("\n");
}

export function volumeDraftPrompt(...args: [Parameters<typeof volumeDraftPromptImpl>[0], (string | undefined)?]): string {
  const ctx = args[0];
  const userIntent = args[1];
  const st = (ctx ?? {}) as { story?: { genre?: string; story_template?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    volumeDraftPromptImpl(ctx) +
    (guide ? "\n\n【故事模板 · 卷结构指导】\n" + guide : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}

// ===== 卷级重生成：基于修改后的卷总纲重生成该卷章节大纲 =====

export interface VolumeRegenContext {
  story: StoryInput;
  brief: string;
  volume: {
    vol_no: number;
    title: string;
    theme: string;      // 卷主题
    summary: string;    // 卷总纲（用户可修改的剧情梗概）
    chapter_from: number; // 卷内起始章号（每卷从 1 起；旧数据可能存全书号）
    chapter_to: number;   // 卷内结束章号
    hadChapters: boolean; // 该卷原来是否已有展开章节
    wordTarget?: number;  // 本卷每章目标字数（卷级设置，默认 3000）
    volumeWordTarget?: number; // 本卷总目标字数（用户设定，可选）
    plannedChapters?: number;  // 本卷计划章数（用户设定，可选；展开时优先按此）
    /** 卷总纲关键节点（有则章纲必须逐条覆盖） */
    beats?: { seq: number; title: string; event: string; turn?: string; cost?: string; chapter_hint?: number }[];
    draft?: {            // 用户确认的卷级草案（可选）
      core_conflict_confirmed: string;  // 确认后的核心冲突
      start_end_confirmed: string;      // 确认后的起合点
      climax_confirmed: string;         // 确认后的高潮事件
      subplot_confirmed: string;        // 确认后的副线/配角定位
      hooks_confirmed: string;          // 确认后的钩子
    };
  };
  prevVolume?: { vol_no: number; title: string; theme: string; summary: string } | null;
  nextVolume?: { vol_no: number; title: string; theme: string; summary: string } | null;
  /** 前序章节奏表（已写/已规划章节的功能、强度、价值去向、主冲突形式） */
  rhythm?: string;
}

/** 单卷章节大纲重生成的用户提示词 */
function volumeRegenUserPromptImpl(ctx: VolumeRegenContext): string {
  const { story, volume, prevVolume, nextVolume } = ctx;
  const lines: string[] = [];

  lines.push(`请为下面的故事重新生成【第 ${volume.vol_no} 卷】的章节大纲。${storyBrief(story)}`);

  lines.push(`
## 本卷信息（卷总纲由作者确认/修改过，必须以它为准展开章节）
- 卷名：${volume.title || "（未命名）"}
- 卷主题：${volume.theme || "（未标注）"}
- 卷总纲（本卷剧情梗概）：${volume.summary || "（未提供，请根据整体结构合理规划本卷剧情）"}
- 卷内章节范围：第 ${volume.chapter_from}–${volume.chapter_to} 章（卷内编号：每卷都从第 1 章起算，与其他卷无关）${volume.plannedChapters ? `\n- 作者计划本卷 ${volume.plannedChapters} 章（最高优先级：chapters 数组输出章数应尽量贴近 ${volume.plannedChapters}，允许 ±1 浮动（节点覆盖需要时可 +2）；章号仍按卷内连续编号）` : ""}${volume.volumeWordTarget ? `\n- 作者计划本卷总字数约 ${volume.volumeWordTarget} 字（按此把握本卷规模与每章篇幅；与每章字数目标配合取合理值）` : ""}`);

  if (volume.beats?.length) {
    lines.push(`
## 本卷总纲关键节点（章纲必须逐条覆盖）
${volume.beats.map((b) => `${b.seq}. 【${b.title}】${b.event}${b.turn ? `　→ ${b.turn}` : ""}${b.cost ? `　（代价：${b.cost}）` : ""}${b.chapter_hint ? `　建议第 ${b.chapter_hint} 章左右` : ""}`).join("\n")}

覆盖规则（硬性）：
1. 每个节点必须至少落到一章；不得把两个以上节点合并压进一章；不得遗漏任何节点。
2. 章节可以有自己的过渡/铺垫/情感戏，但**不得新增与卷总纲冲突的主线事件**，也不得改写总纲已定的事实。
3. 若节点数明显多于计划章数，允许把 chapters 数量在计划章数上 +2 以内调整（章号仍卷内连续），优先保证覆盖；反之可合并纯过渡节点。
4. 每章 summary 必须写清：本章推进了哪个节点、结果是什么、付出了什么代价（${(volume.plannedChapters ?? 0) > 24 ? "120–200" : "150–300"} 字）。`);
  }

  // 如果有用户确认的草案，注入到提示词
  if (volume.draft) {
    lines.push(`
## 用户确认的卷级草案（章纲规划必须以此为依据）
- 核心冲突：${volume.draft.core_conflict_confirmed}
- 起合点：${volume.draft.start_end_confirmed}
- 高潮事件：${volume.draft.climax_confirmed}
- 副线/配角定位：${volume.draft.subplot_confirmed}
- 钩子：${volume.draft.hooks_confirmed}`);
  }

  if (prevVolume) {
    lines.push(`
## 上一卷（衔接起点，本卷开头要自然承接）
第 ${prevVolume.vol_no} 卷《${prevVolume.title}》主题：${prevVolume.theme}
梗概：${prevVolume.summary || "（无）"}`);
  }
  if (nextVolume) {
    lines.push(`
## 下一卷（衔接终点，本卷结尾要为它埋伏笔/留钩子）
第 ${nextVolume.vol_no} 卷《${nextVolume.title}》主题：${nextVolume.theme}
梗概：${nextVolume.summary || "（无）"}`);
  }

  if (ctx.rhythm && ctx.rhythm.trim()) {
    lines.push(`
## 前序章节奏表（必须错开，不能重复上一章的模板）
${ctx.rhythm.trim()}`);
  }

  lines.push(`
## 输出规则
1. 只输出本卷的章节大纲（chapters 数组），不要输出其他卷。
2. 章号卷内编号：chapters 的 chapter_no 从 1 开始连续（第 1 章、第 2 章…），chapter_to 用实际章数。
${volume.plannedChapters
    ? `3. 本卷计划 ${volume.plannedChapters} 章：按此数量规划（可 ±1 浮动），每章字数约 ${Math.round((volume.volumeWordTarget ?? (volume.wordTarget ?? 3000) * (volume.plannedChapters || 10)) / (volume.plannedChapters || 10))} 字${volume.volumeWordTarget ? `（本卷总字数 ${volume.volumeWordTarget} ÷ ${volume.plannedChapters} 章）` : ""}。`
    : `3. 每章目标字数约 ${volume.wordTarget ?? 3000} 字（可 ±20% 浮动）；按本卷章节范围展开（若卷范围已定，章节数严格落在第 ${volume.chapter_from}–${volume.chapter_to} 章之间；未定范围时按题材节奏给 8–15 章）。`}
4. 严格按照上面的「卷总纲」展开——它是最权威依据，章节必须覆盖总纲里的剧情梗概。
5. ${volume.vol_no === 1
    ? "本卷是全书第一卷：第一章开篇紧凑、信息量大；最后一章收尾迅速、不拖泥带水。"
    : "本卷是后续卷：开篇承接上一卷，卷内完成一个故事阶段，卷末收束并给下一卷留钩子。"}
6. 每一章都必须填全：beat_role / value.from / value.to / turn / cost / intensity / reader_emotion / emotion_level / emotion_arc / conflict_form / hook；缺项的章视为不合格。
7. 章节之间松弛与紧张交替；每章可带多个属性标签。

${CHAPTER_RHYTHM_GUIDE}

${ATTRIBUTE_GUIDE}

## 输出格式（严格 JSON，不要输出其他内容）
{
  "chapters": [每章结构见上方说明]
}`);

  return lines.join("\n");
}

/** 按架构追加输出约束：章节架构=单占位卷全量章节；卷/章=现规则 */
function archInstruction(arch?: string): string {
  if (arch === "flow") {
    return "## 架构要求（本项目为整篇架构，不分章）\n本项目不分卷不分章：请只输出故事级信息（core/world/structure_note/hooks/characters_note/extra），volumes 传空数组 []。";
  }
  if (arch === "chapters") {
    return "## 架构要求（本项目为单一章节架构，没有卷）\n忽略上面的分卷数量规则：volumes 只输出 1 个占位卷（vol_no:1、title:'全本'）。该卷的 summary 仍按中纲要求写 400–700 字；beats 给 5–8 条；chapter_count 按题材与剧情容量给全量章数（一般 10–50；作者分卷想法里写明约多少章就严格遵守；覆盖上文 8–15 的限制）。不要留空卷、不要分多卷。";
  }
  return "";
}

export function volumeRegenUserPrompt(...args: [Parameters<typeof volumeRegenUserPromptImpl>[0], (string | undefined)?]): string {
  const ctx = args[0];
  const userIntent = args[1];
  const st = (ctx ?? {}) as { story?: { genre?: string; story_template?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    volumeRegenUserPromptImpl(ctx) +
    (guide ? "\n\n【故事模板 · 卷结构指导】\n" + guide : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}
