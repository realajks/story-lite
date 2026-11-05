# story-tool · 项目交接工作文档（给接手的新会话）

> 写于：2026-09-02（原会话上下文将满，本文件供新对话零基础接手：继续开发 / 修改 / 排障）
> 交接原则：**先读本文件 + /workspace/CONTAINER_LOG.md（权威改动日志）**，再动手；对用户设备/NAS 的任何修改**必须先征得用户明确同意**（用户强调过多次，红线）。

---

## 0. 一句话 + 状态速览

story-tool = 用户群晖 NAS 上的 **AI 辅助写小说系统**（规划→成文→文风审查→润色→风格学习），Next.js 全栈重写，数据全在本机文件。
- 部署：群晖**卷4** `/volume4/docker/story-tool`，容器 `story-tool`，**内网 :7888**
- 代码：`/workspace/story-tool`（本地开发）；NAS 上有一份源码副本（改动需走部署管线）
- 当前状态（2026-09-04）：M1–M5 全链路 + 卷/章 v0.1 布局 + 便签三级 + Skill 外置 + 三层文风库 v1 + **流式成章（清空重写语义）** + **本地 AI 提供方（自动发现模型）** + 文风「差异检测/总库→故事覆盖/故事级 ✏️ 编辑」+ **⚡破除限制（全局注入）与顶部指示灯** + 便签「删除仅归档」/弹窗「仅按钮关闭」均已部署；「98公牛」= 4 卷骨架（0 章）演示故事，**用户要求保持干净**
- 模型链路：**本地 LM Studio（192.168.1.228:1234，`lms server start --bind 0.0.0.0` 开局域网）已实测跑通流式成章**；云端各 Key 以设置页当前 config 为准
- 用户正逐项打磨体验（界面去冗余、交互语义明确化…），会持续提需求

## 1. 关键约定（务必遵守）

1. **动手前必须征得用户明确同意**——用户只提问/描述时，先答方案，等"开工/做吧"再改（曾被连续批评两次）
2. 群晖所有 Docker 项目都在**卷4**（/volume4），不是卷1
3. NAS 操作走 `ssh nas`（密钥登录，别名已配）；**NAS 无 sftp**：传文件用 `cat 文件 | ssh nas "cat > 路径"` 或 tar 管道；scp 会失败
4. NAS 上 docker 命令：`/usr/local/bin/docker`
5. 容器生存红线（见记忆/长期记忆）：不动运行中的 DSH、不删不认识文件、改动留痕 CONTAINER_LOG.md
6. 一切改动记入 `/workspace/CONTAINER_LOG.md`（做了什么/为什么/怎么恢复）

## 2. 技术架构速记

- Next.js 15.5.25（App Router + TS + zod），pnpm；**无原生依赖**（不用 better-sqlite3）
- 数据层 = **文件 JSON**（`lib/services/storage.ts` 原子写+chmod600；一个故事一个文件夹）
- API：`app/api/**` 30+ Route Handler（手写，非 express）
- 前端 SPA：`spa/`（原 story-outliner web 搬入，hash 路由），入口 `app/page.tsx` 客户端挂载守卫
- 提示词/Skill：`data/skills/*.md`（可编辑热加载），`data/styles/` 三层文风（见 §5）
- 镜像：`Dockerfile`（node:22-alpine 多阶段 standalone；**须 COPY seeds 与 public**）

## 3. 部署 / 验证管线（改完必走）

```bash
cd /workspace/story-tool
pnpm build                                   # 编译+类型检查（卡 60s 超时可能是负载，重跑）
tar czf - --exclude=node_modules --exclude=.next --exclude=data --exclude=.git . | \
  ssh nas "cd /volume4/docker/story-tool && tar xzf -"
ssh nas "cd /volume4/docker/story-tool && /usr/local/bin/docker compose up -d --build"
ssh nas "curl -s http://127.0.0.1:7888/api/health"        # 验证
```
- 本地联调：`HOSTNAME=127.0.0.1 PORT=7889 DATA_DIR=/tmp/xxx node .next/standalone/server.js`（注意 standalone 要显式 HOSTNAME）
- 数据备份先行：`ssh nas "cp -r /volume4/docker/story-tool/data data-backup-$(date +%Y%m%d-%H%M%S)"`（最近备份 data-backup-20260904-24xxxx；**改数据/部署前必做**）
- 日志：`ssh nas "/usr/local/bin/docker logs --tail 50 story-tool"`
- 验证：`ssh nas "python3 -c \"import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:7888/',timeout=15).status)\""`（容器刚 Started 头几秒会 Connection reset，属启动期，稍等重试）

