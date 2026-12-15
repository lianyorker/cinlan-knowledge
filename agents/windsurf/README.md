# Windsurf (Cascade) 接入手册

期：P2。方式：A1（stdio MCP）或 A0（远端直连）。无会话 hook、无 instructions 文件投递点——baseline 走 MCP `instructions`（`brief`），配装正文靠工具按需取。

## 事实

| 项 | 事实 | 出处 |
| --- | --- | --- |
| MCP 条目 | `~/.codeium/windsurf/mcp_config.json` 的 `mcpServers.<name>`，stdio 用标准 `command`+`args` 形状 | 本机实证（2026-12，Cascade 面板） |
| 远端形状 | `serverUrl` 单键 + `headers`（无 `type`/`url` 字段） | 同上 |
| 生效时机 | 改完配置必须完全退出并重开 Windsurf；GUI 的 plugin store 不兼容代码型 MCP 配置 | 同上 |
| skill 目录 | 无公开文档的用户级 skill 发现根；`~/.agents/skills` 为跨宿主惯例落点，windsurf 是否消费未验证 | 待实机 |
| 规则文件 | `~/.codeium/windsurf/memories/global_rules.md` 是全局规则落点，`ck setup --rules` 可写标记块 | 本机实证 |

`x-ck-agent` 头自由文本、首连自动注册 Agent——同一 Agent 名跨机器复用即共享同一份配装，不需要逐台配装。

## 手工接入

stdio（A1，推荐）：

```bash
ck setup --host windsurf --agent <team>/<name> --write
```

或照 [templates/mcp.json](templates/mcp.json) 替换 `{{CK_ENTRY}}`、`{{AGENT}}` 手工合并。

远端直连（A0，零安装）：照 [templates/mcp.http.json](templates/mcp.http.json) 替换占位符——`Authorization` 必须明文填 key（windsurf 无 headersHelper 机制，属 blueprint 的 A0 例外）；介意明文落盘就回 stdio。

等价命令：

```bash
ck setup --host windsurf --agent <team>/<name> --transport http --write
```

注意：`--transport http` 渲染的条目不含 `Authorization`（key 不进配置的统一口径），A0 用法需手工补 `"Authorization": "Bearer <your-user-key>"` 一行。

## 验收

- `ck doctor --host windsurf` 全绿。
- 完全重开 Windsurf 后新会话：`knowledge_status` 返回 `ok: true`、agent 正确、`items` 非空。
- 团队约定问答答对（先共享+绑定一条记忆再验）。

## 排错

| 现象 | 原因 / 处理 |
| --- | --- |
| 配置写了工具不出现 | 没完全退出 IDE（托盘进程也算）；重开后看 MCP 面板报错 |
| 远端条目 401 | `Authorization` 头缺失或 key 被吊销；serverUrl 形状下 ck 不会代填 |
| GUI 插件商店里找不到 | 正常——codeium 系 MCP 只走配置文件，商店条目与本机制无关 |
