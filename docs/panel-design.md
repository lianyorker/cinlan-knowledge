# panel 信息架构与设计规范

结论先行：`cinlan-knowledge` 控制台采用**单进程托管的统一管理后台 + 应用壳**。P2 阶段按实施优先级交付七个治理核心页与接入指南页：登录 → `/assets` → `/reviews` → `/agents` → `/teams` → `/access` → `/usage` → `/audit` + `/guide`；P3 起增补 `/inbox`（自动沉淀收件箱），P5–P6 演进补齐 `/space`（记忆空间：星图/列表/时间线）、`/search`（全局检索）与 `/evolution`（自进化与模型控台）。

设计核心原则：统一资产模型（一个入口按类型筛选管理 `memory / skill / wiki / codegraph`）、内建审批治理与审计、全站权限由服务端 `access.ts` 权威判定（前端只负责按角色收敛入口与展示状态），全部数据落单 SQLite 零外部观测库依赖。组件库按 decisions O-12 采用 TDesign React，依赖清单见 §8。

## 1. 目标与权限读法

### 1.1 目的

依据 sop.md A.3，梳理控制台的页面清单、实施顺序、逐页信息架构、接入指南页设计、视觉令牌与组件映射、待拍决策（PD-1–PD-7）及验收要点。

### 1.2 前后端职责边界

面板定位为**薄 UI 壳 + 前端展示态管理**：所有业务读写统一走 `POST /api/v1/<域>/<动作>`，权限判定完全集中在 hub 动作 handler（`access.ts`）。前端通过 `auth/verify` 返回的 `is_system_admin` 与团队 `role` 收敛导航入口与操作按钮，不通过前端名称猜测身份，遇到 `FORBIDDEN` 统一渲染禁用态或提示。

## 2. 页面清单与实施顺序

### 2.1 登录与应用壳

| 项 | 设计规格 |
| --- | --- |
| 登录态 | 应用启动先检验本地会话：检测中展示加载状态，未登录跳登录页，已登录进入主路由 |
| 登录表单 | 单 Hub 单实例，展示只读 Hub 地址 + User Key 密码框（可切换显示）→ `auth/verify`；key 仅存 `sessionStorage` |
| 错误文案 | 区分 key 无效 / 已吊销过期 / 用户禁用 / 网络不可达，明确提示原因与重试动作 |
| 全局顶栏 | 左：品牌标识 + 团队切换器；右：全局检索入口（Ctrl+K）、深浅色主题切换、收件箱徽标、接入指南、用户菜单 |
| 侧栏 | 分组菜单，宽 240px，支持折叠为 56px 图标栏；≤900px 窄视口自动收起 |
| 多标签页 | **不做多标签页**：主导航结构扁平清晰，避免标签状态管理噪声 |

### 2.2 页面清单（按实施优先级）

sop.md §C 给出 P2 核心实施顺序：登录 → `/assets` → `/reviews` → `/agents`（配装编辑 + resolve 预览）→ `/teams` → `/access` → `/usage` → `/audit`，另配独立页 `/guide`，后续演进补齐 `/inbox`、`/space`、`/search` 与 `/evolution`：

| 路由 | 页面名称 | 核心职责 | 权限可见性 |
| --- | --- | --- | --- |
| `/login` | 登录 | User Key 认证入场与会话校验 | 未登录 |
| `/space` | 记忆空间 | 星图 / 列表 / 时间线三视图统一工作台、效用反馈、快速新建与详情抽屉（P5+） | 所有登录用户 |
| `/inbox` | 收件箱 | 自动沉淀私有草稿预览、采纳（私有/申请共享）与丢弃（P3） | 所有登录用户（仅见本人草稿） |
| `/search` | 知识检索 | 全局关键词与语义混合检索、命中片段预览（P5+） | 所有登录用户 |
| `/assets` | 资产库 | 统一管理 `memory` / `skill` / `wiki` / `codegraph`：筛选、详情、附属文件树、版本历史 diff 与回滚、共享与状态流转 | 所有登录用户（按可读集过滤） |
| `/reviews` | 审批 | 待审队列（`share` / `update` / `retire`）、原文并排与浏览器端行级 diff、批准与带理由驳回、申请人撤回 | TA 看全团队，成员看「我提交的」 |
| `/agents` `/agents/:id` | Agent 配装 | Agent 生命周期管理、绑定优先级 / `inject` vs `tool` / 固定版本编辑、宿主预算预设、服务端 `loadout/resolve` 实时试算预览、团队模板下发 | TA 看全团队，成员看本人 Agent |
| `/teams` `/teams/:id` | 团队 | 成员与角色管理、新建用户并发一次性 key（SA）、团队审批策略（`review_mode` / `allow_self_approve`）、默认 Agent 模板配置 | 所有登录用户（管理操作限 TA/SA） |
| `/access` | 访问控制 | 资产细粒度 ACL（user / role / agent × read / manage）、个人 User Key 管理（明文仅展示一次）、SA 全局用户与 key 管理 | 所有登录用户（用户管理限 SA） |
| `/usage` | 用量 | 热/冷资产排行、按 Agent 与宿主的消费分布、长期零用量与过载告警资产治理 | TA / SA |
| `/audit` | 审计 | 写动作与安全事件审计回溯，支持按动作、操作人、Agent、key 前缀与时间窗过滤 | TA 看本团队，SA 看全部 |
| `/evolution` | 自进化与模型 | SA 控制台：向量/LLM/自进化/睡眠整理热配置、连通性探针、试算预览、一键执行与 Top 显著性排行（P6） | 仅 SA |
| `/guide` | 接入指南 | 三步安装接入、数据驱动的多宿主客户端矩阵与可复制配置片段、我的 key、本机导入与排错 | 所有登录用户 |

