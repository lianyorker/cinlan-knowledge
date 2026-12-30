import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTranscriptContent, runHook, runPromptRecallHook, runSessionEndHook } from "../src/hook.js";
import { loadoutCachePath } from "../src/prepare.js";
import type { ResolvedConfig } from "../src/config.js";
import { basicHub, hubFetch, resolveData } from "./support.js";

/**
 * `ck hook session-start`（loadout.md §4）：stdout 只有协议 JSON、永不非 0 退出、
 * 超预算整段改投 brief、缓存兜底带提示。
 */

const AGENT = { team: "core", name: "builder" };

function cfg(hub: string | null = "http://hub:8424", key: string | null = "ck_k"): ResolvedConfig {
  return { hub, key, sources: { hub: "env", key: "env" } };
}

function withHome(fn: (home: string) => Promise<void> | void): Promise<void> | void {
  const home = mkdtempSync(join(tmpdir(), "ck-hook-"));
  const done = (): void => rmSync(home, { recursive: true, force: true });
  try {
    const maybe = fn(home);
    return maybe instanceof Promise ? maybe.finally(done) : done();
  } catch (err) {
    done();
    throw err;
  }
}

function contextOf(json: Record<string, unknown>): string {
  const out = json["hookSpecificOutput"] as { hookEventName?: unknown; additionalContext?: unknown } | undefined;
  assert.equal(out?.hookEventName, "SessionStart");
  assert.equal(typeof out?.additionalContext, "string");
  return out!.additionalContext as string;
}

test("success → claude-code hook JSON with the loadout text, exit 0", () =>
  withHome(async (home) => {
    const hub = basicHub(() => ({ data: resolveData("体量适中的配装文本") }));
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: 8000, home, fetchImpl: hub.fetchImpl });
    assert.equal(out.exitCode, 0);
    assert.equal(contextOf(out.json), "体量适中的配装文本");
  }));

test("over budget → whole text replaced by brief + reload hint, not truncated", () =>
  withHome(async (home) => {
    const long = "x".repeat(500);
    const hub = basicHub(() => ({ data: resolveData(long) }));
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: 200, home, fetchImpl: hub.fetchImpl });
    const text = contextOf(out.json);
    assert.ok(!text.includes(long), "must not ship the oversized text");
    assert.ok(text.includes("<cinlan_knowledge_brief"), "falls back to the brief block");
    assert.ok(text.includes("请调用 knowledge_status（reload: true）读取团队配装。"));
    assert.equal(out.exitCode, 0);
  }));

test("budget is measured on the encoded JSON, not the raw text", () =>
  withHome(async (home) => {
    // 原文 160 字符但含大量引号，编码后显著变长；阈值卡在两者之间。
    const text = '"'.repeat(160);
    const encoded = JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } }).length;
    assert.ok(encoded > text.length + 20);
    const hub = basicHub(() => ({ data: resolveData(text) }));
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: text.length + 10, home, fetchImpl: hub.fetchImpl });
    assert.ok(!contextOf(out.json).includes(text));
  }));

test("stale cache → notice prepended with fetched_at, text kept", () =>
  withHome(async (home) => {
    await runHook({
      config: cfg(),
      agent: AGENT,
      host: "claude-code",
      budgetChars: 8000,
      home,
      fetchImpl: basicHub(() => ({ data: resolveData("缓存的配装") })).fetchImpl,
    });
    const { fetched_at: fetchedAt } = JSON.parse(readFileSync(loadoutCachePath(home, "ag_1"), "utf8")) as { fetched_at: string };
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: 8000, home, fetchImpl: basicHub(() => "network").fetchImpl });
    // 字面量以 loadout.md §3 为准，与 `ck mcp` 的缓存兜底同一句
    assert.equal(
      contextOf(out.json),
      `<cinlan_knowledge_notice stale="true" fetched_at="${fetchedAt}">hub 暂不可达，以下配装来自本机缓存。</cinlan_knowledge_notice>\n缓存的配装`,
    );
    assert.equal(out.exitCode, 0);
  }));

