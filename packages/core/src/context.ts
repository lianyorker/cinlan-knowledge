import type {
  Asset,
  AssetType,
  CompiledContext,
  CompiledContextItem,
  MemoryKind,
  ResolveSkill,
} from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { accessibleParams, ACCESSIBLE_SQL, canRead, NOT_EXPIRED_SQL } from "./access.js";
import type { Principal } from "./access.js";
import { findAssetRow, readVersionRow, toAsset } from "./asset.js";
import { sanitizeCompiledText } from "./guard.js";
import { nowIso, sha256Hex } from "./ids.js";
import { getAgent, requireTeamRole, resolveTeam } from "./meta.js";
import { listLivingPages, normalizeScope } from "./pages.js";
import { searchAssets } from "./search.js";
import { matchProactiveIntelligence } from "./thinking.js";
import { optBool, optInt, optString, Validator } from "./validate.js";

/**
 * 主动上下文编译器（Active Context Compiler — v1.5/v2.0）：
 * 彻底解决静态配装“预算被历史项占满、后续关键记忆全部 skipped”的痛点：
 * 1) 硬铁律区（Directives，保底配额 ~35%）：优先装入 `memory_kind = 'directive'` 及当前项目 + global 的 core 铁律；
 * 2) 当前项目活页区（Living Pages，配额 ~25%）：优先装入当前 `scope` 的最新活页面摘要；
 * 3) 任务动态 4 路召回区（Recalled Memories，配额 ~30%）：用当前 `task` 跑 4 路混合+实体+时间召回装入最相关事实与踩坑经历；
 * 4) 技能路由区（Skills，配额 ~10%）：优先纳入当前 Agent 绑定技能 + 与 `task` 匹配的技能摘要；
 * 5) 全文经 Memory Guard `sanitizeCompiledText` 防闭合/去隐形字符混淆后输出稳定 digest。
 */

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function compactMarkdown(title: string, id: string, version: number, summary: string, content: string, maxChars: number): { text: string; compacted: boolean } {
  const full = `## ${title} (${id} v${version})\n${content.trim()}`;
  if (full.length <= maxChars) return { text: full, compacted: false };
  const head = `## ${title} (${id} v${version} · 精炼)\n`;
  const sumPart = summary.trim() ? `摘要：${clip(summary.trim(), 140)}\n` : "";
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("```"));
  const prioritized = lines.filter((l) => /^([-*•]|\d+[.)]|#{1,4}\s)/.test(l));
  const pool = prioritized.length >= 2 ? prioritized : lines;
  const budgetForBody = Math.max(80, maxChars - head.length - sumPart.length - 44);
  const picked: string[] = [];
  let used = 0;
  for (const line of pool) {
    const clean = clip(line, 140);
    if (used + clean.length + 1 > budgetForBody) break;
    picked.push(clean);
    used += clean.length + 1;
    if (picked.length >= 6) break;
  }
  const body = picked.length > 0 ? `${picked.join("\n")}\n` : `${clip(content.replace(/\s+/g, " ").trim(), budgetForBody)}\n`;
  return { text: `${head}${sumPart}${body}> (需完整正文请调 knowledge_open ${id})`, compacted: true };
}

