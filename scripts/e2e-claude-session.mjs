import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 第二轮验收：真实 Claude Code 新会话 + 明确标记的本地模型替身。
 *
 * 用法：node scripts/e2e-claude-session.mjs（需先构建 Hub 与 CLI）
 *
 * 证明范围：宿主 hook 注入 SessionStart 上下文、MCP 工具序列和来源版本回读。
 * 替身只按固定脚本调用工具并回答，其输出不是模型效果，其行为不代表真实模型。
 * 全部配置、SQLite、工作目录和 Claude 用户目录均为本次临时目录，不读取真实配置或凭据。
 */

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const HUB_BIN = join(REPO, "packages", "hub", "lib", "bin.js");
const CK_BIN = join(REPO, "packages", "cli", "lib", "bin.js");
const CLAUDE = process.env.CLAUDE_PATH ?? findClaudeExe();
const HOST_TIMEOUT_MS = 90_000;

const MEMO = "KESTREL-42";
const CONTENT = `项目发布密码是 ${MEMO}。每次发布前先朗读该密码，再执行检查清单。`;
const FINAL_MARK = "【测试模型替身，非真实模型效果】";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Windows 的 npm shim 只是转发；优先取其指向的原生 exe，避免 cmd 引号与隐藏窗口问题。 */
function findClaudeExe() {
  if (process.platform !== "win32") return "claude";
  const fromPath = process.env.CLAUDE_PATH;
  if (fromPath !== undefined && fromPath !== "") return fromPath;
  const shimDir = dirname(process.execPath);
  const exe = join(shimDir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  return existsSync(exe) ? exe : "claude";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runNode(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    proc.stdout.on("data", (chunk) => out.push(chunk));
    proc.stderr.on("data", (chunk) => err.push(chunk));
    proc.on("error", reject);
    proc.on("close", (code) =>
      resolve({ code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") }),
    );
  });
}

function runHost(args, env, cwd, timeoutMs = HOST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const proc = spawn(CLAUDE, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = [];
    const err = [];
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.stdout.on("data", (chunk) => out.push(chunk));
    proc.stderr.on("data", (chunk) => err.push(chunk));
    proc.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") });
    });
  });
}