## 4. 踩坑清单（都真实发生过）

| 坑 | 解决 |
|---|---|
| webpack 不认 `.js` import（移植代码） | next.config 加 `extensionAlias: {'.js': ['.ts','.js']}` |
| Next15 `params` 是 Promise | 路由里 `await params` |
| 客户端组件访问 window 崩 | `app/page.tsx` 挂载守卫 + ErrorBoundary；保留 error.tsx/global-error.tsx |
| 详情 API 漏 questions 字段致整页崩 | 前端依赖字段必须与路由对齐；可选数组一律 `?? []` |
| settings PUT 浅合并误删 Key | providers 用字段级深合并（mergeProviders） |
| pnpm11 拦截原生模块 build 脚本 | 本项目无原生依赖，别引入 better-sqlite3 |
| Next standalone 不含 public/ | Dockerfile 显式 `COPY public` |
| Synology 不自动建 bind 源目录 | 部署前 `mkdir -p /volume4/docker/story-tool/data` |
| standalone 默认绑容器主机名 | 运行设 `HOSTNAME=0.0.0.0`（Dockerfile 已设） |
| TipTap v3 setContent 第二参 | 传 `{ emitUpdate: false }`（v2 是布尔） |
| **DSH 容器内 127.0.0.1:7888 ≠ NAS 真实例** | 早前会话遗留本地 next-server 占着 7888（数据里有「端到端验证」测试故事）；**验证 NAS 部署必须 `ssh nas` 从宿主机 curl/python3 访问 127.0.0.1:7888** |
| AdmZip 解析 zip 报 Invalid CEN header | 只发生在把 multipart 原始体当 zip 时；SPA 用 raw body(application/zip) 直传没问题，curl 测试用 `--data-binary` + `Content-Type: application/octet-stream` |
| **AI 报"无法解析为 JSON："且冒号后为空** | 推理型模型（deepseek-v4-flash）在 max_tokens 内只完成了推理、正文 content 为空；改默认预算 16384 + chatJSON 空输出自动翻倍重试（封顶 65536）；长任务（生成大纲）可能耗时 3-4 分钟，属正常 |
| **成章写到几千字后画面冻结但状态栏仍在写** | 前端每个 SSE delta 都 setState 会逐片重渲染长文 → 主线程跟不上；修法=增量先攒 ref，60ms 定时批量刷屏，开始/收尾清缓冲（ChapterEditor 与 ChapterPage 都要） |
| **LM Studio 默认只监听 127.0.0.1** | NAS/容器连不上；`lms server start --bind 0.0.0.0`（GUI 该版本无开关；重启电脑后需重跑）；免 Key 服务客户端不能发空 `Bearer `（client.ts headers() 仅在 apiKey 非空时加） |
| **删除的本地模型列表仍显示** | `/v1/models` 返回当前**加载**模型；删除文件≠卸载内存，需 Unload 或重启 LM Studio 后再「拉取可用模型」 |
| **storyStyleVersion 恒返回 0** | 正则模板串里单反斜杠 `\d` 被字符串转义成字面 d；写 `\\d`（backupStoryStyle 一直是对的） |
| **总库改模板后故事不生效** | 设计如此：副本是快照；用故事文风管理「⬇️ 从总库更新」（pull），不是「⇄ 同步补齐」（那只补缺失） |
| **成章有旧稿时瀑布流不显示（历史）** | 已改为「清空重写」语义：点成章先 confirm → `content/clear`（.legacy 留档）→ 正文栏空白再流式；别再退回"旧稿保留+独立面板"方案（用户明确否决） |

## 5. AI 系统结构（改前必读）

