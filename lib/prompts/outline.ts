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
{ "chapter_no": 卷内章号（每卷从 1 开始编号，见下方说明）, "title": "章名（要有记忆点/有梗，简短）", "attributes": ["标签1","标签2"], "summary": "本章剧情概括（100–200 字）", "word_target": 该章目标字数（默认 2500–3500）, "lines": 本章推进的故事线 id 数组（多线规划：主线每章必推进；支线隔章冒头；无故事线配置或本章纯过渡时可省略） }`;

export function outlineSystemPrompt(): string {
  return `你是一位资深网络小说大纲规划师。你只负责故事大纲（卷纲/章纲）的规划，绝不写正文。

## 你的产出规则
1. 全书字数不由作者设定，不要自行推断或假设全书体量；章节规模与节奏按下方"卷与章的数量约束"与架构要求推进（作者设定了计划卷数/卷内计划章数时优先遵守）。
2. 卷/章架构下：先输出第一卷的章节大纲（10–15 章）；后续卷只输出粗略的卷级描述（卷号、卷名、卷主题、粗略剧情描述 1–2 句），不要展开章节。
3. 若用户未提供完整信息，先用常识补齐合理设定并在 extra 里标注"假设"，不要反复追问打断流程。
4. 严格遵循"第一卷第一章开篇紧凑、信息量大；第一卷最后一章收尾迅速、不拖泥带水"。其余章节松紧交替。
5. 全书要符合起承转合；按卷拆成多个故事阶段，每卷完成一个阶段。
6. 结局要呼应核心立意，防止烂尾。
7. 章号一律卷内编号：每卷 chapters 的 chapter_no 都从 1 开始（卷1：1,2,3…；卷2：1,2,3…），绝不做全书连续编号。chapter_from/chapter_to 也是卷内范围（卷1 写 1–12，卷2 写 1–12）。`;
}

export interface OutlineRequest {
  story: StoryInput;
  brief: string;
}

/** 大纲生成用户提示词 */
function outlineUserPromptImpl({ story, brief }: OutlineRequest): string {
  return `请为下面的故事生成大纲。${storyBrief(story)}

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
      "chapter_from": 1,
      "chapter_to": 12,
      "theme": "卷主题（完成哪个故事阶段）",
      "summary": "本卷粗略剧情描述（1–2 句；第一卷可为空，因为下面有章节大纲）",
      "chapters": [ 每章结构见下方说明 ]
    }
  ],
  "characters_note": "主要人物一句话定位（每人一句，供后续细纲参考）",
  "hooks": "全书伏笔/钩子登记（埋什么、大概什么时候收，150 字内）",
  "extra": { "assumptions": ["我替你补的设定假设，请人工确认"] }
}

${ATTRIBUTE_GUIDE}

## 卷与章的数量约束
- 章号一律卷内编号（每卷 chapters 从 chapter_no=1 开始，chapter_from/chapter_to 也是卷内范围）。
- 卷/章架构：volumes 卷数按题材与剧情容量自行划分（作者设定了计划分卷数则严格遵守下方约束）；**第一卷 chapters 展开 10–15 个；其余卷 chapters 传空数组，只给 summary**（后续进入各卷用「生成章纲」按卷总纲展开）。
- 单一章节/整篇架构：见附加的架构要求（volumes 只出占位卷且全量展开章节，或 volumes 为空）。
- 每章目标字数由卷/章层设定（默认约 3000 字），大纲层按节奏给 word_target 参考即可（2500–3500 可接受）。
${plannedVolumesNote(story)}

## 注意
- 第一卷第一章：开篇紧凑、信息量大（穿越/金手指/冲突尽快亮出）。
- 第一卷最后一章：收尾迅速、不拖泥带水（小阶段结束或强钩子推进）。
- 章节之间要有松弛与紧张的交替，别每章都是大战。`;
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
- 卷内章节范围：第 ${volume.chapter_from}–${volume.chapter_to} 章（卷内编号：每卷都从第 1 章起算，与其他卷无关）${volume.plannedChapters ? `\n- 作者计划本卷 ${volume.plannedChapters} 章（最高优先级：chapters 数组输出章数应尽量贴近 ${volume.plannedChapters}，允许 ±1 浮动；章号仍按卷内连续编号）` : ""}${volume.volumeWordTarget ? `\n- 作者计划本卷总字数约 ${volume.volumeWordTarget} 字（按此把握本卷规模与每章篇幅；与每章字数目标配合取合理值）` : ""}`);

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
6. 章节之间松弛与紧张交替；每章可带多个属性标签。

${ATTRIBUTE_GUIDE}

## 输出格式（严格 JSON，不要输出其他内容）
{
  "chapters": [每章结构见上方说明]
}`);

  return lines.join("\n");
}

export function outlineUserPrompt(...args: [Parameters<typeof outlineUserPromptImpl>[0], (string | undefined)?]): string {
  const req = args[0];
  const userIntent = args[1];
  const st = (req ?? {}) as { story?: { genre?: string; story_template?: string; architecture?: string; length_type?: string } };
  const guide = st.story ? genreGuideFor(st.story.genre, st.story.story_template) : "";
  const archNote = archInstruction(st.story?.architecture);
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    outlineUserPromptImpl(req) +
    (guide ? "\n\n【故事模板 · 大纲结构指导】\n" + guide : "") +
    (archNote ? "\n\n" + archNote : "") +
    (userIntent ? "\n\n## 用户的想法与回答（最高优先级，必须优先采纳，不得违背）\n" + userIntent : "")
  );
}

/** 按架构追加输出约束：章节架构=单占位卷全量章节；卷/章=现规则 */
function archInstruction(arch?: string): string {
  if (arch === "flow") {
    return "## 架构要求（本项目为整篇架构，不分章）\n本项目不分卷不分章：请只输出故事级信息（core/world/structure_note/hooks/characters_note/extra），volumes 传空数组 []。";
  }
  if (arch === "chapters") {
    return "## 架构要求（本项目为单一章节架构，没有卷）\n忽略上面的分卷数量规则：volumes 只输出 1 个占位卷（vol_no:1、title:'全本'、不做章范围限制），把【全部章节】都放进该卷的 chapters 数组（章节数量按题材与剧情容量给全量章节大纲，一般 10–25 章，自行把握节奏；不要留空卷、不要分多卷）。";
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