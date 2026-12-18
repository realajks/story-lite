import type { ChapterPlan } from "../services/outline.js";
import type { ChapterBrief } from "../services/detail.js";
import type { Storyboard } from "../services/storyboard.js";
import { loadSkillTemplate } from "../skills/skills.js";

export interface WriterPlanInput {
  chapterNo: number;
  title: string;
  /** 故事标题/题材，供 writer.md 的章首信息使用 */
  storyTitle?: string;
  genre?: string;
  /** 全书设定与红线（最高优先级） */
  storyNotes?: string;
  pov?: string;
  /** 章级读者情绪目标（与冲突强度分开） */
  readerEmotion?: string;
  emotionLevel?: number;
  emotionArc?: string;
  /** 旧版 ChapterBrief（兼容）；新 Storyboard 另行优先注入 */
  brief?: ChapterBrief | null;
  /** 新分镜细纲（若存在，优先于旧 ChapterBrief 作为场景/情绪/事件组织依据） */
  storyboard?: Storyboard | null;
  targetWords: number;
  /** 主成章用 writer，定向扩写用 expander */
  skill?: "writer" | "expander";
  /** 扩写时的现有正文；非扩写为空 */
  existing?: string;
  currentWords?: number;
  plan: ChapterPlan;
  volumeSlice: string;
  prevTail: string;
  cast: string;
  rules: string;
  /** 写作要求里「分镜标签写作要求」的 tag -> 写法 */
  tagRules?: Record<string, string>;
  instruction?: string;
}

function section(title: string, body?: string): string {
  const text = (body ?? "").trim();
  return text ? `【${title}】\n${text}` : "";
}

function storyboardBriefSection(sb: Storyboard, tagRules?: Record<string, string>): string {
  const lines: string[] = [`分镜状态：${sb.status === "confirmed" ? "已确认" : "草稿"}`];
  if (sb.frame.pov_plan) lines.push(`全章 POV 方案：${sb.frame.pov_plan}`);
  if (sb.frame.storylines_progress?.length) {
    lines.push(`故事线进展：${sb.frame.storylines_progress.map((x) => `${x.line_id}：${x.summary}`).join("；")}`);
  }
  const cross = sb.frame.cross_chapter;
  if (cross?.from_prev || cross?.to_next || cross?.note) {
    const parts = [
      cross.from_prev ? `承接上一章：${cross.from_prev}` : "",
      cross.to_next ? "有内容跨到下一章" : "",
      cross.note || ""
    ].filter(Boolean);
    lines.push(`跨章：${parts.join("；")}`);
  }
  if (sb.frame.notes) lines.push(`章级备注：${sb.frame.notes}`);
  lines.push("分镜（正文按这些场景组织；信息揭露、价值变化、落点与字数预算按镜下执行）：");
  for (const s of sb.shots) {
    const whereTime = [s.where, s.time].filter(Boolean).join(" · ");
    lines.push(`镜${s.seq}《${s.title}》${whereTime ? `｜${whereTime}` : ""}${s.word_budget > 0 ? `｜预算约 ${s.word_budget} 字` : ""}`);
    lines.push(`  视角：${s.pov || "未定"}；在场：${s.cast.map((c) => `${c.name}${c.purpose ? `（${c.purpose}）` : ""}`).join("、") || "—"}`);
    if (s.conflict_action) lines.push(`  冲突动作：${s.conflict_action}`);
    if (s.reveals.length) {
      lines.push(`  信息揭露：${s.reveals.map((r) => `${r.fact}（${r.reader_knows ? "读者知" : "读者未知"}${r.known_by.length ? `；角色知：${r.known_by.join("、")}` : ""}${r.misled_by.length ? `；误信：${r.misled_by.join("、")}` : ""}）`).join("；")}`);
    }
    if (s.value.from || s.value.to) lines.push(`  价值变化：${s.value.from} → ${s.value.to}`);
    if (s.end_beat.text) lines.push(`  落点：${s.end_beat.text}（${s.end_beat.type}${s.end_beat.is_chapter_hook ? "；章末钩子" : ""}）`);
    const tagRule = tagRules?.[s.end_beat.type];
    if (tagRule) lines.push(`  标签写法要求（${s.end_beat.type}）：${tagRule.replace(/\n+/g, " ")}`);
    if (s.transition_from_prev) lines.push(`  承接上一镜：${s.transition_from_prev}`);
    if (s.forbidden.length) lines.push(`  禁写：${s.forbidden.join("；")}`);
    if (s.props.length) lines.push(`  物件/声音：${s.props.join("、")}`);
    if (s.supplements.length) lines.push(`  补充细节：${s.supplements.map((x) => `[${x.kind === "plot" ? "剧情补" : "质感补"}]${x.text}${x.confirmed ? "" : "（待确认）"}`).join("；")}`);
    if (s.lines.length) lines.push(`  故事线：${s.lines.join("、")}`);
    if (s.foreshadow?.setup || s.foreshadow?.note || s.foreshadow?.resolves?.length) {
      lines.push(`  伏笔：${[s.foreshadow.setup ? `埋设「${s.foreshadow.setup}」` : "", s.foreshadow.note || "", s.foreshadow.resolves?.length ? `回收 ${s.foreshadow.resolves.join("、")}` : ""].filter(Boolean).join("；")}`);
    }
    if (s.carries_to_next) lines.push("  标记：动作/悬念延续到下一章");
  }
  return section("分镜细纲（按镜组织场景、冲突动作、信息揭露、价值变化与落点；正文按镜下执行）", lines.join("\n"));
}

