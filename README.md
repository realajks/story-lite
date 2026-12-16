# story-lite · AI 辅助小说创作工作台

> 规划 → 成章 → 文风审查 → 润色 → 风格学习，一条完整的 AI 辅助写作流水线。
> **数据全部存在本机**（一个故事一个文件夹），你的书和你的文风都是你的。

这是一个自托管（self-hosted）的 AI 小说写作工具：Next.js 全栈 + 纯文件存储，没有数据库、没有原生依赖，`docker compose up` 就能跑起来。
它把「大纲 → 细纲 → 正文 → 审查 → 润色 → 从你的修改里学习文风」整条流程串成一条流水线，支持云端多家模型，也支持本地模型（LM Studio / Ollama / llama.cpp，免 Key）。

**状态**：个人原创项目，早期阶段（v0.1，experimental）。功能可用，但接口与数据结构仍可能变动。欢迎试用、提 issue、提 PR。

---

## 功能一览

| 模块 | 它做什么 |
|---|---|
| 📋 故事信息 | 基本信息、架构（卷/章 · 单一章节 · 整篇，三者可无损互切）、预计体量、核心创意、结局、引导提问记录 |
| 🗺️ 规划（大纲 + 细纲） | 生成卷大纲 → 每章 6–8 个剧情点；生成前有「创作引导问答」，你的想法优先级最高 |
| 📥 参考资料 | 上传 / 粘贴 / 导入 docx → AI 分层分析 → 落库到卷、章，或直接起稿 |
| 👥 角色管理 | 角色卡 CRUD + AI 建议；身份/关系供规划层用，人物特点供写正文用；角色卡带「故事经历」时间线（按卷章） |
| ✍️ 成章 | 「清空重写 + 流式」：可选模型与文风，正文逐字流式写出，写完自动按剧情点整理落库 |
| 🔍 文风审查 | 量化自检 + 逐段判定，对照当前文风规则给出问题清单 |
| ✨ 润色 | 原稿 / 润色稿并排对比 |
| 🧠 风格学习 | 对比你的修改与 AI 原稿，提炼规则**写回该故事的文风副本**（旧版自动备份 vN，总库不受影响） |
| 🎨 文风管理 | 三层文风库：总模板库 → 故事级副本（可编辑）→ 章节写作时选用 |
| 📌 伏笔管理 | 伏笔建档 / 回收，按卷 → 章归类 |
| 📝 便签 | 故事级 / 卷级 / 章级纸片便签；未归档便签只有「归档 / 移动」，防误删 |

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/realajks/story-lite.git
cd story-lite
mkdir -p data
docker compose up -d --build
# 浏览器打开 http://localhost:8777
```

数据挂在 `./data`，备份就是把 `data/` 整个拷走。

### 方式二：本地开发

需要 Node.js 22+ 与 pnpm。

```bash
pnpm install
pnpm dev        # http://localhost:8777
pnpm build && pnpm start
```

### 配模型

右上角「AI 设置」→ ① 模型配置 → 选提供方（DeepSeek / Gemini / Kimi / GLM / MiniMax / 豆包 / OpenRouter / 自定义 OpenAI 兼容 / 本地 AI）→ 填 Key 与 Base URL（本地服务免 Key）→ 选模型 → 保存 → 测试连通性。API Key 只存在你自己的 `data/config.json`（权限 600），不会离开本机。

## 界面预览

仓库里的 [`public/ui-preview.html`](public/ui-preview.html) 是一份纯静态的 UI 方案预览页（无依赖，直接加进浏览器打开即可查看风格）。
完整界面截图等有稳定版本后补充。

## 工作流

每个 AI 工作流的方法论是一个可编辑的 Skill 文件（`data/skills/<名>.md`，热加载，可恢复默认）：

| 工作流 | 什么时候跑 | Skill | 注入文风 |
|---|---|---|---|
| 规划 | 生成大纲 / 细纲 / 引导提问 | `planner.md` | ❌ |
| 成章 | 细纲页 / 编辑器「🤖 成章」（流式） | `writer.md` | ✅ 当前所选文风 |
| 文风审查 | 编辑器「🔍 文风审查」 | `reviewer.md` | ✅ 同一文风 |
| 润色 | 编辑器「✨ 润色」 | `polisher.md` | ✅ 同一文风 |
| 风格学习 | 编辑器「🧠 学习我的修改」 | `learner.md` | ✅ 并写回该文风副本 |

文风三层：总模板库 `styles/templates/` → 故事级副本 `stories/<故事>/styles/` → 章节写作时选用。总库更新**不会自动推**给已有故事，需要时点「⬇️ 从总库更新」。

## 数据存在哪里

```
data/
├── config.json                提供方 / Key / BaseURL / 模型 / 工作流分配 / 温度 / 开关（600）
├── stories/<故事>/             一个故事一个文件夹（中文名可用）
│   ├── story.json             故事信息（架构 / 预计体量 / 默认文风）
│   ├── questions.json         引导问答记录
│   ├── characters.json        角色
│   ├── notes.json             便签（story / volume / chapter）
│   ├── foreshadows.json       伏笔
│   ├── materials/             参考资料（原始材料 + 分析结果）
│   ├── styles/                该故事的文风副本 + backup/<名>-vN.md
│   └── 卷N/第M章/
│       ├── chapter.json       章元数据
│       ├── detail.json        细纲（剧情点）
│       ├── content.json       正文（ai_draft + user_version + 剧情点分段）
│       └── review.json        文风审查记录
├── styles/templates/          总文风库
├── skills/                    Skill 方法论
├── genres/                    故事模板库
└── learnings.json             风格学习历史
```

- 备份 / 迁移：拷走 `data/` 即可；恢复 = 放回原位重启容器。
- 重生成大纲 / 细纲会整树重建，旧卷章目录自动改名 `.legacy-<ts>` 留档，可回滚。

## 技术栈

- Next.js 15（App Router）+ TypeScript + Zod
- React 19 SPA（`spa/`，hash 路由）+ Tiptap 3 编辑器
- 存储：纯文件 JSON 原子写（无数据库、无原生依赖）
- 提示词：Markdown Skill 文件 + 三层文风模板
- Docker：多阶段构建（node:22-alpine standalone），镜像很小

主要目录：

```
app/        页面 + 30+ API Route Handler
spa/        前端 SPA（页面 / 组件 / hooks / API client）
lib/        services（业务）、ai（模型客户端）、prompts、review、skills
seeds/      内置题材模板、文风基线、Skill 默认稿
```

## 说明与限制

- 仅设计为内网 / 本机使用；要公网访问请自行加反向代理与认证。
- 本工具调用第三方的 AI 模型 API，相关费用与条款由各模型提供方决定。
- 项目处于早期阶段，功能与数据结构可能变动；升级前请先备份 `data/`。
- 更多技术细节见 [HANDOVER.md](HANDOVER.md)（开发交接文档，可能滞后于代码）。

## 许可证

[MIT](LICENSE) © 2026 realajks

## 致谢

story-lite 是一个原创项目，在设计过程中参考了若干开源写作工具与提示词组织方式的思路（如 story-outliner、storyforge、InkOS 等项目的公开资料），代码为本项目的独立实现。
