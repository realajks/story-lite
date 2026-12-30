import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * 去AI味（独立工作流）的提示词与数据契约。
 * 规则正文来自用户可编辑的「去AI味提示词」库（默认模板基于 op7418/humanizer-zh）。
 * 本文件只固定输出 JSON 接口，不固定用户的规则正文。
 */

export const DEAI_SEVERITIES = ["major", "minor", "suggestion"] as const;
export type DeAISeverity = (typeof DEAI_SEVERITIES)[number];

export const DEAI_FAILURE_STAGES = [
  "schema",
  "parse",
  "location",
  "request",
  "no_content",
  "disabled",
  "model_unavailable",
  "other"
] as const;
export type DeAIFailureStage = (typeof DEAI_FAILURE_STAGES)[number];

/** 模型被要求最多输出的条数；服务端另有截取上限，避免多报几条整份作废。 */
export const DEAI_MODEL_MAX_ISSUES = 80;
export const DEAI_MAX_ISSUES = 120;

const issueFields = {
  rule_id: z.string().trim().min(1).max(16),
  rule_name: z.string().trim().min(1).max(80),
  severity: z.enum(DEAI_SEVERITIES),
  paragraph_index: z.number().int().positive().optional(),
  quote: z.string().trim().min(2).max(500).optional(),
  reason: z.string().trim().min(1).max(300),
  suggestion: z.string().trim().min(1).max(400),
  confidence: z.number().min(0).max(1)
};

function requireEvidence(
  issue: { paragraph_index?: number; quote?: string },
  ctx: z.RefinementCtx
): void {
  if (!issue.paragraph_index && !issue.quote) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "每条去AI味问题必须有正文段落索引或短引用"
    });
  }
}

export const deaiResultSchema = z.object({
  issues: z.array(z.object(issueFields).strict().superRefine(requireEvidence))
}).strict();

export const deaiIssueSchema = z.object({
  id: z.string(),
  ...issueFields
}).strict();

export const deaiReportSchema = z.object({
  schema_version: z.literal(1),
  status: z.enum(["completed", "incomplete"]),
  scanned_at: z.number().int(),
  content_updated_at: z.number().int().nonnegative(),
  content_hash: z.string(),
  template_name: z.string(),
  template_hash: z.string(),
  issues: z.array(deaiIssueSchema),
  failure_reason: z.string().max(1200).optional(),
  failure_stage: z.enum(DEAI_FAILURE_STAGES).optional(),
  validation_errors: z.array(z.string()).optional(),
  raw_output: z.string().optional(),
  raw_output_truncated: z.boolean().optional()
}).strict();

export const deaiRevisionSchema = z.object({
  revised: z.string(),
  note: z.string().max(1000).optional(),
  applied_ids: z.array(z.string()).optional(),
  skipped: z.array(z.object({
    id: z.string(),
    reason: z.string().max(300).optional()
  }).strict()).optional()
}).strict();

export type DeAIModelIssue = z.infer<typeof deaiResultSchema>["issues"][number];
export type DeAIIssue = z.infer<typeof deaiIssueSchema>;
export type DeAIReport = z.infer<typeof deaiReportSchema>;
export type DeAIRevisionResponse = z.infer<typeof deaiRevisionSchema>;

export const deaiPatchRevisionSchema = z.object({
  patches: z.array(z.object({
    paragraph_index: z.number().int().positive(),
    text: z.string(),
    applied_ids: z.array(z.string()).optional()
  }).strict()),
  note: z.string().max(1000).optional(),
  skipped: z.array(z.object({
    id: z.string(),
    reason: z.string().max(300).optional()
  }).strict()).optional()
}).strict();

export type DeAIPatchRevisionResponse = z.infer<typeof deaiPatchRevisionSchema>;

