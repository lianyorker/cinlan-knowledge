import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectGitScope, runGitImport, scanGitRepo, toProjectScope } from "../src/git.js";

test("git-import: toProjectScope sanitizes shell metacharacters safely", () => {
  assert.equal(toProjectScope("my-service.git"), "project:my-service");
  assert.equal(toProjectScope("repo; rm -rf / && $(whoami)"), "project:repo-rm-rf-whoami");
  assert.equal(toProjectScope("   "), "global");
});

test("git-import: scanGitRepo mines structure & commits safely without shell execution", () => {
  const base = mkdtempSync(join(tmpdir(), "ck-git-test-"));
  const repoDir = join(base, "demo-app");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  try {
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test Bot"], { cwd: repoDir, stdio: "ignore" });

    writeFileSync(join(repoDir, "README.md"), "# Demo App\n\nAuthService validates tokens.");
    writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "demo-app", version: "1.0.0", scripts: { test: "node --test" } }));
    writeFileSync(join(repoDir, "src", "index.ts"), "export const ok = true;\n");

    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "feat: initial AuthService $(echo pwned)"], { cwd: repoDir, stdio: "ignore" });

    assert.equal(detectGitScope(join(repoDir, "src")), "project:demo-app");

    const scanned = scanGitRepo(repoDir, { commits: 10 });
    assert.equal(scanned.repoName, "demo-app");
    assert.equal(scanned.scope, "project:demo-app");
    assert.ok(scanned.readmeExcerpt.includes("AuthService"));
    assert.ok(scanned.manifestSummary.includes("demo-app@1.0.0"));
    assert.equal(scanned.commits.length, 1);
    assert.ok(scanned.commits[0]!.subject.includes("AuthService"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("git-import: runGitImport dry-run returns structured preview without hitting network", async () => {
  const base = mkdtempSync(join(tmpdir(), "ck-git-dry-"));
  const repoDir = join(base, "alpha-api");
  mkdirSync(repoDir, { recursive: true });
  try {
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test Bot"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "README.md"), "# Alpha API\n");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "chore: bootstrap"], { cwd: repoDir, stdio: "ignore" });

    const report = await runGitImport({
      config: { hub: null, key: null, sources: { hub: "none", key: "none" } },
      repoDir,
      dryRun: true,
    });
    assert.equal(report.ok, true);
    assert.equal(report.dry_run, true);
    assert.equal(report.scope, "project:alpha-api");
    assert.equal(report.commits_scanned, 1);
    assert.equal(report.created, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