### 2.3 页面顺序的合理性核对

- `/assets` 先于 `/reviews`：没有资产就没有审批单；空态下 `/reviews` 只剩"暂无待审"。
- `/reviews` 先于 `/agents`：配装要从"已过审的团队资产"里挑，审批页先可用才能把 B.3–B.5 串起来。
- `/agents` 先于 `/teams`：团队模板属于 B.5 的下发环节，`loadout/sync-template` 需要 `/agents` 的配装编辑先可用。
- `/access` 在 `/teams` 之后：ACL 的主体（user / role / agent）来自成员与 Agent 列表。
- `/usage`、`/audit` 收尾：都是只读页，依赖前六页产生数据。

这个顺序与验收门（B.1–B.6 全程只用 panel）一致，逐页对应见 §4 每页末尾的"服务的 B 步"。

## 4. 逐页信息架构

通用约定，后文不再重复：

- 壳层：顶栏（品牌 + 团队切换 + `/guide` 入口 + 用户菜单，含身份与 `/access` 我的 key 快捷入口）；左侧分组菜单；内容区窄版单列布局（最大宽 1200–1440 px）；不做多标签页。
- 每页三态必做：**空态**（说明为什么空 + 下一步动作）、**加载态**（骨架或行内 loading）、**错误态**（错误枚举 + `request_id` + 重试）。`429` 按 `Retry-After` 倒计时后重试；`401` 清 `sessionStorage` 回登录。
- 长标题与大正文：列表行标题单行截断 + `title` 悬浮全文；正文区不限高（详情页滚动），Markdown 表格允许横向滚动；skill 正文最多 `content` 上限 256 KiB（hub `limits.maxContentBytes`），超过 `PAYLOAD_TOO_LARGE` 要在表单期就拦。
- 所有写操作成功后就地刷新所涉区域，不整页重载；`VERSION_CONFLICT` 显示 `current_version` 并要求用户重新载入对比，不自动覆盖。

### 4.1 登录

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 表单 | hub 地址（默认 `window.location.origin`，只读展示）+ User Key 输入（`type=password`，可切换显示） | `auth/verify` |
| 会话 | 成功后写 `sessionStorage`：key + `Verification`（user / is_system_admin / teams / server_version） | — |
| 错误 | `UNAUTHORIZED` → "key 无效、已吊销或用户已禁用"；网络错误 → 显示 hub 地址与重试 | — |

角色收敛（全站）：SA 看到全部团队与系统页；TA 看到本团队的管理动作；M（成员）只看到自己的 Agent 与可读资产。判定严格以 `auth/verify` 的返回为准，前端不做用户名推断。

### 4.2 `/assets` 资产库

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 过滤条 | 团队（有多团队时）、类型（memory / skill）、可见性、状态、Owner、标签；搜索框 | `asset/list`（分页 `limit` + `cursor`） |
| 列表 | 行：标题、类型、可见性、状态、Owner、版本、更新时间；skill 行显示 `name` 与文件数 | `asset/list` |
| 详情（右侧抽屉或独立区） | 正文（Markdown / 纯文本）；skill 附属文件树（`asset/get {path}`）；版本历史与 diff（浏览器算：`asset/history` + 两次 `asset/get {version}`）；被哪些 Agent 绑定（`loadout/get` 反查或详情接口附带，见 §7.4）；用量摘要 | `asset/get`、`asset/history`、`asset/update` |
| 共享 | 选 `team` / `restricted`（带 ACL 勾选）+ 必填 `note` | `asset/set-visibility` → 直接 `applied` 或 `pending_review` |
| 状态 | `activate` / `deprecate` / `archive` / `restore`；`archived` 才可 `purge`（二次确认） | `asset/set-status`、`asset/purge` |
| 新建 | 类型、标题、正文、摘要、标签、层（memory）；skill 加 `name` 与文件 | `asset/create` |

