# cinlan-knowledge

团队 Agent 的**记忆中枢（Memory Hub）**。记忆、技能、Wiki 和代码图统一登记为资产，按权限共享，再为指定 Agent 选择固定绑定。未绑定的可读资产仍可按需检索。

参考 [TencentDB Agent Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) 的 Memory Hub。Hub、控制台、`ck` 与 MCP 工具已有实现。接入方式和能力取决于宿主，不要求绑定某一种客户端。

## 使用指南

从本目录使用 Node ≥ 24 和 pnpm 10.33.0，按[安装与启动](docs/install.md)启动 Hub。登录 `/panel/` 后进入「记忆空间」。主导航提供记忆空间、收件箱、知识检索和 Agent 配装。已有的资产详情、审批、团队和 Agent 深链接继续可用。

1. 在「记忆空间」新建私有记忆，或到「收件箱」核对会话草稿。可见范围、版本和绑定分别管理。
2. 用星图、列表或时间线查看当前团队的生效知识。三种视图共用关键词、类型、可见范围和主题筛选。多标签条目按排序后的第一个标签归类，避免重复计数。星图只表达归属。超过 80 条时先显示主题汇总，点入主题分页查看。
3. 按 Ctrl+K 检索当前账号可读的知识。查看片段、来源与版本后，可在详情页提交共享申请。团队的审核策略决定何时生效，共享后需单独配置固定绑定。
4. 在「Agent 配装」调整优先级、送法和固定版本，点击「试算草稿」逐项对比。保存后才会改变绑定。若有人已保存其他更改，页面保留你的草稿并提示重新核对。

### 记忆和配装接口

- `session/report` 只将同一团队和所有者、原始标题及正文相同的会话记忆视为相同事实。相同会话 ID 重试只计一次。标题相同、正文不同的候选进入人工核对，选择后其余私有候选归档。已共享内容继续按审批流程处理。旧数据中已丢失的原文无法自动恢复。
- `asset/create` 可传 `deduplicate: true` 复用完全相同的现行私有记忆。面板和 `knowledge_save` 已启用。显式纠正请先用 `knowledge_open` 取得当前版本，再向 `knowledge_save` 传 `id` 与 `base_version`。
- `knowledge_history` 返回已提交的版本清单，`knowledge_open` 可传 `version`。`knowledge_forget` 和 `knowledge_restore` 仅用于当前团队本人私有记忆的归档与恢复。归档后停止普通检索和新配装投递，既有会话、备份与离线缓存有各自的保留周期。
- `loadout/preview` 与正式解析共用服务端规则，试算不写入绑定和用量。`loadout/get` 的 `revision` 可作为 `loadout/set` 的 `expected_revision` 提交，服务端在事务内检查。旧客户端未传入时仍采用原有整表替换行为。建议同时更新 Hub、面板与 `ck`。

### 本地复验

```sh
pnpm build
pnpm typecheck
pnpm test
pnpm e2e
pnpm e2e:panel
pnpm e2e:gate
node scripts/e2e-gate.mjs --sharing
```

浏览器验收使用临时 Hub 和测试账号，可用 `CHROME_PATH` 指定本机 Chrome。指定 `CK_PANEL_SCREENSHOTS` 输出目录后，`pnpm e2e:panel` 会保存正式页面的测试截图。

- **2026-12-15 已验**　隔离 Hub、HTTP MCP、读档和浏览器面板，含周报改期纠正、84 条知识聚合、固定版本、无副作用试算、审批与团队切换。未调用真实模型。
- **历史验收（2026-11）**：dsh、Cinlan Harness、Claude Code 有会话验收记录；Codex CLI 验过部分会话项，Gemini CLI、Hermes 有接入检查记录。
- **尚待实机**：本轮未复测宿主。Codex CLI、Gemini CLI、Hermes、OpenCode 和其他 MCP 客户端的完整会话验证不能以配置模板或预览替代。

## 一张图

```
       管理面                                 运行面（各宿主的机器）
  panel（控制台 SPA） ─┐              ┌─ 宿主 ──stdio MCP──▶ ck mcp   ─┐
  ck rpc ──────────────┤              ├─ 宿主 ──会话 hook──▶ ck hook  ─┤
                       ▼              ├─ 宿主 ──远端 MCP（A0）────────┤
        ┌──────────────────────────────┴──────────────────────────────┐
        │ hub    POST /api/v1/<域>/<动作>   POST /mcp   /panel  /dl    │  User Key 认证 · 统一信封
        ├──────────────────────────────────────────────────────────────┤
        │ core   meta │ asset │ access │ loadout │ review              │
        │        search │ usage │ audit                                │
        ├──────────────────────────────────────────────────────────────┤
        │ SQLite 单文件（关系 + 版本 + FTS5）                          │
        └──────────────────────────────────────────────────────────────┘
```

一个进程、一个端口（8424）、一个数据库文件。

## 六个概念

| 概念 | 一句话 | 腾讯对应 |
| --- | --- | --- |
| User / User Key | 人与其访问密钥；key 只存摘要，可多把、可吊销 | user / user-key |
| Team | 协作与授权边界；角色 Admin / Member | team / team-member |
| Agent | 某人在某团队里的一个 Agent 实例（如 `cc-ly`），配装挂在它身上；可跨宿主复用同名 | agent |
| Asset | 记忆资产：`memory` / `skill` / `wiki` / `codegraph`；Owner + 版本 + 状态 + 可见性 | 统一记忆资产 |
| Loadout | 配装 = 固定绑定 + ACL：先按权限收窄，再按优先级与预算注入 | Agent Loadout |
| Review | 提升可见性（共享）与他人提议修改时的审批单 | 我们加的治理层 |

