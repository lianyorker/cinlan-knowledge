# 私有约定交给另一成员的 Agent · 2026-12-13

本地验收通过，待总管核收。普通成员 A 创建的私有约定被退回一次，修改为 v2 后重新申请，团队管理员审核通过。普通成员 B 为自己的 Agent 保存绑定，刷新后从 `loadout/resolve` 读到同一资产的 v2，控制台展开的原文与接口返回逐字一致。切换到工具模式再保存，目录仍有该项，正文不再直接提供。

[私有条目](after-detail-390.png) · [退回理由](after-rejected-1440.png) · [通过后](after-approved-1440.png) · [待保存](after-draft-1024.png) · [解析回读](after-resolved-1440.png) · [仅目录](after-catalog-1440.png)

## 交付卡

| 核对项 | 本轮记录 |
| --- | --- |
| 用户结果 | 作者主动交给团队，另一成员为指定 Agent 选择、保存和核对一条约定。保留既有权限和存储。没有扩展自动记忆、接入新宿主或部署。 |
| 参照 | 2026-12-13 任务书所引 [Claude 项目记忆说明](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context)。参考按项目区分记忆生效范围的做法。未操作第三方服务。对应到本产品，用户从资产详情选定范围，再从 Agent 详情核对实际解析，找不到条目时检查权限、绑定和跳过原因。 |
| 现状 | Hub 与 SQLite 已有资产、审批、绑定和预算解析。原控制台的成员审批入口、范围展示、移动详情与预览存在下列三处问题。 |
| 判据 | 成功需要另一成员保存后，刷新并读回同一资产 ID、版本与正文。只通过审批或只按「加入」时，目标 Agent 应仍无新绑定。无效版本不得覆盖已保存配装，改正后可以再保存。 |
| 实测 | 首次直接通过 8 步，填 2 项，离开产品 0 次。退回一次后通过 19 步，填 4 次，离开产品 0 次。改前未按相同口径计步。 |
| 证据 | 本目录含改前 7 张、改后 24 张截图。三角色浏览器脚本和正式接口的回读断言见 [e2e-sharing.mjs](../../scripts/e2e-sharing.mjs)。 |
| 总管结论 | 待验。本记录只给出本地执行结果。 |

## 三处改前阻碍与复查

前后使用相同的长中文标题、团队共享策略、两名普通成员、一名团队管理员和同类 Claude Code Agent。各次进程使用独立临时库，标识与时间不同。改前仅记录观察到的页面与接口行为，不推算节省步数。

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| 新建与窄屏详情 | [空库有重复入口](before-start-1440.png)。创建后要重新定位条目。[390 px 详情](before-detail-390.png) 宽 640 px，左缘在 −250 px，正文和动作被裁切。 | [空库主动作](after-start-1440.png) 与 [开始使用](after-guide-390.png) 复用新建表单。保存直达 [作者、私有范围和共享入口](after-detail-390.png)，可从全宽抽屉返回清单。 |
| 申请与审核 | [普通成员进入审批得到 403](before-member-1024.png)，[退回后资产详情](before-rejected-1440.png) 未说明下一步。[管理员审批](before-review-1024.png) 缺少目标团队与可见性变化。 | 普通成员默认看 [我的申请和理由](after-member-1024.png)，能回到 [原资产重提](after-rejected-1440.png)。管理员可核对团队、发起人、私有 → 团队、现行正文和版本，见 [1024 px](after-review-1024.png) 与 [390 px](after-review-390.png)。 |
| Agent 配装 | [1440 px](before-agent-1440.png) 上 Claude Code 默认显示 dsh 的 12,000 字符预算，普通成员可见模板管理按钮。[390 px](before-agent-390.png) 下配装操作难以完整查看。 | 默认使用该宿主声明中的 8,000 字符钩子预算。已绑定、草稿、解析方式各自标注，模板操作仅对有权限且无未保存改动的管理员显示。核对 [1440 px](after-agent-1440.png)、[1024 px](after-agent-1024.png)、[390 px](after-agent-390.png)。 |

## 真实操作与回读

以团队已建、角色已登录为起点。角色切换通过隔离浏览器清空测试会话再登录。计数按每次点击或整项填写各 1 步，跨角色合计，到首次审批通过且另一成员可读为止。登录、切换测试身份、刷新、截图和只读断言不计入。审批说明可留空。绑定另计。

