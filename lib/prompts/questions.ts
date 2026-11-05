import { readSkill } from "../skills/skills.js";
import { genreGuideFor } from "../review/genres.js";
import type { StoryInput } from "../services/story.js";

/** 引导式提问：根据已填信息生成需要补充的问题 */
function questionsPromptImpl(story: StoryInput): string {
  const chars = Array.isArray(story.characters) && story.characters.length
    ? story.characters.map((c) => `${c.name ?? "?"}（${c.role ?? ""}）：${c.note ?? ""}`).join("；")
    : "（未提供）";
  const current = [
    `题材/类型：${story.genre || "未填"}`,
    `风格基调：${story.style || "未填"}`,
    `核心创意：${story.core_idea || "未填"}`,
    `主要人物：${chars}`,
    `故事结局：${story.ending || "未填"}`,
    `剧情梗概：${story.story_brief ? String(story.story_brief).slice(0, 80) + (story.story_brief.length > 80 ? "…" : "") : "未填"}`,
    `分卷想法：${story.volume_idea || "未填"}`
  ].join("\n");

  return `你是一位小说创作引导师。下面是一位作者新建故事时填写的信息：

${current}

## 你的任务
判断这份信息是否足够开始生成大纲。原则：
- 信息已足够（核心创意、人物、结局都有实质内容）→ 返回 questions: []（空数组），告诉用户可以直接生成大纲。
- 信息有缺漏或含糊 → 挑出**最关键的** 1–4 个问题（不要超过 4 个），用引导式提问补充。
  重点优先：题材/风格 > 核心创意 > 主要人物 > 故事结局。次要信息（如分卷想法、剧情梗概）没有就算了，不要追问（作者没想好剧情走向是常态，等大纲草稿出来再调整）；全书字数由作者在卷/章层按需规划，不要追问体量。
- 问题要具体、可回答（给选项或例子），不要泛泛问"你还想补充什么"。

## 输出格式（严格 JSON）
{
  "ready": true/false,
  "questions": [ { "field": "genre", "question": "具体问题（含示例选项）" } ],
  "note": "给作者的一句话反馈（准备好了则鼓励开始；没准备好则说明还差什么）"
}`;
}

export function questionsPrompt(...args: Parameters<typeof questionsPromptImpl>): ReturnType<typeof questionsPromptImpl> {
  const story = (args[0] ?? {}) as { genre?: string; story_template?: string };
  const guide = genreGuideFor(story.genre, story.story_template);
  return (
    readSkill("planner") +
    "\n\n### 本次任务\n" +
    questionsPromptImpl(...args) +
    (guide ? "\n\n【故事模板 · 大纲结构指导】\n" + guide : "")
  );
}
