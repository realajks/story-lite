import { readSkill } from "../skills/skills.js";
import { genreGuideFor } from "../review/genres.js";
import { storyBrief } from "./outline.js";
import type { StoryInput } from "../services/story.js";

/**
 * 卷总纲（treatment）生成：整个项目的质量地基。
 * 与章纲/细纲不同，这里要求"把整卷戏一场一场讲清楚"：事件链、动机、信息差、代价、收束。
 * 一次只生成一卷（多卷合并会被推理模型在 token 上限内截断，实测确认）。
 */

export interface SynopsisBeat {
  seq: number;
  /** 事件短名（6–10 字） */
  title: string;
  /** 主要发起/受影响人物 */
  actors?: string[];
  /** 一句话事件 */
  event: string;
  /** 改变了什么（局面/关系/力量对比） */
  turn?: string;
  /** 谁的什么代价 */
  cost?: string;
  /** 建议落在第几章（仅参考，章纲可调整） */
  chapter_hint?: number;
}

export interface VolumeBrief {
  vol_no: number;
  title: string;
  theme: string;
  summary: string;
}

export interface VolumeSynopsisContext {
  story: StoryInput;
  volume: {
    vol_no: number;
    title: string;
    theme: string;
    summary: string;
    chapter_from: number;
    chapter_to: number;
    plannedChapters?: number;
    chapterWordTarget?: number;
    volumeWordTarget?: number;
    isFirst: boolean;
    isLast: boolean;
  };
  allVolumes: VolumeBrief[];
  prevVolume?: VolumeBrief | null;
  nextVolume?: VolumeBrief | null;
  /** 上一卷已定稿章的剧情要旨（lockedDigestBlock 等） */
  prevWritten?: string;
  /** 本卷已有章纲（重生成总纲时以既成事实为准） */
  existingChapters?: { chapter_no: number; title: string; summary: string; attributes?: string[] }[];
  /** 本卷已定稿章的剧情要旨 */
  lockedBlock?: string;
  /** 卷级灵感便签 */
  volumeNotes?: string;
  /** 人物档案（服务层注入） */
  castBlock?: string;
  /** 故事线（服务层注入） */
  storylineBlock?: string;
  userIntent?: string;
  detailLevel?: "standard" | "detailed";
}

export function volumeSynopsisSystemPrompt(): string {
  return `你是资深长篇小说/剧集的「卷级剧情策划」，负责在动笔之前写出本卷的详细剧情梗概（treatment）——这是全书质量的地基：后续的章纲、细纲、正文都严格以它为依据展开。

你只写本卷的剧情梗概：不写章节标题清单、不写章纲、不写正文、不写对白。
你写的梗概要让作者读完就能看见整卷戏是怎么一场一场发生、每个人为什么这么做、付出了什么代价、最后局面变成什么样。`;
}

const LENGTH_GUIDE: Record<string, string> = {
  standard: "1200–1800 字",
  detailed: "2000–3500 字（剧情复杂可到 4000）"
};

