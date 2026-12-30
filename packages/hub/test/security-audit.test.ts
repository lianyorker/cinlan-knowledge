import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as core from "@cinlan/knowledge-core";
import { createHubServer } from "../src/server.js";
import type { HubConfig } from "../src/config.js";
import { assertSafeOutboundUrl } from "../src/ssrf.js";

let dir: string;
let base: string;
let server: Server;
let saKey: string;
let saId: string;
let db: core.Db;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ck-sec-audit-"));
  const dbPath = join(dir, "knowledge.db");
  db = core.openDatabase({ file: dbPath });
  const sa = core.createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  saId = sa.id;
  saKey = core.createUserKey(db, sa.id, "sa-key").key;
  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 2 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
  };
  server = createHubServer({ db, config });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((res) => server.close(() => res()));
  core.closeDatabase(db);
  rmSync(dir, { recursive: true, force: true });
});

async function api(action: string, key: string, body: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/v1/${action}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { code: number; message: string; data: Record<string, unknown> } };
}

function keyOf(data: Record<string, unknown>): string {
  const k = data["key"];
  return typeof k === "string" ? k : (k as { key: string }).key;
}

test("H-1: asset/rollback rejects non-manager member", async () => {
  const tm = await api("team/create", saKey, { name: "sec", title: "Sec" });
  const teamId = (tm.json.data["team"] as { id: string }).id;
  await api("team-member/add", saKey, { team_id: teamId, user_id: saId, role: "admin" });
  const bob = await api("user/create", saKey, { name: "bob", display_name: "Bob" });
  const bobId = (bob.json.data["user"] as { id: string }).id;
  await api("team-member/add", saKey, { team_id: teamId, user_id: bobId, role: "member" });
  const bobKey = keyOf((await api("user-key/create", saKey, { user_id: bobId, name: "bob-write", scopes: ["read", "write"] })).json.data);

  // SA creates team-shared asset and updates it to v2
  await api("team/update", saKey, { team_id: teamId, review_mode: "share", allow_self_approve: true });
  const c = await api("asset/create", saKey, { team_id: teamId, type: "memory", title: "Redline", content: "v1 old rule" });
  const assetId = (c.json.data["asset"] as { id: string }).id;
  const vis = await api("asset/set-visibility", saKey, { asset_id: assetId, visibility: "team" });
  assert.equal(vis.json.data["status"], "applied");
  const u2 = await api("asset/update", saKey, { asset_id: assetId, base_version: 1, content: "v2 fixed rule" });
  assert.equal(u2.status, 200);

  // Bob (member, read-only on SA's team asset) tries to rollback to v1 -> MUST be FORBIDDEN (403)
  const rb = await api("asset/rollback", bobKey, { asset_id: assetId, version: 1 });
  assert.equal(rb.status, 403);
  assert.equal(rb.json.message, "FORBIDDEN");

  const cur = await api("asset/get", saKey, { asset_id: assetId });
  assert.equal((cur.json.data["asset"] as { current_version: number }).current_version, 2);
});