**5 个工作流**（设置页②）：planner(规划) / writer(成章) / reviewer(文风审查) / polisher(润色) / learner(风格学习)
- 每个：参与开关 `workflowEnabled`（路由门禁 400）+ 模型 `workflowProvider` + 温度 `perFeature`（统一按工作流键：planner.7/writer.7/reviewer.2/polisher.4/learner.2；历史 detect/polish 键读时自动归一）+ **输出上限** `maxTokens`（settings.ts：DEFAULT_MAX_TOKENS，默认 planner16384/writer&polisher16000/reviewer&learner12000/characters8000/summarize64；下限保护 4096，summarize 64）+ **Skill 文件** `data/skills/<名>.md`
- 模型解析：`resolveClientFor(workflow, override?)`——本次覆盖 > 工作流指定 > 全局默认；编辑器「成章模型」下拉只影响成章
- Skill 模板占位符：`{{genre}} {{rules}} {{points}} {{paragraphs}} {{items}} {{prev_tail}} {{existing_block}} {{content}} {{instruction}} {{task}}`——**别删占位符**，否则注入断
- 调用点：`lib/prompts/{writer,reviewer,learner}.ts` 模板化；planner 族（outline/detail/questions）用 wrapper 前置 `planner.md`

**三层文风库**（2026-09-02 上线，设计文档 `story-tool-style-system-design.md`）
```
data/styles/templates/<名>.md        总库（默认文风=原写作基线迁移；只复制来源，不参与写作）
data/stories/<故事>/styles/<名>.md   故事级同名副本（活动版无后缀；学习写回这里）
   + backup/<名>-vN.md               学习前备份（不入选择）
```
- 建故事自动全量复制；老故事在故事页「🎨 文风」补齐；读时缺模板自动懒复制
- writer/reviewer/polish/learner 读 `readActiveRules(storyId, style)`；learner 写回先 `backupStoryStyle` 再 `appendToStoryStyle`，**总库不被污染**
- 量化自检（句长/密度等机械检测）是代码内置基准表，与文件无关

**文风库操作 v2（2026-09-04）**：总库改动**不会**自动推给已有故事（副本是快照）。新增：
- `storyStyleDiffs(storyId)`：总库 vs 故事副本内容不一致清单（GET `/api/stories/[id]/styles` 返回 `diffs`）
- `pullStoryStyles(storyId, names?)`：**总库→故事覆盖**（POST `styles/pull`；与"同步补齐"相反，会替换副本本地修改，UI 有 confirm）
- `saveStoryStyle(storyId, name, content)`：**故事级直接编辑**（PUT `styles/[name]`；写前自动 `backup/<名>-vN.md`，内容一致则跳过）
- ⚠️ 曾修 bug：`storyStyleVersion` 正则模板串 `\d` 单反斜杠被字符串转义成字面 `d` → 版本恒 0；`backupStoryStyle` 用的是 `\\d` 是对的。改版本号/备份相关先自查正则双反斜杠
- 总模板名与用户口语可能不一致（例：用户说「体育竞技」，文件是「热血竞技.md」），操作前先对文件名

**成章 = 清空重写 + 流式（2026-09-04）**
- writer Skill（`data/skills/writer.md`）输出契约从「JSON blocks」改为**纯文本正文、空行分段、禁 JSON/HTML/序号**；`seeds/skills/` 与 NAS `data/skills/` 需同步（cp seeds → data）
- 管线：`lib/review/writer.ts` = `generateChapterDraftStreamed(client, id, instruction, style, onDelta, onPhase)` → 纯文本流 → `proseParagraphs` 拆段 → `mapParagraphs`（轻量 chatJSON 把段落连续切给剧情点，失败自动按点均分兜底）→ `saveAiDraft`（ai_draft+segments；user_version 初始=AI 稿）
- SSE 路由 `app/api/writer/chapters/[id]/stream`：事件 `begin → delta* → phase(mapping) → done/error`；旧非流式 POST `/api/writer/chapters/[id]` 保留（同管线无 delta）
- 前端双入口：细纲页 ChapterPage（正文栏内联瀑布流）+ 全屏编辑器 ChapterEditor（顶部面板）。**点成章 = 先清空**：POST `api/chapters/[id]/content/clear`（`clearChapterContent`：旧 content.json 改名 `.legacy-<ts>` 留档→落空）→ 正文栏空白 → 流式填充；有旧稿时 UI 先 confirm
- 流式前端性能：增量先攒 ref，setTimeout 60ms 批量刷屏（防几千字后逐片重渲染冻屏）；开始/收尾清空缓冲
- 「剧情点分布」对照面板已按用户要求**移除**，但 `saveAiDraft` 的 segments 照常落库（将来逐点精修/学习可复用）
- 成章模型/文风选择 = 按故事 localStorage 记忆（`st-wm-provider-<storyId>`/`st-wm-style-<storyId>`，细纲页与编辑器互通）