可见性四档（同腾讯）：`private`（仅 Owner）/ `team`（成员可读，Owner 与 Admin 管理）/ `restricted`（按 User / Role / Agent 精确授权）/ `agent`（定向配给某些 Agent）。新资产一律 `private`，共享是显式动作。

## 运行面：一套客户端，多种宿主

| 等级 | 做法 | 适用 |
| --- | --- | --- |
| **A1**（默认） | stdio MCP 指向 `ck`，按宿主声明使用指令、钩子或工具读档 | 能装 Node 的机器 |
| A0 | 宿主直连 hub 的 `/mcp` | 装不了 `ck`；零安装 |
| A2 / A3（P3 可选） | 宿主原生插件 / LLM 流量代理 | 既无 MCP 也无 hook 的宿主 |

`ck` 提供 stdio MCP server、会话钩子、skill 物化等能力。读档文本由 Hub 的 `loadout/resolve` 生成，预算不同，结果和 digest 可能不同。配置格式、预算、送达方式与 skill 目录见 `agents/<host>/host.json`。

## 与 demo 的根本区别

| demo（cinlan-knowledge-sync / 早期文档） | 现方案 |
| --- | --- |
| 节点 token + scope 通配授权 | User Key + Team 成员关系 + 资产可见性 / ACL |
| 本地 markdown 与 hub 双向文件同步（seq / tombstone / 冲突副本） | hub 是唯一事实源；客户端只取配装结果，本地仅缓存兜底 |
| 每次 push 都要 admin 审批 | 默认 private；按团队策略审核共享、修改和下线 |
| 拉到 `shared/` 目录没人消费 | 配装：固定绑定注入 + 按需检索工具 + skill 物化 |
| JSON 文件存储 | SQLite 单文件 |
| 单 adminToken | System Admin / Team Admin / Member / Owner |
| 只服务 dsh 一种宿主 | MCP + `ck`，宿主无关 |

## 目录结构

```
cinlan-knowledge/
  packages/
    sdk/     @cinlan/knowledge-sdk    契约类型 + 错误枚举 + 信封
    core/    @cinlan/knowledge-core   领域内核（零 HTTP）：meta / asset / access / loadout / review / search / usage / audit
    mcp/     @cinlan/knowledge-mcp    MCP 工具定义 + instructions 生成 + 固定引导语
    hub/     @cinlan/knowledge-hub    HTTP 壳：动作注册表、认证、信封、/mcp、/dl、托管 panel、CLI（serve / bootstrap / backup）
    cli/     @cinlan/knowledge-cli    ck：login / setup / mcp / hook / skills / import / doctor / rpc
    panel/   @cinlan/knowledge-panel  控制台 SPA
  agents/
    dsh/  cinlan-harness/  claude-code/  codex/  gemini-cli/  hermes/  opencode/
  scripts/   打包和隔离验收脚本
  docs/
```

运行时数据路径：`panel / ck / MCP 宿主 → hub → core → SQLite`。通用 MCP 配置由 `ck setup --host generic --agent my-team/my-agent` 输出，请替换为实际团队和 Agent 名。

## 分期目标（不是实测结果）

| 期 | 交付 | 验收门 |
| --- | --- | --- |
| P0 | 骨架、契约、6 个技术 spike（S1–S6） | 构建与测试通过；spike 结论写回 decisions.md |
| P1 | 后端闭环（meta / asset / access / loadout / review / search）+ `/mcp` + `ck` + dsh 与 Claude Code 两个参考宿主 | "读档" e2e 全绿；权限矩阵全绿；两个宿主实机读档成功 |
| P2 | 控制台、用量、审计、`ck import`、Codex 与 Gemini CLI 接入 | 六个模块可用；四个宿主实机读档成功 |
| P3 | 自动沉淀（L0 → 草稿）、可选原生插件 / Proxy / 向量 | 草稿闭环；覆盖更多宿主 |
| P4 | 知识工坊（wiki / codegraph） | 另立规格 |

每期的任务顺序与验收命令见 [docs/sop.md](docs/sop.md)。

## 文档

- [docs/blueprint.md](docs/blueprint.md) —— 落地蓝图：不变量、每层定案与红线、PR 自查（写代码以此为准）
- [docs/architecture.md](docs/architecture.md) —— 组件、主流程、运行面通道、安全要点、部署形态
- [docs/hosts.md](docs/hosts.md) —— 宿主矩阵、接入等级 A0–A3、各宿主做法、新增宿主的六个问题、本机资产导入
- [docs/loadout.md](docs/loadout.md) —— 配装解析算法、三种投递方式与预算、`ck` 运行时与缓存、工具规范、skill 物化
- [docs/data-model.md](docs/data-model.md) —— 表结构、可见性与权限矩阵、状态机、版本、审批策略
- [docs/api.md](docs/api.md) —— API 约定、MCP 端点、错误枚举、动作目录、关键请求示例
- [docs/install.md](docs/install.md) —— hub 部署、`ck` 安装、各宿主接入、验收与排错
- [docs/sop.md](docs/sop.md) —— 实现 SOP（分期任务 + 验收门）与运营 SOP
- [docs/decisions.md](docs/decisions.md) —— 决策记录、取自腾讯的清单、demo 教训、已定与待定项、新依赖、未验证项
- [docs/comparison.md](docs/comparison.md) —— 与腾讯 / MCP 记忆生态的对比