写权限：Mgr 直接改，仅可读者改 → 提议（返回 `pending_review`，页内提示并给 `/reviews` 链接）。空态："还没有资产；从本机导入（`ck import`）或在右上角新建。" 服务的 B 步：B.2、B.3、B.6 的第 1、2 步。

### 4.2b `/inbox` 收件箱（P3 O-7 补页，2026-11-16）

自动沉淀的采纳面：宿主会话经 `knowledge_session_report` 落下的私有 `draft` 资产在此裁决。侧栏「资产管理」分组第二个菜单项（全角色可见——草稿仅 owner 可读，他人的收件箱天然是空的，权限过滤在 `asset/list` 的 draft 谓词）。

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 列表 | 行：标题、类型、层、报入时间；「处理」入口 | `asset/list { status: "draft" }` |
| 抽屉 | 正文预览；采纳（保持私有 / 同时申请共享给团队，后者带 note）；丢弃（Popconfirm → 归档） | `inbox/adopt`、`asset/set-status {action: "archive"}` |

空态："收件箱是空的"。服务的验收：sop 241「草稿他人不可见，采纳后才可检索」——e2e-gate 的 S.1–S.3 段即按此走。

### 4.3 `/reviews` 审批

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 队列 | TA 默认看团队待审；任何人可切"我提交的"；行：类型（share / update）、资产、申请人、时间、状态 | `review/list`（`mine: true`） |
| 详情 | 申请说明 `note`、资产当前版本与提议版本原文并排 | `review/get`（含两份原文） |
| diff | 浏览器端逐行 diff（复用 O-2 的 `diff` 依赖） | 本地计算 |
| 裁决 | approve / reject；reject 必填 `reason`（未填时按钮禁用并提示） | `review/decide` |
| 撤回 | 申请人对自己待审单 | `review/withdraw` |

错误：`REVIEW_NOT_PENDING` → "该申请已被处理或已失效"，刷新队列。空态："暂无待审申请。" 服务的 B 步：B.4。

### 4.4 `/agents` 与 `/agents/:id` 配装

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 列表 | Agent 名、宿主、Owner、状态、绑定数、团队模板标记；TA 看全团队，M 看自己 | `agent/list` |
| 配装编辑 | 绑定表：资产、优先级（排序）、`inject` / `tool`、pin 版本（可选）；拖拽或上下移排序；整表保存 | `loadout/get`、`loadout/set` |
| 预算占用 | 当前 resolve 的 `chars` / `bytes` 对预算的进度条；预算滑块（`budget_chars`、`max_bytes`） | `loadout/resolve` 重算 |
| 预览 | `resolve` 文本（只读等宽区，可折叠）；`items` / `skipped` / `downgraded` 列表，`skipped.reason` 翻译成人话（`no_access` / `not_active` / `expired` / `name_conflict` / `budget`） | `loadout/resolve` |
| 模板 | 标记本 Agent 为团队模板 / 下发模板（`add-missing` / `replace`，带影响面确认） | `agent/set-default-template`、`loadout/sync-template`（P2 补件） |
| 生命周期 | 新建（`agent/create`）、改名 / 归档（`agent/update` / `archive`） | 同上 |

预览里展示不同宿主的效果：同一份绑定的预算按宿主不同（`brief` / `full` 与 hook 上限，见 loadout.md §4），预算滑块上方给"宿主预设"三档（`full` 24,000 字节 / hook 8,000 字符 / `brief` 1,500 字符），选一档就填进 `budget_chars` / `max_bytes`。**文本一律来自 `loadout/resolve`，客户端不重排不截断**（不变量 5）。空态："该 Agent 还没有绑定资产；从上方搜索团队资产加入，或用模板下发。" 服务的 B 步：B.5。

### 4.5 `/teams` 与 `/teams/:id`

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 概览 | 团队名、成员数、资产数、Agent 数 | `team/get` |
| 成员 | 列表：名字、角色、加入时间；变更角色（保证至少一名 TA）、移除 | `team-member/list` / `set-role` / `remove` |
| 邀请 | 按 slug / user_id 添加已有用户；SA 可"新建用户并发 key"（一次性展示，复制后自动收起，防止明文久留） | `team-member/add`、`user/create-with-key` |
| 策略 | `review_mode`（off / share / all）、`allow_self_approve` | `team/update` |
| 默认模板 | 指定团队模板 Agent；下发按钮与模式选择 | `agent/set-default-template`、`loadout/sync-template` |
| 删除团队 | SA；有资产或 Agent 时禁用并给原因 | `team/delete` |