| 路径 | 角色与操作 | 合计 |
| --- | --- | --- |
| 首次提交直接通过 | A 从「开始使用」点新建私有约定、填标题、填正文、创建、申请共享到团队。管理员打开审批、打开条目、通过。 | 5 + 3 = 8 步。两项必填，产品外操作 0 次。 |
| 退回后通过 | A 从空库新建并申请 5 步。管理员进入审批、打开条目、填写理由、驳回 4 步。A 进入审批、打开条目、返回资产修改、编辑正文、填写修订、保存、重提 7 步。管理员进入审批、打开条目、通过 3 步。 | 5 + 4 + 7 + 3 = 19 步。共填 4 次，含退回理由和修订正文，产品外操作 0 次。 |
| 保存到指定 Agent | B 从可读资产详情点击选择 Agent、打开预建的本人 Agent、加入、保存配装。 | 4 步。目标资产已预选，手填 0 项。未计入上面两条共享路径。 |

1. **私有隔离。** 创建后为 `private`，作者的申请数为 0。创建、提交、退回和重提后，B 的 `asset/list` 与 `asset/search` 均为空，`asset/get` 返回 404。B 在待审期间打开 [直达链接](after-private-reader-1024.png) 看不到标题或正文。A 刷新后仍为 [待审核](after-pending-1440.png)，无重复提交按钮。
2. **退回与重提。** 空理由时驳回按钮禁用。退回理由在 A 的列表与详情刷新后可读。修改同一资产至 v2，管理员重新核对并通过。`review/list` 按新到旧返回 `approved`、`rejected`，原理由保留。B 读到 `team`，其 Agent 此时 `loadout/resolve.items` 仍为空。
3. **定位与授权。** B 使用 [关键词和可见性组合筛选](after-list-390.png)，打开 [只读详情](after-reader-390.png) 后刷新并返回，筛选保留。Esc 关闭后焦点回到条目，Enter 可重新打开。切到另一测试团队后旧筛选清空，资产列表为空。用原团队深链刷新后团队与绑定正确。
4. **绑定和预览。** 从 [未绑定](after-unbound-390.png) 点加入，`loadout/get.bindings` 仍为空。保存后刷新，再以 B 的身份用 `budget_chars=8000` 请求 `loadout/resolve`。核对同一资产 ID、`version=2`、完整修订正文，并展开页面逐字比较 `text`。改成 `tool` 保存并刷新，返回的 `mode=tool`，`text` 不含修订正文。另由原有门禁验证 1,500 字符预算下的长文降级和技能摘要。
5. **角色差异。** [管理员可核对团队绑定](after-bound-1024.png)。A 仅看到自己有权查看的绑定，[直达 B 的 Agent](after-denied-1024.png) 无配装表和预览。B 的 Agent 页面无模板管理按钮。免审团队共享直接生效，未产生审批记录。绑定候选先按调用者的可读范围收窄，再复用目标 Agent 的绑定权限判断，保存时重新校验。

## 失败与恢复

| 触发 | 失败时核对 | 恢复后核对 |
| --- | --- | --- |
| 管理员打开 v1 后作者更新正文 | [409 VERSION_CONFLICT](after-conflict-1024.png)。审批仍待审，条目仍私有，旧正文无法直接通过。 | 重新读取申请，核对 v2 后通过，另一成员读到修订正文。 |
| 将送法改为工具并填写不存在的固定版本 | [400 INVALID_ARGUMENT](after-save-error-1024.png)。页面保留输入，预览仍显示上次保存结果。接口读回 `inject` 和空固定版本。 | 清空固定版本再保存，刷新后为仅目录。 |
| 仅在测试浏览器阻断解析请求 | [NETWORK 与重试](after-retry-1024.png)。配装仍在，旧解析列表不显示。 | 解除阻断，点击重试，重新显示直接提供全文。此项为网络故障注入，未伪造成功响应。 |

## 测试环境与复现

2026-12-13，Windows，Node `v24.9.0` 与 pnpm `10.33.0` 符合根配置。Chrome `158.0.8127.108` 无头模式，CSS 视口 1440 × 900、1024 × 900、390 × 844，设备像素比 1。三组宽度均在真实控制台操作。截图时检查页面、顶栏、主区、清单、抽屉、配装表和预览容器，未发现横向溢出。窄屏为桌面 Chrome 视口模拟。

从当前工作区使用已有依赖运行。浏览器脚本在回环地址的临时端口启动 Hub，使用临时配置、SQLite 和独立浏览器目录，仅创建合成用户与知识。运行结束关闭进程并清理本次临时目录。未使用常驻服务、真实账号或日常宿主配置。浏览器自动化使用本机 Chrome，必要时用 `CHROME_PATH` 指定可执行文件。