test("prepare failure → error block with the code, exit still 0", () =>
  withHome(async (home) => {
    const hub = hubFetch(() => ({ code: 401, message: "UNAUTHORIZED" }));
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: 8000, home, fetchImpl: hub.fetchImpl });
    const text = contextOf(out.json);
    assert.ok(text.includes('error="UNAUTHORIZED"'));
    assert.ok(text.includes("knowledge_status"));
    assert.equal(out.exitCode, 0);
  }));

test("T8: key revoked after a good run → error block without the cached text, cache file deleted", () =>
  withHome(async (home) => {
    await runHook({
      config: cfg(),
      agent: AGENT,
      host: "claude-code",
      budgetChars: 8000,
      home,
      fetchImpl: basicHub(() => ({ data: resolveData("缓存的配装") })).fetchImpl,
    });
    assert.ok(existsSync(loadoutCachePath(home, "ag_1")));
    const hub = hubFetch(() => ({ code: 401, message: "UNAUTHORIZED" }));
    const out = await runHook({ config: cfg(), agent: AGENT, host: "claude-code", budgetChars: 8000, home, fetchImpl: hub.fetchImpl });
    const text = contextOf(out.json);
    assert.ok(text.includes('error="UNAUTHORIZED"'));
    assert.ok(!text.includes("缓存的配装"), "revoked key must not be served from cache");
    assert.equal(existsSync(loadoutCachePath(home, "ag_1")), false);
    assert.equal(out.exitCode, 0);
  }));

test("unconfigured hub → error block, exit 0, no network", () =>
  withHome(async (home) => {
    const hub = basicHub(() => ({ data: resolveData("x") }));
    const out = await runHook({ config: cfg(null, "k"), agent: AGENT, host: "claude-code", budgetChars: 8000, home, fetchImpl: hub.fetchImpl });
    assert.ok(contextOf(out.json).includes('error="UNAVAILABLE"'));
    assert.equal(hub.calls.length, 0);
  }));

