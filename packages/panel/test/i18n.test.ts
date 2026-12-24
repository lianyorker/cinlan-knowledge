import test from "node:test";
import assert from "node:assert/strict";
import type { Verification } from "@cinlan/knowledge-sdk";
import { getLang, isEn, setLang, toggleLang, tr, localizedRecord } from "../src/lib/i18n.js";
import {
  assetTypeLabel,
  assetStatusLabel,
  visibilityLabel,
  injectionModeLabel,
  reviewStatusLabel,
  skipReasonLabel,
} from "../src/lib/format.js";
import { describeErrorCode } from "../src/lib/errors.js";
import { auditActions, auditTargets } from "../src/lib/audit.js";
import { menuGroupLabel, menuFor, roleLabel } from "../src/lib/roles.js";
import { GROUP_LABEL, fillPlaceholders } from "../src/lib/guide.js";
import { topicName } from "../src/lib/space.js";

test("i18n switch toggles zh-CN and en-US cleanly across all panel dictionaries", (t) => {
  t.after(() => setLang("zh"));

  const saUser: Verification = {
    user: {
      id: "usr_1",
      name: "yorker",
      display_name: "Yorker",
      is_system_admin: true,
      status: "active",
      created_at: "2026-11-12T00:00:00.000Z",
    },
    is_system_admin: true,
    teams: [{ team_id: "tem_1", team: "cinlan", role: "admin" }],
    server_version: "1.0.0",
  };

  setLang("zh");
  assert.equal(getLang(), "zh");
  assert.equal(isEn(), false);
  assert.equal(tr("记忆空间", "Memory Space"), "记忆空间");
  assert.equal(assetTypeLabel("skill"), "技能");
  assert.equal(assetStatusLabel("active"), "生效");
  assert.equal(visibilityLabel("team"), "团队");
  assert.equal(injectionModeLabel("tool"), "工具");
  assert.equal(reviewStatusLabel("pending"), "待审");
  assert.equal(skipReasonLabel("budget"), "预算不足");
  assert.equal(auditActions["asset/import"], "导入资产");
  assert.equal(auditTargets["review"], "审批单");
  assert.equal(menuGroupLabel("工作区"), "工作区");
  assert.equal(menuGroupLabel("协作与资产"), "协作与资产");
  assert.equal(menuGroupLabel("系统与观测"), "系统与观测");
  assert.equal(roleLabel("admin"), "团队管理员");
  assert.equal(topicName(""), "未分类");
  assert.equal(GROUP_LABEL.ready, "已适配");

  toggleLang();
  assert.equal(getLang(), "en");
  assert.equal(isEn(), true);
  assert.equal(tr("记忆空间", "Memory Space"), "Memory Space");
  assert.equal(assetTypeLabel("skill"), "Skill");
  assert.equal(assetStatusLabel("active"), "Active");
  assert.equal(visibilityLabel("team"), "Team");
  assert.equal(injectionModeLabel("tool"), "Catalog");
  assert.equal(reviewStatusLabel("pending"), "Pending");
  assert.equal(skipReasonLabel("budget"), "Over budget");
  assert.equal(auditActions["asset/import"], "Import Asset");
  assert.equal(auditTargets["review"], "Review");
  assert.equal(menuGroupLabel("工作区"), "Workspace");
  assert.equal(menuGroupLabel("协作与资产"), "Collaboration");
  assert.equal(menuGroupLabel("系统与观测"), "System & Logs");
  assert.equal(roleLabel("admin"), "Team Admin");
  assert.equal(topicName(""), "Untagged");
  assert.equal(GROUP_LABEL.ready, "Supported");

  const menus = menuFor(saUser, "cinlan");
  assert.equal(menus[0]?.label, "Memory Space");
  assert.equal(menus.find((m) => m.path === "/evolution")?.label, "Models & Evolution");

  assert.match(describeErrorCode("FORBIDDEN"), /permissions/i);
  assert.match(
    fillPlaceholders("node {{CK_ENTRY}} mcp --agent {{AGENT}}", {
      hubUrl: "https://memory.example.com",
      team: "cinlan",
      agentName: "my-agent",
    }),
    /<ck-install-path>\/lib\/bin\.js/,
  );

  const dict = localizedRecord({ a: "中文" }, { a: "English" });
  assert.equal(dict.a, "English");
  setLang("zh");
  assert.equal(dict.a, "中文");
});
