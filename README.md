<div align="center">

<img src="./packages/panel/public/cinlan-mark.png" width="76" height="76" alt="Cinlan Memory" />

# 星澜记忆中枢（Cinlan Memory Hub）

**会自主思考的 Agent 云端长期记忆与认知大脑操作系统**

<p>
  <a href="https://github.com/lianyorker/cinlan-knowledge/releases/tag/v3.2.0"><img src="https://img.shields.io/badge/Release-v3.2.0-2563EB?style=flat-square" alt="Release v3.2.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0D9488?style=flat-square" alt="MIT License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="#五平台原生兼容与集群扩展"><img src="https://img.shields.io/badge/Platforms-Linux%20%7C%20macOS%20%7C%20Windows-0284C7?style=flat-square" alt="5 Platforms" /></a>
  <a href="#18-个双面同源-mcp-工具"><img src="https://img.shields.io/badge/MCP-18%20Tools%20stdio%20%26%20HTTP-6E56CF?style=flat-square" alt="18 Isomorphic MCP Tools" /></a>
  <a href="#实测准确性与性能基准"><img src="https://img.shields.io/badge/60--Case%20Accuracy-93.3%25-10B981?style=flat-square" alt="93.3% Accuracy" /></a>
</p>

**简体中文** · [English](./README-us.md) · [官方首页（独立静态站）](https://lianyorker.github.io/cinlan-knowledge/) · [GitHub Releases](https://github.com/lianyorker/cinlan-knowledge/releases)

</div>

---

## 为什么选择星澜记忆？

大多数记忆工具只做到“把历史对话塞进向量库再搜出来”，停留在**被动检索**阶段；一旦跨项目、跨团队、跨宿主协作或面对需要**跳出既有提示词、自己举一反三**的复杂任务，静态检索就会失效。

**星澜记忆中枢 v3.2** 为超级 Agent、多 Agent 蜂群与工程团队构建了完整的**云端认知记忆 + 自主自进化基础设施**：

- **不止记住，更能自主推演（Autonomous Thinking Brain v3.0）**：领域无关地沉淀成功/失败推理轨迹（`Trajectory`）→ 抽象可跨场景迁移的策略演化树（`Decision Model`）→ 后台自主推演用户未显式提及的盲区方案与验证路径（`Dreaming Hypothesis`）→ 新会话自动通过 `context/compile` 与 SSE 主动投喂；实证成立即自动转正为高置信经验记忆。
- **四路并行检索 + 知识图谱 1-hop/2-hop + 双语时间窗**：单次检索并行融合 **FTS5 词面 + 稠密语义向量 + 实体与知识图谱联想 + 中英双语自然语言时间解析**，叠加 `supersedes` 替代降权与效用反馈闭环，每跳内嵌 `ACCESSIBLE_SQL` 严格零越权。
- **单机极简 → 高可用多节点集群平滑演进**：个人或中小团队可零外部依赖单进程启动（SQLite WAL + FTS5 + `sqlite-vec`，5,000 条向量资产仅占 **168 MB** 内存）；百人以上组织可一键拉起 **Nginx LB + 多 Hub 无状态节点 + PostgreSQL 17 (`pgvector` HNSW) + Redis 7 Pub/Sub 跨节点事件总线**。
- **企业级隐私隔离与记忆投毒防护**：四档权限模型（`private / restricted / team / agent`）+ 审批门 + **Memory Guard**（实时拦截 PII 密钥泄露与 Prompt Injection 框架闭合攻击）+ 不可篡改审计日志。

---

## 实测准确性与性能基准

所有指标均由仓库内置脚本在完全隔离的本地数据库上离线实测生成，**零云端刷分、零手工修饰**，欢迎随时一行命令复跑验证：

```bash
pnpm bench:accuracy   # 60 题 × 6 大维度长程多会话准确性评测
pnpm bench:perf       # 1,000 / 5,000 条向量资产吞吐、延迟与内存占用实测
pnpm eval:memory      # 四大认知引擎 SLO 回归门禁
```

<p align="center">
  <img src="./docs/assets/benchmark-accuracy.svg" alt="Cinlan Memory v3.0 Accuracy Benchmark" width="100%" />
</p>

| 评测维度（60 题长程多会话隔离实测） | Cinlan v3.0 四路认知引擎 | 纯 FTS5 词面基线 | 关键机制 |
|---|---:|---:|---|
| 1. 单会话精确事实召回 (R@5) | **100.0%** (10/10) | 100.0% (10/10) | BM25 + 标题/标签加权 |
| 2. 跨会话 2-Hop 实体与图谱联想 (R@5) | **80.0%** (8/10) | 80.0% (8/10) | 实体图谱 + `asset_link` 1-hop 扩展 |
| 3. 双语自然语言时间窗推理 (Top-1) | **100.0%** (10/10) | 40.0% (4/10) | 自动剥离时间短语 + `occurred_at` 窗内提权 |
| 4. 知识迭代与 Supersedes 替代消歧 (Top-1) | **100.0%** (10/10) | 0.0% (0/10) | `supersedes` 替代边 + 负反馈降权 |
| 5. 零 API 本地跨语言语义召回 (R@5) | **80.0%** (8/10) | 0.0% (0/10) | 内置双语多尺度语义向量 + RRF 精排 |
| 6. 隐私隔离、过期阻断与投毒防护 | **100.0%** (10/10) | 0.0% (0/10) | `ACCESSIBLE_SQL` + 过期过滤 + XML 防闭合 |
| **综合总分（Overall）** | **93.3% (56/60)** | **36.7% (22/60)** | **+56.6% 绝对提升（纯本地零 API）** |

<p align="center">
  <img src="./docs/assets/benchmark-latency.svg" alt="Cinlan Memory v3.0 Latency and Footprint" width="100%" />
</p>

| 数据规模（含 FTS5 + `sqlite-vec` 向量 + 实体图谱） | 写入吞吐 | 4 路检索 p50 / p95 / p99 | 主动编译 `context/compile` p50 / p95 | 进程 RSS 内存 | SQLite 库体积 |
|---:|---:|---:|---:|---:|---:|
| **1,000 条资产** | **392 ops/s** | **10.99 / 14.21 / 18.76 ms** | **0.67 / 0.87 ms** | **130.4 MB** | **4.64 MB** |
| **5,000 条资产** | **233 ops/s** | **44.36 / 51.72 / 57.45 ms** | **1.60 / 2.52 ms** | **168.4 MB** | **21.43 MB** |

> 生产参考：单节点运行 750+ 资产、1024 维外部向量与 6,000+ 实体图谱，实测常驻峰值内存约 **303 MB**，整库磁盘约 **91 MB**。

---

## 自主思考与自进化引擎（Autonomous Thinking Brain v3.2）

星澜记忆不写死任何单一行业或场景规则，而是提供**完全领域无关的四阶段自主认知闭环**：

```text
  ┌──────────────────────────┐     ┌──────────────────────────────┐
  │ 1. Trajectory 推理轨迹    │────▶│ 2. Decision Model 抽象决策树 │
  │ 目标 · 前提 · 尝试 · 负约束 │     │ 前提条件 → 多分支策略 → 反模式 │
  └──────────────────────────┘     └──────────────┬───────────────┘
                                                  │  brain/dream (LLM 或零模型确定性推演)
                                                  ▼
  ┌──────────────────────────┐     ┌──────────────────────────────┐
  │ 4. 实证反馈与经验转正     │◀────│ 3. Proactive Hypotheses 假设 │
  │ 验证成立 → 自动晋升经验记忆 │     │ 跨领域推演盲区路径 B/C + 验证步 │
  └──────────────────────────┘     └──────────────┬───────────────┘
                                                  ▼
                 context/compile 主动注入新会话 + SSE / Webhook 实时广播
```

- **严格隐私隔离 + 策略自演化**：`brain/dream` 严格区分个人推演（`personal=true`，仅读本人私有轨迹并演化个人私有策略树与假设）与团队推演（`personal=false`，需团队管理员权限，**绝不摄入任何成员的私有轨迹或私有记忆**）。新轨迹自动更新匹配策略树的贝叶斯置信度与分支胜率，连续低胜率策略自动自然淘汰，并支持跨领域结构原型类比迁移。
- **7 阶段全自动睡眠循环 + 假设认领验真闭环**：12h 定时睡眠整理自动串起「归类 → 心智模型 → 向量 → 语义连边 → 活页刷新 → 团队/私有推演 → 经验→技能蒸馏」并推送进化简报；Agent 可通过 `hypothesis/claim`（带租约锁）认领盲区假设跑隔离验证并回写结论。
- **全宿主零督促回流**：支持 `ck hook prompt-recall`（直连 `context/compile`）、`ck hook session-end`（单次提炼草稿+轨迹+隐式反馈+假设核验）以及面向纯 MCP 宿主的本地会话监听器 `ck watch` + 跨天复用隐式效用反馈。
- **零外部模型可用**：未配置外部 LLM 时自动启用确定性启发式策略归纳与交叉推演，接入 OpenAI 兼容 LLM 后可自动升级为深度语义推理（内置控制字符/尾逗号/未转义引号三重容错 JSON 解析）。

---

## 五平台原生兼容与集群扩展

| 平台 / 架构 | `ck` CLI（纯 JS 零原生依赖） | Hub 服务端（Node ≥ 24 + `sqlite-vec`） | CI 自动验证 |
|---|:---:|:---:|:---:|
| **Linux (x86_64)** | 原生支持 | 原生支持（含预编译 `sqlite-vec`） | `ubuntu-latest` |
| **Linux (ARM64 / aarch64)** | 原生支持 | 原生支持（含预编译 `sqlite-vec`） | `ubuntu-24.04-arm` |
| **macOS (Apple Silicon / arm64)** | 原生支持 | 原生支持（含预编译 `sqlite-vec`） | `macos-14` |
| **macOS (Intel / x86_64)** | 原生支持 | 原生支持（含预编译 `sqlite-vec`） | `macos-13` |
| **Windows (x86_64)** | 原生支持 | 原生支持（含预编译 `sqlite-vec`） | `windows-latest` |
| **Docker Multi-Arch** | 内置 `/dl/ck.tgz` | `linux/amd64` & `linux/arm64` | Buildx CI |

### 部署模式对比

| 维度 | 单机极简模式（默认） | 高并发多节点 HA 集群模式 |
|---|---|---|
| **存储引擎** | SQLite WAL + FTS5 + `sqlite-vec`（单文件） | PostgreSQL 17 + `pgvector` HNSW + `pg_trgm`（`PostgresStorageAdapter`） |
| **实时事件总线** | 进程内 SSE 黑板 | 零依赖原生 TCP **Redis 7 RESP2 Pub/Sub**（跨节点 SSE 广播 + 回声抑制） |
| **负载均衡** | 单节点直连或单反代 | Nginx `least_conn` + `/api/v1/events` & `/mcp` 零缓冲流式透传 |
| **一键启动** | `node packages/hub/lib/bin.js serve` | `docker compose -f docker-compose.cluster.yml up -d --build` |
| **隐私边界** | 单机强隔离 | `visibility === "private"` 事件**永不发往共享 Redis 总线** |

---

## 快速开始

### 1. 客户端 3 分钟接入（适用于任意平台）

```bash
# 安装零原生依赖的 ck CLI（从团队 Hub 直接下载）
npm install -g https://<your-hub-domain>/dl/ck.tgz

# 登录（个人 Key 以 0600 权限保存在 ~/.cinlan-knowledge/）
ck login --hub https://<your-hub-domain>

# 一键绑定本机编程宿主（Claude Code / Codex / Windsurf / Gemini CLI / OpenCode / Hermes 等）
ck bind --team <team-slug>

# 为任意 Git 仓库冷启动知识库并初始化 4 份常驻活页面（Living Pages）
ck import --git . --team <team-slug> --bootstrap-pages

# 纯 MCP 宿主（Windsurf / Cursor / Antigravity 等）自动监听本地会话并喂入自进化引擎
ck watch --team <team-slug> --once --dry-run
ck watch --team <team-slug> --interval 60
```

### 2. 服务端单机部署

环境要求：**Node.js ≥ 24**、**pnpm 10.33.0**。

```bash
pnpm install
pnpm pack:ck

# 初始化首个系统管理员（明文 Key 只展示一次）
node packages/hub/lib/bin.js bootstrap --config ./knowledge.config.json --name admin --display-name "管理员"

# 拷贝 CLI 分发包供团队成员安装
mkdir -p ./data/dl && cp ./dist/ck.tgz ./data/dl/ck.tgz

# 启动 Hub（默认监听 8424，控制台 /panel/）
node packages/hub/lib/bin.js serve --config ./knowledge.config.json
```

### 3. Docker 多节点 HA 集群一键启动

```bash
export CK_PG_PASSWORD="change_to_a_strong_secret"
docker compose -f docker-compose.cluster.yml up -d --build

# 查看集群拓扑与 Redis Pub/Sub 连接状态
curl -s -X POST http://127.0.0.1:8424/api/v1/cluster/status \
  -H "Authorization: Bearer $CK_ADMIN_KEY" -H "Content-Type: application/json" -d '{}'
```

### 4. 三行代码接入任意非 MCP 自研 Agent（TypeScript SDK）

```ts
import OpenAI from "openai";
import { CinlanBrainClient, wrapOpenAI } from "@cinlan/knowledge-sdk";

const brain = new CinlanBrainClient({
  hubUrl: "https://<your-hub-domain>",
  apiKey: process.env.CK_USER_KEY!,
  team: "engineering",
  scope: "project:core-api",
});

// 每次对话自动编译注入 Directives + 活页面 + 决策模型 + 后台推演假设（严格 fail-open）
const openai = wrapOpenAI(new OpenAI(), brain);
```

---

## 18 个双面同源 MCP 工具

本地 stdio（`ck mcp`）与远端免安装 Streamable HTTP（`POST /mcp`）提供完全一致的 **18 个核心工具**：

| 分组 | 工具名 | 核心用途 |
|---|---|---|
| **检索与深度反思 (4)** | `knowledge_search` / `knowledge_open` / `knowledge_history` / `knowledge_ask` | 四路检索（BM25+向量+实体/图谱+时间窗）、按版本读全文、版本演进与多步 Agentic Reflect 问答 |
| **沉淀与生命周期 (4)** | `knowledge_save` / `knowledge_forget` / `knowledge_restore` / `knowledge_extract` | 带 Memory Guard 防护写入记忆、软遗忘与恢复、从会话文本按策略抽取记忆候选 |
| **协作治理与图谱 (5)** | `knowledge_share` / `knowledge_status` / `knowledge_feedback` / `knowledge_link` / `knowledge_session_report` | 权限提升与审批、配装状态、效用反馈闭环、知识图谱关联边、会话用量上报 |
| **认知活页与上下文 (2)** | `knowledge_pages` / `knowledge_compile_context` | 读取/刷新常驻活页面（Living Pages）、按当前任务动态编译结构化 `<cinlan_brain>` 上下文 |
| **自主思考内核 v3.x (3)** | `knowledge_record_trajectory` / `knowledge_hypotheses` / `knowledge_dream` | 沉淀轨迹并实时更新策略胜率、查看/认领验真（`claim`）/转正假设、触发个人或团队自主思考循环 |

---

## Web 控制台与独立官方首页

- **独立官方首页（`site/`）**：与 Hub 服务端物理拆分的静态官网（可免费部署至 GitHub Pages / Cloudflare Pages），内置可拖动旋转的 4 维认知记忆网络、实测准确性与延迟仪表盘、自主思考流水线与一键复制部署命令。
- **`/panel/space`**：3D 旋涡记忆星图与投递预算预览。
- **`/panel/brain`**：认知大脑工作台（常驻活页面、实体图谱、自主思考与假设、摄入趋势与技能蒸馏四大页签）。
- **`/panel/assets`**：全量资产库 + 图谱冲突与替代治理。
- **`/panel/audit`**：审计与日志中心（操作审计流水含快捷筛选 + 仅 SA 可见的 LLM 调用日志）。
- **`/panel/evolution`**：模型与自进化中心（模型与向量 · 调度与通知 · 沙盒与运维三页签）。

---

## 安全与开源协议

- **安全基线**：Bearer Token 常量时间比对（`timingSafeEqual`）、Key Scopes 最小权限、防 SSRF 远端回调校验、Memory Guard PII/投毒拦截、XML 边界防闭合转义、只增不改元数据审计日志。
- **开源协议**：本项目基于 [MIT License](./LICENSE) 开源。
