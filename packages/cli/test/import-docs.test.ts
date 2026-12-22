import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMarkdownDocument, runDocsImport, runSkillsDirImport, scanMarkdownDocs, scanSkillTree } from "../src/import.js";

function withTempDocs(fn: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-docs-import-"));
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("parseMarkdownDocument extracts frontmatter scalar/tags/layer and strips fence cleanly", () => {
  const md = [
    "---",
    'title: "部署与回滚 SOP"',
    "summary: 生产发版标准步骤",
    "tags: [deploy, ops, release]",
    "layer: core",
    "type: wiki",
    "---",
    "",
    "# 内部标题",
    "",
    "第一步：先跑单测。",
  ].join("\n");
  const parsed = parseMarkdownDocument(md);
  assert.equal(parsed.title, "部署与回滚 SOP");
  assert.equal(parsed.summary, "生产发版标准步骤");
  assert.deepEqual(parsed.tags, ["deploy", "ops", "release"]);
  assert.equal(parsed.layer, "core");
  assert.equal(parsed.type, "wiki");
  assert.equal(parsed.body, "# 内部标题\n\n第一步：先跑单测。");
});

test("scanMarkdownDocs skips hidden/node_modules dirs and falls back to H1 or filename", withTempDocs(async (dir) => {
  mkdirSync(join(dir, "sub"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(dir, ".obsidian"), { recursive: true });

  writeFileSync(join(dir, "a.md"), "# 架构规范\n\n所有文本文件必须使用 LF 换行。\n");
  writeFileSync(
    join(dir, "sub", "b.md"),
    "---\ntags:\n  - ops\n  - backup\n---\n每天自动热备份一次数据库。\n",
  );
  writeFileSync(join(dir, "node_modules", "pkg", "ignored.md"), "# 不应被扫描\n内容\n");
  writeFileSync(join(dir, ".obsidian", "hidden.md"), "# 隐藏目录\n内容\n");

  const docs = scanMarkdownDocs(dir, { extraTags: ["imported"] });
  assert.equal(docs.length, 2);
  assert.equal(docs[0]!.title, "架构规范");
  assert.equal(docs[0]!.summary, "所有文本文件必须使用 LF 换行。");
  assert.deepEqual(docs[0]!.tags, ["imported"]);

  assert.equal(docs[1]!.title, "b");
  assert.deepEqual(docs[1]!.tags, ["ops", "backup", "imported"]);
}));

test("runDocsImport handles dry-run, create, unchanged, conflict skip, and --update cleanly", withTempDocs(async (dir) => {
  writeFileSync(join(dir, "doc1.md"), "---\ntitle: Doc One\ntags: [a]\n---\nBody V1\n");
  writeFileSync(join(dir, "doc2.md"), "---\ntitle: Doc Two\ntags: [b]\n---\nBody Same\n");

  // 1. dry-run makes zero network calls
  let calls = 0;
  const dry = await runDocsImport({
    config: { hub: null, key: null, sources: { hub: "none", key: "none" } },
    docsDir: dir,
    dryRun: true,
    out: () => {},
    fetchImpl: async () => {
      calls++;
      throw new Error("should not call hub");
    },
  });
  assert.equal(dry.total, 2);
  assert.equal(dry.skipped, 2);
  assert.equal(calls, 0);

  // 2. mock hub state: Doc Two already exists with identical content, Doc One is new
  const store = new Map<string, { id: string; type: string; title: string; current_version: number; summary: string; tags: string[]; content: string }>([
    [
      "ast_existing",
      {
        id: "ast_existing",
        type: "memory",
        title: "Doc Two",
        current_version: 1,
        summary: "Body Same",
        tags: ["b"],
        content: "Body Same",
      },
    ],
  ]);

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const action = url.split("/api/v1/")[1]!;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const okJson = (data: unknown) =>
      new Response(JSON.stringify({ code: 0, message: "OK", request_id: "req_1", data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    if (action === "auth/verify") return okJson({ teams: [{ team_id: "tem_1", team: "cinlan", role: "admin" }] });
    if (action === "asset/list") return okJson({ items: [...store.values()], next_cursor: null });
    if (action === "asset/get") {
      const a = store.get(String(body["asset_id"]))!;
      return okJson({ asset: a, version: { content: a.content } });
    }
    if (action === "asset/create") {
      const id = `ast_new_${store.size + 1}`;
      const rec = {
        id,
        type: String(body["type"]),
        title: String(body["title"]),
        current_version: 1,
        summary: String(body["summary"] ?? ""),
        tags: (body["tags"] as string[]) ?? [],
        content: String(body["content"]),
      };
      store.set(id, rec);
      return okJson({ asset: rec, deduplicated: false });
    }
    if (action === "asset/update") {
      const a = store.get(String(body["asset_id"]))!;
      a.current_version += 1;
      a.content = String(body["content"]);
      a.summary = String(body["summary"] ?? a.summary);
      a.tags = (body["tags"] as string[]) ?? a.tags;
      return okJson({ changed: true, version: a.current_version });
    }
    throw new Error(`unexpected action ${action}`);
  };

  const r1 = await runDocsImport({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    docsDir: dir,
    team: "cinlan",
    sleep: async () => {},
    out: () => {},
    fetchImpl: mockFetch,
  });
  assert.equal(r1.created, 1);
  assert.equal(r1.unchanged, 1);
  assert.equal(r1.failed, 0);

  // 3. modify Doc One without --update -> skipped conflict; then with --update -> updated v2
  writeFileSync(join(dir, "doc1.md"), "---\ntitle: Doc One\ntags: [a]\n---\nBody V2\n");
  const r2 = await runDocsImport({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    docsDir: dir,
    team: "cinlan",
    sleep: async () => {},
    out: () => {},
    fetchImpl: mockFetch,
  });
  assert.equal(r2.skipped, 1);
  assert.equal(r2.unchanged, 1);

  const r3 = await runDocsImport({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    docsDir: dir,
    team: "cinlan",
    update: true,
    sleep: async () => {},
    out: () => {},
    fetchImpl: mockFetch,
  });
  assert.equal(r3.updated, 1);
  assert.equal(r3.unchanged, 1);
  assert.equal(r3.failed, 0);
}));

test("scanSkillTree recursively discovers nested skills, skips deprecated, and excludes child skill trees from parent router files", withTempDocs(async (dir) => {
  // Parent router bundle skill + child skill + deprecated skill
  mkdirSync(join(dir, "bundle", "scripts"), { recursive: true });
  mkdirSync(join(dir, "bundle", "child-skill", "refs"), { recursive: true });
  mkdirSync(join(dir, "deprecated", "old-skill"), { recursive: true });

  writeFileSync(
    join(dir, "bundle", "SKILL.md"),
    "---\nname: router-bundle\ndescription: Top-level skill router\n---\n# Router\n",
  );
  writeFileSync(join(dir, "bundle", "routing.md"), "# Routing Table\n");
  writeFileSync(join(dir, "bundle", "scripts", "check.py"), "print('ok')\n");

  writeFileSync(
    join(dir, "bundle", "child-skill", "SKILL.md"),
    "---\nname: child-skill\ndescription: Specialized child skill\n---\n# Child\n",
  );
  writeFileSync(join(dir, "bundle", "child-skill", "refs", "guide.md"), "Guide\n");

  writeFileSync(
    join(dir, "deprecated", "old-skill", "SKILL.md"),
    "---\nname: old-skill\ndescription: Should be ignored\n---\n# Old\n",
  );

  const { candidates, skipped } = scanSkillTree(dir, ["security"]);
  assert.equal(skipped.length, 0);
  assert.equal(candidates.length, 2);

  const router = candidates.find((c) => c.name === "router-bundle")!;
  const child = candidates.find((c) => c.name === "child-skill")!;
  assert.deepEqual(router.tags, ["security"]);
  assert.deepEqual(
    router.files.map((f) => f.path).sort(),
    ["routing.md", "scripts/check.py"],
  );
  assert.deepEqual(
    child.files.map((f) => f.path),
    ["refs/guide.md"],
  );

  // Test runSkillsDirImport with --share
  const visibilityCalls: string[] = [];
  const report = await runSkillsDirImport({
    config: { hub: "http://hub.local", key: "ck_test", sources: { hub: "env", key: "env" } },
    skillsDir: dir,
    team: "cinlan",
    tags: ["security"],
    yes: true,
    share: true,
    sleep: async () => {},
    out: () => {},
    fetchImpl: async (input, init) => {
      const action = String(input).split("/api/v1/")[1]!;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const ok = (data: unknown) =>
        new Response(JSON.stringify({ code: 0, message: "OK", request_id: "req_1", data }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (action === "auth/verify") return ok({ teams: [{ team_id: "tem_1", team: "cinlan", role: "admin" }] });
      if (action === "asset/import") {
        return ok({
          status: "created",
          asset: { id: `ast_${String(body["name"])}`, version: 1, visibility: "private" },
        });
      }
      if (action === "asset/set-visibility") {
        visibilityCalls.push(`${String(body["asset_id"])}->${String(body["visibility"])}`);
        return ok({ status: "applied" });
      }
      throw new Error(`unexpected ${action}`);
    },
  });
  assert.equal(report.success, 2);
  assert.equal(report.failed, 0);
  assert.deepEqual(visibilityCalls.sort(), ["ast_child-skill->team", "ast_router-bundle->team"]);
}));
