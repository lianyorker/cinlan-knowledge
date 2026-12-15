# 新会话使用已绑定知识 · 2026-12-13 第二轮

**结论：真实 Claude Code 新会话的注入、按需读取、来源回执、撤销和失败恢复已在隔离环境通过。** 本轮使用本机 Claude Code `2.1.332`，没有可用的隔离真实本地模型，因此模型请求全部交给明确标记的本地测试替身。替身回答只证明协议与调用序列，**不代表真实模型效果**；没有请求远端模型或付费。

完整脱敏调用记录见 [evidence.json](evidence.json)。本轮独立截图不覆盖首轮证据，位于本目录 `after-*.png`；首轮记录仍在 [panel-check-20261213](../panel-check-20261213/README.md)。

## 本轮结果

| 场景 | 实际结果 |
| --- | --- |
| 已审批并绑定 | 新会话起始上下文含同一资产 ID、版本、完整正文和 64 位 digest。`knowledge_status` 返回 `loadout.sources[]`，与绑定一致。再开一个新会话，digest 与来源仍一致。 |
| 工具实际使用 | 测试替身通过宿主调用 `knowledge_search`，工具结果回到宿主并进入后续模型请求；回答文本带测试替身标记，不计作模型效果。 |
| 未绑定 | 起始上下文没有正文，`knowledge_status.items = 0` 且 `sources = []`。团队可读但未绑定的资产仍可按需检索，这是既有权限设计，不当作注入。 |
| 仅目录 | 将绑定改为 `tool` 后，新会话上下文有标题、无正文；按需 `knowledge_search` 才读到正文。 |
| 预算降级 | 使用超过 8,000 字符的合成长文，服务端 `downgraded = 1`。新会话保留目录，未提供正文，没有伪装成全文注入。 |
| 撤销绑定 | 撤销后新开会话，起始上下文无目录和正文；状态为 `items = 0`、`sources = []`。没有删除已有会话历史。 |
| 跨角色 | 另一团队成员使用同名 Agent 配置，未获得原所有者的绑定正文。 |
| 跨项目 | 同一临时 Git 根下另一个工作目录，使用未绑定 Agent 的新会话没有继承正文。 |
| 失败与重试 | 替身返回不可重试的 400，宿主以 `is_error = true` 结束，没有生成含正文的成功回答；绑定仍只有一份。解除故障后，用同一问题重试成功。 |

## 三处有证据的差距与最小改动

| 差距 | 改动 | 验证 |
| --- | --- | --- |
| `knowledge_status` 只返回条目数，宿主无法按来源 ID 和版本回答“本会话用了什么”。 | MCP 状态结果新增只读 `loadout.sources[]`，字段为 `asset_id/type/title/version/mode/downgraded`；不改变现有字段。 | 真实宿主状态回读与绑定资产、v1、`inject` 一致；撤销后为空。 |
| 面板“如何在宿主实测”只说核对读档，没有说明可核对的来源字段。 | 改为提示核对来源 ID、版本与投递方式。 | 1440、1024、390 CSS px 页面检查通过，无横向溢出。 |
| 第二轮截图脚本默认写入首轮目录，容易覆盖证据。 | 为共享流程截图增加可选 `--shots-dir`，默认行为不变。 | 第二轮 24 张截图写入独立目录，首轮文件未覆盖。 |

没有新增平行的注入、审核或绑定系统，也没有改变预算、撤销、缓存和权限规则。

## 界面检查

用真实控制台和隔离 Hub，在 1440 × 900、1024 × 900、390 × 844 CSS 像素下检查状态、来源、错误恢复与配装预览。重点查看 [Agent 1440](after-agent-1440.png)、[Agent 1024](after-agent-1024.png)、[Agent 390](after-agent-390.png)、[解析回读](after-resolved-1440.png)、[仅目录](after-catalog-1440.png)、[失败重试](after-retry-1024.png)。

- 首次新会话验证需要手填 0 项，离开产品 0 次；主路径 1 次新会话提问加 1 次状态核对，共 2 步。
- 三角色审核、绑定和截图检查沿用首轮流程，不计入本轮新增产品步骤。
- 脚本自动检查页面、顶栏、主区、清单、抽屉、配装表和预览容器，未发现横向溢出。窄屏为桌面浏览器视口模拟，不是实体手机。

