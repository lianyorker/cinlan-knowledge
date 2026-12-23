# 星澜记忆中枢（cinlan-knowledge）

<p>
  <a href="https://github.com/lianyorker/cinlan-knowledge/releases/tag/v2.0.0"><img src="https://img.shields.io/badge/Release-v2.0.0-2563EB?style=flat-square" alt="Release v2.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-0D9488?style=flat-square" alt="Apache-2.0 License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="#系统架构"><img src="https://img.shields.io/badge/Storage-SQLite%20%2B%20FTS5%20%2B%20sqlite--vec-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite + FTS5 + sqlite-vec" /></a>
  <a href="#15-个同源-mcp-工具全景"><img src="https://img.shields.io/badge/MCP-15%20Tools%20stdio%20%26%20HTTP-6E56CF?style=flat-square" alt="15 Isomorphic MCP Tools" /></a>
  <a href="#适配宿主矩阵"><img src="https://img.shields.io/badge/Hosts-8%2B%20%26%20OpenAI%20SDK-0EA5E9?style=flat-square" alt="8+ Coding Hosts & SDK" /></a>
</p>

**简体中文** | [English](./README-us.md) · [GitHub 仓库](https://github.com/lianyorker/cinlan-knowledge)

面向超级 Agent、多 Agent 蜂群与工程团队的**云端认知记忆大脑（Cognitive Cloud Brain OS）**。

在一个进程、一个端口（默认 `8424`）、一个 SQLite 数据库文件内，把代码仓库、会话经历、工程铁律、常驻活页面（Living Pages）、实体图谱、可执行技能（`SKILL.md`）与运维手册统一沉淀为**受权限治理、可四路联想、可自进化、跨宿主实时同步**的云端知识基础设施。

---

## 核心特性

- **四类知识资产 + 项目作用域 + 认识论分型 + 四档权限治理**
  统一管理 `memory`（支持 `directive` 铁律 / `world` 事实 / `experience` 经历 / `observation` 观察 四类认识论分型与 `global` / `project:<repo>` 作用域隔离）、`skill`（可物化技能包）、`wiki` 与 `codegraph`。新资产默认 `private`，按需显式共享为 `restricted`、`team` 或 `agent`，配合审批门与 **Memory Guard**（PII 凭据 + Prompt Injection 提示词投毒预检）杜绝越权与记忆投毒。
- **四路并行检索 + 轻量实体图谱 + 多步 Agentic Reflect 反思**
  融合 **FTS5 词面匹配 + `sqlite-vec` 稠密向量 + 2-hop 实体图谱联想 + 中英双语自然语言时间解析**（支持“上周”/`last 7 days`/`since`/`until` 与 `occurred_at` 双时间戳），每跳严格内嵌 `ACCESSIBLE_SQL` 零侧信道泄露。`asset/ask` 支持 `low / medium / high` 三档预算自主反思循环，返回带 `[1][2]` 出处的答案、推理轨迹与追查实体清单。
- **常驻源查询活页面（Living Pages）+ 主动上下文编译器 + Git 一键冷启动**
  - **Living Pages**：支持为任意项目一键初始化 4 份标准架构活页（组件地图、工程红线、关键决策、运维手册），新记忆写入自动标脏、按源查询从团队共享资产自动刷新并保留 ACL 过滤后的 `based_on` 溯源链。
  - **主动上下文编译器（`context/compile`）**：按当前任务与项目作用域，在预算内动态编排 **Directive 硬铁律 + 活页面 + 4 路任务召回 + 匹配技能**，并执行 XML 框架防闭合转义，彻底消除静态配装预算溢出。
  - **Experience → Skill 技能蒸馏**：自动聚类高频复现的排障/部署经验，蒸馏为标准可执行 `SKILL.md` 私有草稿进入收件箱。
  - **Git 仓库一键冷启动**：`ck import --git <repo> --bootstrap-pages` 安全挖掘目录结构与提交演进历史并生成首批项目活页；CLI 钩子自动感知当前仓库 `project:<repo>` 作用域。
- **蜂群实时共享黑板（SSE）+ 零依赖通用 SDK（`wrapOpenAI`）**
  新增 `GET /api/v1/events` 强鉴权 SSE 事件流（按团队成员与 `canRead` 逐条过滤、单 Key/全局连接数防 DoS），多 Agent 实时感知新共享知识与活页刷新；`@cinlan/knowledge-sdk` 内置 `CinlanBrainClient` 与 `wrapOpenAI` 透明中间件，一行代码为任意非 MCP 自研 Agent 赋能 fail-open 云端记忆。
- **15 个双面同源 MCP 工具 + 8+ 主流宿主 + 双语认知大脑控制台**
  内置 `/panel/brain` 认知大脑页面（活页面管理、实体图谱探索、摄入趋势图与技能蒸馏）、3D 旋涡记忆星图、`/panel/evolution` LLM Requests 可观测日志与零写入 Retain/Memory Guard 沙盒、全站中英双语切换与单机自治热运维。

---

## 系统架构

```text
         管理与协作面                                   多宿主运行面（开发者本机 / 远端环境）
  Web 控制台 (/panel/ 3D 星图与治理) ─┐          ┌─ 宿主 ── stdio MCP ──────────▶ ck mcp   ─┐
  ck import (--docs / --source) ──────┤          ├─ 宿主 ── 启动/每轮/收尾钩子 ─▶ ck hook  ─┤
  ck rpc / Webhook 事件订阅 ──────────┤          ├─ 宿主 ── 免安装直连 (/mcp) ──────────────┤
                                      ▼          ▼                                          │
                  ┌─────────────────────────────────────────────────────────────────────────┴─┐
                  │ hub   POST /api/v1/<domain>/<action>  │  POST /mcp  │  /panel/  │  /dl/   │
                  │       Bearer Key 认证 · 细粒度 Key Scopes · 滑动窗口限流 · Gzip/Brotli    │
                  ├───────────────────────────────────────────────────────────────────────────┤
                  │ cognitive & evolution                                                     │
                  │       混合向量化 · Auto-Tag · Auto-Reflect · 图谱发现 · RAG · Webhook     │
                  ├───────────────────────────────────────────────────────────────────────────┤
                  │ core  meta │ asset │ access │ loadout │ review │ link │ similarity │ pii  │
                  │       search (FTS5 + vec0 + 二阶段精排) │ feedback │ evolution │ audit    │
                  ├───────────────────────────────────────────────────────────────────────────┤
                  │ SQLite 单文件（WAL · 关系与多版本表 · FTS5 全文索引 · sqlite-vec 向量表） │
                  └───────────────────────────────────────────────────────────────────────────┘
```

---

## 快速开始

### 一、服务端部署与启动（管理员）

环境要求：**Node.js ≥ 24**、**pnpm 10.33.0**。

```bash
# 1. 安装依赖并全量构建（含前端控制台与 ck 客户端分发包）
pnpm install
pnpm pack:ck

# 2. 准备配置文件 knowledge.config.json
cat > knowledge.config.json << 'EOF'
{
  "dataDir": "./data",
  "listen": { "host": "127.0.0.1", "port": 8424, "allowedOrigins": [] },
  "limits": { "maxBodyBytes": 26214400, "maxContentBytes": 262144, "maxFileBytes": 5242880 },
  "log": { "level": "info" },
  "embedding": { "dims": 256, "provider": "local" },
  "backup": { "every": "24h", "keep": 14 },
  "evolution": {
    "every": "6h",
    "adopt_after_hours": 24,
    "archive_after_days": 14,
    "auto_loadout": true,
    "auto_budget_chars": 12000,
    "auto_inject_max": 6,
    "auto_catalog_max": 25
  }
}
EOF

# 3. 初始化首个系统管理员（仅首次执行，明文 Key 只显示一次，请妥善保存）
node packages/hub/dist/bin.js bootstrap --config ./knowledge.config.json --name admin --display-name "管理员"

# 4. 将客户端安装包放入下载目录（供团队成员一键 npm i -g 安装）
mkdir -p ./data/dl && cp ./dist/ck.tgz ./data/dl/ck.tgz

# 5. 启动 Hub 服务
node packages/hub/dist/bin.js serve --config ./knowledge.config.json
```

启动后浏览器访问 `http://127.0.0.1:8424/panel/` 登录控制台：
- 在 **团队** 创建团队并添加成员；
- 在 **自进化与模型** 可免重启在线配置 OpenAI 兼容 LLM、远端语义向量模型（如 `baai/bge-m3` `1024d`）与事件通知 Webhook。

---

### 二、团队成员 3 分钟接入（客户端）

成员拿到管理员签发的个人密钥（或在控制台 **访问控制** 自行签发密钥）后，在本机终端执行：

```bash
# 1. 从团队 Hub 直接全局安装 ck CLI
npm install -g https://<your-hub-domain>/dl/ck.tgz

# 2. 登录（回车后粘贴个人 Key，以 0600 权限保存在 ~/.cinlan-knowledge/）
ck login --hub https://<your-hub-domain>

# 3. 一键预览并写入宿主配置（以 claude-code 为例，先不带 --write 预览，确认无误加 --write 落盘）
ck setup --host claude-code --agent <team-slug>/my-agent --write

# 4. 全链路自检（核对配置、连通性、版本、钩子、Skill 目录与配装解析）
ck doctor --host claude-code
```

> 装不了 Node.js / `ck` 的受限环境可直接使用 **A0 免安装 HTTP MCP**，详见控制台 `/panel/guide` 自动生成的客户端配置片段。

---

### 三、开启「零督促自动回忆 + 会话自动沉淀」（推荐）

在支持生命周期钩子的宿主（如 Claude Code `~/.claude/settings.json`）中配置 `UserPromptSubmit` 与 `SessionEnd`，即可实现**发问前自动带入相关历史方案、结束后自动提炼草稿**：

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "ck hook prompt-recall --host claude-code --agent <team-slug>/my-agent",
            "timeout": 5
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "ck hook session-end --host claude-code --agent <team-slug>/my-agent",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

---

## 适配宿主矩阵

| 宿主标识（`--host`） | 客户端名称 | 接入通道 | 启动配装与技能物化 |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `stdio` / `http` MCP + `SessionStart` / `UserPromptSubmit` / `SessionEnd` 钩子 | `~/.claude/skills` 自动物化 |
| `windsurf` | Windsurf (Cascade) | `stdio` / `http` MCP | `~/.codeium/windsurf/skills` 自动物化 |
| `codex` | Codex CLI | `stdio` / `http` MCP + `hooks.json` 信任签名自动注册 | `~/.agents/skills` 自动物化 |
| `gemini-cli` | Gemini CLI | `stdio` / `http` MCP + `SessionStart` 钩子 | `~/.gemini/skills` 自动物化 |
| `opencode` | OpenCode | `stdio` (`local`) / `http` (`remote`) MCP | `~/.config/opencode/skills` 自动物化 |
| `hermes` | Hermes Agent | `stdio` / `http` MCP + `pre_llm_call` 钩子与批准表同步 | `~/.hermes/skills` 自动物化 |
| `cinlan-harness` | Cinlan Harness | YAML 标记块结构化接入 | `~/.cinlan-harness/skills` 自动物化 |
| `dsh` | DSH | YAML 标记块结构化接入 | `~/.dsh/skills` 自动物化 |
| `generic` | 其他任意 MCP 客户端 | `ck setup --host generic --agent <team>/<name>` 打印标准片段 | 按客户端支持配置 |

---

## 15 个同源 MCP 工具全景

所有工具在 `ck mcp`（stdio）与 `POST /mcp`（HTTP）双端逐字段同源：

| 分类 | 工具名 | 用途说明 |
| --- | --- | --- |
| **检索与反思** | `knowledge_search` | 四路并行检索（FTS5 + 向量 + 2-hop 实体图谱 + 时间解析）；支持 `scope` / `memory_kinds` / `since` / `until` / `types` / `tags` |
| | `knowledge_open` | 按资产 ID（及可选历史版本号）读取完整正文与附属文件列表，并记录真实打开热度 |
| | `knowledge_ask` | 支持 `budget=low\|medium\|high` 的多步 Agentic Reflect 溯源反思问答，返回带 `[1][2]` 出处的结论、推理轨迹与追查实体 |
| | `knowledge_compile_context` | **主动上下文编译器**：按任务与项目作用域动态组装 Directive + 活页面 + 4 路任务召回 + 技能路由 |
| | `knowledge_pages` | 查阅或刷新团队/项目作用域下的常驻活页面（Living Pages） |
| | `knowledge_history` | 查看指定可读资产的已提交版本演进历史 |
| **沉淀与进化** | `knowledge_save` | 新建本人私有记忆（支持 `scope` / `memory_kind` / `occurred_at` 与自动去重）或提交新版本纠正 |
| | `knowledge_session_report` | 会话内批量上报 1~5 条原子候选记忆，直落私有收件箱草稿并累计跨会话实证数 |
| | `knowledge_extract` | 按 `concise` / `exhaustive` / `verbatim` / `git` 策略自动提炼结构化草稿并附带 Memory Guard 预警 |
| | `knowledge_feedback` | 对记忆标记 `helpful` / `outdated` / `wrong`，直接驱动检索排序与自进化优胜劣汰 |
| **共享与治理** | `knowledge_share` | 申请将私有资产提升为团队共享（按团队策略直通或生成审批单） |
| | `knowledge_link` | 查询、创建或删除资产间的有向知识图谱边（`supersedes` / `contradicts` / `depends_on` / `derived_from` / `relates_to`） |
| | `knowledge_forget` | 归档当前团队下本人的私有记忆（立即退出检索与新配装） |
| | `knowledge_restore` | 恢复本人已归档的私有记忆 |
| | `knowledge_status` | 自检连通性、用户/团队/Agent、配装来源回执、缓存一致性、待审数量及当前密钥 `key_scopes` 权限模式 |

---

## `ck` 命令行速查

```bash
# 身份与体检
ck login --hub <url> [--no-verify]
ck doctor [--host <host>]
ck --version

# 宿主配置接线与技能物化同步
ck setup --host <host> --agent <team>/<name> [--transport stdio|http] [--rules] [--write]
ck skills sync --host <host> --agent <team>/<name>

# 运行时通道与自动化钩子
ck mcp --host <host> --agent <team>/<name> [--baseline brief|full]
ck hook session-start --host <host> --agent <team>/<name>
ck hook prompt-recall --host <host> --agent <team>/<name> [--prompt <text>]
ck hook session-end --host <host> --agent <team>/<name> [--file <transcript-path>]

# Git 仓库一键冷启动（挖掘目录架构与近期提交，可选 --share 共享与 --bootstrap-pages 生成 4 份标准活页面）
ck import --git <repo-dir> --team <slug> [--scope project:<name>] [--commits 40] [--share] [--bootstrap-pages] [--dry-run]

# 批量导入 Markdown 文档目录 / Wiki 知识库（解析 Frontmatter，支持 --share 团队共享与增量 --update）
ck import --docs <dir> --team <slug> [--type memory|wiki] [--layer atom|core|profile] [--tags a,b] [--share] [--dry-run] [--update]

# 递归批量导入任意目录树下的技能包（SKILL.md + 附属脚本/模板，支持高达 600 文件/技能包）
ck import --skills <dir> --team <slug> [--tags a,b] [--share] [--yes] [--dry-run] [--update]

# 批量导入本机客户端既有技能（SKILL.md）
ck import --source <host> [--team <slug>] [--workspace <dir>] [--share] [--yes] [--dry-run] [--update]

# 外置向量同步、单资产/团队心智反射与通用 RPC 调试
ck embeddings sync --url <base> --model <model> [--api-key <key>] [--team <slug>] [--dry-run]
ck reflect --team <slug> --url <base> --model <model> [--api-key <key>] [--dry-run]
ck rpc <domain/action> '<json-body>'
```

---

## 安全、权限与运维设计

- **最小权限密钥（Key Scopes）与零停机轮换**：支持签发仅含 `read`、`write`、`mcp`、`admin` 子集的受限密钥（例如给只读 Agent 仅授 `["read", "mcp"]`）；支持 `user-key/rotate` 一键签发同配置新密钥并原子吊销旧密钥；数据库仅存储密钥 SHA-256 摘要。
- **防泄密审计**：`audit` 表仅追加（append-only），内核层强制拦截任何包含正文、文件字节、密码或密钥字样的字段；控制台支持按条件筛选并一键导出 **CSV（UTF-8 BOM）** 与 **JSON**。
- **异步事件 Webhook**：支持为 `review.pending`（新审批待办）、`evolution.reflect`（心智模型蒸馏完成）、`system.error`（后台调度异常）配置 HTTP/HTTPS 推送与 `X-CK-Signature`（HMAC-SHA256）验签，超时隔离永不阻塞主事务。
- **在线热运维**：控制台一键触发 `system/backup`（`VACUUM INTO` 一致性热快照与自动轮转）、`system/integrity`（全库现行版本哈希与 FTS 索引一致性复算）和 `system/compact`（清理孤儿向量分块、陈旧拒稿并执行 `VACUUM + PRAGMA optimize` 回收磁盘空间）。

---

## 仓库结构与质量门禁

```text
cinlan-knowledge/
  packages/
    sdk/       @cinlan/knowledge-sdk    RPC 契约类型、实体定义、统一信封与错误码枚举
    core/      @cinlan/knowledge-core   零 HTTP 领域内核（权限矩阵、配装、检索精排、图谱、自进化、审计、备份）
    mcp/       @cinlan/knowledge-mcp    15 个同源 MCP 工具定义与 instructions 渲染
    hub/       @cinlan/knowledge-hub    HTTP 服务、/mcp 端点、认知与自进化调度、热配置、Webhook 与静态面板托管
    cli/       @cinlan/knowledge-cli    ck 命令行工具（接入、体检、钩子、技能同步、文档与技能导入）
    panel/     @cinlan/knowledge-panel  Web 管理控制台（React 19 + TDesign + Three.js 3D 旋涡星图）
  agents/      8 大宿主接入声明（host.json）与配置模板
  scripts/     ck.tgz 独立打包脚本、记忆智能基准评测与端到端隔离验收套件
  docs/        架构蓝图、数据模型、API 规范与运营 SOP
```

### 本地开发与全量验收

```bash
pnpm build          # 全仓拓扑构建
pnpm typecheck      # 6 个子包严格类型检查
pnpm test           # 全量单元测试（权限矩阵、防泄露、双面 MCP 同源、自进化、导入与钩子）
pnpm eval:memory    # 记忆智能基准评测（跨语言混合召回 Recall@5、自动配装不变量、负反馈安全、自进化收敛）
pnpm e2e            # 后端全生命周期配装、共享审批与吊销隔离 E2E
pnpm e2e:panel      # 无头浏览器控制台 11 项全流程 + 320px~1920px 响应式零溢出验收
pnpm pack:ck        # 产出可独立分发的 dist/ck.tgz
```

---

## 设计与运维文档索引

- [docs/blueprint.md](docs/blueprint.md) —— 架构不变量、分层边界与红线约定
- [docs/architecture.md](docs/architecture.md) —— 核心组件、主数据流、运行面通道与部署形态
- [docs/hosts.md](docs/hosts.md) —— 宿主适配矩阵、A0–A3 接入等级与新增宿主规范
- [docs/loadout.md](docs/loadout.md) —— 配装解析算法、预算控制、分层压缩与 Skill 物化机制
- [docs/data-model.md](docs/data-model.md) —— SQLite Schema、可见性权限矩阵、版本状态机与审批策略
- [docs/api.md](docs/api.md) —— HTTP RPC 与 `/mcp` 协议契约、错误码枚举及请求示例
- [docs/install.md](docs/install.md) —— 生产环境部署、Systemd 托管、备份恢复与故障排查指南
- [docs/sop.md](docs/sop.md) —— 研发验收门禁与日常团队知识治理运营 SOP
- [docs/decisions.md](docs/decisions.md) —— 关键架构取舍记录与演进台账
- [docs/comparison.md](docs/comparison.md) —— 架构定位、能力边界与演进路线
