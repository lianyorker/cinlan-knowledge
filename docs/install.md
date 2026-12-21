# 安装与部署

> 有运行中的 Hub？用成员自己的 User Key 打开该 Hub 的 `/panel/guide`，新建私有约定不需要先安装 `ck`。自建服务从 §1–2 开始。

| 验证范围 | 结论 |
| --- | --- |
| 本轮已验 · 2026-12-13 | 隔离 Hub、控制台与正式 API：私有隔离、退回与重提、审批、绑定、`loadout/resolve` 预览和刷新。未调用真实宿主或模型。 |
| 历史验收 · 2026-11 | dsh、Cinlan Harness、Claude Code 有 §7 四项会话记录（dsh 经共享运行时）；Codex CLI 有状态与读档回合；Gemini CLI、Hermes 有连接或配置检查。 |
| 尚待实机 | 本轮宿主版本均未复测。Codex CLI、Gemini CLI、Hermes、OpenCode 和通用 MCP 应在目标环境分别完成 §7，不按模板数量推断支持程度。 |

## 0. 前置

- 在 `cinlan-knowledge` 工作区使用 Node ≥ 24、pnpm 10.33.0。全新工作区缺依赖时，在本目录用 `pnpm install --frozen-lockfile` 按锁文件安装。已有依赖时无需重装。
- 宿主侧：`ck` 包声明 Node ≥ 20；源码工作区按根配置使用 Node ≥ 24。宿主需具备相应的 MCP、指令或钩子能力。
- 一台机器装一次 `ck`，之后每接一个宿主只改该宿主的配置。

## 1. hub 配置

为新实例单独建一个 UTF-8 JSON 文件，例如 `hub.local.json`，**不含任何密钥**。`dataDir` 改为该实例独用的空目录，建议在发布目录之外。不要覆盖现有配置或复用已有数据库。

```json
{
  "dataDir": "./local-hub-data",
  "listen": {
    "host": "127.0.0.1",
    "port": 8424,
    "allowedOrigins": []
  },
  "limits": { "maxBodyBytes": 26214400, "maxContentBytes": 262144, "maxFileBytes": 5242880 },
  "log": { "level": "info" }
}
```

- 示例相对路径以启动进程的工作目录为准；持久部署使用绝对路径。对外访问时使用受信任的 HTTPS 反向代理，并明确允许访问源。
- 缺项或类型不对：启动时列出全部问题并以非零码退出。
- 用户、key、团队都在库里，经 panel 或 `ck rpc` 管理，不进配置文件。
- 可选扩展段（默认全部关闭，按需开启，**配置文件中仍不存任何明文密钥**）：
  - `backup`: `{ "every": "24h" }`（自动 `VACUUM INTO` 快照到 `<dataDir>/backups/`）
  - `evolution`: `{ "every": "6h", "adopt_after_hours": 24, "archive_after_days": 14, "auto_loadout": true, "auto_budget_chars": 4500 }`（v1 草稿自愈 + v2 M1 零手工工作记忆调度 + M4 负反馈淘汰）
  - `embedding`: `{ "dims": 256, "provider": "local" }` 或 `{ "dims": 1536, "provider": "openai", "url": "…", "model": "…", "apiKeyFile": "/abs/0600/key" }`（M2 服务端常驻 `sqlite-vec` 语义检索与写后自动回填）
  - `cognitive`: `{ "every": "12h", "auto_tag": true, "auto_reflect": true, "min_atoms_per_topic": 5, "llm": { "url": "…", "model": "…", "apiKeyFile": "/abs/0600/key" } }`（M3 定时睡眠整理：自动消除「未分类」+ 主题心智模型蒸馏）
- `allowedOrigins` 是 `/api/v1`、`/mcp`、`/panel` 的 `Origin` 校验来源；不带 `Origin` 头的非浏览器客户端（`ck`、服务端 MCP 客户端）不受影响。

## 2. 启动与首个管理员

```bash
pnpm --filter '@cinlan/knowledge-hub...' --filter '@cinlan/knowledge-panel...' build

# 首次：建库 + 建首个 System Admin；key 只打印这一次
node packages/hub/lib/bin.js bootstrap --config ./hub.local.json --name admin

node packages/hub/lib/bin.js serve --config ./hub.local.json
# API   :8424/api/v1    MCP  :8424/mcp
# panel :8424/panel/    分发 :8424/dl/ck.tgz
```