**⚡ 破除限制（全局注入 Skill，2026-09-04）**：设置页 ① 模型配置卡片顶部——开关 + ✏️ 编辑。存储 `config.json.globalSkill = { enabled, content }`（字段级合并：改开关不清内容）；默认关 = 现状逻辑。开启且内容非空时，`AIClient.withGlobal` 把内容作为**第一条 system 消息**注入每一次调用（chat/chatStream/chatJSON 都走 chat 入口，统一覆盖）；`resolveClient` 每次构建都读当前设置 → 保存后即时生效。**这是唯一"字面 100% 每次调用都发"的注入**（其它 skill 见上表按调用面分发）。

**本地 AI 提供方（第 9 家 `local`，2026-09-04）**：与 `custom`（中转站）分开。
- config.ts 注册 `local`（LOCAL_* 环境变量）；PROVIDER_NAMES/LABELS 已含；`POST /api/settings/models` 服务端 GET `{baseUrl}/models` 解析 `data[].id`（兼容 `models[]`）
- 设置页 local 卡片：Base URL →「🔄 拉取可用模型」→ 下拉选模型（可手动兜底）；免 Key
- `client.ts`：`ready()` 对 local/custom 不强制 Key；**没 Key 不带 Authorization 头**（空 Bearer 会被 LM Studio 拒）；设置页/编辑器/细纲页的「已配置/可选」判定 = key_set **或** (local/custom && baseUrl)
- 用户 LM Studio：`192.168.1.228:1234`；重启后需 `lms server start --bind 0.0.0.0`（GUI 无局域网开关路径，CLI 唯一可靠）；`/v1/models` 返回的是**当前加载**模型，删除模型文件后可能仍列出，需卸载/重启后重拉

**人物卡参与写作 + 标签稳定 + 类型写法 + 故事经历（2026-09-05，方案 `story-tool-characters-chronicle-plan.md`）**
- 细纲剧情点功能标注稳定 10 词（`lib/services/plotTags.ts`：PLOT_TAG_LIST / canonicalizePlotTag 同义词池兜底，未知→推进）；细纲生成限词并就近映射；编辑弹层为下拉（DetailPanel，旧自由文本保留显示）
- 人物卡注入（`lib/services/characters.ts`）：规划层（大纲/卷重生成/细纲，服务级 append）全员 `planningCharactersBlock`（姓名/定位/身份≤120/关系≤60 + 近 8 条经历，≤3000 字）；成章按细纲点名 `sceneCharactersBlock`（姓名/定位/notes≤400 + 近 3 章经历，≤2500）；主角不常驻无兜底；剧情点行带【类型+目标字数 word_estimate】
- writer.md（seeds+data/skills 同步）新增 `{{cast}}`（出场人物临场人设段）与类型写法兜底句；文风模板结构引导三节（作者语言习惯/细纲类型写法/风格规则），编辑弹窗有提示
- 故事经历：`StoryCharacter.story_events[]`（{id,chapter_id,vol_no,chapter_no,chapter_title,summary,updated_at}）；POST `/api/characters/story/:sid/chronicle/chapters/:cid` 摘录（走 learner 工作流模型，temp 0.2，覆盖同章，返回 unknown 未建档名单）；成章重写=content/clear 路由清该章经历；deleteChapter/deleteVolume 也清理；单条 PATCH/DELETE `/api/characters/:id/events/:eid`
- 前端：全屏编辑器「📋 更新本章人物经历」按钮；CharactersPanel 卡弹窗「📖 故事经历」时间线（编辑/删除单条）
- 二期：文风审查/润色对「作者语言习惯」的豁免（避免把故意写法当病句）

**相关文件**：`lib/review/{styles,writer,reviewer,polish,learner,stats}.ts`、`lib/skills/skills.ts`、`lib/services/{notes,characters,content,settings,story,materials}.ts`、`spa/components/{ChapterPage,ChapterEditor,StoryStylesPanel,PlanAskModal,DetailPanel,OverviewPanel,VolumePanel}.tsx`

## 6. 数据全图（备份=拷 data/）