export function volumeSynopsisUserPrompt(ctx: VolumeSynopsisContext): string {
  const { story, volume, allVolumes, prevVolume, nextVolume } = ctx;
  const level = ctx.detailLevel === "standard" ? "standard" : "detailed";
  const lines: string[] = [];

  lines.push(`# 一、故事设定（最高优先级，不得违背）
${storyBrief(story)}

# 二、全书结构
${allVolumes
    .map((v) => {
      const mark = v.vol_no === volume.vol_no ? "  ← 本次要写的卷" : "";
      const s = (v.summary || "").trim();
      return `- 第${v.vol_no}卷《${v.title || "未命名"}》｜主题：${v.theme || "（未标注）"}${mark}\n  现有总纲（${s.length}字）：${s || "（空）"}`;
    })
    .join("\n")}

# 三、本次任务
为【第 ${volume.vol_no} 卷《${volume.title || "未命名"}》】写一份详细卷总纲。
- 本卷计划 ${volume.plannedChapters ?? "（未定）"} 章，每章约 ${volume.chapterWordTarget ?? 3000} 字${volume.volumeWordTarget ? `，本卷总字数约 ${volume.volumeWordTarget} 字` : ""}。
- ${volume.isFirst
    ? "本卷是全书第一卷：开篇要紧凑、信息量大，尽快把主角处境、核心矛盾与最大阻碍亮出来。"
    : "本卷是后续卷：开篇必须承接上一卷的既成事实，卷内完成一个完整故事（起承转合闭环）。"}
- ${volume.isLast
    ? "本卷是全书最后一卷：卷末必须收束全书主线与核心立意，主要人物的结局要有落点，不要烂尾或开放式悬空（除非作者明确要求）。"
    : "卷末把全局推到下一卷的起点，并留 2–3 个具体钩子。"}
- 本卷主题（作者已定，可微调措辞但不得改变方向）：${volume.theme || "（未标注）"}`);

  if (prevVolume) {
    lines.push(`
# 四、上一卷（衔接起点）
第 ${prevVolume.vol_no} 卷《${prevVolume.title}》主题：${prevVolume.theme}
梗概：${prevVolume.summary || "（无）"}`);
  }
  if (ctx.prevWritten && ctx.prevWritten.trim()) {
    lines.push(`
## 上一卷已写定的内容（硬约束，不得改写、不得与之冲突）
${ctx.prevWritten.trim()}`);
  }
  if (nextVolume) {
    lines.push(`
# 五、下一卷（只用于留钩子；不得提前引爆）
第 ${nextVolume.vol_no} 卷《${nextVolume.title}》主题：${nextVolume.theme}
梗概：${nextVolume.summary || "（无）"}`);
  }

  if (ctx.existingChapters?.length) {
    lines.push(`
# 六、本卷已有章纲（既成事实）
本卷已有 ${ctx.existingChapters.length} 章。请以这些章概要为准整理/细化总纲，**不得改变已发生的关键事实**（除非作者在下方补充想法里明确要求改写）：
${ctx.existingChapters
      .map((c) => `- 第${c.chapter_no}章《${c.title}》${c.attributes?.length ? `[${c.attributes.join("、")}]` : ""}：${c.summary}`)
      .join("\n")}`);
  }
  if (ctx.lockedBlock && ctx.lockedBlock.trim()) {
    lines.push(`
## 本卷已定稿内容（硬约束）
${ctx.lockedBlock.trim()}`);
  }
  if (ctx.volumeNotes && ctx.volumeNotes.trim()) {
    lines.push(`
# 七、作者关于本卷的灵感便签（尽量采纳融合，不要丢弃）
${ctx.volumeNotes.trim()}`);
  }

  lines.push(`
# 八、卷总纲质量标准（逐条必须满足，达不到即为不合格）

## A. 必须写到的四层内容
1. 局势起点：本卷开场时，各方（主要势力/家族/公司/阵营）各处在什么位置、各自手里有哪些筹码、上一卷留下了哪些伤口与定时炸弹。
2. 事件链（主体，占全篇 70% 以上）：按时间顺序写 8–15 个「改变局面」的事件。每个事件必须交代：
   - 谁发起（用姓名）；
   - 他想要什么（具体诉求：一个位置、一笔钱、一份证据、一个人的安全、一次表态）；
   - 他怎么做（具体手段：条款、交易、舆论、审计、人事、诉讼、供应链；禁止"一番运作/一番博弈"带过）；
   - 对手如何应对（不能束手就擒，要有反制）；
   - 代价（谁失去什么；主角方必须付出真实代价）；
   - 后果（局面如何变化、谁被逼到墙角、下一个事件因此被逼出来）。
3. 动机与算计：每个主要人物在本卷的独立目标、筹码、底线、可能的误判。至少写透两处「信息差」——谁不知道什么、谁知道却装不知道、谁在什么时刻知道了、知道后改了什么动作。
4. 收束与交接：卷末各方的新处境（谁上位、谁出局、谁埋下反噬的种子）；结尾留 2–3 个具体钩子${volume.isLast ? "（末卷改为收束全书：主要人物的归宿与核心立意的落点）" : "，指向下一卷已确定的方向"}。

## B. 硬性禁止
- 禁止"经过一番调查/斗争/博弈/较量，终于……"这类跳过过程的概述；每一段都要有具体动作和具体后果。
- 禁止无代价通关：主角每一次得手都要换来某种失去（把柄、人情、盟友、名声、亲人的安全）。
- 禁止反派降智：对手每一步都要有他自己的利益逻辑，落败必须源于具体的信息差、资源差或判断失误，不能靠主角光环。
- 禁止用巧合推动关键转折；每个转折必须由前文写过的人的决定或信息导致。
- 禁止提前使用${nextVolume ? "下一卷" : "后续"}的核心事件与关键揭底；本卷只能铺垫，不能引爆。
- 禁止写成章纲：不要列章节标题、不要标"第几章发生什么"、不要写对白、不要写大段心理描写。

## C. 具体性要求
- 人名、公司名、职位、金额、股比、时间、条款尽量具体（例："以 4.2% 的股权换一次董事会否决权的豁免"优于"以利益交换换取支持"）。
- 每笔关键交易写清"换什么"：A 给 B 什么、B 给 A 什么、何时兑现、谁担保、违约怎么办。
- 历史原型只是人物底色，情节必须按现代/本作的现实逻辑落地（依题材而定：商业、司法、行政、宗门、军政等都要有可执行的手段）。
- 同一人物/机构全篇使用统一称呼（首次出现可"姓名（职务）"，之后只用姓名），不得混用。

## D. 长度与文风
- ${LENGTH_GUIDE[level]}，低于 ${level === "standard" ? 1000 : 1800} 字视为不合格。段落 6–10 段，段间空行。
- 叙述性说明文，信息密度高，句子克制；不用"本章""接下来""读者"等词。

## E. 输出前自检（默答，不写进输出）
- 本卷核心目标是什么？最大阻碍是谁？
- 三次升级分别是什么（小麻烦 → 实际代价 → 核心目标危机）？
- 哪个节点的因果链最弱？补强它。
- 删掉任意一段，后面的剧情是否还成立？若成立，这段就是水，删掉或重写。
- 卷末局面与卷首相比，具体改变了哪三样东西？`);

  if (ctx.castBlock && ctx.castBlock.trim()) {
    lines.push(`
# 九、主要人物档案（规划参考，人物行为必须贴合设定）
${ctx.castBlock.trim()}`);
  }
  if (ctx.storylineBlock && ctx.storylineBlock.trim()) {
    lines.push(`
# 十、故事线（本卷必须推进的线）
${ctx.storylineBlock.trim()}`);
  }
  if (ctx.userIntent && ctx.userIntent.trim()) {
    lines.push(`
# 十一、作者本次的补充想法（最高优先级，必须优先采纳，不得违背）
${ctx.userIntent.trim()}`);
  }

  lines.push(`
# 输出格式（严格 JSON，不要输出其他内容）
{
  "theme": "卷主题（一句话，可在作者原意上微调措辞）",
  "synopsis": "详细卷总纲正文（纯文本，6–10 段，段间用 \\n\\n 分隔；${LENGTH_GUIDE[level]}）",
  "beats": [
    {"seq": 1, "title": "事件短名（6–10 字）", "actors": ["姓名"], "event": "一句话事件", "turn": "改变了什么", "cost": "谁的什么代价", "chapter_hint": 1}
  ]
}
beats 输出 8–15 条，覆盖本卷所有「改变局面」的事件（供后续章纲逐条覆盖校验）。`);

  return lines.join("\n\n");
}

export function volumeSynopsisPrompt(ctx: VolumeSynopsisContext): string {
  const guide = genreGuideFor(ctx.story.genre, ctx.story.story_template);
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    volumeSynopsisUserPrompt(ctx) +
    (guide ? "\n\n【故事模板 · 卷结构指导】\n" + guide : "")
  );
}
