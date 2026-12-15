# UI 重构与界面验收（2026-12-14）

## 1. 现状分析

控制台技术栈为 React 19 + TDesign React 1.18.6 + TDesign Icons + Vite，未更换组件库。原界面主要问题：

- 顶栏、侧栏、内容区同为浅灰，层级靠边框区分，主次不清。
- 菜单平铺无分组，资产、治理、配装入口混在一起。
- 表格表头弱、长 ID 直接暴露，资产名称和元信息挤在一列。
- 抽屉缺少统一上下文，标题、返回和关闭的操作层级不一致。
- 审计页直接显示 `asset/set-visibility` 等工程字段。
- 使用文档是单页长文，缺少任务顺序和可复制命令。

## 2. 重构内容

| 区域 | 改动 |
---|---|
| 壳层 | 深色分组侧栏 + 当前页高亮 + 折叠导航 + 窄屏抽屉；顶栏含团队切换、面包屑、账户角色和收件箱徽标 |
| 列表 | 统一搜索/筛选区、清晰列宽、类型图标、成员名与时间、状态标签、显式详情入口 |
| 详情 | 统一 `WorkDrawer`：上下文、标题、返回/关闭、底部操作，焦点管理与 `inert` 隔离 |
| 审计 | 中文动作名、执行人显示名、短 ID、显式筛选与提交查询、时间范围校验、详情抽屉 |
| 团队 | 团队入口卡片、成员头像与角色、添加成员表单、审核设置/默认模板分卡、危险操作分区 |
| 指南 | 任务式四步流程、粘性目录、动态客户端命令、客户端矩阵折叠、导入与排错 |
| 登录 | 统一品牌、密钥显示切换和帮助文案 |

权限、路由、API、保存、审批、绑定与解析预览逻辑均未改动。

## 3. 验证记录

| 命令 | 结果 |
---|---|
| `pnpm --filter @cinlan/knowledge-panel test` | 47 项通过（含新增审计测试） |
| `pnpm --filter @cinlan/knowledge-panel build` | 通过，仅 Vite 大 chunk 警告 |
| `pnpm e2e:panel` | 10/10 通过 |
| `node scripts/e2e-gate.mjs --sharing` | 三角色共享、退回重提、绑定预览、失败恢复、1440/1024/390 响应式、Esc 回焦与 Enter 重开均通过 |
| `node scripts/e2e-gate.mjs` | B.1–B.6 + 边缘场景 E.1–E.10 全部通过 |
| `node scripts/ui-shoot.mjs` | 13 张界面截图（1440 桌面 + 390 窄屏导航） |

门禁修复：headless 默认视口约 800px，会触发窄屏抽屉导航，导致侧栏徽标断言失败；已在 `scripts/e2e-gate.mjs` 固定 1440×1000 桌面视口。

## 4. 截图

归档目录：`C:\Users\dev\.codex\visualizations\2026\12\13\01a26da2-bce7-7640-8186-28ecd8a866f5\ck-ui-final\`

- `01-login.png` 登录
- `02-assets.png` 资产库
- `03-asset-detail.png` 资产详情抽屉
- `04-reviews.png` 审批
- `05-agents.png` Agent 配装
- `06-agent-detail.png` Agent 详情
- `07-teams.png` 团队
- `08-team-detail.png` 团队详情
- `09-access.png` 访问控制
- `10-usage.png` 用量
- `11-audit.png` 审计
- `12-guide.png` 使用指南
- `13-narrow-nav.png` 390px 窄屏导航

## 5. 未验项

- 未调用真实本地模型；替身仅用于验证调用链，不代表真实回答效果。
- 宿主侧完整会话效果仍需实机验证，面板预览只展示服务端解析结果。