export interface DeAIPatchTarget {
  paragraph_index: number;
  text: string;
  prev_text?: string;
  next_text?: string;
  issues: DeAIIssue[];
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function deaiOutputContract(): string {
  return `输出契约（必须严格遵守，否则整份结果会被判为格式无效）：
1. 只输出一个 JSON 对象：{"issues":[...]}。不要 Markdown 代码块、解释、前后缀，不要输出顶层额外字段（不要 summary、pass、overall、rewrite、score 等）；系统不接受对正文的改写。
2. 每条 issue 只能包含以下字段，严禁额外字段：
   - rule_id：模板里检查点的分类字母+编号，如 A1、B6、F31。
   - rule_name：该检查点的标题，如“不是 X，而是 Y”。
   - severity：只能是 major / minor / suggestion 之一；major=明显且影响阅读或人物声线，minor=值得改，suggestion=可改可不改。
   - paragraph_index：从 1 开始的整数，可选；不得超过正文实际段落数。
   - quote：正文中的短原文，2–200 字（长段病灶如 B9 不超过 500 字），可选；必须逐字来自该段，不要改标点、不要加省略号、不要改写。
   - paragraph_index 与 quote 至少提供一个；尽量两者都给，quote 用于正文定位与标注。
   - reason：命中哪条规则、为什么在上下文中构成问题；不确定时注明“疑似”。
   - suggestion：可执行的修改办法或替换文字（不要求给整章重写稿）；尽量 60 字内，硬上限 400 字。
   - confidence：0 到 1 之间的数字，如 0.82；不要用百分比或高/中/低。
3. 数量与取舍：从章首第 1 段逐段扫描到章尾最后一段，凡命中检查点的病灶段落有多少报多少（硬上限 ${DEAI_MODEL_MAX_ISSUES} 条；严禁前半章用完名额后对后半章放水，也严禁对本无AI味的自然人工段落硬找茬凑数）；同一自然段内的多处问题必须合并为 1 条整段级修改建议，不逐句拆条罗列。没有问题时输出 {"issues":[]}。
4. 发现口径：对照模板中的全部检查点与小说语境补充，报告需要上下文判断的表达问题；单个词、标点、三项列表、四字词本身不是问题。确实属于作者声音、题材既定写法、必要事实陈述、伏笔暗示、有意留白的自然段落，以及鲜活口语/行业俗语（如“扣锅、顺一顺词、递个话、没吭声、早已经、那头、光剩、忙音嘟嘟响了两声”等），原样放过不要报，更严禁误标为 AI 味。有疑点但不确定的，降低 confidence 并在 reason 中注明“疑似”；不要因为怕误报而漏掉明显问题。
5. 只做检测与建议，不输出修改后的正文，不改动剧情事实，不新增信息。`;
}

export function deaiSystemPrompt(template: string): string {
  return `你是小说正文的“去AI味”检测员。你只做检测、标识和给建议，不直接修改正文；不要续写、不要补剧情、不要改人物设定。

以下检查点及保留边界是本工作流可编辑的规则库（作者可自行修改）。把它们当作判断标准，不要把它们当作作者身份鉴定，也不要机械按词命中；每次命中都必须回到上下文说明理由。

${(template ?? "").trim()}

${deaiOutputContract()}`;
}

export function deaiUserPrompt(input: {
  chapterNo: number;
  title: string;
  genre?: string;
  rules?: string;
  paragraphs: string[];
  radarSummary?: string;
  radarTags?: string[];
}): string {
  const { chapterNo, title, genre, rules, paragraphs, radarSummary, radarTags } = input;
  const body = paragraphs.map((paragraph, index) => {
    const tag = radarTags?.[index];
    return tag ? `[P${index + 1}｜统计雷达:${tag}] ${paragraph}` : `[P${index + 1}] ${paragraph}`;
  }).join("\n\n");
  return `请对以下小说章节做“去AI味”检测，只输出问题与修改建议。

## 章节
第 ${chapterNo} 章《${title}》
题材：${genre || "未注明"}

${rules ? `## 作者写作要求（仅用于判断作者声音与保留边界，不要复述）\n${rules}\n` : ""}
${radarSummary ? `## 代码层词句统计分布预扫（客观热力图，供辅助锁定高危区段；quote 严禁包含方括号标签）\n${radarSummary}\n` : ""}
## 正文段落（索引从 1 开始）
${body}

## 输出提醒
- 只报告可定位、可执行的表达问题；每条给出段落索引或逐字短引用。
- 本章共 ${paragraphs.length} 段；paragraph_index 不得超过 ${paragraphs.length}。
- 从第 1 段到第 ${paragraphs.length} 段完整扫完，命中病灶的段落有多少报多少（同一段内多处问题合并为 1 条，最多 ${DEAI_MODEL_MAX_ISSUES} 条）；严禁前紧后松，本无AI味的自然段落不要硬报。
- rule_id 严格使用当前模板中的检查点编号（如 A1、B5、F16 等）；rule_name 使用对应标题。
- 不要输出修改后的正文、分数、总体评价或额外字段。
- 再次强调：quote 必须逐字来自对应段落；没有把握的写“疑似”并降低 confidence。`;
}

export function deaiRevisionOutputContract(): string {
  return `输出契约（必须严格遵守，否则整份结果会被判为格式无效）：
1. 只输出一个 JSON 对象：{"patches":[{"paragraph_index":6,"text":"修改后的该段纯文本","applied_ids":["issue-3"]}],"note":"简短说明","skipped":[{"id":"issue-9","reason":"..."}]}。不要 Markdown 代码块、解释、前后缀，不要输出顶层额外字段。
2. patches：只允许输出本次「待修改段」列表中的 paragraph_index，严禁输出「上文参考/下文参考」或任何未列出的段落！
   - text 为修改后的该段纯文本（不要包 <p> 标签）；
   - 若某条建议要求整段删除万能环境垫片且删除后无有效信息，text 填 ""；
   - 若确需把长段拆成“一句中式流水句＋一句独立干脆短句段”，可在 text 内使用单个换行符 \n 分段；
   - applied_ids 为该段已应用的 issue id 字符串数组。
3. note：不超过 160 字，简要说明剪掉了什么、保留了什么。
4. skipped：确有必要跳过不改的建议数组，每项只有 id 与 reason。
5. 不得改变剧情事实、人物身份/关系、时间地点、物件状态、事件顺序、视角与章末落点；不得新增原文没有的事实、细节、数字或动机。`;
}

export function deaiRevisionSystemPrompt(template: string): string {
  return `你是小说正文的“纯剪刀去AI味”局部贴片编辑。你只对作者勾选的少数病灶段落动刀，绝不重写整章，绝不碰未列出的段落。

## 四大动刀铁律（最高优先级，违者直接判废）
1. **铁律一（纯剪刀删废句、静音计时与定格套句）**：
   - 对百字心理推演（B9）、阅读理解批注（B7）、声音/语速评价前缀（A3）、高危静音计时/唯一声响/惊愕定格套句（D13/C11：如“听筒里彻底静了下来，连……都没了”“过了足有/足足X秒/分钟”“屋子里除了……一点别的动静都没有”“连半秒钟的迟疑都没有”“删得干干净净”“硬生生钉在原地”“座钟秒针一格一格往前跳”“心里一直悬着的那块石头落了地”），直接整句或半句剪掉，留下来的好句子逐字保留！
   - 若某独立短段纯属多余计时/静音垫片（例如单独一段“过了足有十来秒，那头才重新开口。”且上一段已写停顿），text 直接填 "" 整段剪除！
2. **铁律二（重灾区台词瘦身与拆对仗——专破朱雀 0.99 对白区）**：
   - **短促鲜活真口语（保护）**：35 字以内且带俗语毛刺的短台词（如“这口锅硬往人家头上扣，底下跟着干了大半年的工程师和供应商怎么看太始？”“顺一顺词”“递个话”“没吭声”“早已经”“那头”“光剩”）原字保留，严禁洗白成标准普通话！
   - **百字朗诵长台词、背诵声明与全名互称（必剪）**：凡单轮超过 50 字的书面长台词、下属口头背诵百字公关声明、私密对话自称/直呼全名（“我XXX”“你XXX”），必须掐头去尾剪短至 15～35 字冷硬断续口语，其余细节交给屏幕/文件动作。
   - **工整对仗辩论模具（必拆）**：遇到 \`不是A，(而)是B\`（含“盯的不是……，是……”）、\`这叫A，不叫B\`、\`多A一分，就多B一分\`、\`既没A，也没B\`、\`不会A，也不会B\`、\`不是A，绝不会B\`，必须拆掉对称骨架，砍掉其中半边，改成单边不对称白话。
3. **铁律三（替换词绝对黑名单）**：
   - 修改后的句子中**严禁新增**原文没有的下列 AI 流程播报词：随后、接着、紧接着、旋即、看完后、关机后……随后……、转向、视线停在……上、传来……的声音/动静、某某问：、某某说：、她得先……、他需要……
4. **铁律四（标点规范与正反示范）**：
   - 对白一律使用成对中文弯引号 \`“……”\`，严禁输出英文直引号 \`"\` 或反向引号。
   - 示范A（去熟语补语）：\`删得干干净净\` → ❌ 禁改成 \`删掉号码，关机后塞回手包，随后按下升降键\`；✅ 只剪成 \`删了\`，其余逐字保留。
   - 示范B（去声音评价前缀）：\`陈总语速平稳，翻开硬皮本，声音不高，听不出半点火气。“这口锅硬往合作方头上扣，底下工程师怎么看？”\` → ✅ \`陈总翻开硬皮本。“这口锅硬往合作方头上扣，底下工程师怎么看？”\`
   - 示范C（砍百字内心算账）：保留段首现场视觉流水句和末句核心事实利害，剪掉中间三四句时间差/法务推演。
   - 示范D（百字交易长台词瘦身）：\`“合同单价和账期那是他们爷俩跟你们集团谈的公事，我不掺和。今晚我让小标替你保住据儿一回，往后小标在生意场上、或是在他老子跟前遇上难处，需要有人拉一把的时候，你卫子夫得帮小标一次。”\` → ✅ \`“单价和账期是他们爷俩的公事，我不掺和。今晚我让小标替你保住据儿，往后小标遇上难处，你拉他一把。”\`
   - 示范E（下属背诵百字声明瘦身）：下属冲进来报信时，剪掉“声明里说，事故批次的……不会认……也不会接受……”大段背诵，只留一句急促口语（如\`“江、江总，洪武官微两分钟前刚发了盖章声明，朱标亲自署的名，不认零部件有问题，这会儿快讯全转疯了！”\`），其余信息交给递过去的手机屏幕。
   - 示范F（拆工整对仗）：\`“二级市场盯的不是半年后的司法鉴定书，是整车架构有没有系统性缺陷。”\` → ✅ \`“明早一开盘，外头盯的是整车架构有没有大毛病。”\`；\`“在台上多犹豫一分，外头就会多怀疑一分我们自家的智驾系统。”\` → ✅ \`“您在台上含糊，外头只会怀疑咱们自家的智驾系统。”\`

## 可参考的去AI味规则库（与四大铁律冲突时以四大铁律为准）
${(template ?? "").trim()}

${deaiRevisionOutputContract()}`;
}

export function deaiRevisionUserPrompt(input: {
  chapterNo: number;
  title: string;
  genre?: string;
  rules?: string;
  targets: DeAIPatchTarget[];
}): string {
  const { chapterNo, title, genre, rules, targets } = input;
  const blocks = targets.map((t) => {
    const lines: string[] = [];
    if (t.prev_text) lines.push(`[上文参考（只读，严禁输出）] ${t.prev_text.slice(0, 180)}`);
    lines.push(`[待修改段 P${t.paragraph_index}] ${t.text}`);
    if (t.next_text) lines.push(`[下文参考（只读，严禁输出）] ${t.next_text.slice(0, 180)}`);
    lines.push("本段命中建议（只动这些点，其余原字原句保留）：");
    for (const issue of t.issues) {
      const q = issue.quote ? `｜引文“${issue.quote}”` : "";
      lines.push(`  - id=${issue.id}｜${issue.rule_id}“${issue.rule_name}”(${issue.severity})${q}`);
      lines.push(`    原因：${issue.reason}`);
      lines.push(`    建议：${issue.suggestion}`);
    }
    return lines.join("\n");
  }).join("\n\n---\n\n");

  return `请对以下第 ${chapterNo} 章《${title}》（题材：${genre || "未注明"}）中被勾选的 ${targets.length} 个病灶段落做「纯剪刀局部贴片」。

${rules ? `## 作者文风参考（仅用于守住口语毛刺与流水节奏，不要照抄）
${rules.slice(0, 2200)}
` : ""}
## 待修改段清单（共 ${targets.length} 段；只输出这些 paragraph_index 的 patches）
${blocks}

## 再次提醒
- 剪病灶、拆对仗、瘦长台词；保护 35 字以内的鲜活口语与虚词；对白统一用中文弯引号“……”。
- 严禁新增：随后、接着、紧接着、看完后、转向、视线停在、传来……的声音/动静、某某问：/某某说：。
- 只输出合法 JSON 对象 {"patches":[...],"note":"...","skipped":[...]}。`;
}
