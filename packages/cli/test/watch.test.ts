import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWatchPass } from "../src/watch.js";
import type { ResolvedConfig } from "../src/config.js";
import { hubFetch } from "./support.js";

function cfg(): ResolvedConfig {
  return { hub: "http://hub:8424", key: "ck_test", sources: { hub: "env", key: "env" } };
}

test("ck watch: discovers settled JSONL sessions, posts to session/extract with auto_evolve, and deduplicates repeat passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-watch-"));
  const home = mkdtempSync(join(tmpdir(), "ck-watch-home-"));
  try {
    const sessPath = join(dir, "session-001.jsonl");
    writeFileSync(
      sessPath,
      [
        JSON.stringify({ type: "user", message: { role: "user", content: "排查网关在高并发下的 502 与 keepalive 连接重置问题" } }),
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content:
              "根因已定位：后端 keepaliveTimeout 小于反代空闲超时导致半开连接竞态。已调高后端 keepaliveTimeout 至反代超时 + 5 秒，压测 500 并发实测 0 报错。",
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const hub = hubFetch((action, body) => {
      assert.equal(action, "session/extract");
      assert.equal(body["team"], "core");
      assert.equal(body["save_drafts"], true);
      assert.equal(body["auto_evolve"], true);
      assert.ok(String(body["transcript"]).includes("keepaliveTimeout"));
      return {
        data: {
          mode: "llm",
          candidates: [{ title: "网关 keepalive 超时对齐规则" }],
          created_draft_ids: ["ast_w1"],
          trajectory_id: "trj_w1",
          evolved_decision_ids: ["dec_w1"],
          feedback_recorded: 1,
        },
      };
    });

    // Dry-run does not hit hub or write state
    const dry = await runWatchPass({
      config: cfg(),
      team: "core",
      dirs: [dir],
      home,
      settleSec: 0,
      dryRun: true,
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.synced.length, 1);
    assert.equal(dry.synced[0]!.dry_run, true);
    assert.equal(hub.calls.length, 0);

    // Real pass ingests session once and records trajectory + feedback telemetry
    const first = await runWatchPass({
      config: cfg(),
      team: "core",
      dirs: [dir],
      home,
      settleSec: 0,
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(first.ok, true);
    assert.equal(first.synced.length, 1);
    assert.equal(first.synced[0]!.trajectory_id, "trj_w1");
    assert.equal(first.synced[0]!.evolved_decisions, 1);
    assert.equal(first.synced[0]!.feedback_recorded, 1);
    assert.equal(hub.calls.length, 1);

    // Second pass with unchanged file skips cleanly without calling hub again
    const second = await runWatchPass({
      config: cfg(),
      team: "core",
      dirs: [dir],
      home,
      settleSec: 0,
      fetchImpl: hub.fetchImpl,
    });
    assert.equal(second.ok, true);
    assert.equal(second.synced.length, 0);
    assert.equal(second.skipped, 1);
    assert.equal(hub.calls.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
