# 深层记忆智能规格（v2）

状态：规格已拍板并完成主体落地（含 PII/凭据预检、证据轨迹 `proof_count`、`ck reflect` 与服务端睡眠整理 Auto-Reflect）。本文收敛深层记忆的五大核心问题：常驻心智模型页、证据背书的信念聚合、跨会话综合反思、矛盾消解与时效失效。

## 0. 能力盘点与落点

| 能力维度 | 底座已有能力 | v2 落地落点 | 定性 |
| --- | --- | --- | --- |
| **常驻心智模型页（Mental Models）** | `core` 层记忆天然常驻注入 + 不可变版本历史 + `update` 审批流（含 diff 视图） | 由反思/睡眠整理产出结构化心智页；私有资产直落，已共享团队资产走 `update` 提议过审批门 | **核心主线**，完全复用现有版本与审批链路 |
| **证据背书与信念强度（Evidence Trail）** | `atom` 层单条事实 + 版本只追加不覆盖 | `session/report` 在 `source` 中记录 `session_ids` 与 `proof_count`，同标题重复捕获自动累加信念强度 | **已落地**，不额外引入复杂观察表 |
| **跨会话反思（Reflect / Consolidate）** | 手动 `knowledge_save` 与 `session/report` 沉淀 | 客户端 `ck reflect`（单资产/团队批处理）+ 服务端 M3 睡眠整理 `evolution/consolidate`（自动归类 + 同主题碎片蒸馏为常青 `core` 心智页） | **已落地**，支持定时周期与 `/panel/evolution` 手动触发 |
| **矛盾消解** | 人审位全有：版本历史、`update` 提议、`deprecated` ×0.5 降权、月度治理 | 反思阶段识别「重复 / 矛盾 / 过时」并标注冲突提示；结合 M4 负反馈对私有资产自动降权，**团队共享资产裁决永远留给人** | **只做检测与提议，不静默裁决团队共识** |
| **时效失效** | `expires_at`（检索与配装自动排除，Owner 可续期）、`deprecate / archive` 状态机、零用量与临期统计 | 已有底座覆盖完整，日常配合 `/usage` 与月度治理即可 | **底座完备** |

一句话结论：**团队记忆的持久单元是持续演化、可版本回滚的常驻 Markdown 心智页，而不是无序堆积的原子碎片；所有面向团队上下文的自动演化都必须经过证据留痕与审批门。**

## 1. 机制设计与取舍清单

| 机制 | 我们的设计落点 | 取舍 |
| --- | --- | --- |
| 常驻心智页持续更新 | `core` 记忆常驻注入 + `asset/update` + `review(update)` 审批 | **采用**（核心主线） |
| 证据轨迹与重复计数 | `atom` 草稿 `source` 保留 `session_ids[]` + `proof_count`，重复捕获累加而不盲目覆盖 | **采用轻量版**（零新表） |
| 跨会话反思回路 | 输入近期会话草稿与同主题碎片，产出新 `atom` 草稿、常青心智页更新提议与矛盾提示 | **采用**（CLI 手动 + 服务端定时睡眠整理双通道） |
| 矛盾自动检测 | 反思与合并阶段输出冲突说明，团队资产一律走人审裁决 | **只做检测与提议** |
| 写入与共享凭据预检 | 零 LLM 正则预检（`core/src/pii.ts`），命中密钥/令牌/私网 IP/邮箱时警告不拦截 | **采用**（已落地） |
| 效用反馈与负反馈降权 | `asset/feedback` 与 MCP `knowledge_feedback` 驱动显著性加权；连续负反馈自动移出自动槽位 | **采用**（M4 已落地） |
| 独立图数据库与日期区间检索臂 | 团队知识以主题规范与排障结论为主，维护独立图库与复杂日期区间臂收益低于运维成本 | **暂不引入**（优先补轻量实体链接与显式边） |
| 交叉编码精排模型（Cross-Encoder） | 当前 FTS5 + `sqlite-vec` RRF 满足千级资产需求；待专用小模型端点稳定后再评估 | **后置评估** |
| 多租户绝对硬隔离库 | 与团队协作共享的核心产品定位相冲突 | **不采用**（坚持四档可见性 + ACL 模型） |

## 2. 已落地核心模块

1. **PII / 凭据规则预检（`core/src/pii.ts`）**：覆盖 `asset/create`、`asset/set-visibility`（仅提升可见性时）与 `session/report` 三个入口，内置 7 类高确定性凭据与敏感信息形状规则（主流模型/云服务 API Key、长 Bearer Token、私网 IP、邮箱）。命中返回 `warnings.pii`（空时省略字段），审计 `detail` 仅记录命中类型计数、绝不落正文；**警告不拦截**，裁决权留给人审。
2. **证据轨迹（Evidence Trail）**：`session/report` 收到同一 Owner 同标题候选时自动合并进既有私有草稿，去重累积 `source.session_ids` 并递增 `source.proof_count`，作为显著性排序与自动采纳的跨会话实证信号。
3. **跨会话反思（`cli/src/reflect.ts` + `hub/src/cognitive.ts`）**：
   - 客户端：`ck reflect --asset <id>` 与 `ck reflect --team <slug>` 支持 `--dry-run` 预览与提议提交。
   - 服务端 M3 睡眠整理：`evolution/consolidate` 定时或按需执行「未分类自动归类 → 同主题碎片自动蒸馏常青 `core` 心智模型 → 增量向量回填」，并可通过 `/panel/evolution` 热配置与试算。

## 3. 治理红线

1. **模型永不静默直写团队上下文**：任何由反思或睡眠整理产出的团队共享资产变更，一律以 `update` 提议进入审批队列或保持 `private` 归 Owner 独占。
2. **证据可回溯**：自动沉淀与蒸馏产物必须保留来源会话或源资产 ID 列表，版本历史不可变且支持一键回滚。
3. **零静默吞错**：外部 LLM 或向量端点异常时必须记录审计/日志并优雅降级（如检索回退纯 FTS），不得破坏核心读写与读档链路。

## 4. 关联文档

- [comparison.md](comparison.md)（架构定位与能力边界）
- [data-model.md](data-model.md)（`expires_at` 语义、状态机与 `layer` 分层）
- [auto-distill.md](auto-distill.md)（会话沉淀与草稿收件箱流程）
- [vector-search.md](vector-search.md)（向量存储与双路 RRF 检索）
- [sop.md](sop.md)（§B.9 自进化与认知睡眠整理 SOP）