空态（非 TA）："你不是该团队管理员，只能查看。" 服务的 B 步：B.1、B.5（模板部分）、B.7（离职处理入口）。

### 4.6 `/access` 访问控制

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 资产 ACL | 选一个自己有管理权的资产 → 主体（user / role / agent）× 权限（read / manage）列表；增删 | `acl/list`、`acl/grant`、`acl/revoke` |
| 我的 key | 列表：`prefix`、名字、创建 / 最后使用 / 状态；新建（可设过期）→ 明文一次性展示；吊销 | `user-key/list` / `create` / `revoke` |
| 用户与 key 管理（SA） | 用户列表：状态、团队；新建（`user/create` 或 `create-with-key`）、禁用；按用户看 key 与代建 | `user/list` / `get` / `create*` / `disable`、`user-key/*` |
| 自查 | 我 / 我的 Agent 对某资产的权限 | `acl/check` |

安全约束：key 列表只回 `prefix`，明文只在 `create` 响应出现一次。服务的 B 步：B.7。

### 4.7 `/usage` 用量

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 概览 | KPI：资产总数、近 30 天被注入次数、零用量 `team` 资产数、按宿主分布 | `usage/summary` |
| 按资产 | 热 / 冷排序表；点行进 `/assets` 详情 | `usage/summary` |
| 按 Agent / 宿主 | Agent 维度与宿主维度的表；`skipped` 多的 Agent 高亮（对应 B.6 第 3 步） | `usage/summary` |
| 从未用过 | `team` 可见、180 天内零 `injected` / `opened` 的资产列表，带"去废弃 / 去归档"快捷 | `usage/summary`、`asset/set-status` |

权限：TA / SA；普通成员看不到（`FORBIDDEN` 时菜单不出现）。服务的 B 步：B.6。

### 4.8 `/audit` 审计

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 过滤 | 动作名、操作人、Agent、时间窗、团队（SA） | `audit/list` |
| 表 | 时间、动作、操作人、Agent、对象、结果码、`request_id` | 同上 |
| 追溯 | 点 key 前缀筛出该 key 的全部操作（B.7 泄露响应） | `audit/list` |

正文与 key 不出现在审计里（不变量 8）；页面上不提供导出（避免把审计内容带出 hub）。服务的 B 步：B.7。

## 5. 接入指南 + 客户端矩阵页（`/guide`）

### 5.1 定位

sop A.3 要求本页"按宿主给 `ck setup` 命令与远端 MCP 的 JSON/YAML/TOML 片段"。它是把 hosts.md §3–§4 的矩阵**变成可复制的操作**，而不是再写一份文档——文档是权威，页面从声明生成。

入口：顶栏"接入指南"按钮；独立页（无侧栏高亮、不占菜单项），从页内"返回"回上一页。

### 5.2 信息架构

```
/guide
├─ 页头      标题「接入指南」｜副标题一句话｜hub 地址（只读 + 复制，取自 window.location.origin）
├─ 区块 A 三步接入（步骤条）
│    1. 安装 ck      npm i -g <hub>/dl/ck.tgz          [复制]
│                    备注：Node ≥ 20；/dl 未产出时显示「当前 release 未提供安装包」（§7.2）
│    2. 登录          ck login --hub <hub>              [复制]（提示 key 从 stdin 输入，见区块 C 取 key）
│    3. 接入宿主     按宿主选卡 → 命令 + 文件片段        [复制]
├─ 区块 B 客户端矩阵（宿主卡片网格）
│    每卡：宿主名｜接入等级 A1/A0｜送达方式（hook / instructions / tool）｜期（P1 / P2 / 按需）
│    展开后三段：
│      B1 A1 命令      ck setup --host <h> --agent <team>/<name>   （先预览，--write 落盘）
│      B2 手工片段     MCP 条目 + hook 条目（按 host.json 的 format 给 JSON / YAML / TOML）
│      B3 说明         skill 目录、验收入口（ck doctor / 会话内见到注入文本）
│    宿主顺序：dsh → cinlan-harness → Claude Code → Codex CLI → Gemini CLI → OpenCode → 通用 MCP 宿主
├─ 区块 C 我的 key     前缀列表 + 「新建 key」→ 明文一次性展示 → 指向 /access 完整管理
├─ 区块 D 导入本机 skill  ck import --source <h>（按 hosts.md §8 的扫描表逐宿主列）
└─ 区块 E 排错         ck doctor 输出怎么读；401 / 403 / 404 的三种含义；RATE_LIMITED 与 Retry-After
```

### 5.3 关键设计规则