export function writerPlanPrompt(input: WriterPlanInput): string {
  const p = input.plan;
  const chapterHeader = [
    `【本章】第${input.chapterNo}章《${input.title || "未命名"}》` +
      (input.storyTitle ? `｜故事《${input.storyTitle}》` : "") +
      (input.genre ? `｜题材：${input.genre}` : ""),
    `目标约 ${input.targetWords} 字｜视角：${input.pov || p.pov || "按章纲"}`
  ].join("\n");

  const emotionSection =
    input.readerEmotion || input.emotionLevel || input.emotionArc
      ? section(
          "本章读者情绪目标",
          `${input.readerEmotion ? `主情绪：${input.readerEmotion}` : ""}` +
            `${input.emotionLevel ? `；强度：${input.emotionLevel}/10` : ""}` +
            `${input.emotionArc ? `；走向：${input.emotionArc}` : ""}。` +
            `用动作、选择、对白和留白让读者走到这个感受，不要直接宣布情绪；情绪目标服务于剧情与分镜，不得为了煽情违背事件因果。`
        )
      : "";

  const storyNotesSection = section(
    "全书设定与红线（最高优先级，任何情节都不得违背）",
    input.storyNotes ?? ""
  );
  const volumeSection = section("卷纲切片（背景，仅供理解处境；不要照抄原句）", input.volumeSlice ?? "");

  const briefLines: string[] = [];
  const brief = input.brief;
  if (brief) {
    if (brief.logline) briefLines.push(`本章一句话：${brief.logline}`);
    if (brief.tone) briefLines.push(`核心基调：${brief.tone}`);
    if (brief.pov) briefLines.push(`视角方案：${brief.pov}`);
    if (brief.entry) briefLines.push(`叙事切口：${brief.entry}`);
    if (brief.emotional_task) briefLines.push(`情绪任务：${brief.emotional_task}`);
    if (brief.intensity_curve?.length) briefLines.push(`强度走向参考：${brief.intensity_curve.join(" → ")}（用于节奏起伏，不是逐拍打分）`);
    if (brief.card) {
      const c = brief.card;
      briefLines.push(`策划卡：功能=${c.role}；即时目标=${c.goal}；价值变化=${c.value.from} → ${c.value.to}`);
      if (c.stakes?.personal || c.stakes?.relational || c.stakes?.mainline) {
        briefLines.push(`赌注：${[c.stakes.personal, c.stakes.relational, c.stakes.mainline].filter(Boolean).join("；")}`);
      }
      if (c.opening_hook?.text) briefLines.push(`开篇钩子：${c.opening_hook.text}`);
      if (c.payoff?.length) briefLines.push(`读者回报：${c.payoff.join("；")}`);
      if (c.ending?.text) briefLines.push(`结尾落点：${c.ending.text}`);
      if (c.info_mode) briefLines.push(`信息差：${c.info_mode}`);
      if (c.midpoint) briefLines.push(`中点反转：${c.midpoint}`);
    }
    if (!input.storyboard && brief.scenes?.length) {
      briefLines.push("场次（控制空间、节奏和状态变化；事件细节以事件表为准）：");
      for (const scene of brief.scenes) {
        const where = [scene.location, scene.time].filter(Boolean).join(" · ");
        briefLines.push(`场${scene.seq}「${scene.name}」${scene.mode === "summary" ? "（压缩带过）" : "（展开呈现）"}${where ? `｜${where}` : ""}`);
        if (scene.cast.length) briefLines.push(`  在场：${scene.cast.join("、")}${scene.pov ? `；视角：${scene.pov}` : ""}`);
        else if (scene.pov) briefLines.push(`  视角：${scene.pov}`);
        if (scene.spine) briefLines.push(`  戏眼：${scene.spine}`);
        if (scene.entrance) briefLines.push(`  入场：${scene.entrance}`);
        if (scene.anchors.length) briefLines.push(`  锚点：${scene.anchors.join("；")}`);
        if (scene.emotion) briefLines.push(`  情绪变化：${scene.emotion}`);
        if (scene.transition_from_prev) briefLines.push(`  承接上一场：${scene.transition_from_prev}`);
        if (scene.exit) briefLines.push(`  出场状态/画面：${scene.exit}`);
      }
    }
    if (brief.cast?.length) briefLines.push(`人物本章状态：${brief.cast.map((c) => `${c.name}：${c.state}${c.want ? `；诉求=${c.want}` : ""}${c.style ? `；表达特征=${c.style}` : ""}`).join(" / ")}`);
    if (brief.must_include?.length) briefLines.push(`必须写到：${brief.must_include.join("；")}`);
    if (brief.forbidden?.length) briefLines.push(`禁止：${brief.forbidden.join("；")}`);
    if (brief.ending_image) briefLines.push(`结尾定格：${brief.ending_image}`);
    if (brief.expansion) briefLines.push(`展开重点：${brief.expansion}`);
  }
  const briefSection = input.storyboard
    ? storyboardBriefSection(input.storyboard, input.tagRules)
    : section("分镜细纲（场景组织与情绪落点；与下方事件表配合执行）", briefLines.join("\n"));

  const planLines: string[] = [section(input.storyboard ? "本章概要" : "本章章纲", p.summary)];
  if (!input.storyboard) {
    const spine = [
      p.turn ? `局面：${p.turn}` : "",
      p.cost ? `代价：${p.cost}` : "",
      p.hook ? `章末落点：${p.hook}` : "",
      p.info_gap ? `信息差：${p.info_gap}` : ""
    ].filter(Boolean);
    if (spine.length) planLines.push(section("三句骨架", spine.join("\n")));
    const stakes = [
      p.stakes?.personal ? `个人：${p.stakes.personal}` : "",
      p.stakes?.relational ? `关系：${p.stakes.relational}` : "",
      p.stakes?.mainline ? `主线：${p.stakes.mainline}` : ""
    ].filter(Boolean);
    if (stakes.length) planLines.push(section("赌注（谁在赌什么）", stakes.join("\n")));
    if (p.props?.length) planLines.push(section("本章必用物件/声音（必须出现并被使用或改变）", p.props.join("、")));
  }

  const events = p.events.map((e, i) => {
    const meta = [
      `[${e.weight}]`,
      e.function ? `功能：${e.function}` : "",
      e.intensity ? `强度：${e.intensity}` : "",
      e.act ? `第${e.act}幕` : "",
      e.mode ? `写法：${e.mode}` : "",
      e.where ? `地点：${e.where}` : "",
      e.who?.length ? `在场：${e.who.join("、")}` : "",
      e.pov ? `视角：${e.pov}` : "",
      e.goal ? `目标：${e.goal}` : "",
      e.obstacle ? `阻挡：${e.obstacle}` : "",
      e.cost ? `代价：${e.cost}` : "",
      e.props?.length ? `物件：${e.props.join("、")}` : "",
      e.payoff ? `读者回报：${e.payoff}` : "",
      e.midpoint ? "中点反转" : ""
    ].filter(Boolean).join("｜");
    return `${i + 1}. ${e.what}（${meta}）`;
  });

  const vars: Record<string, string> = {
    chapter_header: chapterHeader,
    emotion_section: emotionSection,
    story_notes_section: storyNotesSection,
    volume_section: volumeSection,
    brief_section: briefSection,
    plan_section: planLines.filter(Boolean).join("\n\n"),
    events_section: section("本章事件表（全部必须发生；按场写，不要按事件顺序报幕）", events.join("\n")),
    prev_tail_section: section("上一章结尾（衔接用，不要复述）", input.prevTail ?? ""),
    cast_section: section(
      "本章人物 DNA 与近期状态（对白/动作必须贴合各自语言指纹与压力反应）",
      input.cast ?? ""
    ),
    style_section: section("写作要求（故事相关；先读范例，按语感写）", input.rules ?? ""),
    existing_section: input.existing?.trim()
      ? section("现有稿（保留事实，在此基础上补足并输出完整新稿）", input.existing)
      : "",
    instruction_section: section("作者额外要求", input.instruction ?? ""),
    target_words: String(input.targetWords),
    target_min_words: String(Math.ceil(Math.max(100, input.targetWords) * 0.9)),
    current_words: String(input.currentWords ?? 0)
  };
  return loadSkillTemplate(input.skill ?? "writer", vars);
}