浏览器打开 [本地控制台](http://127.0.0.1:8424/panel/)。已有库只需 `serve`。若开发时需要热更新，保留 Hub 进程并在另一终端启动 Vite；先把实际的 Vite 来源（如 `http://localhost:5173`）加入 `allowedOrigins` 并重启 Hub：

```bash
pnpm -F @cinlan/knowledge-panel dev    # :5173，vite 代理 /api → 8424
```

`ck` 的分发包（`/dl/ck.tgz` 的来源）：

```bash
pnpm pack:ck                           # 构建全部包 → dist/ck.tgz（打印 sha256）
# 出线：把 dist/ck.tgz 拷到 hub 的 <dataDir>/dl/ck.tgz，由 /dl 分发（见 §5）
```

自包含 tarball：workspace 依赖（sdk / mcp）与 registry 依赖（zod、MCP server SDK 及其传递依赖）全部打进 `node_modules`（bundledDependencies）。安装机不需要 pnpm、不需要仓库，只要 Node ≥ 20。

`rpc` 是 `ck` 的子命令（Hub 的 CLI 只有 `serve` / `bootstrap` / `backup`）。按 §5 安装后通过标准输入登录，不在命令行中粘贴 key：

```bash
ck login --hub http://127.0.0.1:8424
ck rpc auth/verify '{}'
```

## 3. systemd

`/etc/systemd/system/cinlan-knowledge.service`：

```ini
[Unit]
Description=cinlan-knowledge hub
After=network.target

[Service]
Type=simple
User=cinlanknow
Group=cinlanknow
WorkingDirectory=/opt/software/cinlan-knowledge/current
ExecStart=/opt/software/node-v24.9.0-linux-x64/bin/node /opt/software/cinlan-knowledge/current/packages/hub/lib/bin.js serve --config /opt/software/cinlan-knowledge/knowledge.config.json
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/opt/software/cinlan-knowledge/data

[Install]
WantedBy=multi-user.target
```

发布沿用本仓库惯例：`tar.gz` 解到 `/opt/software/cinlan-knowledge/releases/<名>`，symlink 翻 `current`，`systemctl restart cinlan-knowledge`；回滚 = symlink 翻回。`dataDir` 在 release 目录之外；生产机（165）SSH 走 `prod-hub-direct`（22022 端口），**禁止裸跑 `firewall-cmd --reload`**。

## 4. 容器与备份

当前目录没有可直接构建的 Dockerfile。自制镜像需包含 Hub、运行依赖和同级 `packages/panel/dist`，并单独挂载配置与数据目录。容器与 systemd 部署不在本轮验收范围。

备份：`node packages/hub/lib/bin.js backup --config ./hub.local.json --out ./backup.db`。`--out` 必填，指向不存在的文件，已有文件不会覆盖。恢复前先停服并保留原库。

## 5. 宿主接入

安装 `ck` 后，每个宿主单独配置。以下命令使用本地示例 Hub，连接团队服务时改用管理员提供的可信地址。

```bash
# 1. 装 ck（管理员已放置分发包时可用）
npm install -g http://127.0.0.1:8424/dl/ck.tgz

# 2. 登录：key 从 stdin 读，不落 shell 历史
ck login --hub http://127.0.0.1:8424   # 交互粘贴 key

# 3. 替换为实际团队和 Agent 名；默认 dry-run，核对后再写入
ck setup --host claude-code --agent my-team/my-agent
ck setup --host claude-code --agent my-team/my-agent --write
```

`ck setup` 的行为：

- 默认 dry-run：打印每个文件的状态行，加上 **ck 管的那段内容**（yaml / toml 的标记块、json 的条目、markdown 的规则块）——不打印整个文件，`settings.json` 里别人的 token 不会被回显。`--write` 才落盘。
- 写宿主配置文件（位置与格式由 `agents/<host>/host.json` 声明），写入前留 `.bak`。
- 只做结构化合并：不动别人的条目；同名条目内容一致 → 跳过（幂等）；条目名 `ck` 归 ck 所有（yaml / toml 标记块同口径）→ 内容不同原地更新，不报冲突。剩余冲突只有结构性问题（文件不是合法 JSON、`hooks.<event>` 不是列表、allowlist 根形状不对、yaml / toml 块外有同名 id / 表）；任何一个报冲突，这次执行一个文件都不写。
- 默认 A1：stdio MCP，按宿主声明决定是否另写钩子、文本送达方式与预算。`setup` 预览不代表已创建 Agent 或投递读档。
- `--transport http` 改为 A0：生成远端 `/mcp` 条目，另按宿主方式提供认证（例如 Codex 的 `CK_USER_KEY`）。不要把明文 key 写入仓库。
- 路径一律写正斜杠、绝对路径；Windows 上同样适用（`D:/…` 在 cmd / PowerShell / Git Bash 的双引号里都原样保留）。

各宿主的具体落点：

- **dsh**：宿主配置里加 MCP 条目（`serverName: ck`、`transport: stdio`），配 `--baseline full`；不加 hook（dsh 的 hook 桥接是实验性的，且 `instructions` 进系统提示、能扛住上下文压缩）。见 [hosts.md](hosts.md) §4.2。
- **Claude Code**：MCP 条目 + `SessionStart`（`matcher: startup|clear|compact`）hook，配 `brief`；skill 物化到 `~/.claude/skills/`，依赖宿主的热加载。见 [hosts.md](hosts.md) §4.3。
- **Codex CLI / Gemini CLI / Hermes / OpenCode / Windsurf**：配置方式和限制分别见 [hosts.md](hosts.md) §4.4–4.8 及 `agents/<host>/README.md`，不能假设都有相同的钩子。
- **其他宿主**：`ck setup --host generic --agent my-team/my-agent`（`generic-mcp` 是它的别名）打印手工配置片段（stdio 与 http 各一份）；或直接用 A0。

`ck doctor` 逐项检查：ck 版本与 `server_version`、hub 连通、key 有效、agent 归属、config 条目存在且指向本机 ck、hook 条目存在、skill 目录可写、缓存状态。skill 目录的判据是「存在且可写，或最近的已存在祖目录可写」（刚 setup 完、还没物化过也能过）；缓存状态是通报项，不计成败。（2026-11-14 按 §5.5 拍板落地）

## 6. 团队开通

系统管理员在「团队」建团队，在「访问控制」建用户并安全分发各自的 key，再到团队详情添加管理员和成员。系统管理员不自动获得该团队的审批身份。

成员在 `/panel/assets` 保存私有约定，再从详情申请共享。审批人从 `/panel/reviews` 核对团队、范围、版本和正文。退回后提交人可从「我的申请」回到资产修改并重提。通过后由目标 Agent 所有者或团队管理员在 `/panel/agents` 加入并保存配装。预览只反映服务端结果；目录项需按需打开，可读但未绑定的资产可按需检索。

## 7. 验收清单

```bash
curl -fsS http://127.0.0.1:8424/healthz                     # {"ok":true}
ck rpc auth/verify '{}'                                      # code 0，返回 server_version
ck rpc team/list '{}'                                        # 能看到自己的团队
ck rpc loadout/resolve '{"agent_id":"agt_…","max_bytes":24000}'   # 换成有权查看的 Agent ID，核对 items、skipped 和 text
ck doctor                                                    # 全部 ok
```

宿主侧（每个接通的宿主都要过一遍）：

- 为测试 Agent 保存一条可读的固定绑定。新会话调 `knowledge_status`，核对 Hub、Agent、条目及缓存状态（A0 不报告本地缓存）。
- 直接问模型一条只存在于团队 `core` 记忆里的约定，能答出来（读档生效）。
- 让模型 `knowledge_save` 一条记忆，换另一个用户的 key 调 `asset/search` 搜不到。
- 仅在隔离环境吊销专用测试 key 后开新会话：`knowledge_status` 报 `UNAUTHORIZED`，且没有注入任何内容。

## 8. 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 宿主里看不到 `knowledge_*` 工具 | MCP 条目没生效：配置写错位置、`ck` 路径不对、宿主没重启 | `ck doctor`；`ck setup` 重新 dry-run 对比；看宿主自己的 MCP 日志 |
| MCP 连接失败，报初始化错误 | 送达文本超过宿主的 `instructions` 上限（dsh 默认 32,768 字节） | 调小 `host.json` 的 `max_bytes`，或改用 hook / `brief`；`loadout/resolve` 的返回里看 `bytes` |
| 宿主弹出 OAuth 授权、或反复要求登录 | 客户端把 401 当成 OAuth 挑战 | hub 的 401 不带 OAuth 元数据；核对 key 是否正确、是否吊销；见 [api.md](api.md) §2 |
| `knowledge_status` 报 `UNAUTHORIZED` | key 文件/配置项错、key 被吊销或过期、用户被禁用 | `ck login` 重新登录；在 `/panel/access` 看 key 状态 |
| `knowledge_status` 报 `NOT_FOUND`（agent） | `--agent` 的 team 或 name 写错，或自己不是该团队成员 | `ck rpc team/list` 核对；让 Team Admin `team-member/add` |
| `loadout.items` 为空 | 尚未保存绑定，或绑定均被跳过 | 打开 `/panel/agents`，核对目标、已保存的配装和预览里的跳过原因 |
| `skipped` 里有 `no_access` | 绑定的资产被降了可见性或换了 Owner | 重新共享，或从配装里移除 |
| `skipped` 里有 `budget` | 配装超出预算，尾部条目没有投递 | 调小条目、提高 `budget_chars` / `max_bytes`，或把长内容改成 `tool` 模式 |
| `stale: true` | hub 不可达，正在用缓存 | 查网络与 hub 进程；缓存只在网络类故障时使用 |
| Claude Code 里读档变成"文件路径 + 预览" | hook 输出超过 10,000 字符，被宿主改存文件 | 配置里 `hook` 预算应为 8,000 字符，不要调高；超限时 `ck` 会退化为 `brief` 并提示重读 |
| skill 已物化但宿主没发现 | 宿主不支持热加载，或目录不对 | 重启宿主；核对 [loadout.md](loadout.md) §7 的目录；看 `knowledge_status` 的冲突提示 |
| skill 目录里有同名目录但不是我们写的 | 标记文件里的 `asset_id` 不符 | `ck` 不会覆盖，报冲突；人工处理后再 `ck skills sync` |
| 配装改了但当前会话没变 | 每会话只注入一次 | 开新会话，或 `knowledge_status {reload: true}` |
| hub 启动即退出 | 配置校验失败 | 按 stderr 列出的问题逐条改 |