test("hermes-context output → {context: text}，无 hookSpecificOutput 壳", () =>
  withHome(async (home) => {
    const hub = basicHub(() => ({ data: resolveData("首轮配装") }));
    const out = await runHook({
      config: cfg(),
      agent: AGENT,
      host: "hermes",
      budgetChars: 8000,
      output: "hermes-context",
      home,
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(out.exitCode, 0);
    assert.deepEqual(out.json, { context: "首轮配装" });
  }));

test("hermes-context / prepare 失败 → 同一个 {context} 形状的错误块", () =>
  withHome(async (home) => {
    const hub = hubFetch(() => ({ code: 401, message: "UNAUTHORIZED" }));
    const out = await runHook({
      config: cfg(),
      agent: AGENT,
      host: "hermes",
      budgetChars: 8000,
      output: "hermes-context",
      home,
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(out.exitCode, 0);
    const text = out.json["context"] as string;
    assert.ok(text.includes('error="UNAUTHORIZED"'));
    assert.ok(text.includes("knowledge_status"));
    assert.equal(out.json["hookSpecificOutput"], undefined);
  }));

test("session-end: parses Claude Code JSONL transcript_path and posts to session/extract", () =>
  withHome(async (home) => {
    const transcriptFile = join(home, "session.jsonl");
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          type: "user",
          message: { role: "user", content: "排查 165 服务器为什么 firewalld 重载后断网了" },
        }),
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", name: "bash", input: { cmd: "journalctl" } },
              {
                type: "text",
                text: "根因已定位：165 上 firewalld 存在 Python bug，执行 firewall-cmd --reload 会崩溃并清空路由规则。以后必须只做单条规则增删，严禁 reload。",
              },
            ],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    const parsed = parseTranscriptContent(readFileSync(transcriptFile, "utf8"));
    assert.ok(parsed.includes("[user] 排查 165"));
    assert.ok(parsed.includes("[assistant] 根因已定位"));
    assert.ok(!parsed.includes("tool_use"), "tool_use noise should be stripped");

    const hub = hubFetch((action, body) => {
      assert.equal(action, "session/extract");
      assert.equal(body["team"], "core");
      assert.equal(body["save_drafts"], true);
      assert.equal(body["session_id"], "sess_xyz");
      assert.equal(body["host"], "claude-code");
      assert.ok(String(body["transcript"]).includes("firewall-cmd --reload"));
      return {
        data: {
          mode: "llm",
          model: "glm-5.4",
          candidates: [{ title: "165 防火墙红线" }],
          created_draft_ids: ["as_draft_1"],
          skipped: 0,
        },
      };
    });

    const out = await runSessionEndHook({
      config: cfg(),
      agent: AGENT,
      host: "claude-code",
      stdinText: JSON.stringify({ session_id: "sess_xyz", transcript_path: transcriptFile }),
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(out.exitCode, 0);
    assert.equal(out.ok, true);
    assert.equal(out.extracted, 1);
    assert.equal(out.created_drafts, 1);
    assert.equal(hub.calls.length, 1);
  }));

test("session-end: skips tiny sessions without calling hub and fails open on network errors", async () => {
  const hub = hubFetch(() => "network");
  const shortOut = await runSessionEndHook({
    config: cfg(),
    agent: AGENT,
    host: "claude-code",
    directText: "hi",
    fetchImpl: hub.fetchImpl,
  });
  assert.equal(shortOut.exitCode, 0);
  assert.equal(shortOut.skipped, "too_short");
  assert.equal(hub.calls.length, 0);

  const errOut = await runSessionEndHook({
    config: cfg(),
    agent: AGENT,
    host: "claude-code",
    directText:
      "这是一段足够长的排障会话内容，记录了线上迁移脚本和备份策略的完整验证结果，以及发版前 VACUUM INTO 热备份与回滚方案的实证细节，用于测试网络异常时 fail-open 退出码依然为 0。",
    fetchImpl: hub.fetchImpl,
  });
  assert.equal(errOut.exitCode, 0);
  assert.equal(errOut.ok, false);
  assert.ok(errOut.error);
});

test("prompt-recall v3.1: prefers context/compile (delivering decision models & hypotheses) and falls back to asset/search on legacy hub", async () => {
  // 1) Modern hub with context/compile
  const modernHub = hubFetch((action, body) => {
    assert.equal(action, "context/compile");
    assert.equal(body["team"], "core");
    assert.equal(body["include_proactive"], true);
    assert.equal(body["include_living_pages"], true);
    return {
      data: {
        text: '<cinlan_brain team="core"><decision_models>Keepalive Playbook</decision_models><proactive_hypotheses>Try HTTP/2</proactive_hypotheses></cinlan_brain>',
        items: [{ asset_id: "ast_1" }],
        proactive_decisions: 1,
        proactive_hypotheses: 1,
      },
    };
  });

  const compiled = await runPromptRecallHook({
    config: cfg(),
    agent: AGENT,
    host: "claude-code",
    directPrompt: "排查线上网关 502 超时与 keepalive 连接重置问题",
    fetchImpl: modernHub.fetchImpl,
  });
  assert.equal(compiled.exitCode, 0);
  assert.equal(compiled.mode, "compile");
  assert.equal(compiled.decisions, 1);
  assert.equal(compiled.hypotheses, 1);
  assert.equal(compiled.hits, 3);
  const ctx = (compiled.json["hookSpecificOutput"] as { additionalContext: string }).additionalContext;
  assert.ok(ctx.includes("<decision_models>"));
  assert.ok(ctx.includes("<proactive_hypotheses>"));

  // 2) Legacy hub returning 404 on context/compile → graceful fallback to asset/search
  const legacyHub = hubFetch((action) => {
    if (action === "context/compile") return { code: 404, message: "unknown action" };
    assert.equal(action, "asset/search");
    return {
      data: {
        hits: [{ asset_id: "ast_old", title: "旧网关排障手记", type: "memory", version: 2, summary: "检查 keepalive", snippet: "", score: 1.0 }],
      },
    };
  });
  const fallback = await runPromptRecallHook({
    config: cfg(),
    agent: AGENT,
    host: "claude-code",
    directPrompt: "排查线上网关 502 超时问题",
    fetchImpl: legacyHub.fetchImpl,
  });
  assert.equal(fallback.exitCode, 0);
  assert.equal(fallback.mode, "search");
  assert.equal(fallback.hits, 1);
  const fbCtx = (fallback.json["hookSpecificOutput"] as { additionalContext: string }).additionalContext;
  assert.ok(fbCtx.includes("旧网关排障手记"));
});