export function compileContext(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
  opts: { queryEmbedding?: number[] } = {},
): CompiledContext {
  const v = new Validator();
  const task = optString(v, body, "task", 500) ?? "";
  const agentId = optString(v, body, "agent_id", 64);
  const budgetChars = optInt(v, body, "budget_chars", 1000, 120000) ?? 12000;
  const maxSkills = optInt(v, body, "max_skills", 0, 30) ?? 8;
  const includePages = optBool(v, body, "include_living_pages") ?? true;
  const includeProactive = optBool(v, body, "include_proactive") ?? true;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");
  const scope = normalizeScope(body["scope"]);
  const now = nowIso();

  // 解析有效主体（若带 agent_id，验证同团队且属于当前用户或本团队管理员）
  let effectivePrincipal: Principal = principal;
  if (agentId) {
    const ag = getAgent(db, agentId);
    if (ag && ag.team_id === team.id && ag.owner_user_id === principal.user.id && ag.status === "active") {
      effectivePrincipal = { user: principal.user, agent: { id: ag.id, owner_user_id: ag.owner_user_id } };
    }
  }

  const seenAssets = new Set<string>();
  const items: CompiledContextItem[] = [];
  const skills: ResolveSkill[] = [];
  const dirBlocks: string[] = [];
  const pageBlocks: string[] = [];
  const recallBlocks: string[] = [];
  const decisionBlocks: string[] = [];
  const hypothesisBlocks: string[] = [];
  const skillLines: string[] = [];
  let skippedCount = 0;
  let guardRedactions = 0;

  // 预算分区（留 380 字符给外框 XML 与工具说明）
  const usable = Math.max(600, budgetChars - 380);
  const dirCap = Math.floor(usable * 0.30);
  const pageCap = includePages ? Math.floor(usable * 0.20) : 0;
  const proactiveCap = includeProactive ? Math.min(Math.floor(usable * 0.28), Math.max(580, Math.floor(usable * 0.20))) : 0;
  const skillCap = maxSkills > 0 ? Math.floor(usable * 0.10) : 0;
  let dirUsed = 0;
  let pageUsed = 0;
  let proactiveUsed = 0;
  let recallUsed = 0;
  let skillUsed = 0;

  const sanitize = (s: string): string => {
    const res = sanitizeCompiledText(s);
    guardRedactions += res.redactions;
    return res.text;
  };

  // ---- 1. 硬铁律区（Directives：当前 scope 优先于 global） ----
  const dirRows = db
    .prepare(
      `SELECT a.id, a.scope, a.memory_kind, a.type, a.title, a.summary, a.current_version, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.team_id = :team_id
          AND ${ACCESSIBLE_SQL}
          AND a.status = 'active'
          AND ${NOT_EXPIRED_SQL}
          AND a.type = 'memory'
          AND (a.memory_kind = 'directive' OR a.layer = 'core')
          AND (a.scope = :scope OR a.scope = 'global')
        ORDER BY (a.memory_kind = 'directive') DESC, (a.scope = :scope) DESC, a.usage_count DESC, a.updated_at DESC
        LIMIT 12`,
    )
    .all({ ...accessibleParams(effectivePrincipal), team_id: team.id, scope, now }) as unknown as {
    id: string;
    scope: string;
    memory_kind: MemoryKind | null;
    type: AssetType;
    title: string;
    summary: string;
    current_version: number;
    content: string;
  }[];

  for (const r of dirRows) {
    const remain = dirCap - dirUsed;
    if (remain < 140) {
      skippedCount++;
      continue;
    }
    const perItemMax = Math.min(remain, Math.max(420, Math.floor(dirCap * 0.55)));
    const { text, compacted } = compactMarkdown(
      sanitize(r.title),
      r.id,
      r.current_version,
      sanitize(r.summary),
      sanitize(r.content),
      perItemMax,
    );
    if (dirUsed + text.length + 2 > dirCap) {
      skippedCount++;
      continue;
    }
    seenAssets.add(r.id);
    dirBlocks.push(text);
    dirUsed += text.length + 2;
    items.push({
      asset_id: r.id,
      section: "directive",
      title: r.title,
      type: r.type,
      scope: r.scope,
      memory_kind: r.memory_kind,
      version: r.current_version,
      chars: text.length,
      compacted,
    });
  }

  // ---- 2. 当前作用域活页面区（Living Pages） ----
  if (includePages && pageCap >= 180) {
    const pageList = listLivingPages(db, effectivePrincipal, {
      team_id: team.id,
      scope,
      include_content: true,
    }).pages.filter((p) => p.status === "active" && p.asset_id && (p.content ?? "").trim() !== "");

    for (const p of pageList.slice(0, 4)) {
      if (!p.asset_id || seenAssets.has(p.asset_id)) continue;
      const remain = pageCap - pageUsed;
      if (remain < 140) {
        skippedCount++;
        continue;
      }
      const perPageMax = Math.min(remain, Math.max(360, Math.floor(pageCap / Math.max(1, Math.min(3, pageList.length)))));
      const { text, compacted } = compactMarkdown(
        sanitize(p.title),
        p.asset_id,
        1,
        sanitize(p.source_query),
        sanitize(p.content ?? ""),
        perPageMax,
      );
      if (pageUsed + text.length + 2 > pageCap) {
        skippedCount++;
        continue;
      }
      seenAssets.add(p.asset_id);
      pageBlocks.push(text);
      pageUsed += text.length + 2;
      items.push({
        asset_id: p.asset_id,
        section: "living_page",
        title: p.title,
        type: "wiki",
        scope: p.scope,
        memory_kind: "observation",
        version: 1,
        chars: text.length,
        compacted,
      });
    }
  }

  // ---- 3. 技能路由区（绑定技能优先 + 任务匹配技能） ----
  if (maxSkills > 0 && skillCap >= 80) {
    const skillCandidates: Asset[] = [];
    const seenSkillNames = new Set<string>();
    const addSkill = (a: Asset): void => {
      if (a.type !== "skill" || !a.name || seenSkillNames.has(a.name) || a.status !== "active") return;
      if (!canRead(db, effectivePrincipal, a)) return;
      seenSkillNames.add(a.name);
      skillCandidates.push(a);
    };

    if (effectivePrincipal.agent) {
      const boundRows = db
        .prepare(
          `SELECT a.id FROM agent_asset aa
             JOIN asset a ON a.id = aa.asset_id
            WHERE aa.agent_id = ? AND a.type = 'skill' AND a.status = 'active'
            ORDER BY aa.priority ASC, aa.created_at ASC
            LIMIT ?`,
        )
        .all(effectivePrincipal.agent.id, maxSkills) as { id: string }[];
      for (const br of boundRows) {
        const aRow = findAssetRow(db, br.id);
        if (aRow) addSkill(toAsset(aRow));
      }
    }

    if (task && skillCandidates.length < maxSkills) {
      const skillHits = searchAssets(db, effectivePrincipal, {
        team_id: team.id,
        query: task.slice(0, 180),
        types: ["skill"],
        soft_or: true,
        limit: maxSkills,
        ...(opts.queryEmbedding ? { query_embedding: opts.queryEmbedding } : {}),
      }).hits;
      for (const h of skillHits) {
        const aRow = findAssetRow(db, h.asset_id);
        if (aRow) addSkill(toAsset(aRow));
      }
    }

    for (const sk of skillCandidates.slice(0, maxSkills)) {
      const vRow = readVersionRow(db, sk.id, sk.current_version);
      if (!vRow) continue;
      const line = `- ${sanitize(sk.name!)} —— ${sanitize(clip(sk.summary || sk.title, 100))}`;
      if (skillUsed + line.length + 1 > skillCap) {
        skippedCount++;
        continue;
      }
      seenAssets.add(sk.id);
      skillLines.push(line);
      skillUsed += line.length + 1;
      skills.push({
        asset_id: sk.id,
        name: sk.name!,
        version: sk.current_version,
        content_hash: vRow.content_hash,
      });
      items.push({
        asset_id: sk.id,
        section: "skill",
        title: sk.title,
        type: "skill",
        scope: sk.scope ?? "global",
        memory_kind: null,
        version: sk.current_version,
        chars: line.length,
        compacted: false,
      });
    }
  }

  // ---- 3b. 自主思考主动投喂区（抽象决策模型 + 后台推演盲区假设：主动提供用户未提及的备选路径与负约束） ----
  if (includeProactive && proactiveCap >= 160) {
    const matched = matchProactiveIntelligence(db, effectivePrincipal, {
      team_id: team.id,
      scope,
      task,
      maxDecisions: 2,
      maxHypotheses: 2,
    });
    for (const dm of matched.decisions) {
      const remain = proactiveCap - proactiveUsed;
      if (remain < 140) break;
      const stratLines = dm.strategies.slice(0, 3).map((s) => {
        const stat =
          (s.success_count ?? 0) + (s.failure_count ?? 0) > 0
            ? ` [${s.success_count ?? 0}胜/${s.failure_count ?? 0}败]`
            : "";
        return `  - 策略「${sanitize(s.name)}」${stat}（触发：${sanitize(clip(s.when, 60))}）→ ${sanitize(clip(s.steps.join(" → "), 100))}`;
      });
      const ratePart =
        dm.success_rate !== null
          ? ` · 胜率 ${Math.round(dm.success_rate * 100)}% (${dm.success_count}胜/${dm.failure_count}败)`
          : "";
      const anti = dm.anti_patterns.length > 0 ? `\n  - 负约束反模式：${sanitize(clip(dm.anti_patterns.slice(0, 2).join("；"), 110))}` : "";
      const rawBlock = `### 决策模型：${sanitize(dm.title)} (v${dm.version} · 置信度 ${dm.confidence}${ratePart})\n前提：${sanitize(clip(dm.preconditions, 100))}\n${stratLines.join("\n")}${anti}`;
      const block = rawBlock.length + 2 <= remain ? rawBlock : clip(rawBlock, remain - 2);
      decisionBlocks.push(block);
      proactiveUsed += block.length + 2;
    }
    for (const hyp of matched.hypotheses) {
      const remain = proactiveCap - proactiveUsed;
      if (remain < 120) break;
      const altLines = hyp.suggested_paths
        .slice(0, 2)
        .map((p) => `  - 备选思路「${sanitize(p.title)}」：${sanitize(clip(p.rationale, 90))}（验证：${sanitize(clip(p.verification, 70))}）`);
      const rawBlock = `### 后台推演假设：${sanitize(hyp.title)} (${hyp.id})\n盲区模式：${sanitize(clip(hyp.problem_pattern, 100))}\n${altLines.join("\n")}`;
      const block = rawBlock.length + 2 <= remain ? rawBlock : clip(rawBlock, remain - 2);
      hypothesisBlocks.push(block);
      proactiveUsed += block.length + 2;
    }
  }

  // ---- 4. 任务动态 4 路召回区（弹性吃满剩余预算！） ----
  const recallCap = Math.max(240, usable - dirUsed - pageUsed - proactiveUsed - skillUsed);
  if (task) {
    const recalled = searchAssets(db, effectivePrincipal, {
      team_id: team.id,
      query: task.slice(0, 180),
      scope,
      types: ["memory", "wiki"],
      soft_or: true,
      limit: 12,
      ...(opts.queryEmbedding ? { query_embedding: opts.queryEmbedding } : {}),
    }).hits;

    for (const h of recalled) {
      if (seenAssets.has(h.asset_id)) continue;
      const remain = recallCap - recallUsed;
      if (remain < 120) {
        skippedCount++;
        continue;
      }
      const vRow = readVersionRow(db, h.asset_id, h.version);
      const rawContent = vRow?.content ?? h.snippet ?? h.summary;
      const perHitMax = Math.min(remain, Math.max(260, Math.floor(recallCap * 0.45)));
      const { text, compacted } = compactMarkdown(
        sanitize(h.title),
        h.asset_id,
        h.version,
        sanitize(h.summary),
        sanitize(rawContent),
        perHitMax,
      );
      if (recallUsed + text.length + 2 > recallCap) {
        skippedCount++;
        continue;
      }
      seenAssets.add(h.asset_id);
      recallBlocks.push(text);
      recallUsed += text.length + 2;
      items.push({
        asset_id: h.asset_id,
        section: "recall",
        title: h.title,
        type: h.type,
        scope: h.scope ?? "global",
        memory_kind: h.memory_kind ?? null,
        version: h.version,
        chars: text.length,
        compacted,
      });
    }
  }

  const renderBody = (digest: string): string => {
    const parts: string[] = [];
    parts.push(`<cinlan_brain team="${team.name}" scope="${scope}" digest="${digest}">`);
    if (dirBlocks.length > 0) parts.push(`\n<directives>\n${dirBlocks.join("\n\n")}\n</directives>`);
    if (pageBlocks.length > 0) parts.push(`\n<living_pages>\n${pageBlocks.join("\n\n")}\n</living_pages>`);
    if (decisionBlocks.length > 0) parts.push(`\n<decision_models>\n${decisionBlocks.join("\n\n")}\n</decision_models>`);
    if (hypothesisBlocks.length > 0) parts.push(`\n<proactive_hypotheses>\n${hypothesisBlocks.join("\n\n")}\n</proactive_hypotheses>`);
    if (recallBlocks.length > 0) parts.push(`\n<recalled_memories>\n${recallBlocks.join("\n\n")}\n</recalled_memories>`);
    if (skillLines.length > 0) parts.push(`\n<skills>\n${skillLines.join("\n")}\n</skills>`);
    parts.push(
      "\n<tools>\n按需调 knowledge_search / knowledge_open / knowledge_ask / knowledge_pages / knowledge_hypotheses 深查；任务结束用 knowledge_record_trajectory 沉淀推理轨迹与负约束。\n</tools>",
    );
    parts.push("</cinlan_brain>");
    return parts.join("\n");
  };

  const digest = sha256Hex(renderBody(""));
  const text = renderBody(digest);

  return {
    team: team.name,
    scope,
    budget_chars: budgetChars,
    total_chars: [...text].length,
    digest,
    text,
    items,
    skills,
    skipped_count: skippedCount,
    guard_redactions: guardRedactions,
    breakdown: {
      directives_chars: dirUsed,
      pages_chars: pageUsed,
      recall_chars: recallUsed,
      skills_chars: skillUsed,
      ...(proactiveUsed > 0 ? { proactive_chars: proactiveUsed } : {}),
    },
    ...(decisionBlocks.length > 0 ? { proactive_decisions: decisionBlocks.length } : {}),
    ...(hypothesisBlocks.length > 0 ? { proactive_hypotheses: hypothesisBlocks.length } : {}),
    generated_at: now,
  };
}