1. **不出现真 key**。A0 片段里 `Authorization: Bearer <your-user-key>` 一律使用占位符；页面明确写"key 在 `/access` 新建，只显示一次"，绝不在指引片段中暴露真实密钥。
2. **片段与声明同源**。宿主差异在 `agents/<host>/host.json` 与 `templates/`，不在页面里手抄。panel 只允许 import `sdk`（不变量 10），所以页面拿宿主声明的方式要先定（§7.3）。在那之前，片段以静态表进 panel，并与 `agents/<host>/templates/` 逐字对照做一次手工核对，把差异计为缺陷。
3. **命令参数来自当前身份**。`--hub` 取 `window.location.origin`；`--agent <team>/<name>` 给当前用户所在团队与一个占位 agent 名（如 `cc-ly`），并提示"每个宿主一个 Agent 名"。
4. **按接入等级分两栏**：A1（装了 `ck`）与 A0（装不了 Node）。A0 片段给远端 `/mcp` + 三个请求头（`Authorization`、`x-ck-agent`、`x-ck-host`），并提示"key 会落进宿主配置，优先 A1"。
5. **"未验证"格子的呈现**：hooks.md §3 里标"未验证"的宿主能力（Codex 的 hook 配置、Gemini 的 hook 形状等），页面不得写成确定事实——对应片段后面加"实验性，失败时自动降级为 tool 方式"一行。OpenCode / Hermes 在 P2 未完成适配，卡片标注"P2 待 spike / 调研"，不给可复制片段。
6. **收尾给验收动作**：每个宿主的卡片末行是"验收：`ck doctor --host <h>` 全绿；新会话里模型能引用一条团队资产"，与 install.md §7 的四项对应。

## 6. 设计语言

### 6.1 系统与方向

- 产品形态：内部管理后台（数据密集、表单 + 表格 + 抽屉）。
- 组件库：**TDesign React**（O-12），图标包 `tdesign-icons-react`。
- 基调：中性、克制、信息优先。不新增 UI 字体、不引 Tailwind（O-2 已排除），样式用 TDesign 的 CSS 变量与少量项目 CSS。

### 6.2 令牌（用 TDesign 默认，仅列本项目的用法约定）

| 维度 | 取值 | 说明 |
| --- | --- | --- |
| 字号 | 12 / 14 / 16 / 20 / 24 | 正文 14，表头 12，页面标题 20，登录页标题 24；表格内不用 11 |
| 行高 | 正文 1.5，CJK 1.6–1.8，标题 1.25 | 长正文区按 1.7 |
| 间距 | 4 的倍数，常用 8 / 12 / 16 / 24 / 32 | 分区 24–32，组内 8–12 |
| 圆角 | 4（控件）/ 8（卡片 / 抽屉）/ 无其他 | 不叠第三档 |
| 颜色 | 主色 TDesign 默认蓝；语义色只用 success / warning / error 表达状态；中性灰做 80% 表面 | 状态枚举与颜色一一对应：`active` 绿、`deprecated` 橙、`archived` 灰、`pending_review` 蓝 |
| 字体 | 系统字体栈（`system-ui` 优先，含 `"Microsoft YaHei"`）| 不引 Web 字体 |

### 6.3 页面骨架

```
┌────────────────────────────────────────────────────────────┐
│ 品牌          [团队: cinlan ▾]        [接入指南]  [用户 ▾] │ 56px
├──────────┬─────────────────────────────────────────────────┤
│ 资产库    │  页面标题                       [主操作]       │
│ 审批      │  ─────────────────────────────────────────      │
│ 配装      │  过滤条                                          │
│ 团队      │  ┌───────────────────────────────────────────┐  │
│ 访问控制  │  │ 列表 / 表格                                │  │
│ 用量      │  └───────────────────────────────────────────┘  │
│ 审计      │                                                  │
└──────────┴─────────────────────────────────────────────────┘
  240px 可折叠
```

- 侧栏 240 px，可折叠为 56 px 图标栏；菜单分组标题：资产管理（`/assets`）、治理（`/reviews`、`/usage`、`/audit`）、配装与组织（`/agents`、`/teams`、`/access`）。分组只影响视觉，不影响 §3.1 的实施顺序。
- 详情一律右侧抽屉（480–640 px），不跳页，除非需要深链（`/agents/:id`、`/teams/:id`）。
- 主操作每页一个（新建资产 / 裁决 / 保存配装 / 添加成员 / 新建 key），放在标题行右侧。

### 6.4 组件映射（TDesign）

