import test from "node:test";
import assert from "node:assert/strict";
import { extractPromptText, runPromptRecallHook } from "../src/hook.js";

test("extractPromptText handles Claude Code UserPromptSubmit JSON, generic fields, and plain text", () => {
  assert.equal(extractPromptText('{"session_id":"s1","prompt":"165 防火墙有哪些红线？"}'), "165 防火墙有哪些红线？");
  assert.equal(extractPromptText('{"user_prompt":"sub2api 如何回滚"}'), "sub2api 如何回滚");
  assert.equal(extractPromptText("直接输入纯文本问题"), "直接输入纯文本问题");
  assert.equal(extractPromptText("{}"), "");
});

test("runPromptRecallHook skips trivial confirmations without hitting hub", async () => {
  let called = 0;
  const res = await runPromptRecallHook({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    agent: { team: "cinlan", name: "a1" },
    host: "claude-code",
    directPrompt: "好的",
    fetchImpl: async () => {
      called++;
      throw new Error("should not call hub");
    },
  });
  assert.equal(res.exitCode, 0);
  assert.equal(res.hits, 0);
  assert.equal(res.skipped, "trivial_prompt");
  assert.deepEqual(res.json, {});
  assert.equal(called, 0);
});

test("runPromptRecallHook injects compact <cinlan-recall> block on legacy hub fallback in Claude Code and Hermes shapes", async () => {
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/context/compile")) {
      return new Response(
        JSON.stringify({ code: 404, message: "unknown action", request_id: "req_r0", data: null }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    assert.equal(body["team"], "cinlan");
    assert.equal(body["soft_or"], true);
    return new Response(
      JSON.stringify({
        code: 0,
        message: "OK",
        request_id: "req_r1",
        data: {
          hits: [
            {
              asset_id: "ast_1",
              title: "165 SSH 访问与防火墙铁律",
              type: "memory",
              version: 2,
              summary: "禁止裸跑 firewall-cmd --reload，SSH 走 22022",
              snippet: "...",
              score: 0.032,
            },
            {
              asset_id: "ast_2",
              title: "低分噪声",
              type: "memory",
              version: 1,
              summary: "无关条目",
              snippet: "...",
              score: 0.008,
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const cc = await runPromptRecallHook({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    agent: { team: "cinlan", name: "a1" },
    host: "claude-code",
    stdinText: JSON.stringify({ prompt: "帮我检查一下 165 服务器防火墙规则怎么改" }),
    fetchImpl: mockFetch,
  });
  assert.equal(cc.exitCode, 0);
  assert.equal(cc.hits, 1, "low-score noise below 48% of topScore should be filtered out");
  const hookOut = cc.json["hookSpecificOutput"] as { hookEventName: string; additionalContext: string };
  assert.equal(hookOut.hookEventName, "UserPromptSubmit");
  assert.match(hookOut.additionalContext, /<cinlan-recall team="cinlan" count="1">/);
  assert.match(hookOut.additionalContext, /ast_1/);

  const hermes = await runPromptRecallHook({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    agent: { team: "cinlan", name: "a1" },
    host: "hermes",
    output: "hermes-context",
    directPrompt: "帮我检查一下 165 服务器防火墙规则怎么改",
    fetchImpl: mockFetch,
  });
  assert.equal(hermes.exitCode, 0);
  assert.match(String(hermes.json["context"]), /165 SSH 访问与防火墙铁律/);
});

test("runPromptRecallHook fails open with exitCode 0 when hub is unreachable", async () => {
  const res = await runPromptRecallHook({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    agent: { team: "cinlan", name: "a1" },
    host: "claude-code",
    directPrompt: "服务器部署流程与回滚方案是什么",
    fetchImpl: async () => {
      throw new Error("network timeout");
    },
  });
  assert.equal(res.exitCode, 0);
  assert.equal(res.hits, 0);
  assert.deepEqual(res.json, {});
  assert.ok(res.error);
});