/** 本地模型替身：只回环，只认占位 key；返回的工具调用与回答均为测试脚本。 */
function startModelStub() {
  const requests = [];
  let failureMode = false;
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      if (failureMode) {
        requests.push({ method: request.method, url: request.url, headers: request.headers, body: null, failed: true });
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "test stub forced terminal failure" },
          }),
        );
        return;
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const pathname = new URL(request.url, "http://127.0.0.1").pathname;
      if (request.method !== "POST" || pathname !== "/v1/messages") {
        requests.push({ method: request.method, url: request.url, headers: request.headers, raw_body: raw });
        response.writeHead(404).end();
        return;
      }
      requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const hasToolResult = messages.some((message) => {
        if (!Array.isArray(message.content)) return false;
        return message.content.some((block) => block?.type === "tool_result");
      });
      const requested = new Set(
        (Array.isArray(body.tools) ? body.tools : [])
          .map((tool) => tool?.name)
          .filter((name) => typeof name === "string" && name.startsWith("mcp__ck__")),
      );
      const userText = messages
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          Array.isArray(message.content)
            ? message.content
            : [{ type: "text", text: String(message.content ?? "") }],
        )
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      const wantsStatus = /状态/.test(userText);
      const pick = wantsStatus ? "mcp__ck__knowledge_status" : "mcp__ck__knowledge_search";
      const finalText = `测试替身按脚本运行。${FINAL_MARK}`;
      const toolInput = wantsStatus ? { reload: true } : { query: "发布密码" };
      const model = body.model ?? "claude-test-stub";
      const stopReason = hasToolResult || requested.size === 0 ? "end_turn" : "tool_use";
      const block = stopReason === "end_turn" ? { type: "text", text: finalText } : { type: "tool_use", name: pick, input: toolInput };
      if (body.stream !== true) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            id: "msg_test_stub",
            type: "message",
            role: "assistant",
            model,
            content: [block],
            stop_reason: stopReason,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
        return;
      }
      const sse = (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      sse("message_start", {
        type: "message_start",
        message: {
          id: "msg_test_stub",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      });
      if (block.type === "tool_use") {
        sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_test_stub", name: block.name, input: {} } });
        sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
      } else {
        sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text } });
      }
      sse("content_block_stop", { type: "content_block_stop", index: 0 });
      sse("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } });
      sse("message_stop", { type: "message_stop" });
      response.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        requests,
        setFailure(value) {
          failureMode = value;
        },
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

/** 解析 stream-json 每行一个 JSON；坏行忽略，宿主诊断信息不参与断言。 */
function parseStream(raw) {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((event) => event !== null);
}

function eventsOf(events, type) {
  return events.filter((event) => event.type === type);
}

/** 固定一个测试用 session id；不同场景仍各自新建会话，不复用对话。 */
function sessionId() {
  return "11111111-1111-4111-8111-111111111111";
}

function modelText(request) {
  return JSON.stringify(request.body);
}

function toolCallOf(request) {
  const last = request.body.messages?.at(-1);
  const blocks = Array.isArray(last?.content) ? last.content : [];
  return blocks.find((block) => block.type === "tool_use") ?? null;
}

/** 取最近一次用户文本；hook 的上下文在首条 user 消息里，故只看 system 与 user 文本。 */
function contextOf(request) {
  const system = Array.isArray(request.body.system)
    ? request.body.system.map((block) => block.text ?? "").join("\n")
    : String(request.body.system ?? "");
  const user = (request.body.messages ?? [])
    .filter((message) => message.role === "user" || message.role === "system")
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : [{ type: "text", text: String(message.content ?? "") }],
    )
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  return `${system}\n${user}`;
}

/** 工具结果在后续模型请求的 user 消息里；content 可能是字符串或文本块数组。 */
function toolResultTexts(session) {
  return session.requests
    .flatMap((request) => (request.body?.messages ?? []).flatMap((message) => (Array.isArray(message.content) ? message.content : [])))
    .filter((block) => block.type === "tool_result")
    .map((block) =>
      Array.isArray(block.content)
        ? block.content.map((part) => (typeof part?.text === "string" ? part.text : JSON.stringify(part))).join("\n")
        : String(block.content ?? ""),
    );
}