| 命令 | 最终结果 |
| --- | --- |
| `pnpm --filter '@cinlan/knowledge-hub...' --filter '@cinlan/knowledge-panel...' build` | SDK、Core、MCP、Hub、Panel 构建成功。最后一次面板改动另跑 `pnpm --filter @cinlan/knowledge-panel build` 通过。Vite 仍提示主 JS 包超过 500 kB。 |
| `pnpm --filter @cinlan/knowledge-panel typecheck` | 通过。 |
| `pnpm --filter @cinlan/knowledge-panel test` | 45/45。含路由、角色、状态标签和七份宿主预算声明的核对。 |
| `pnpm --filter @cinlan/knowledge-core --filter @cinlan/knowledge-hub --filter @cinlan/knowledge-mcp test` | Core 63/63，Hub 66/66，MCP 19/19。含临时 Hub 与已有 `ck` 产物的双通道测试，测试用户目录隔离。MCP 单元测试也包含注入的测试替身。 |
| `pnpm e2e:panel` | 10/10。登录、列表、详情、审批、解析与其他原有页面回归。 |
| `pnpm e2e:gate` | 25/25。含团队与角色、模板同步、审批、受限授权、免审、归档、预算降级等。既有会话草稿场景直接提交合成报告。 |
| `node scripts/e2e-gate.mjs --sharing --shots` | 三角色主路径、直接通过、失败恢复、键盘与跨团队检查全部通过。输出 24 张 `after-*.png`，不加 `--shots` 可只跑断言。`before-*.png` 为修改前留存。 |
| `git diff --check -- .` | 通过。 |

## 文件与边界

| 范围 | 实际改动文件 |
| --- | --- |
| 控制台 | `packages/panel/src/app/` 下的 `App.tsx`、`Shell.tsx`、`context.tsx`、`ui.tsx`，`packages/panel/src/pages/` 下的 `Guide.tsx`、`Assets.tsx`、`Reviews.tsx`、`Agents.tsx`、`AgentDetail.tsx`，以及 `packages/panel/src/styles.css`、新增 `packages/panel/src/workflow.ts`。 |
| 契约与服务 | `packages/sdk/src/actions.ts`、`packages/hub/src/actions.ts`、`packages/core/src/` 下的 `asset.ts`、`meta.ts`、`review.ts`、`loadout.ts`。沿用既有动作和 SQLite 表，无迁移。 |
| 自动化 | `packages/panel/test/` 下的 `router.test.ts`、`roles.test.ts`、`loadout.test.ts`，`packages/core/test/` 下的 `asset.test.ts`、`review.test.ts`、`loadout.test.ts`，`packages/hub/test/p1.test.ts`，`scripts/e2e-panel.mjs`、`scripts/e2e-gate.mjs`、新增 `scripts/e2e-sharing.mjs`。 |
| 文档与站点 | `README.md`、`docs/install.md`、`docs/api.md`、已有未跟踪的 `site/index.html`，本目录的验收记录与截图。站点仅修正文案、入口和窄屏样式，原有 `site/shots/` 三张图保持原样。 |

- **本轮已验**　隔离控制台、正式 Hub API、服务端解析和 MCP 契约。主流程没有模拟业务响应。站点只检查页内锚点与文案，未把站点示意图计作控制台证据。
- **历史验收**　2026-11 的验收报告记载 dsh、Cinlan Harness、Claude Code 完成 C1–C4。dsh 使用共享运行时。Codex CLI 有 C1、C2，Gemini CLI、Hermes 有接入或配置检查记录。上述结果未在本轮复测。
- **尚待实机**　本轮未启动真实宿主或请求模型，未验证实体手机、生产部署和新版本宿主。建议下一轮选一个获准的隔离宿主，用 `knowledge_status` 核对 Agent 和读档，再用新会话提问验证全文与按需打开的区别。Codex CLI、Gemini CLI、Hermes、OpenCode 和通用 MCP 的完整会话仍需分别验证。
- **保留现场**　未改已有 `data/`、`knowledge.config.json`、宿主配置、其他插件或上级工作区。未暂存、提交、推送或部署。回退本轮实现时应成套恢复面板和 Hub 对应源码及构建产物，保留原有站点工作与业务数据。取消固定提供可移除绑定并保存，共享范围需在资产详情单独调整。