## 命令与退出码

2026-12-13，Windows，Node `v24.9.0`，pnpm `10.33.0`，Claude Code `2.1.332`。每次运行使用临时 Hub 配置、SQLite、Claude 用户目录和工作目录；只创建合成角色与知识，不读取真实宿主配置或凭据。

| 命令 | 结果 |
| --- | --- |
| `pnpm --filter @cinlan/knowledge-sdk build` | 退出码 0。 |
| `pnpm --filter @cinlan/knowledge-core build` | 退出码 0。 |
| `pnpm --filter @cinlan/knowledge-mcp build` | 退出码 0。 |
| `pnpm --filter @cinlan/knowledge-cli build` | 退出码 0。 |
| `pnpm --filter @cinlan/knowledge-panel build` | 退出码 0；Vite 仍提示主包超过 500 kB。 |
| `node scripts/e2e-claude-session.mjs` | 14/14，退出码 0。真实宿主 + 本地测试替身。 |
| `pnpm --filter @cinlan/knowledge-mcp test` | 19/19，退出码 0。 |
| `pnpm --filter @cinlan/knowledge-cli test` | 244/244，退出码 0。 |
| `pnpm --filter @cinlan/knowledge-panel typecheck` | 退出码 0。 |
| `pnpm --filter @cinlan/knowledge-panel test` | 45/45，退出码 0。 |
| `pnpm --filter @cinlan/knowledge-core --filter @cinlan/knowledge-hub test` | Core 63/63，Hub 66/66，退出码 0。 |
| `pnpm e2e:panel` | 10/10，退出码 0。 |
| `pnpm e2e:gate` | 25/25，退出码 0。 |
| `node scripts/e2e-gate.mjs --sharing --shots --shots-dir=docs/host-session-20261213` | 三角色流程与三档视口检查通过，退出码 0；Windows 临时目录清理提示 `EPERM`，不影响断言。 |
| `node scripts/e2e-claude-session.mjs`（最终复跑） | 14/14，退出码 0。 |
| `git diff --check -- packages/mcp/src packages/mcp/test/t10.test.ts docs/loadout.md packages/panel/src/pages/AgentDetail.tsx scripts/e2e-sharing.mjs scripts/e2e-claude-session.mjs docs/host-session-20261213/README.md` | 退出码 0。 |

三次浏览器门禁结束时，Windows 均提示临时目录未能完全删除（`EPERM`）。这是子进程或 SQLite 句柄释放延迟，不是测试失败；没有触碰产品 `data/`。

## 改动文件与回退

- MCP：`packages/mcp/src/types.ts`、`packages/mcp/src/tools.ts`，新增状态来源回执；`packages/mcp/test/t10.test.ts` 补对应回归。
- 面板：`packages/panel/src/pages/AgentDetail.tsx` 只更新宿主实测提示。
- 自动化：新增 `scripts/e2e-claude-session.mjs`；`scripts/e2e-sharing.mjs` 增加可选截图目录。
- 文档与证据：`docs/loadout.md`、本目录的验收记录、`evidence.json` 和 24 张第二轮截图。

回退时成套恢复上述源码、测试和对应构建产物即可；无需数据库迁移。保留首轮未提交改动、现有 `data/`、`knowledge.config.json` 和用户宿主配置。本轮未暂存、提交、推送或部署，也未修改 Design、Harness 或共享配置。

## 未验证项

- **真实模型效果未测。** 测试替身按固定脚本选择工具并作答，不能证明真实模型会主动检索、正确引用或回答问题。
- 只验证 Claude Code 新会话；Codex CLI、Gemini CLI、Hermes、OpenCode、dsh、Cinlan Harness 和通用 MCP 宿主未在本轮实跑。Codex CLI 本机缺少可选依赖，未重装。
- 未验证实体手机、生产部署、真实远程 Hub、长期运行的会话压缩和真实本地模型。
- 撤销检查针对新会话和当前来源状态；没有删除或改写已有会话历史，也未声称能够远程擦除历史内容。
- 网络断开时宿主会自动重试，可能长时间不到终态；本轮用不可重试 400 验证明确的失败终态和恢复，没有把超时中断记作产品成功。