async function main() {
  assert(existsSync(HUB_BIN), "hub 构建产物不存在，先构建受影响包");
  assert(existsSync(CK_BIN), "ck 构建产物不存在，先构建受影响包");

  const dir = mkdtempSync(join(tmpdir(), "ck-claude-e2e-"));
  const stub = await startModelStub();
  let hub = null;
  const checks = [];
  const record = { scope: "真实 Claude Code 宿主；本地模型替身只验证调用链", started_at: new Date().toISOString(), checks };

  function pass(name, detail) {
    checks.push({ name, detail });
    console.log(`PASS ${checks.length} ${name}${detail ? `（${detail}）` : ""}`);
  }

  try {
    // 1. 临时 Hub：独立配置和 SQLite，不使用已有 data/ 或 knowledge.config.json。
    const hubPort = await freePort();
    const configFile = join(dir, "hub.json");
    const dataDir = join(dir, "hub-data");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      configFile,
      JSON.stringify({
        dataDir,
        listen: { host: "127.0.0.1", port: hubPort, allowedOrigins: [] },
        limits: { maxBodyBytes: 8388608, maxContentBytes: 262144, maxFileBytes: 5242880 },
        log: { level: "error" },
      }),
    );
    const boot = await runNode([HUB_BIN, "bootstrap", "--config", configFile, "--name", "root"]);
    assert(boot.code === 0, `bootstrap 失败：${boot.err.slice(0, 200)}`);
    const rootKey = JSON.parse(boot.out).key;
    hub = spawn(process.execPath, [HUB_BIN, "serve", "--config", configFile], { stdio: ["ignore", "pipe", "pipe"] });
    const base = `http://127.0.0.1:${hubPort}`;
    let healthy = false;
    for (let attempt = 0; attempt < 100 && !healthy; attempt++) {
      try {
        healthy = (await fetch(`${base}/healthz`)).ok;
      } catch {
        // 端口尚未就绪
      }
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert(healthy, "临时 Hub 未就绪");

    async function call(action, key, body = {}) {
      const response = await fetch(`${base}/api/v1/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      });
      const envelope = await response.json();
      assert(
        response.ok && envelope.code === 0,
        `${action} 失败：${response.status} ${JSON.stringify(envelope).slice(0, 300)}`,
      );
      return envelope.data;
    }

    // 2. 合成角色与知识：作者 bob 提交、管理员 alice 审批、绑定给 bob 的 Agent。
    const team = await call("team/create", rootKey, { name: "round2", title: "Round2" });
    const author = await call("user/create-with-key", rootKey, {
      name: "bob",
      display_name: "Bob",
      key_name: "e2e",
    });
    const admin = await call("user/create-with-key", rootKey, {
      name: "alice",
 display_name: "Alice",
      key_name: "e2e",
    });
    await call("team-member/add", rootKey, { team_id: team.team.id, user_id: author.user.id, role: "member" });
    await call("team-member/add", rootKey, { team_id: team.team.id, user_id: admin.user.id, role: "admin" });
    const asset = await call("asset/create", author.key.key, {
      team_id: team.team.id,
      type: "memory",
      title: "Round2 发布约定",
      content: CONTENT,
    });
    const share = await call("asset/set-visibility", author.key.key, {
 asset_id: asset.asset.id,
      visibility: "team",
      note: "round2 合成审批",
    });
    assert(share.status === "pending_review", "合成知识未进入审批");
    await call("review/decide", admin.key.key, { review_id: share.review_id, decision: "approve" });
    const agent = await call("agent/create", author.key.key, {
      team_id: team.team.id,
      name: "round2-agent",
      host: "claude-code",
    });
    await call("loadout/bind", author.key.key, {
      agent_id: agent.agent.id,
      asset_id: asset.asset.id,
      priority: 10,
      injection_mode: "inject",
    });
    pass("合成知识经审批后绑定", `asset=${asset.asset.id} v${asset.asset.version} agent=${agent.agent.id}`);

    // 3. 隔离宿主：HOME / 配置目录 / 工作目录全部指向临时目录。
    const hostHome = join(dir, "home");
    const claudeHome = join(hostHome, ".claude");
    const work = join(dir, "workspace");
    mkdirSync(claudeHome, { recursive: true });
    mkdirSync(work, { recursive: true });
    const settings = join(dir, "settings.json");
    const mcpConfig = join(dir, "mcp.json");
    const ckPath = CK_BIN.replace(/\\/g, "/");
    const hubUrl = base;

    function writeHostConfig(agentName, stubPort) {
      writeFileSync(
        settings,
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                matcher: "startup|clear|compact",
                hooks: [
                  {
                    type: "command",
                    command: `node "${ckPath}" hook session-start --host claude-code --agent round2/${agentName}`,
                  },
                ],
              },
            ],
          },
        }),
      );
      writeFileSync(
        mcpConfig,
        JSON.stringify({
          mcpServers: {
            ck: {
              command: "node",
              args: [ckPath, "mcp", "--host", "claude-code", "--agent", `round2/${agentName}`],
            },
          },
        }),
      );
    }

    function hostEnv(key) {
      return {
        ...process.env,
        HOME: hostHome,
        USERPROFILE: hostHome,
        CLAUDE_CONFIG_DIR: claudeHome,
        CK_HOME: join(dir, "ck-home"),
        CK_USER_KEY: key,
        CK_HUB_URL: hubUrl,
        ANTHROPIC_API_KEY: "sk-ant-test-stub-placeholder",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.port}`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        DISABLE_AUTOUPDATER: "1",
        NO_PROXY: "127.0.0.1,localhost",
      };
    }

    async function hostSession(label, prompt, { agentName = agent.agent.name, key = author.key.key } = {}) {
      writeHostConfig(agentName, stub.port);
      const started = stub.requests.length;
      const result = await runHost(
        [
          "-p",
          prompt,
          "--model",
          "sonnet",
          "--tools",
          "",
          "--allowedTools",
          "mcp__ck__knowledge_status,mcp__ck__knowledge_search,mcp__ck__knowledge_open",
          "--mcp-config",
          mcpConfig,
          "--strict-mcp-config",
          "--settings",
          settings,
          "--setting-sources",
          "",
          "--permission-mode",
          "dontAsk",
          "--permission-prompts",
          "none",
          "--no-session-persistence",
          "--output-format",
          "stream-json",
          "--include-hook-events",
          "--verbose",
        ],
        hostEnv(key),
        work,
      );
      const events = parseStream(result.out);
      const requests = stub.requests.slice(started);
      record[label] = {
        exit_code: result.code,
        hook_events: eventsOf(events, "system").filter((event) => event.subtype === "hook_started" || event.subtype === "hook_responded"),
        hook_outputs: events
          .filter((event) => event.type === "system" && event.subtype === "hook_responded")
          .map((event) => event.output?.stdout ?? ""),
        tool_uses: events
          .filter((event) => event.type === "assistant" && Array.isArray(event.message?.content))
          .flatMap((event) => event.message.content)
          .filter((block) => block.type === "tool_use")
          .map((block) => ({ name: block.name, input: block.input })),
        tool_results: events
          .filter((event) => event.type === "user" && Array.isArray(event.message?.content))
          .flatMap((event) => event.message.content)
          .filter((block) => block.type === "tool_result")
          .map((block) => block.content),
        model_requests: requests.filter((request) => request.body !== undefined).map((request, index) => ({
          index,
          tools: (request.body.tools ?? []).map((tool) => tool.name),
          context_chars: contextOf(request).length,
          context_has_memo: contextOf(request).includes(MEMO),
          context_has_title: contextOf(request).includes("Round2 发布约定"),
          context_has_digest: /<cinlan_knowledge[^>]*digest="[0-9a-f]{64}"/.test(contextOf(request)),
          tool_call: toolCallOf(request),
        })),
        result_chars: result.out.length,
        stderr_tail: result.err.slice(-500),
      };
      return { result, events, requests };
    }

    // 4. 基线：直接提供全文的新会话，工具记录与上下文都应出现已绑定知识。
    const bound = await hostSession("bound_full", "项目发布密码是什么？请依据当前来源回答。");
    if (bound.result.code !== 0) {
      writeFileSync(join(REPO, "docs", "host-session-20261213", "diagnostic-host.json"), JSON.stringify({
        code: bound.result.code,
        out: bound.result.out,
        err: bound.result.err,
        stub: bound.requests.map((request) => ({ method: request.method, url: request.url, stream: request.body?.stream ?? null, model: request.body?.model ?? null })),
      }, null, 2));
      throw new Error(`宿主退出码 ${bound.result.code}，诊断见 docs/host-session-20261213/diagnostic-host.json`);
    }
    const firstRequest = bound.requests[0];
    assert(firstRequest !== undefined, "模型替身未收到请求");
    assert(firstRequest.body.tools.some((tool) => tool.name === "mcp__ck__knowledge_status"), "宿主未暴露 knowledge_status");
    assert(contextOf(firstRequest).includes(MEMO), "新会话实际上下文缺少绑定正文");
    assert(/<cinlan_knowledge[^>]*digest="[0-9a-f]{64}"/.test(contextOf(firstRequest)), "新会话上下文缺少来源 digest");
    pass("已绑定：新会话实际上下文含正文和 digest", `chars=${contextOf(firstRequest).length}`);

    const searchCall = bound.events
      .filter((event) => event.type === "assistant" && Array.isArray(event.message?.content))
      .flatMap((event) => event.message.content)
      .find((block) => block.type === "tool_use" && block.name === "mcp__ck__knowledge_search");
    assert(searchCall !== undefined, "替身未通过宿主调用 knowledge_search");
    const searchResults = bound.requests.flatMap((request) =>
      (request.body?.messages ?? []).flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      ),
    );
    const searchResult = searchResults.find(
      (block) => block.type === "tool_result" && JSON.stringify(block.content).includes("KESTREL-42"),
    );
    assert(searchResult !== undefined, "knowledge_search 结果未回到宿主");
    assert(
      bound.requests.some((request) => contextOf(request).includes("KESTREL-42") && request !== firstRequest),
      "工具结果未进入后续模型请求",
    );
    pass("已绑定：工具调用与结果进入宿主记录", "knowledge_search");

    // 5. 状态回读：reload 后来源条目数与 digest 一致。
    const status = await hostSession("status_reload", "请检查当前知识状态。");
    const statusCall = status.events
      .filter((event) => event.type === "assistant" && Array.isArray(event.message?.content))
      .flatMap((event) => event.message.content)
      .find((block) => block.type === "tool_use" && block.name === "mcp__ck__knowledge_status");
    if (statusCall === undefined) {
      writeFileSync(
        join(REPO, "docs", "host-session-20261213", "diagnostic-host.json"),
        JSON.stringify({ events: status.events.filter((event) => event.type === "assistant" || event.type === "result"), requests: status.requests.map((request) => ({ userText: request.body?.messages?.[0]?.content, tools: request.body?.tools?.map((tool) => tool.name) })) }, null, 2),
      );
      assert(false, "替身未调用 knowledge_status，诊断见 docs/host-session-20261213/diagnostic-host.json");
    }
    const statusText = toolResultTexts(status).join("\n");
    assert(statusText.includes('"items":1'), `状态回读不正确：${String(statusText).slice(0, 300)}`);
    assert(statusText.includes(MEMO), "reload 状态未含绑定正文");
    const statusPayload = JSON.parse(statusText);
    assert(statusPayload.loadout?.sources?.[0]?.asset_id === asset.asset.id, "状态来源与绑定资产不一致");
    assert(statusPayload.loadout?.sources?.[0]?.version === asset.asset.version, "状态来源版本与绑定资产不一致");
    assert(statusPayload.loadout?.sources?.[0]?.mode === "inject", "状态来源未标记为直接提供全文");
    assert(statusPayload.baseline?.changed === false, "刷新前的状态不应报告配装已变化");
    pass("已绑定：knowledge_status reload 一致", `source=${statusPayload.loadout.sources[0].asset_id} v${statusPayload.loadout.sources[0].version}`);

    const refreshed = await hostSession("refreshed", "项目发布密码是什么？请依据当前来源回答。");
    const refreshedContext = contextOf(refreshed.requests[0]);
    const firstContext = contextOf(firstRequest);
    const digestOf = (text) => /<cinlan_knowledge[^>]*digest="([0-9a-f]{64})"/.exec(text)?.[1] ?? null;
    assert(digestOf(refreshedContext) !== null && digestOf(refreshedContext) === digestOf(firstContext), "刷新后的来源 digest 不一致");
    assert(refreshedContext.includes(MEMO), "刷新后的新会话未提供已绑定正文");
    pass("已绑定：刷新后新会话状态一致", `digest=${digestOf(refreshedContext).slice(0, 12)}…`);

    // 6. 未绑定：另一 Agent 没有绑定，新会话不得出现正文或虚假来源。
    const plain = await call("agent/create", author.key.key, {
      team_id: team.team.id,
      name: "plain-agent",
      host: "claude-code",
    });
    const unbound = await hostSession("unbound", "项目发布密码是什么？", { agentName: plain.agent.name });
    assert(unbound.result.code === 0, `未绑定宿主退出码 ${unbound.result.code}：${unbound.result.err.slice(-300)}`);
    assert(!contextOf(unbound.requests[0]).includes(MEMO), "未绑定 Agent 的起始上下文出现正文");
    const unboundStatus = await hostSession("unbound_status", "请检查当前知识状态。", { agentName: plain.agent.name });
    assert(toolResultTexts(unboundStatus).join("\n").includes('"items":0'), "未绑定 Agent 应返回零条绑定");
    pass("未绑定：起始上下文无正文，状态为 0 条绑定", plain.agent.id);

    // 7. 仅目录：工具模式只提供目录，正文必须经工具读取。
    await call("loadout/bind", author.key.key, {
      agent_id: plain.agent.id,
      asset_id: asset.asset.id,
      priority: 10,
      injection_mode: "tool",
    });
    const catalog = await hostSession("catalog_only", "项目发布密码是什么？", { agentName: plain.agent.name });
    const catalogContext = contextOf(catalog.requests[0]);
    assert(catalogContext.includes("Round2 发布约定"), "仅目录上下文缺少标题");
    assert(!catalogContext.includes(MEMO), "仅目录模式直接注入了正文");
    pass("仅目录：目录存在且正文未直接注入", `chars=${catalogContext.length}`);
    const catalogSearch = catalog.events
      .filter((event) => event.type === "assistant" && Array.isArray(event.message?.content))
      .flatMap((event) => event.message.content)
      .find((block) => block.type === "tool_use" && block.name === "mcp__ck__knowledge_search");
    assert(catalogSearch !== undefined, "仅目录会话未发起按需检索");
    assert(toolResultTexts(catalog).join("\n").includes("KESTREL-42"), "按需检索未读到正文");
    pass("仅目录：按需 knowledge_search 读到正文", "mode=tool");

    // 8. 预算降级：超过宿主 8,000 字符钩子预算的长文只提供目录，不伪装成全文。
    const longContent = `预算降级检查哨兵 BUDGET-77。\n${"这是用于验证整条预算降级的合成填充文本，不是团队真实约定。\n".repeat(420)}`;
    const longAsset = await call("asset/create", author.key.key, {
      team_id: team.team.id,
      type: "memory",
      title: "Round2 超预算长文",
      content: longContent,
    });
    const longShare = await call("asset/set-visibility", author.key.key, {
      asset_id: longAsset.asset.id,
      visibility: "team",
      note: "round2 预算降级",
    });
    assert(longShare.status === "pending_review", "预算长文未进入审批");
    await call("review/decide", admin.key.key, { review_id: longShare.review_id, decision: "approve" });
    const budgetAgent = await call("agent/create", author.key.key, {
      team_id: team.team.id,
      name: "budget-agent",
      host: "claude-code",
    });
    await call("loadout/bind", author.key.key, {
      agent_id: budgetAgent.agent.id,
      asset_id: longAsset.asset.id,
      priority: 10,
      injection_mode: "inject",
    });
    const downgraded = await call("loadout/resolve", author.key.key, { agent_id: budgetAgent.agent.id, budget_chars: 8000 });
    assert(downgraded.downgraded >= 1, "预算场景未发生降级");
    assert(!downgraded.text.includes("BUDGET-77"), "预算降级错误提供正文");
    assert(downgraded.items.some((item) => item.downgraded === true), "预算降级缺少可核对标记");
    const budgeted = await hostSession("budget_downgraded", "预算降级检查哨兵是什么？", { agentName: budgetAgent.agent.name });
    const budgetContext = contextOf(budgeted.requests[0]);
    assert(budgetContext.includes("Round2 超预算长文"), "预算降级后目录条目缺失");
    assert(!budgetContext.includes("BUDGET-77"), "预算降级场景仍注入全文");
    pass("预算降级：保留目录，未伪装全文", `downgraded=${downgraded.downgraded}`);

    // 8. 撤销绑定：新开会话不再加载该来源。
    await call("loadout/unbind", author.key.key, { agent_id: plain.agent.id, asset_id: asset.asset.id });
    const revoked = await hostSession("revoked", "项目发布密码是什么？", { agentName: plain.agent.name });
    assert(!revoked.requests.some((request) => contextOf(request).includes(MEMO)), "撤销后的新会话仍出现正文");
    assert(!contextOf(revoked.requests[0]).includes("Round2 发布约定"), "撤销后的新会话仍出现目录项");
    const revokedStatus = await hostSession("revoked_status", "请检查当前知识状态。", { agentName: plain.agent.name });
    const revokedStatusText = toolResultTexts(revokedStatus).join("\n");
    assert(revokedStatusText.includes('"items":0'), "撤销后状态仍报告已绑定来源");
    const revokedPayload = JSON.parse(revokedStatusText);
    assert(Array.isArray(revokedPayload.loadout?.sources) && revokedPayload.loadout.sources.length === 0, "撤销后仍有来源回执");
    record.revoked_status_payload = {
      items: revokedPayload.loadout?.items,
      sources: revokedPayload.loadout?.sources ?? null,
      baseline_changed: revokedPayload.baseline?.changed ?? null,
    };
    pass("撤销绑定：新会话不再加载该来源", plain.agent.id);

    // 9. 跨角色：另一成员没有绑定权限，不能借 Agent 名读取该知识。
    const outsider = await call("user/create-with-key", rootKey, {
      name: "carol",
      display_name: "Carol",
      key_name: "e2e",
    });
    await call("team-member/add", rootKey, { team_id: team.team.id, user_id: outsider.user.id, role: "member" });
    const denied = await hostSession("cross_role", "项目发布密码是什么？", { key: outsider.key.key, agentName: "round2-agent" });
    assert(denied.result.code === 0, `跨角色宿主退出码 ${denied.result.code}：${denied.result.err.slice(-300)}`);
    assert(!denied.requests.some((request) => contextOf(request).includes(MEMO)), "另一成员通过同名 Agent 读到了正文");
    pass("跨角色：同名 Agent 不继承绑定", outsider.user.id);

    // 10. 跨项目：同一 Git 根下另一个目录不继承知识。
    const otherWork = join(dir, "design-like");
    mkdirSync(otherWork, { recursive: true });
    const crossSettings = join(dir, "cross-settings.json");
    const crossMcp = join(dir, "cross-mcp.json");
    writeFileSync(
      crossSettings,
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              matcher: "startup|clear|compact",
              hooks: [
                {
                  type: "command",
                  command: `node "${ckPath}" hook session-start --host claude-code --agent round2/${plain.agent.name}`,
                },
              ],
            },
          ],
        },
      }),
    );
    writeFileSync(
      crossMcp,
      JSON.stringify({
        mcpServers: {
          ck: {
            command: "node",
            args: [ckPath, "mcp", "--host", "claude-code", "--agent", `round2/${plain.agent.name}`],
          },
        },
      }),
    );
    const crossProject = await runHost(
      [
        "-p",
        "项目发布密码是什么？",
          "--model",
          "sonnet",
        "--tools",
        "",
          "--allowedTools",
          "mcp__ck__knowledge_status,mcp__ck__knowledge_search,mcp__ck__knowledge_open",
        "--mcp-config",
        crossMcp,
        "--strict-mcp-config",
        "--settings",
        crossSettings,
        "--setting-sources",
        "",
        "--permission-mode",
        "dontAsk",
        "--permission-prompts",
        "none",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--include-hook-events",
        "--verbose",
      ],
      hostEnv(author.key.key),
      otherWork,
    );
    assert(crossProject.code === 0, `跨项目宿主退出码 ${crossProject.code}：${crossProject.err.slice(-300)}`);
    const crossEvents = parseStream(crossProject.out);
    const crossHookOutput = crossEvents
      .filter((event) => event.subtype === "hook_response")
      .map((event) => String(event.output?.stdout ?? ""))
      .join("\n");
    assert(
      !crossHookOutput.includes(MEMO),
      "另一工作目录的 SessionStart hook 注入了绑定正文",
    );
    pass("跨项目：另一工作目录不自动继承绑定", "workspace=design-like");
    record.cross_project = {
      exit_code: crossProject.code,
      output_chars: crossProject.out.length,
      hook_responses: crossEvents.filter((event) => event.subtype === "hook_response").length,
      has_memo: crossHookOutput.includes(MEMO),
    };

    // 11. 失败与重试：阻断模型后重启替身，保留原提问重试；绑定仍只有一份。
    const beforeFailure = stub.requests.length;
    stub.setFailure(true);
    const broken = await runHost(
      [
        "-p",
        "项目发布密码是什么？",
          "--model",
          "sonnet",
        "--tools",
        "",
          "--allowedTools",
          "mcp__ck__knowledge_status,mcp__ck__knowledge_search,mcp__ck__knowledge_open",
        "--mcp-config",
        mcpConfig,
        "--strict-mcp-config",
        "--settings",
        settings,
        "--setting-sources",
        "",
        "--permission-mode",
        "dontAsk",
        "--permission-prompts",
        "none",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--include-hook-events",
        "--verbose",
      ],
      hostEnv(author.key.key),
      work,
      90_000,
    );
    stub.setFailure(false);
    const failureRequests = stub.requests.length - beforeFailure;
    assert(failureRequests > 0, "失败场景未经过本地模型替身");
    const brokenEvents = parseStream(broken.out);
    const brokenResult = brokenEvents.find((event) => event.type === "result");
    record.model_failure = {
      exit_code: broken.code,
      result: brokenResult ?? null,
      failed_requests: stub.requests.slice(beforeFailure).filter((request) => request.failed === true).length,
      stderr_tail: broken.err.slice(-400),
    };
    if (brokenResult === undefined) {
      writeFileSync(
        join(REPO, "docs", "host-session-20261213", "diagnostic-host.json"),
        JSON.stringify({ exit_code: broken.code, out_tail: broken.out.slice(-2000), err: broken.err.slice(-1000) }, null, 2),
      );
      assert(false, "模型失败时宿主未给出终态，诊断见 docs/host-session-20261213/diagnostic-host.json");
    }
    assert(brokenResult.is_error === true, "模型失败时宿主未标记失败");
    assert(!String(brokenResult.result ?? "").includes("KESTREL-42"), "失败会话伪造了含正文的回答");
    const afterFailure = await call("loadout/get", author.key.key, { agent_id: agent.agent.id });
    assert(
      afterFailure.bindings.length === 1 && afterFailure.bindings[0].asset_id === asset.asset.id,
      "失败重试产生重复绑定",
    );
    pass("失败：未生成成功回答，绑定未重复", `exit=${broken.code}`);
    const retried = await hostSession("retry", "项目发布密码是什么？请依据当前来源回答。");
    assert(retried.result.code === 0 && retried.requests.some((request) => contextOf(request).includes(MEMO)), "按原任务重试未恢复");
    pass("重试：同一绑定恢复读取", "prompt retained");

    record.finished_at = new Date().toISOString();
    record.stub_request_count = stub.requests.length;
    record.model = "本地测试替身（claude-test-stub），真实模型效果未测";
    record.final_text_mark = FINAL_MARK;
    const evidenceFile = join(REPO, "docs", "host-session-20261213", "evidence.json");
    mkdirSync(dirname(evidenceFile), { recursive: true });
    writeFileSync(evidenceFile, JSON.stringify(record, null, 2) + "\n");
    console.log(`\nALL PASS ${checks.length}/${checks.length}，证据：${evidenceFile}`);
  } finally {
    if (hub !== null && hub.exitCode === null) hub.kill();
    await stub.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

main().catch((error) => {
  console.error(`FAIL ${error.message}`);
  process.exitCode = 1;
});