test("H-2: /mcp enforces per-action scope ([read, mcp] cannot invoke knowledge_save)", async () => {
  const ag = await api("agent/ensure", saKey, { team: "sec", name: "sa-ro-agent", host: "test" });
  const agentId = (ag.json.data["agent"] as { id: string }).id;
  const ro = await api("user-key/create", saKey, { user_id: saId, name: "ro-mcp", scopes: ["read", "mcp"] });
  const roKey = keyOf(ro.json.data);

  // Calling write tool knowledge_save via /mcp with [read, mcp] key must fail with FORBIDDEN
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${roKey}`,
      "x-ck-agent-id": agentId,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "knowledge_save",
        arguments: { type: "memory", title: "Should fail", content: "blocked" },
      },
    }),
  });
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.match(txt, /FORBIDDEN/);
  assert.match(txt, /write/);
});

test("2026-12-24 L-1/L-2/I-3: auth failure hides reason, triggers 429, and SSE sets no-store", async () => {
  const bad = await fetch(`${base}/api/v1/asset/list`, {
    method: "POST",
    headers: { authorization: "Bearer ck_invalid_audit", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(bad.status, 401);
  const badText = await bad.text();
  assert.doesNotMatch(badText, /key shape|revoked|expired|missing bearer/i);

  const sseRes = await fetch(`${base}/api/v1/events`, {
    headers: { authorization: `Bearer ${saKey}` },
  });
  assert.equal(sseRes.status, 200);
  assert.equal(sseRes.headers.get("cache-control"), "no-store");
  sseRes.body?.cancel().catch(() => {});

  // Exhaust unauthenticated failure budget (use distinct forwarded IP since peer is 127.0.0.1)
  let saw429 = false;
  for (let i = 0; i < 32; i++) {
    const r = await fetch(`${base}/api/v1/asset/list`, {
      method: "POST",
      headers: {
        authorization: "Bearer ck_bad_burst",
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.77",
      },
      body: "{}",
    });
    if (r.status === 429) {
      saw429 = true;
      break;
    }
  }
  assert.equal(saw429, true);
});

test("M-1 & L-3: review/get blocked after team removal; superseded_by hides private titles", async () => {
  const secTeam = core.getTeamByName(db, "sec")!;
  const carol = await api("user/create", saKey, { name: "carol", display_name: "Carol" });
  const carolId = (carol.json.data["user"] as { id: string }).id;
  await api("team-member/add", saKey, { team_id: secTeam.id, user_id: carolId, role: "member" });
  const carolKey = keyOf((await api("user-key/create", saKey, { user_id: carolId, name: "carol-rw", scopes: ["read", "write"] })).json.data);

  // SA creates team asset, Carol submits an update review, then Carol is removed from team
  await api("team/update", saKey, { team_id: secTeam.id, review_mode: "share", allow_self_approve: true });
  const shared = await api("asset/create", saKey, { team_id: secTeam.id, type: "memory", title: "SecretDoc", content: "confidential team content" });
  const sharedId = (shared.json.data["asset"] as { id: string }).id;
  const vis = await api("asset/set-visibility", saKey, { asset_id: sharedId, visibility: "team" });
  assert.equal(vis.json.data["status"], "applied");
  await api("team/update", saKey, { team_id: secTeam.id, review_mode: "all", allow_self_approve: false });

  const upd = await api("asset/update", carolKey, { asset_id: sharedId, base_version: 1, content: "carol edit" });
  assert.equal(upd.status, 200, JSON.stringify(upd.json));
  const updRevId = upd.json.data["review_id"] as string;
  assert.ok(updRevId);

  // Remove Carol from team -> review/get MUST return 404, review/list mine MUST omit it
  await api("team-member/remove", saKey, { team_id: secTeam.id, user_id: carolId });
  const g = await api("review/get", carolKey, { review_id: updRevId });
  assert.equal(g.status, 404);
  const l = await api("review/list", carolKey, { mine: true });
  assert.equal((l.json.data["items"] as unknown[]).length, 0);

  // L-3: SA links private asset superseding shared team asset -> Bob searching must NOT see private title
  const priv = await api("asset/create", saKey, { team_id: secTeam.id, type: "memory", title: "TOP_SECRET_PRIVATE_TITLE", content: "private body" });
  const privId = (priv.json.data["asset"] as { id: string }).id;
  await api("link/create", saKey, { from_asset_id: privId, to_asset_id: sharedId, relation: "supersedes" });

  const bobUser = core.getUserByName(db, "bob")!;
  const bobKey = keyOf((await api("user-key/create", saKey, { user_id: bobUser.id, name: "bob-r", scopes: ["read"] })).json.data);
  const s = await api("asset/search", bobKey, { team_id: secTeam.id, query: "SecretDoc" });
  const hits = s.json.data["hits"] as { asset_id: string; superseded_by?: { title: string } }[];
  const hit = hits.find((h) => h.asset_id === sharedId);
  assert.ok(hit);
  assert.equal(hit.superseded_by, undefined, "private asset title must not leak in superseded_by");
});

test("M-4 & L-1: /dl/* requires auth for non-CLI files; SSRF guard blocks metadata & private IPs", async () => {
  const unauthBackup = await fetch(`${base}/dl/backup-2026.db`);
  assert.equal(unauthBackup.status, 401);

  await assert.rejects(() => assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data/"));
  await assert.rejects(() => assertSafeOutboundUrl("http://127.0.0.1:8085/admin"));
  await assert.rejects(() => assertSafeOutboundUrl("http://[::ffff:127.0.0.1]:8080/"));
  await assert.rejects(() => assertSafeOutboundUrl("http://[64:ff9b::169.254.169.254]/"));
});