| 用途 | TDesign 组件 | 备注 |
| --- | --- | --- |
| 布局 | `Layout` | 顶栏 + 侧栏 + 内容 |
| 菜单 | `Menu`（含 `SubMenu` 分组） | 折叠态用 `MenuItem` 图标 |
| 表格 | `Table` | 行高 44，`pagination` 接 `cursor` 时改页内翻页器（§7.5） |
| 过滤 | `Select` + `Tag` 筛选 + `Input` | 状态 / 可见性用 `Tag` 多选 |
| 抽屉 | `Drawer` | 详情、diff 用 |
| 对话框 | `Dialog` | 新建、一次性 key 展示 |
| 表单 | `Form` + `FormItem` | 校验用 TDesign `Form` rules |
| 消息 | `Message`（成功/失败）、`Notification` | 错误带 `request_id` |
| 空态 | `Empty` | 文案必带下一步动作 |
| 加载 | `Loading` / 表格 `loading` | — |
| 状态标签 | `Tag`（theme 与状态枚举映射） | 不用 emoji |
| Markdown 正文 | 不引组件：只读，`white-space: pre-wrap` + 代码块样式；**不引 react-markdown**（O-2 未批） | 若后续需要渲染 Markdown，先报备 |
| diff | `diff` 库（O-2 已批） | 浏览器端算，样式自写 |
| 图标 | `tdesign-icons-react` | 不用 emoji，不用 lucide |

### 6.5 状态设计

- 空态：每页三段（图标 + 一句说明 + 主操作）。示例：`/assets`："当前筛选下没有资产。清除筛选，或新建一个 private 资产。"
- 错误态：操作失败用 `Message`（错误枚举 + 人读文案 + `request_id`），页面级失败（如列表加载）用内联错误块 + 重试按钮；`429` 显示剩余秒数并禁用重试。
- 加载：列表用 `Table loading`；详情抽屉用骨架；预览区用行内 loading。
- 权限态：不可见 = 不出现（hub 返回的集合里就没有）；可见但无权限 = 按钮禁用 + `Tooltip` 说明（如"仅 Mgr 可改"）。

## 7. 待拍问题（不自行决定）

以下各项是走查发现的文档/语义冲突或未决设计，处理方式按 CLAUDE.md：停手报，不改权威文档。编号 `PD-n` 供 Yorker 回复时引用。

**拍板结果（2026-11-13，Yorker 拍板）：**

| 编号 | 决定 |
| --- | --- |
| PD-1 | `architecture.md` §8 加 `/guide` 路由（期 P2，纯前端，只调 `auth/verify` 与现有 key 动作） |
| PD-2 | P2 补件加「build 产出 `ck.tgz` + sha256」，`/dl` 实现后 `/guide` 写真实安装命令 |
| PD-3 | A：构建时把 `agents/<host>/` 打成一份 JSON 进 panel 静态资源，不新增动作、不改不变量 |
| PD-4 | 详情页先省去「被哪些 Agent 绑定」区块；需要时按加法给 `asset/get` 补返回字段 |
| PD-5 | 不改 API：表格用「加载更多」或前端缓存页码化；不为此加总数字段 |
| PD-6 | 设 64 KiB 阈值：超过降级为「并排查看 + 折叠」，不做行级 diff |
| PD-7 | 矩阵页只列「已适配 / P2 在做 / P2 调研」三组，未验证宿主不出现 |

**开发约定：** 实现过程中如果发现比拍板方案更好的做法，先列出来给 Yorker 重审，拍板前不直接替换。

原清单（存档）：

**PD-1 接入指南页没有路由位。** `architecture.md` §8 的路由表没有 `/guide`，而 sop A.3 与本次任务都要求这一页。建议：在 §8 加一行 `/guide`（期 P2，纯前端、只调 `auth/verify` 与现有 key 动作）。拍板后我改 architecture 并实现；在此之前 `/guide` 按本文设计但排在 §3.1 顺序之外（不影响 B.1–B.6 验收门）。

**PD-2 `ck.tgz` 未产出。** `/guide` 的安装命令依赖 `/dl/ck.tgz`，当前 hub 未实现 `/dl`（acceptance-report §5.7）。两选：在 P2 补件里加"build 产出 `ck.tgz` + sha256"（推荐，architecture §9 已把两者绑定），或 `/guide` 先显示"当前 release 未提供安装包，改用仓库内 `ck` 入口"。**已解决（2026-11-15，acceptance-report §5.7 拍板 A）**：`pnpm pack:ck` 产出 `dist/ck.tgz`，hub `/dl` 分发（`<dataDir>/dl/` 下已实测 200 + sha256 一致 + 路径穿越 404）；`/guide` 文案维持现状——hub 出线时把 ck.tgz 放进 `<dataDir>/dl/` 即生效。

**PD-3 宿主声明如何到页面。** panel 只允许 import `sdk`（不变量 10），而客户端矩阵需要 `agents/<host>/host.json` 与模板的内容。三选：
- A：构建时把 `agents/<host>/` 打一份 JSON 进 panel 的静态资源（不新增动作，不改不变量；版本随 panel 构建）。**推荐**。
- B：hub 新增只读动作 `host/list`（返回声明与模板渲染结果），面板调用。要改 api.md，属加法。
- C：页面写死片段——不可取，会与 `agents/<host>/` 漂移。