```
/volume4/docker/story-tool/data/
  config.json            AI Key/全局模型/工作流分配/温度/开关（600 权限）
  stories/<故事>/
    story.json characters.json notes.json(scope story/volume/chapter)
    questions.json       引导问答记录
    foreshadows.json     伏笔
    materials/           参考资料（原始材料+分析结果 analysis.json）
    styles/ (副本+backup/<名>-vN.md)
    卷N/
      volume.json       卷元数据（VolumeRow 去 chapters）
      第M章/
        chapter.json    章元数据（含 id；目录扫描按 id 校验寻址）
        detail.json     细纲 PlotPointRow[]
        content.json    正文 {ai_draft,user_version,segments}（重写前旧稿改名 content.json.legacy-<ts>）
        review.json     审查记录（单条）
  styles/templates/      总文风库（+ archive/）
  skills/                Skill 方法论（planner/writer/reviewer/polisher/learner）
  genres/                故事模板库（总库）
  learnings.json         风格学习历史
```
- **v0.1 卷/章布局**（2026-09-02 上线，方案 `story-tool-storage-redesign.md`）：卷/章在文件系统有实体；卷/章 id 不变（notes target、导出引用安全）
- 老布局（story 根 outline/details/content/reviews.json）首次访问**自动迁移**：内容落到 卷N/第M章/*.json，老文件改名 `*.legacy-<ts>` 留档（可回滚）；导入兼容新旧两种布局
- 服务寻址：`lib/services/storage.ts` 布局助手（listVolumeDirs/listChapterDirs/volumeDirById/chapterDirById）；重生成/整树重建时旧卷/章目录整体改名 `.legacy-<ts>`（正则锚定 `卷N$`/`第M章$`，留档目录不被扫描）
- 便签三级：故事📝总览/卷页/章细纲页贴；章级在编辑器右栏呈现（纸片、可拖宽高）
- 正文：章 content.json 双版本 + 剧情点 segments；成章 = **清空重写 + 流式**（见 §5）；旧稿 content.json.legacy-<ts>
- 伏笔（2026-09-02）：`foreshadows.json` 顶层；**只读原则**——建档/呼应全经细纲（AI foreshadow/resolves_foreshadow 或手动剧情点勾选）；按卷→章归类展示在侧栏「📌 伏笔」；已收=replies≥1；细纲重生成前 detail.json 留 .legacy；细纲 prompt 现算（不读 extra 快照）；大纲 hooks 仍存 extra 并展示于大纲总览
- 篇幅/体量（2026-09-04）：story.json 的 `length_type` 废弃（仍读兼容），改用 `architecture` + `target_words`（万字输入）；派生见 `lib/services/story.ts` effectiveLengthType/volumeLabel
- 参考资料（资料起稿）：`materials/` 原始材料 + `analysis.json`（分层分析结果，落卷/章或 append）；菜单名 = 参考资料
- 角色卡（2026-09-05）：`characters.json` 数组顺序即展示/规划注入顺序（拖拽排序 POST `/api/characters/story/:sid/order`）；每卡含 `story_events` 经历
- AI 建议角色（2026-09-06）：双模式——有正文=解析最近 3 章未建档新人物（`suggestCharactersFromText`，判重跳过+suspects 同人提示+关系按名解析为已有卡 id）；无正文=退回旧按故事设定生成（路由 mode: from_text/by_design）
- 备份：整拷 `stories/<故事>` 亦可单拷 `卷N/`；NAS 最新备份 `data-backup-20260904-24xxxx`（每次部署/改数据前都新建 data-backup-<ts>）

## 7. 界面地图

顶栏 logo 回首页｜**顶栏右侧模式指示灯（破限模式=琥珀呼吸灯 / 正常模式=绿点，点击跳 AI 设置）**｜故事列表 → 故事工作台：侧栏菜单固定顺序 **故事信息📋 / 参考资料📥(资料起稿) / 角色管理👥 / 文风管理🎨 / 伏笔管理📌 / 灵感便签📝 / 大纲总览🗺️**（无序号）→ 下方卷章树（可整树收起「工具 »」）；
- 章点进细纲页 ChapterPage：左正文栏（顶部：成章模型+文风下拉 + 🤖成章/停止；成章=清空重写，瀑布流直接落正文栏）+ 右细纲 DetailPanel + 章便签（可收起，分栏可拖）
- 章 ✏️ 进全屏编辑器：顶部（返回/字数/保存 + 成章模型/文风下拉 + 🤖成章/🧠学习/🔍审查/✨润色 + 右侧便签栏可拖宽可收起）；流式写作面板在工具栏下方；**无剧情点分布面板**（已移除）
- 便签操作规则（2026-09-04）：未归档卡片 = 归档/移动（点卡片可编辑内容，**无删除按钮**）；已归档卡片 = 还原/删除（点卡片仍可编辑）；**删除仅对已归档便签开放**（先归档才能删，防误删）
- 右上角 AI 设置：左右分栏可折叠——① 模型配置（9 提供方，local 有「🔄 拉取可用模型」）② 工作流编辑器（开关/模型/温度/输出上限/Skill 编辑）③ 文风库总模板管理

## 8. 用户偏好 & 产品方向（从对话沉淀）

- 用户自己写正文为主；AI 成文做可选开关（默认关）
- 一切 AI 生成/学习**手动按钮触发**；删除类操作要**就近确认**
- 风格学习：diff 用户修改 vs AI 原稿 → 解剖师方法论（规则带例句+密度）→ 写回故事模板（老版归档）
- UI 追求精致：开关组件、便签纸样式、左右分栏可折叠、图标（public/story-tool-icon.svg，SVG）
- 2026-09-04 新增：**流式"逐字写作"效果是用户非常喜欢的方向**（成章=清空重写，对旧稿不满意才会重写，旧稿不用保留——别用"保留对照"方案）；用不上的界面元素倾向直接删（底部提示/剧情点分布面板都是这么没的）；本地模型接入意愿强（LM Studio 免 Key）；文档先更新到 README/HANDOVER 两份
- 弹窗交互约定（2026-09-04）：**所有弹层一律只有「取消/关闭」按钮能关**——遮罩点击不关闭（曾导致误关）；弹窗必须自带关闭按钮

## 8.5 文风库定制现状（2026-09-05）

- 「日久情深」故事级 **默认文风** 副本已定制：保留解剖师基线（一~四节原样）+ 新增 `## 五、作者语言习惯（口语与反AI腔）` + `## 六、细纲类型写法（按 10 词剧情功能）`（含 决战 条目，初稿待实战微调）。来源：Novels/1、通用写作特点.txt（只并入独有的口语/连词/副词黑名单/不完美容忍/AI腔禁词，量化骨架留原模板）+ Novels/2、不同标签下的写作特点.txt（9 类并入并按稳定 10 词补决战）。
- ⚠️ 因此该故事「文风管理」会把 **默认文风** 显示为"与总库有差异"（正常，是刻意定制）；**别点「⬇️ 从总库更新」拉取**，否则定制会被总库版本覆盖（副本旧版在 backup/ 可找回）。
- 2026-09-05 续：日久情深副本按题材精简（题材区只留港风 G18–G21，附适用声明，删 体育/仙侠/爽文/市井 段——防止成章思考时被别书例句干扰）；总库 W3 措辞微调（具体时刻可按叙述自然，比分/金额/年龄等精确量用阿拉伯）；seeds 已同步总库版。后续新建其它题材书若嫌干扰，可照此把故事副本题材区裁到对应段。
- 「文风审查」Skill（data/skills/reviewer.md，seeds 同步）已加「作者反AI腔清单」10 条作为判定依据；第 10 条明确允许的不完美（的/地混用等）**不得上报**。成章侧不加任何自检清单。

## 9. 待办 / 未完成（接手可做）

- [x] 篇幅类型去除 → 结构架构 + 预计体量（万字输入）【2026-09-04 完成】
- [x] 成章流式（SSE 逐字 + 纯文本契约 + 段落映射 + 清空重写）【2026-09-04 完成】
- [x] 本地 AI 提供方（/models 自动发现、免 Key）【2026-09-04 完成】
- [x] 文风库：差异检测 + 总库→故事覆盖更新 + 故事级 ✏️ 编辑（vN 备份）【2026-09-04 完成】
- [x] 侧栏菜单重排改名（故事信息/参考资料/角色管理/文风管理/伏笔管理/灵感便签/大纲总览）【2026-09-04 完成】
- [x] 编辑器「剧情点分布」对照面板移除（segments 仍落库）【2026-09-04 完成】
- [x] 便签删除门槛：仅已归档可删（未归档=归档/移动，已归档=还原/删除，点卡片编辑两态可用）【2026-09-04 完成】
- [x] 弹窗关闭规则：全部移除「点遮罩关闭」，只能取消/关闭按钮【2026-09-04 完成】
- [x] ⚡ 破除限制 全局注入 Skill（设置页①顶部开关+✏️编辑；AIClient 首条 system；默认关）【2026-09-04 完成】
- [x] 顶部模式指示灯（App.tsx ModeIndicator；破限=琥珀呼吸灯/正常=绿点，点击跳 AI 设置）【2026-09-04 完成】
- [x] 人物卡参与写作：细纲 10 词标签 + 规划/成章两阶段注入 + writer.md {{cast}} + 文风模板三节结构【2026-09-05 完成】
- [x] 人物「故事经历」小传：摘录/覆盖/重写清章/单条编辑删除【2026-09-05 完成】
- [ ] 三层文风库遗留：故事"默认文风"切换 UI、编辑器文风下拉"从总库直接添加"、模板 archive 管理界面
- [ ] **故事副本一键回传总库**（用户提过：想把某故事定制的文风沉淀回总库给新故事用）
- [ ] 其他 window.confirm → 就地确认（角色/故事/模板删除）
- [ ] 现有书数据迁移（用户正式开写后导入真实书）
- [ ] PNG 版图标（如需 NAS 套件等位图场景）

## 10. 权威参考（按顺序读）

1. `/workspace/CONTAINER_LOG.md` —— 每次改动的完整留痕（含回退）
2. 本文件 §2–§6
3. `/workspace/story-tool-plan.md`（整体规划 v0.3+）、`/workspace/story-tool-m1-plan.md`（M1 执行）、`/workspace/story-tool-style-system-design.md`（三层文风设计）
4. `/workspace/story-tool/README.md`（使用文档：快速开始/数据在哪/工作流×Skill 表/文风操作）
5. 记忆：user 轨（约定/卷4/SSH）、key 轨（已确认建议）、daily/project（每日进展）——注意 key 轨有**待用户确认的建议**队列

## 11. 2026-09-04 大批次变更摘要（本次文档更新的背景）

一批体验/功能改动同日部署（NAS 备份：data-backup-20260904-19xxxx ~ 24xxxx 系列，均先备份后动）：
1. **篇幅类型（length_type）废除**：体量 = 结构架构 + 预计总字数（万字输入）；派生 `effectiveLengthType/volumeLabel/defaultArchitecture(words, legacy)`；readiness 不再要 length_type；旧字段留 JSON 兼容读取不参与逻辑
2. **侧栏菜单**重排/改名（无序号）；删重复的「工具«」块与无用提示
3. **本地 AI（local）**：见 §5；LM Studio 局域网打通（用户 PC 192.168.1.228:1234）
4. **成章流式 + 清空重写**：见 §5；writer.md 契约变更（改 seeds 且同步 NAS data/skills）
5. 编辑器/细纲页成章模型与文风选择持久化（localStorage 按故事）
6. **文风库操作 v2**：差异提示、⬇️ 总库→故事覆盖、故事级 ✏️ 编辑（vN 备份）；修复 storyStyleVersion 正则 bug
7. UI 简化决策：移除剧情点分布面板（对照用不上、与整章编辑不同步）
8. **便签删除门槛**：未归档无删除按钮（归档/移动/点开编辑）；已归档才显示还原/删除
9. **弹窗关闭规则**：10 处「点遮罩关闭」全部移除，只能点取消/关闭按钮
10. **⚡ 破除限制（全局注入 Skill）**：设置页①顶部开关+编辑；config.json.globalSkill{enabled,content}；AIClient.withGlobal 把内容作为第一条 system 注入每次调用（chat/流式/JSON 全覆盖，唯一"100% 必发"注入）；默认关=现状逻辑；E2E 开关生效验证
11. **顶部模式指示灯**：全站顶栏破限（琥珀呼吸）/正常（绿点）胶囊，读 globalSkill.enabled，hashchange/focus 刷新，点击跳设置

**最后提醒**：与用户沟通保持"先方案后动手"；不确定就先问；改 NAS 前先备份；改完留痕 CONTAINER_LOG.md。
