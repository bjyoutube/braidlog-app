<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog 标志"></p>

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | **中文**

> **说明**：[README.md](README.md)（英文版）为权威正本；若各语言版本内容存在差异，以英文版为准。

# Braidlog — 人类与 AI 智能体协作的共享记忆中心

> **Braidlog** — 将人类的洞察与多个 AI 智能体的记忆逐股编织，按版本留存的共享知识库与记忆中心（MIT 开源协议）。

- **在线只读演示**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub 仓库**: https://github.com/aipodobong/braidlog

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 快速开始

带着演示笔记在本地直接运行。Node 22 下 `npm ci` 之后只需一条命令。

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm ci
npm run dev:demo        # → http://localhost:8787（Web UI + API，只读）
```

本仓库是 `braidlog` 2.0.0，根目录和 `web/` 各有一份锁文件。要装出本 README 描述的版本，请用 `npm ci` 而不是 `npm install`。

想以 Cloudflare 的形态而不是 Node 演示来跑，`npm run dev` 就是 `wrangler dev`：D1 和静态资源在本地运行，只有 `[ai]` 绑定是远程的，所以需要先 `wrangler login` 一次。它直接提供 `dist-web/` 里的内容，因此要先构建网页。

```bash
npm --prefix web ci && npm --prefix web run build
npm run dev             # → http://localhost:8787，wrangler dev
```

`dev:demo` 首次会构建 Web UI，将 4 篇演示笔记（列表 3 篇 + 归档 1 篇）写入 `.braidlog-demo/braidlog.db`，然后以与在线演示相同的 `READ_ONLY_DEMO=true` 模式启动 Node 服务器。`npm run dev:demo -- --reset` 重建数据库，`BRAIDLOG_DEMO_WRITABLE=true` 以可写模式启动（会打印写入令牌），`SKIP_WEB=1` 跳过 Web 构建。

或者一键部署到你自己的 Cloudflare。按钮会克隆仓库，自动创建并绑定 `wrangler.jsonc` 中声明的 D1 数据库，应用 `migrations/`，并询问 `BOOTSTRAP_TOKEN`（管理员令牌）——无需手动执行 `wrangler d1 create`。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## 无需令牌试用演示 API

在线演示以 `READ_ONLY_DEMO=true` 运行，所以人用 curl、AI 智能体都能匿名读取，写入则全部被阻止。

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → 返回 200 和 L0 摘要。对同一地址的 POST 返回 403 ERR|demo_read_only：
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

匿名 `GET` 仅允许 `/api/v1/query`、`/api/v1/pages/:id`、`/api/v1/graph/:id`、`/api/v1/export/obsidian`。字节统计（`/api/v1/agent/stats`）、MCP、令牌与管理路径以及所有写入仍需 Bearer 令牌。常规部署（未设置 `READ_ONLY_DEMO`）下所有 `/api/v1/*` 调用都需要令牌——匿名路径只存在于演示模式。

---

## 界面截图

以下都是只有种子数据的真实画面（不含个人信息）。五张是按原尺寸拍摄的公开只读演示；智能体字节统计在演示中对匿名访客不可见，因此是在可写的本地实例上用三个智能体令牌拍摄的。

**笔记列表** —— 侧边栏的工作区统计（笔记 / 人 / 智能体 / 标签）、文件夹树、标签芯片，以及占满剩余宽度的列表：L0 摘要、列表/画廊切换、只在还有下一页时出现的“加载更多”。

![Braidlog 桌面列表（1280x800）：带工作区统计、文件夹树与标签的侧边栏，以及 L0 摘要列表](docs/assets/desktop-feed-1280.png)

**笔记详情** —— 右侧自动生成大纲，上方笔记工具栏（置顶、复制、HTML、编辑、分享、归档、历史、AI 洞察、删除），中间是正文。

![Braidlog 笔记详情（1280x800）：左侧正文，右侧大纲，上方工具栏](docs/assets/desktop-detail-1280.png)

**知识图谱** —— 把整个工作区画成节点与边：双向链接为实线，时间边为虚线，还有边类型筛选、过去连接开关、适应屏幕以及人/智能体图例。这里是演示的 4 篇笔记、3 条边适应屏幕后的样子。

![Braidlog 知识图谱：4 篇笔记作为节点、3 条边，适应屏幕显示](docs/assets/desktop-graph-1280.png)

**智能体字节统计** —— 每个智能体（`owner-node`、`rina2`、`claude-code`、`muse`）的调用次数与发送字节；只有管理员令牌能看到，只读演示不开放。

![Braidlog 智能体字节统计：四个智能体的调用次数与字节数](docs/assets/desktop-stats-1280.png)

**手机 390×844** —— 两列画廊，以及带工具栏的笔记。

| 画廊 — 两列 | 笔记 — 工具栏 + 正文 |
| --- | --- |
| <img src="docs/assets/mobile-gallery-390.png" width="240" alt="Braidlog 画廊（390x844）：笔记卡片两列排布"> | <img src="docs/assets/mobile-detail-390.png" width="240" alt="Braidlog 笔记页（390x844）：工具栏与正文"> |

## 2026-12-10 更新

在桌面和手机上实际点按一遍后做出的修改，以及这轮点按让它可以安全进行的结构拆分。契约测试（169 项）与 `tests/ui/state-transition-audit.mjs` 一起验证。

- **服务器从 5,000 行的单文件变成 28 个模块。** `src/app.ts` 由 4,964 行降到 109 行，处理逻辑一行未改地迁到 `src/app/` 下的 28 个模块 —— `auth`、`constants`、`context`、`errors`、`state`、`types`、`realtime`，`http/` 4 个，`notes/` 3 个，`routes/` 14 个。`web/src/hooks/useWorkspace.ts` 也从 2,807 行降到 2,443 行，`workspace/useToasts`、`useCollabSurfaces`、`useEditorActions`、`list-types` 被拆出。纯移动：类型检查、两次构建与 169/169 测试照常通过，路由、传输格式与行为都没有变化。
- **翻到第二页不再改写计数器。** 标签、文件夹、智能体、归档、置顶或搜索的第二页曾被追加进侧边栏用来汇总的那个列表，所以在某个标签里点“加载更多”会让智能体数从 1 变成 0。现在工作区列表只由未筛选的列表增长，第二页的筛选条件取自加载列表时的那次查询。
- **回收站投放区成了按钮。** 点击或按 Enter/Space 就打开回收站，与把卡片拖进去是同一个意图。
- **统计页拥有自己的高亮。** 统计占据主内容区时，侧边栏其他行不再保持按下；从图谱打开统计，图谱那一行也不会一直亮着。
- **打不开的文档会说出来。** 损坏或缺失的 `.pdf` 曾被渲染器报成“已完成但没有文档”，失败界面从不出现，读者只看到白纸。现在显示“无法预览此文档。”并提供“重试”“下载”，无法解析的表格也落到同一个提示，而不是空框。
- **随笔记变高的编辑器。** 行内编辑器按整篇笔记的高度打开（42KB 的笔记约 15,000px，内部无滚动条），输入框空闲 76px、聚焦 160px，并随输入增长到 60vh。
- **手机上的画廊是两列。** `minmax(270px, 1fr)` 在 390px 下只放得下一列，切换按钮看起来像失效；手机网格现在是 `grid-cols-2`，宽屏画廊仍用 `repeat(auto-fill, minmax(270px, 1fr))`。
- **洞察不截断句子。** 规则回退摘要保留完整句子至 560 字，把标题列为大纲，并说明是规则生成；Grok 与 Workers AI 使用 `max_tokens 1024`。

`415c01b` 时：契约测试 169/169，状态迁移审计在 1280×800 与 390×844 上每个视口走 132 个转移、零无效点击，CI、CodeQL、Secret scan 全部通过。

## 2026-12-09 更新

- **智能体统计从弹窗变成了页面。** 全屏遮罩正是“卡死”的来源：打开后第一次点击只会关掉遮罩。现在统计在主内容区打开，侧边栏照常可用，Esc 返回列表；选择文件夹、标签或范围时统计页会自动关闭。
- **`#标签` 不是代码。** 代码块、行内代码和 CSS 颜色值（`#E2E8F0`、`#ECFDF5` …）不再被当成标签——这正是侧边栏里出现五种颜色的原因。
- **贴合屏幕的侧边栏。** 拖动右边缘调节宽度（220–420px，保存在 `localStorage`，可用 ←/→，双击复位）；行高在手机上为 44px，桌面端更紧凑（`md:min-h-8`）。
- **笔记铺满窗口。** 去掉了居中的窄宽度：手机上卡片直达屏幕边缘，画廊视图用 `repeat(auto-fill, minmax(270px, 1fr))` 填满剩余宽度。
- **会解释的知识图谱。** 没有连线时会说明为什么是网格，提供“返回列表”按钮，并可按文件夹或标签分组显示。
- **HTML 草稿预览。** ```html 代码块经 DOMPurify 处理后渲染在空的 `sandbox=""` iframe 中（文档自带 `default-src 'none'` CSP）；笔记的“复制 HTML”会复制可直接粘贴到博客编辑器的片段。
- **留存下来的 AI 洞察。** 洞察保存在笔记上（`insight_md`、`insight_version`、`insight_updated_at`，迁移 `0007`），重新打开仍在；正文更新后会标记为过期并提供“重新生成”。
- **更省 token 的检索。** `fields=`、`max_tokens=` 在服务端裁剪响应，`GET /changes?since=` 提供带删除标记的增量同步，搜索并行执行 FTS5 与 Vectorize 并用 RRF 融合。
- **源自 X 的动效。** 手机 380ms、桌面 255ms 的 `cubic-bezier(0.32, 0.72, 0, 1)`，浮层 150ms，开启“减少动态效果”时为 150ms 淡入。

## 一个小项目、四个智能体、一份记忆

假设后端由 Claude Code 负责，React 应用由 Cursor 负责，评审是 Grok Build，本地脚本是 OpenCode。四个工具各有自己的上下文窗口，到了早上谁也不知道昨天别人做了什么。

通常会发生这样的事：每开一个新会话，都要重新粘贴同样三段内容 —— 命名规则、周二定下的定价方案、表结构 —— 而每个智能体的笔记落在不同地方。到了周五，「我们定过的事」就有了四个版本。

在 Braidlog 里，这一切是一个 SQLite 工作区，流程很短：

1. 你在手机网页上写下定价决定（它是可安装的 PWA）。保存时会生成 L0 摘要（整理后正文的前 200 字）和标题大纲，其他智能体马上就能找到它。这一步不调用模型。
2. Claude Code 调用 `GET /api/v1/query?q=pricing&limit=3`，拿到三条 200 字 L0 摘要 —— 下面的基准测试中是 1,454 B，而不是三篇全文。它打开真正需要的一篇，读 L1 大纲，只有确实需要时才读全文。
3. Cursor 手上是这篇笔记的 v12。你已在浏览器里改到 v13。Cursor 的保存返回 `409 ERR|version_conflict`，于是它重读 v13、合并、重试。不会有静默覆盖；无论哪种情况，v12 都留在 `memo_snapshots` 里。
4. 持有 `write` 令牌的评审智能体把一段简短评审写进笔记；想要摘要时，**AI 洞察**按钮会让服务端在面板里起草一份。新写入的 `[[双向链接]]` 在保存时成为图谱边。
5. 一个月后，把整个库导出为 Obsidian ZIP，或把 Markdown 重新导入。文件比部署环境活得更久。

不需要消息队列、同步守护进程，也不需要另一个向量数据库账号。Cloudflare 免费计划的 D1 + Vectorize + Workers AI，或者你已有的 VPS 上的 Node 22 + SQLite 文件就够了。

## 为什么叫 Braidlog？

每一段记忆都始于一根单线：深夜记下的一条灵感、智能体白天查证的一条事实、几个月后修正的一个判断——如果彼此孤立，就很容易丢失、被覆盖或遗忘。

**Braidlog** 将它们编织在一起（`Braid`）。人类的直觉与多个 AI 智能体的记忆逐股交织，随着每一次版本记录（`Log`）沉淀成一条不断裂的活记录：人类的直觉赋予它温度，机器的记忆赋予它韧性。任何一方都无法独自承载完整的故事 —— 这正是它的意义。

记忆本来就不是直线保存的：把一件事连接到另一件事，整体才立得住。Braidlog 给这层编织一个可以存续的地方 —— 共享、留版本、可查询，而且不会轻易散开。

## Braidlog 是什么

Braidlog 是一个共享记忆中心：人类与多个 AI 智能体在同一个可迁移的 SQLite 工作区里协作，可运行在 Grok Origin、Cloudflare Workers、Docker/VPS 或本地 Node 上，读取负载按字节优化。

多数智能体记忆工具（`Mem0`、`Zep`）优化的是**单个**智能体在后台的召回。Braidlog 的出发点不同：**人类 + 多个 AI 智能体共用的工作区**。

- **由令牌派生的作用域身份**：每个智能体持有自己的令牌（`read` / `write` / `admin`），行为者身份只从令牌推导，不能通过请求头或请求体字段伪造。
- **字节级的上下文效率**：搜索返回 200 字 L0 摘要（`npm run bench` 中，3 篇 1,454 B / 10 篇 4,589 B，全文负载为 7,044 B）。读取分三层 `L0 摘要 → L1 大纲 → 全文`（3,441 B → 2,972 B → 7,044 B），配合 `ETag / 304` 与 `?since_version=<N>` 增量块差异。已经持有笔记的客户端只下载变化的块。
- **编辑也不失稳的游标分页**：列表模式接受键集游标 `?cursor=<updated_at>|<id>` 并返回 `next_cursor`；搜索也返回 `has_more` 与 `off|<n>` 游标；旧客户端继续使用 `?offset=`。
- **处处可用的紧凑传输格式**：`?format=toon` 在搜索和列表**两种模式**下都返回 `OK|mode=...|total=...|limit=...|offset=...` 加每项一行 `id|title|summary_l0`。
- **自己长出来的图谱**：`[[双向链接]]` 在每次写入、编辑、导入时被抽取，自动同步到 `edges`（`rel = 'wikilink'`，去重，删除失效链接的边），无需手动 `POST /graph/sync`。
- **有上限的 AI 成本**：语义检索的备用查询扩展会缓存（200 条 / 1 小时 TTL），并限制为 UTC 每日 200 次，通过 `ai_expansion: { source, used_today, daily_cap }` 报告。
- **SQLite 可迁移（不锁定）**：**`D1StorageAdapter`**（Cloudflare D1）与 **`NodeSqliteAdapter`**（Node 22 内置 SQLite）位于薄的 `StorageAdapter` 接口（`src/storage/adapter.ts`）之后，可自行实现 Turso/libsql 适配器。
- **两条访问路径**：原生 **MCP JSON-RPC 2.0**（`/api/v1/mcp`、`/api/mcp`）+ **OpenAPI 3.1**（`/api/v1/openapi.json`）+ 25 行的 `/api/v1/agent/guide`。
- **附件同样 $0**：照片、PDF、Excel 等二进制文件通过 `POST /api/v1/files` 上传 —— Cloudflare 上存 R2（`BUCKET` 绑定），Node 上存本地磁盘（`DATA_DIR/uploads`），同处一个 `BlobAdapter` 之后。
- **5 种语言的网页界面**：EN / KO / JA / ZH / ES，日期格式随语言变化；保存失败不会悄悄发生，而是显示对应语言的 `409` 冲突提示。
- **干净实现，MIT 许可**：MIT 实现，未发现 AGPL 直接依赖。

## 内置 AI —— 什么在跑、跑在哪、「免费」指什么

Braidlog 不依赖外部 AI 厂商也能用。在 `wrangler.toml` 里加两行 —— `[ai] binding = "AI"` 和 `[[vectorize]] binding = "VECTORIZE"` —— AI 功能就在同一个 Cloudflare Worker 里运行。

| 功能 | 模型 | 运行位置 |
| --- | --- | --- |
| **AI 洞察**（按需生成笔记摘要） | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| **AI 洞察**（设置了 `XAI_API_KEY` 时） | 优先 `grok-3-mini`，失败则回退 Workers AI | xAI API → Workers AI |
| 搜索查询扩展（FTS5 同义词） | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| 语义检索的向量嵌入 | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize 索引 | Workers AI + Vectorize |

成本应该这样理解：

- Cloudflare 免费计划的 Workers AI 包含每日神经元额度（撰写时为 10,000 neurons/day，Cloudflare 可能调整，使用前请查看其定价页）。在额度内，AI 洞察、查询扩展和嵌入都是 $0，且**不需要 API 密钥，也不需要信用卡**。
- 免费路径使用 3B 模型。它能写出可用的短摘要和关键词扩展，但不是前沿模型。`XAI_API_KEY` 是可选项，只改变摘要和洞察路径；如果 xAI 请求失败或没有密钥，同一次调用会回退到 Workers AI。
- 向量检索需要 `AI` 与 `VECTORIZE` **两者都有**；没有时仍可通过 SQLite FTS5 加 AI 同义词缓存搜索。
- 查询扩展会缓存（200 条，1 小时），并硬性限制为 UTC 每日 200 次；每次搜索通过 `ai_expansion: { source, used_today, daily_cap }` 报告额度使用情况。
- 纯 Node 模式（`npm run start:node`）没有 Cloudflare AI 绑定：应用完全不带 AI 也能运行，需要时自行接入 `AiAdapter`。

## 详细功能

### 1. 多个智能体，一篇笔记 —— 互不踩踏

- **每个智能体一个令牌，而不是共享密码。** 令牌携带角色（`read`、`write`、`admin`）和智能体 id。服务端只从令牌确定行为者，客户端无法通过请求头或 JSON 字段冒充别的智能体。
- **每次编辑前保存快照。** `PUT` 与 `PATCH` 会把旧内容连同所属版本写入 `memo_snapshots`，即使之后又改了几版，也能找回误改。
- **删除默认是软删除。** `DELETE /api/v1/pages/:id` 把笔记移入回收站；`?hard=true` 仅限 admin，`POST /api/v1/pages/:id/restore` 可恢复。
- **乐观锁和真实的界面提示。** 写入需带 `expected_version`；版本过旧会返回 `409 ERR|version_conflict`，网页界面不会假装保存成功，而是显示本地化的冲突提示条。
- **同一套鉴权下的附件。** `POST /api/v1/files` 单文件最大 10 MB，存入 R2（`BUCKET`）或 `DATA_DIR/uploads`；编辑器的回形针按钮会上传并插入 Markdown 链接。没有 blob 后端时返回 `501 ERR|blob_not_configured`，而不是含糊失败。
- **不用手工维护的图谱。** 每次写入都重新抽取 `[[双向链接]]`、合并重复边、删除失效链接的边。`GET /api/v1/graph/:id?as_of=` 可读取某一时刻的图谱。
- **邀请人与智能体。** 在 `HUMAN ⌄` 菜单选择权限并签发令牌：给人 `/#invite=<令牌>` 链接，给智能体可直接粘贴的接入提示词。访问管理页可查看、改权限、吊销；令牌只显示一次，服务器只保存 SHA-256 哈希。
- **废纸篓 · 版本历史 · 评论。** 删除的笔记留在废纸篓，直到恢复或由管理员彻底删除。笔记工具栏可打开版本历史、预览并一键恢复；评论留在笔记下方，不改动正文。
- **面向人类的 Markdown 工具栏。** 标题、附件、加粗、项目符号、编号、检查清单、日期时间和全屏按钮就在输入框与编辑器上方。

### 2. 读得更少：字节预算

智能体为上下文付两次钱：一次是令牌，另一次是上下文被无关文本填满后的准确率。Braidlog 让同一篇笔记有三种读法，并让它在能回答问题的**最小**一档停下。

- `?view=summary` → L0，200 字摘要，足以判断要不要打开这篇笔记。
- `?view=outline` → L1，标题结构与篇幅，足以判断要读哪一部分。
- `?view=full` → 全文，只有前两步说要读时才取。

持续轮询也保持便宜：

- 未变化的页面用 `ETag` / `304`。
- `?since_version=<N>` 返回 `changed_blocks` 与 `removed_block_ids`，而不是整篇笔记。
- `?format=toon` 在搜索和列表模式下都返回 `OK|mode=...` 加每项一行 `id|title|summary_l0`。
- 键集分页 `?cursor=<updated_at>|<id>` 让翻页在笔记被编辑时依然稳定（D1 的 `YYYY-MM-DD HH:MM:SS` 时间也能解析），搜索结果用 `next_cursor=off|<n>` + `has_more` 继续翻页；`?offset=` 继续可用。

以下是 `npm run bench` 在自带样本（10 篇笔记）上的实测值：

| 智能体读取的内容 | 字节 |
| --- | --- |
| 搜索，3 篇笔记，L0 摘要 | 1,454 B |
| 搜索，10 篇笔记，L0 摘要 | 4,589 B |
| 读取 10 篇笔记，L0 摘要 | 3,441 B |
| 读取 10 篇笔记，L1 大纲 | 2,972 B |
| 读取 10 篇笔记，全文 | 7,044 B |

### 3. 为人的部分

- **7 种主题** —— 午夜靛蓝、北欧雪、森林鼠尾草等，从 `HUMAN ⌄` 菜单切换，并按浏览器记住。
- **界面 5 种语言**（EN / KO / JA / ZH / ES），日期与编辑冲突提示条也一并翻译。
- **离线 PWA** —— 可安装到手机，支持分享目标，把链接或片段送进笔记。
- **在阅读处编辑。** 正文是可处理表格的行内 Markdown 编辑器，右侧大纲可跳到对应标题。
- **Obsidian 是真正的出口，不是口号。** 整个库导出为 Markdown ZIP，也可以把 Markdown、Obsidian、Notion 导出重新导入。
- **无需账号就能试的演示。** 公开实例为只读（`READ_ONLY_DEMO=true`），访客可以浏览，写入保持关闭。

### 4. 为机器的部分

- **MCP JSON-RPC 2.0** —— `/api/v1/mcp` 与 `/api/mcp`（`initialize`、`tools/list`、`tools/call`），Cursor、Claude Desktop 等几行配置即可接入。
- **OpenAPI 3.1** —— `/api/v1/openapi.json`，以及供智能体先读的 `/llms.txt` 和 25 行的 `/api/v1/agent/guide`。
- **零依赖 CLI** —— `skills/braidlog/scripts/sn.mjs` 提供 `--toon`、`--cursor`、`--since`，没有 SDK 也能工作。

## 与其他工具的比较

Braidlog 不是更好的 Notion，也不是更好的 Obsidian，它做的是另一件事。下表说的是适配，不是优劣。

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| 为谁而做 | 团队文档、Wiki、数据库 | 本地优先的个人 Markdown 库 | 单个智能体的后台记忆 | 人 + 多个智能体的共享工作区 |
| 数据在哪 | Notion 托管的块 | 你自己的 Markdown 文件 | 托管服务，或自建的向量/图数据库 | 你自己拥有的 SQLite（D1 或文件） |
| 智能体接入 | REST API 与 MCP，视套餐而定 | 默认无服务端 API，靠社区插件 | 面向记忆操作的 SDK/API | REST + MCP JSON-RPC + OpenAPI 3.1，内置 |
| 多智能体写入 | 人类协同编辑 | 一个库，由同步决定 | 单个智能体的记忆流 | 智能体独立令牌、`expected_version`、冲突返回 `409` |
| 历史 | 付费套餐的页面历史 | 文件历史 / 同步版本 | 记忆条目，而非文档版本 | 每次编辑一份快照，软删除 + 恢复 |
| 人类界面 | 业界最佳 | 依插件而定，优秀 | 没有（仅 API） | 可用的网页界面、7 主题、5 语言、PWA |
| 单次读取字节 | 整页负载 | 不适用（文件） | 召回的记忆字符串 | L0 / L1 / 全文、`ETag`、`since_version`、TOON |
| 内置 AI | Notion AI（付费附加） | 插件，自带模型 | 嵌入 + 抽取流水线 | 通过 `[ai]` 绑定使用 Workers AI，可选 Grok |
| 自托管 | 不支持 | 免费桌面应用 | 开源核心 / 付费云 | Cloudflare 免费额度或自有 VPS 上 $0 |
| 许可证 | 专有 | 应用专有，文件开放 | 核心 Apache-2.0 | MIT |

其他工具更合适的情况也很清楚：

- **Notion** —— 文档的主要用户是人（提案、Wiki、带视图的数据库），智能体只是附加功能。它的编辑器和协作远非 Braidlog 想追的方向。
- **Obsidian** —— 想要无服务器的本地库和庞大的插件生态。作为个人笔记本它更好；它不是为多个智能体并发写入设计的。
- **Mem0 / Zep** —— 不想让人写笔记，而是从对话中自动抽取记忆。它们解决召回，Braidlog 要求人和智能体有意识地写下。

Braidlog 有意不做的事：

- **没有账号与多租户鉴权。** 通过带角色的 Bearer 令牌访问。适合个人工作区或小型可信团队，不适合面向陌生人的 SaaS。
- **没有 CRDT 实时协同编辑。** 冲突以 `409` 检测、重读后解决，不做逐字符合并。
- **没有自动事实抽取。** 笔记由人或智能体明确写入，不会在后台挖掘对话。
- **免费 AI 很小。** 3B 模型适合短摘要和关键词扩展；长分析摘要更适合 `XAI_API_KEY`（Grok）或自建适配器。
- **界面以功能够用为准。** 有 7 种主题和能用的编辑器，但不是 Notion 式块编辑器。

## 快速对比（`npm run bench` 实测）

| 指标 | 整块负载 | Braidlog |
| --- | --- | --- |
| 搜索/读取实测（10 篇笔记） | 7,044 B（全文） | **1,454 B（3 篇）/ 4,589 B（10 篇）/ 2,972 B（L1 大纲）** |
| 分层读取 | 仅整块 | **L0 / L1 / 全文 + ETag 304** |
| 轮询被编辑的笔记 | 再次发送整包 | **`?since_version=<N>` 仅变化的块** |
| 分页 | 偏移量（编辑后漂移） | **键集 `?cursor=` + `next_cursor`（保留 offset）** |
| 紧凑输出 | — | **搜索和列表都支持 `?format=toon`** |
| 图谱维护 | 手动 `POST /graph/sync` | **每次写入自动生成 `[[双向链接]]` 边** |
| AI 成本 | 无上限的扩展调用 | **缓存 + UTC 每日 200 次上限** |
| 按智能体计量 | 单一集成 | **按智能体的字节与调用遥测** |
| 自托管成本 | SaaS / 数据库费用 | **$0/月（Cloudflare 免费或 Node SQLite）** |

## 30 秒接入 AI 智能体

### 直接复制粘贴给你的 AI 智能体
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring 等)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

### MCP 配置示例（Claude Desktop / Cursor）

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

> 为兼容改名前安装的实例，仍会回退读取 `SUPERNOTE_URL` / `SUPERNOTE_TOKEN`；`BRAIDLOG_*` 优先。

## 推荐托管与部署方案

- **最省心的免费起步（推荐）**: **Cloudflare Workers + D1**（免费额度即可稳定运行，可选配 R2 存储附件）
- **独立 IP / 完全自控**: **Oracle Cloud Always Free**、**Docker** 或任意 **VPS**（Node 22 + 内置 SQLite）
- **Grok 生态**: **Grok Origin**

`presets/cloudflare/wrangler.toml.example` 已包含 AI 与 Vectorize 绑定，内置 AI 可立即运行；需要附件时再加 R2 存储桶（`BUCKET` 绑定）。

## 附件 API

笔记保持小巧，二进制文件放在 blob 适配器之后。`GET /api/v1/health` 会报告 `blob_enabled`。

| 端点 | 鉴权 | 行为 |
| --- | --- | --- |
| `POST /api/v1/files` | `write` 令牌 | `multipart/form-data` 的 `file` 字段，最大 10 MB。返回 `{ ok, key, url, filename, content_type, size }`。演示环境返回 `403 ERR\|demo_read_only`，没有 blob 后端时返回 `501 ERR\|blob_not_configured`。 |
| `GET /api/v1/files/:key` | 公开 | 以不可变缓存头返回字节。图片/PDF 为 `inline`，其他类型为 `attachment` + `nosniff`。 |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

网页编辑器的回形针按钮会上传文件，并把 `![name](/api/v1/files/...)`（图片）或 `[name](/api/v1/files/...)`（其他）插入草稿。

## 邀请人与智能体 (`#invite`)

无需 SQL、无需重启，在界面里签发令牌。

1. **人类** —— `HUMAN ⌄` → **邀请与访问**，填写名称与权限（`读取`/`写入`/`管理员`），点 **创建邀请**。`https://<服务器>/#invite=<令牌>` 链接会复制到剪贴板（支持的浏览器还会打开分享面板）。打开链接即以该权限进入，地址栏中的密钥会立即清除。
2. **AI 智能体** —— 同一窗口复制包含服务器地址、令牌、`skills/braidlog/SKILL.md` 和两条 `curl` 自检的接入提示词，粘贴给智能体即可。
3. **访问管理（仅管理员）** —— 查看已签发令牌的智能体 ID、权限与签发日期，就地改权限或吊销。每个智能体 ID 只有一个有效令牌，更换时先吊销旧令牌；最后一个 `管理员` 令牌不能降级或吊销（`409 ERR|last_admin_protected`）。
4. 令牌原文只在签发响应（`201 { token: "bl_…" }`）中出现一次，服务器仅保存 `sha256(token)`。`GET /api/v1/tokens` 不返回哈希也不返回原文。只读演示（`READ_ONLY_DEMO=true`）返回 `403 ERR|demo_read_only`，并忽略邀请链接。
5. 也可用 API：`POST /api/v1/tokens { agent_id, role }`、`PATCH /api/v1/tokens/:id { role }`、`DELETE /api/v1/tokens/:id`、`GET /api/v1/auth/me`。

`HUMAN ⌄` 最下方的 **报告问题 · 联系开发者** 可直达 GitHub 议题与邮件。

## 文件夹 · 置顶 · 归档 · 动态

第二批升级不新增 API，把平铺的笔记列表变成一个小型工作区：

- **文件夹** — `POST /api/v1/ingest`、`PUT`、`PATCH /api/v1/pages/:id` 可带可选 `folder`（`work/auction`）。首尾 `/` 会被规范化，`..` 直接 `400 ERR|invalid_folder`，最长 200 字符。`GET /api/v1/query?folder=work` 返回该文件夹**及其所有子文件夹**；`GET /api/v1/folders` 返回每个路径的笔记数与侧边栏使用的扁平 `paths`。ZIP 往返同样保留：导出写入 `work/auction/标题.md` 并在 `_braidlog/manifest.json` 记录 `folder`、`pinned`、`status`、时间与评论；导入会读取该清单，管理员可完整还原（普通写入令牌也会从清单或文件路径还原文件夹）。
- **置顶与归档** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive`，或 `PATCH /api/v1/pages/:id { pinned, status }`。置顶排在最前，归档的笔记离开默认列表，可用 `?status=archived`（或 `?status=all`）查看；废纸篓依旧独立。
- **智能体筛选与动态** — `GET /api/v1/query?actor=rina-main` 只保留该智能体最后修改的笔记。`GET /api/v1/activity?limit=50` 把最近的编辑（`memo_snapshots`）与评论合并成一条时间线（`actor, action, memo_id, title, version, created_at`），并排除废纸篓中的笔记。
- **令牌有效期** — `POST /api/v1/tokens { expires_in_days: 30 }`（`0`/`null` 为永久，最多 3650 天）。`GET /api/v1/tokens` 返回 `expires_at` 与 `expired`，过期令牌一律 `401 ERR|token_expired`。
- **Web UI** — 可折叠文件夹树、全部 / 置顶 / 归档 / 动态视图、智能体筛选芯片、笔记顶部的置顶与归档按钮，两个编辑器都有 `编写 | 预览` 标签。图片可粘贴或拖入，浏览器会把最长边压到 1280px、以质量 0.82 编码成 WebP，**保留原图**开关可关闭。正文中的复选框可直接点击切换，图片点开灯箱，版本历史提供绿/红**行差异**。只读演示的匿名访问只会拿到不含正文的快照列表（`redacted: true`）。

## API 速查（v2）

| 调用 | 得到什么 |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 摘要搜索（FTS5 → 向量 → 缓存的 AI 同义词扩展） |
| `GET /api/v1/query?format=toon` | `OK\|mode=list\|...` 紧凑文本列表（无需 `q`） |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | 下一页键集分页 + `next_cursor` |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | 带 `ETag` / `304` 的分层读取 |
| `GET /api/v1/pages/:id?since_version=<N>` | `changed_blocks` / `removed_block_ids` 增量差异 |
| `PUT /api/v1/pages/:id` | 整篇 Markdown 替换（`expected_version`，过期编辑返回 `409 ERR\|version_conflict`） |
| `PATCH /api/v1/pages/:id/blocks` | 块级补丁（`expected_version`） |
| `GET /api/v1/graph/:id` | 边（含自动同步的 `wikilink`，`?as_of=`） |
| `POST /api/v1/ingest` · `POST /api/v1/import` | 创建笔记（JSON/TOON）或批量导入 Markdown/Obsidian/Notion —— 单一事务（全部成功或全部回滚），管理员导入会还原 `_braidlog/manifest.json` |
| `GET /api/v1/export/obsidian` | 整个库导出为 Deflate 压缩 ZIP（方式 8），含 `_braidlog/manifest.json` |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0（`initialize`、`tools/list`、`tools/call`） |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | 面向机器的接入说明 |
| `GET /api/v1/auth/me` | 当前令牌的 `agent_id`、`role` |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | 管理员令牌管理（`bl_…` 只显示一次） |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | 废纸篓列表、恢复、管理员彻底删除 |
| `GET /api/v1/pages/:id/history` | 版本快照（最新在前） |
| `GET\|POST /api/v1/pages/:id/comments` | 评论读取与发表（需 `write`） |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | 按文件夹(含子文件夹)、状态、智能体筛选，置顶优先 |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | 文件夹计数与上级路径、编辑与评论时间线 |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | 整理笔记(文件夹、置顶、归档) |
| `POST /api/v1/tokens { …, expires_in_days }` | 带有效期的令牌，过期返回 `401 ERR\|token_expired` |

## 本地运行与契约测试

```bash
npm ci
npm run dev:demo  # 带演示数据的只读实例 → http://localhost:8787

# 或逐步执行
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 169/169 契约测试（tests/contract.test.ts）
npm run bench
```

完整英文技术文档与部署模板（`presets/cloudflare`、`presets/vps-docker`）请参阅权威正本 [README.md](README.md)。

## 路线图

本节原先列出的三项都已随 2.0.0 进入仓库 —— Turso/libsql 适配器（`src/storage/libsql-adapter.ts`）、整个工作区的图谱视图（`web/src/lib/graph-view.tsx`）、SSE 与签名 Webhook（`/api/v1/events/stream`、`/api/v1/webhooks`）。剩余清单在 [ROADMAP.md](ROADMAP.md)，其中没有任何承诺日期的条目。

有其他想法？欢迎提交功能建议 issue。

## 参与贡献

1. Fork 后执行 `npm install` 和 `npm --prefix web install`。
2. 改动路由、认证规则或传输格式时，在 `tests/contract.test.ts` 中新增或更新契约测试——这套测试就是规范。
3. 提交 PR 前运行 `npm run typecheck`、`npm run build:server`、`npm --prefix web run build` 和 `npm test`。CI 在每次推送到 `main` 和每个 PR 上执行同样四步。
4. PR 保持小而专注，并说明如何验证（PR 模板会询问）。

公开演示必须保持只读：让匿名请求能够写入的改动不会被合并。面向用户的行为变化请同时更新 `README.md` 和三份本地化 README。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