**PD-4 `/assets` 详情"被哪些 Agent 绑定"。** 现有动作里没有"按资产反查绑定"（`loadout/get` 是按 Agent 查）。两选：详情页只显示"被 N 个 Agent 绑定"的计数（要新增字段或动作），或省去该区块，用户去 `/agents` 自查。建议先省去，P2 验收门不依赖它；若 Yorker 要，按加法补 `asset/get` 的返回字段。

**PD-5 游标分页与表格。** TDesign `Table` 分页器是页码模型，我们的 API 是 `cursor`。建议表格用"加载更多"或页码化（前端缓存已取的页），不为 UI 改 API。若希望页码体验，可在 P2 补件里给 `asset/list` 等加总数字段——不做，除非 Yorker 要求。

**PD-6 `/reviews` 的 diff 数据量。** `review/get` 回两份原文，大资产（接近 256 KiB）在浏览器 diff 可能卡顿。建议超过 64 KiB 时降级为"并排查看 + 折叠"，不做行级 diff；阈值待 Yorker 认可。

**PD-7 许可范围未覆盖的宿主在矩阵页的呈现。** hosts.md §3 有 Cursor / CodeBuddy / WorkBuddy / OpenClaw / Pi 等"按需"宿主，未验证。建议矩阵页只列"已适配 / P2 在做 / P2 调研"三组，其余不出现，避免把未验证内容呈现为可用。

## 8. 组件库与依赖

O-2 + O-12 合计的 `packages/panel` 依赖（新增任何一项都要先问 Yorker）：

```json
{
  "dependencies": {
    "react": "^19",
    "react-dom": "^19",
    "diff": "^8",
    "tdesign-react": "^1",
    "tdesign-icons-react": "^0.4"
  },
  "devDependencies": {
    "vite": "^7",
    "typescript": "^5.9"
  }
}
```

- 版本号在开工时以实际 stable 为准（上面是范围，不是锁定的具体版本）；`tdesign-react` 与 React 19 的兼容性开工前验证一次（`peerDependencies`）。
- 不引：Tailwind、Zustand、react-router（八页用 TDesign 自带的导航与 `window.history` 或最小路由，见 PD 提议——若坚持路由库，需报备）、react-markdown、动画库、图标库（tdesign-icons 除外）。
- 样式：TDesign 主题 CSS 变量 + 每页一个 CSS Module；不使用全局工具类。

**2026-11-13 落地记录（实现时的实际版本与两处偏差）：**

实际安装（`packages/panel/package.json`）：`react` / `react-dom` ^19.3.1、`tdesign-react` ^1.18.6、`tdesign-icons-react` ^0.6.12、`diff` ^9.0.0、`vite` ^8.3.8、`typescript` ^7.0.2，加 `@types/react` / `@types/react-dom` ^19.3.0（O-22）；未新增其他依赖。React 19 需在入口先 `import "tdesign-react/es/_util/react-19-adapter"` 再挂载，样式走 `tdesign-react/es/style/index.css`。

两处偏差（按 §7 规矩列出，等 Yorker 重审，暂按现状）：

1. **样式不是「每页一个 CSS Module」，而是一份全局 `src/styles.css`**（`ck-*` 语义类 + `:root` 令牌）。原因：八页共享同一套壳、表格、状态块与详情栅格，拆成 CSS Module 会把同一批类名在八个文件里重复声明，或逼出更重的抽象；单文件 780 行仍按 §6 的令牌分层组织（壳 / 页面头 / 状态 / 代码 / 详情栅格 / 配装 / KPI / diff / 指南）。如坚持 CSS Module，改造成本约一天，样式本身不用改。
2. **`/audit` 的 detail 悬浮层用 `Popup`，时间筛选用原生 `<input type="datetime-local" class="ck-input">`**。原因：TDesign 1.18.6 没有导出 `Popover`（只有 `Popup` / `Popconfirm`），`Input` 的 `type` 联合也不含 `datetime-local`。视觉上按 `ck-input` 令牌对齐，不引入新组件。

**2026-11-15 视觉收敛（Yorker 提「有点丑」后的整轮精修，decisions O-41）：**

§6 的令牌骨架不变（字号 12/13/14/20/24、4pt 网格、主色只用 TDesign 主色），改的是三件系统性的事——改前先用 headless 浏览器对十页做了 computed-style 实测（`scripts/ui-measure.mjs`，当时在 `%TEMP%`，2026-11-16 收进仓库；种子为真实感中文数据）：

1. **底色写死为冷调浅灰 `#f5f6f8`**：实测发现 `--td-bg-color-page` 在 1.18.6 里解析成 `#eeeeee`——整屏死灰是「丑」的第一来源。改为显式值，不再依赖 TDesign token 的解析。
2. **chrome 与内容分层**：顶栏、侧栏（含 `t-menu` 强制透明）与页面底同色，白卡只属于主区；消掉「白侧栏 + 灰底」的后台模板感。
3. **卡片语言统一为一层**：白底 + 极淡边框（`#e8e9ec`）、无阴影（实测改前每页阴影 0–5 个波动）；浮层（登录卡）才允许影。空态去掉虚线盒改纯排版；`ck-input` 圆角 4→3 对齐 TDesign 控件；侧栏菜单项 6px 圆角；`/guide` 折叠条目补 hover 反馈；登录页加品牌圆形图标锚点（整块面板唯一允许的「大胆」位置，`Login.tsx` +4 行）。

改后实测：十页 `bodyBg` 全部 `rgb(245,246,248)`、页面阴影归零、圆角集合收敛为 0/3/6/8/50%。`pnpm -F panel build` + 41 测试 + `e2e:panel` 10/10 无回归。已知 gap：`--ck-text-3`（TDesign placeholder 色，≈3.8:1）用于 12px 提示文字低于 AA 4.5:1，属 TDesign 体系值未动，在意的话升 `--ck-text-2`；暗色主题未做（`theme="light"` 全局，panel-design §6 当时就定亮色单主题）。**2026-11-16：对比度 gap 已闭（O-42）**——五处提示字（login-foot / field-hint / empty-hint / error-meta / diff-no）升 `--ck-text-2`（`#0009`，白底 5.7:1、灰底 5.3:1，达 AA），`--ck-text-3` 令牌删除；暗色主题仍未做。

**2026-11-16 侧栏修复与列表统一（LY 截图反馈两轮：菜单栏不对 / 列表要统一，decisions O-41 追记）：**

1. **侧栏 1px 横向滚动条**：TDesign `Menu` 的 `width={[240,56]}` 往 `.t-default-menu` 写内联 `width:240px`，而 sider 内容 border-box（含滚动条后 239px）差 1px，叠加 `overflow-y:auto` 按规范判 `overflow-x:auto`。修法：`.ck-sider .t-default-menu { width: 100% !important }` + `.ck-sider { overflow: hidden auto }`。
2. **「半截白带」根因**：`Menu theme="light"` 的白底写死在 `.t-default-menu` wrapper 上，inner ul 透明盖不住——上一轮的「`t-menu` 强制透明」策略失效。修法：wrapper 改 `background: transparent`；菜单项选择器提到 `.ck-sider .t-default-menu .t-menu__item…`（0,4,0 压过 TDesign 默认），折叠态 active 项从默认灰恢复品牌蓝。
3. **窄视口自动收起**：原 ≤900px 媒体查询只把 sider 压到 56px，Menu 仍展开态 → 22 个元素溢出被裁。`Shell.tsx` 用 `matchMedia("(max-width: 900px)")` 同步 `narrow` 状态，`folded = collapsed || narrow`，窄屏隐藏手动折叠按钮。
4. **列表统一进白卡**：Assets/Reviews/Audit/Agents/Teams/Usage/AgentDetail 的表此前裸贴灰底、Access/TeamDetail 在白卡，且 Audit/Usage/Access/TeamDetail 用 `size="small"` 行高劈两派。统一：全部 `<section class="ck-panel">` 包裹（Assets/Audit 连 loadmore 进卡）、全站表格去 `size="small"`（按钮保留）；`.ck-panel` 补 `overflow: hidden`（末行 hover 不戳出圆角）、卡内 `.ck-loadmore` 收紧 8px 0 0。

实测：七页（assets/reviews/audit/agents/teams/usage/access）inPanel 全 true、panel padding 16px、th 10px 12px、td 12px、同一 `#e8e9ec` 分隔线；展开/折叠/窄窗三态逐一看过。回归：panel 41 + `e2e:panel` 10/10。


## 9. 验收要点（与 §C 看板对齐）

- 本文勾掉 §C 225 行后，panel 实现（226 行）按 §3.1 的顺序落地。
- 每页交付时对照 §4 的表格逐行检查：区域齐全、动作映射到 api.md 已注册的动作、三态齐全（空 / 加载 / 错误）、长标题与大正文有处理。
- 验收门（sop §C 231）：不靠 CLI 仅用 panel 走完 B.1–B.6；每页的"服务的 B 步"是这条门的最小路径。
- 本文不产出代码；§7 的 PD-1 至 PD-7 已于 2026-11-13 拍板，panel 实现按拍板结果推进（开发中发现更优方案时先报 Yorker 重审）。
