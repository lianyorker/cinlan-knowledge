import type { DecisionModel, DecisionStrategy, Hypothesis, HypothesisPath } from "@cinlan/knowledge-sdk";
import * as core from "@cinlan/knowledge-core";
import type { Db, Principal } from "@cinlan/knowledge-core";
import type { HubConfig } from "./config.js";
import { resolveSecret } from "./cognitive.js";
import { publishSwarmEvent } from "./events.js";
import { dispatchWebhook } from "./notify.js";

/**
 * 后台自主思考与盲区假设推演引擎（Autonomous Dreaming v3.0）：
 * 100% 领域无关（工程排障 / 架构选型 / 攻防演练 / 研究分析全通用，绝不写死任何单一领域套路）。
 * 严守租户与私有边界：
 * - `personal=true`：仅消费当前用户可读的自身轨迹，产出 `visibility='private'` 个人假设（绝不写入团队决策模型）；
 * - `personal=false`（默认，需 TA/SA）：严格仅消费 `visibility='team'` 的团队轨迹与团队记忆，杜绝管理员私有轨迹泄露到团队假设或团队决策模型！
 */

function toSlug(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return s && /^[a-z0-9]/.test(s) ? s : `dm-${Date.now().toString(36)}`;
}

async function callDreamLlm(
  db: Db,
  config: HubConfig | undefined,
  teamId: string,
  system: string,
  user: string,
  fetchImpl?: typeof fetch,
): Promise<{ model: string; json: Record<string, unknown> } | null> {
  const llm = config?.cognitive?.llm;
  if (!llm?.url || !llm.model) return null;
  const apiKey = resolveSecret(llm);
  const rawBase = llm.url.replace(/\/+$/, "");
  const endpoint = rawBase.endsWith("/chat/completions") ? rawBase : `${rawBase}/chat/completions`;
  const t0 = Date.now();
  const fn = fetchImpl ?? fetch;

  try {
    const res = await fn(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: llm.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.25,
      }),
      signal: AbortSignal.timeout(llm.timeoutMs ?? 45_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`llm ${res.status}: ${text.slice(0, 200)}`);
    const parsed = JSON.parse(text) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const raw = parsed.choices?.[0]?.message?.content?.trim() ?? "";
    let cleaned = raw;
    if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?```\s*$/, "");
    }
    const i = cleaned.indexOf("{");
    const j = cleaned.lastIndexOf("}");
    if (i < 0 || j < 0) throw new Error("dream llm returned non-JSON");
    const json = JSON.parse(cleaned.slice(i, j + 1)) as Record<string, unknown>;
    core.recordLlmLog(db, {
      team_id: teamId,
      operation: "brain_dream",
      provider: "openai",
      model: llm.model,
      ok: true,
      latency_ms: Date.now() - t0,
      prompt_chars: system.length + user.length,
      response_chars: raw.length,
      prompt_tokens: parsed.usage?.prompt_tokens ?? null,
      completion_tokens: parsed.usage?.completion_tokens ?? null,
    });
    return { model: llm.model, json };
  } catch (err) {
    core.recordLlmLog(db, {
      team_id: teamId,
      operation: "brain_dream",
      provider: "openai",
      model: llm.model,
      ok: false,
      latency_ms: Date.now() - t0,
      prompt_chars: system.length + user.length,
      error: (err as Error).message,
    });
    return null;
  }
}

export async function runDreamCycle(
  db: Db,
  principal: Principal,
  config: HubConfig | undefined,
  body: Record<string, unknown>,
  requestId?: string,
  fetchImpl?: typeof fetch,
): Promise<{
  mode: "llm" | "heuristic";
  model: string | null;
  trajectories_analyzed: number;
  decisions_evolved: DecisionModel[];
  hypotheses_created: Hypothesis[];
}> {
  const team = core.resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  const personal = body["personal"] === true;
  const dryRun = body["dry_run"] === true;
  const scope = typeof body["scope"] === "string" && body["scope"].trim() ? core.normalizeScope(body["scope"]) : "global";

  // 团队级 Dreaming 需要 TA 权限；个人模式任意团队成员可运行且只产出私有假设
  core.requireTeamRole(db, team.id, principal.user.id, personal ? "member" : "admin");

  // 严格按隐私边界拉取推理轨迹（团队模式严禁读取私有轨迹！）
  const allTrj = core.listTrajectories(db, principal, { team_id: team.id, scope: scope === "global" ? undefined : scope, limit: 40 }).trajectories;
  const trajectories = personal
    ? allTrj.filter((t) => t.actor_user_id === principal.user.id)
    : allTrj.filter((t) => t.visibility === "team");

  // 同时补充近期经验类记忆作为跨域类比素材（同样严守 team vs personal 边界）
  const memRows = db
    .prepare(
      `SELECT a.id, a.title, a.summary, a.tags, a.scope, a.memory_kind
         FROM asset a
        WHERE a.team_id = ?
          AND a.status = 'active'
          AND a.type = 'memory'
          AND ${personal ? "(a.owner_user_id = ? OR a.visibility = 'team')" : "a.visibility = 'team'"}
          ${scope !== "global" ? "AND (a.scope = ? OR a.scope = 'global')" : ""}
        ORDER BY a.updated_at DESC
        LIMIT 16`,
    )
    .all(
      ...(personal
        ? scope !== "global"
          ? [team.id, principal.user.id, scope]
          : [team.id, principal.user.id]
        : scope !== "global"
          ? [team.id, scope]
          : [team.id]),
    ) as unknown as { id: string; title: string; summary: string; tags: string; scope: string; memory_kind: string | null }[];

  if (trajectories.length === 0 && memRows.length === 0) {
    return { mode: "heuristic", model: null, trajectories_analyzed: 0, decisions_evolved: [], hypotheses_created: [] };
  }

  let mode: "llm" | "heuristic" = "heuristic";
  let model: string | null = null;
  const decisionsEvolved: DecisionModel[] = [];
  const hypothesesCreated: Hypothesis[] = [];

  const corpus = [
    "## 近期任务推理轨迹（Trajectories）",
    ...trajectories.slice(0, 20).map(
      (t, i) =>
        `[T${i + 1}] (${t.outcome} · scope:${t.scope} · tags:${t.tags.join(",")}) 目标: ${t.goal}\n前提: ${t.preconditions || "无"}\n方法: ${t.approach.slice(0, 400)}\n教训: ${t.lessons || "无"}\n负约束: ${t.constraints.join("；") || "无"}`,
    ),
    "",
    "## 近期领域记忆（跨领域类比素材）",
    ...memRows.slice(0, 12).map((m, i) => `[M${i + 1}] (${m.memory_kind ?? "world"} · ${m.scope}) ${m.title}: ${m.summary.slice(0, 180)}`),
  ].join("\n");

  const llmOut = await callDreamLlm(
    db,
    config,
    team.id,
    "你是通用自主思考大脑的后台推演引擎（领域无关）。任务：审视下方历史成功/失败轨迹与领域记忆，执行两项深度抽象：\n" +
      "1) 抽象决策模型（decision_models，0~2 个）：不要写死一次性命令，而是抽象出「前提条件 → 多条可选策略分支 → 负约束反模式」的可迁移方法论；\n" +
      "2) 盲区与备选假设推演（hypotheses，1~2 个）：针对失败/部分成功/单路径依赖的瓶颈，运用跨域类比与边界反向推理，提出用户尚未尝试但值得验证的新路径（每条必须给出可执行的验证判据）。\n" +
      '严格输出 JSON：{"decision_models":[{"slug":"kebab-slug","title":"标题","domain_tags":["tag"],"preconditions":"触发前提","strategies":[{"name":"策略名","when":"适用条件","steps":["步骤1","步骤2"],"expected_signal":"验证信号"}],"anti_patterns":["反模式"],"confidence":0.8}],"hypotheses":[{"title":"假设标题","problem_pattern":"复现瓶颈或盲区模式","reasoning":"跨域推演逻辑","suggested_paths":[{"title":"新路径名","rationale":"为什么可能有效","verification":"最小验证步骤"}],"novelty_score":0.82,"confidence":0.68}]}。',
    corpus.slice(0, 18_000),
    fetchImpl,
  );

  if (llmOut) {
    mode = "llm";
    model = llmOut.model;
    const rawDecisions = !personal && Array.isArray(llmOut.json["decision_models"]) ? llmOut.json["decision_models"] : [];
    const rawHyps = Array.isArray(llmOut.json["hypotheses"]) ? llmOut.json["hypotheses"] : [];

    for (const d of rawDecisions.slice(0, 2)) {
      const obj = (d ?? {}) as Record<string, unknown>;
      const title = typeof obj["title"] === "string" ? obj["title"].trim() : "";
      const preconditions = typeof obj["preconditions"] === "string" ? obj["preconditions"].trim() : "";
      const strategies = Array.isArray(obj["strategies"]) ? (obj["strategies"] as DecisionStrategy[]) : [];
      if (!title || !preconditions || strategies.length === 0) continue;
      if (dryRun) {
        decisionsEvolved.push({
          id: "dec_dryrun",
          team_id: team.id,
          scope,
          slug: toSlug(typeof obj["slug"] === "string" ? obj["slug"] : title),
          title,
          domain_tags: Array.isArray(obj["domain_tags"]) ? (obj["domain_tags"] as string[]) : [],
          preconditions,
          strategies,
          anti_patterns: Array.isArray(obj["anti_patterns"]) ? (obj["anti_patterns"] as string[]) : [],
          confidence: typeof obj["confidence"] === "number" ? obj["confidence"] : 0.75,
          evidence_count: trajectories.length,
          status: "active",
          created_by: principal.user.id,
          created_at: core.nowIso(),
          updated_at: core.nowIso(),
        });
      } else {
        try {
          const out = core.upsertDecisionModel(db, principal, {
            team_id: team.id,
            scope,
            slug: toSlug(typeof obj["slug"] === "string" ? obj["slug"] : title),
            title,
            domain_tags: obj["domain_tags"],
            preconditions,
            strategies,
            anti_patterns: obj["anti_patterns"],
            confidence: obj["confidence"],
          });
          decisionsEvolved.push(out.decision);
          publishSwarmEvent(db, {
            type: "decision.evolved",
            team_id: team.id,
            scope,
            decision_id: out.decision.id,
            visibility: "team",
            actor_user_id: principal.user.id,
            summary: out.decision.title,
          });
        } catch {
          // skip malformed candidate
        }
      }
    }

    for (const h of rawHyps.slice(0, 2)) {
      const obj = (h ?? {}) as Record<string, unknown>;
      const title = typeof obj["title"] === "string" ? obj["title"].trim() : "";
      const problemPattern = typeof obj["problem_pattern"] === "string" ? obj["problem_pattern"].trim() : "";
      const reasoning = typeof obj["reasoning"] === "string" ? obj["reasoning"].trim() : "";
      const paths = Array.isArray(obj["suggested_paths"])
        ? (obj["suggested_paths"] as HypothesisPath[]).filter((p) => p && typeof p.title === "string" && typeof p.rationale === "string")
        : [];
      if (!title || !problemPattern || !reasoning) continue;
      if (dryRun) {
        hypothesesCreated.push({
          id: "hyp_dryrun",
          team_id: team.id,
          scope,
          title,
          problem_pattern: problemPattern,
          reasoning,
          suggested_paths: paths,
          novelty_score: typeof obj["novelty_score"] === "number" ? obj["novelty_score"] : 0.78,
          confidence: typeof obj["confidence"] === "number" ? obj["confidence"] : 0.65,
          status: "open",
          visibility: personal ? "private" : "team",
          source_ids: trajectories.slice(0, 5).map((t) => t.id),
          created_by: principal.user.id,
          validated_note: null,
          created_at: core.nowIso(),
          updated_at: core.nowIso(),
        });
      } else {
        const created = core.createHypothesisRecord(db, principal, {
          team_id: team.id,
          scope,
          title,
          problem_pattern: problemPattern,
          reasoning,
          suggested_paths: paths,
          novelty_score: typeof obj["novelty_score"] === "number" ? obj["novelty_score"] : 0.78,
          confidence: typeof obj["confidence"] === "number" ? obj["confidence"] : 0.65,
          visibility: personal ? "private" : "team",
          source_ids: trajectories.slice(0, 5).map((t) => t.id),
        });
        hypothesesCreated.push(created);
        publishSwarmEvent(db, {
          type: "hypothesis.dreamed",
          team_id: team.id,
          scope,
          hypothesis_id: created.id,
          visibility: created.visibility,
          actor_user_id: principal.user.id,
          summary: created.title,
        });
      }
    }
  } else {
    // 确定性零 LLM 启发式兜底：从失败/部分成功轨迹提取负约束，从成功轨迹提炼决策模型与备选验证假设
    const failures = trajectories.filter((t) => t.outcome === "failure" || t.outcome === "partial");
    const successes = trajectories.filter((t) => t.outcome === "success");
    const commonTags = [...new Set(trajectories.flatMap((t) => t.tags))].slice(0, 5);
    const primaryTopic = commonTags[0] ?? (scope !== "global" ? scope.replace(/^project:/, "") : "general-ops");

    if (!personal && successes.length >= 1) {
      const strategies: DecisionStrategy[] = successes.slice(0, 3).map((s) => ({
        name: s.goal.slice(0, 60),
        when: s.preconditions || `适用主题 ${primaryTopic}`,
        steps: [s.approach.slice(0, 180), ...(s.lessons ? [s.lessons.slice(0, 140)] : [])],
      }));
      const antiPatterns = [...new Set(trajectories.flatMap((t) => t.constraints))].slice(0, 6);
      const slug = toSlug(`auto-${primaryTopic}`);
      const title = `[自动归纳] ${primaryTopic} 策略决策模型`;
      const preconditions = successes[0]!.preconditions || `处理 ${primaryTopic} 相关目标与异常时`;
      if (dryRun) {
        decisionsEvolved.push({
          id: "dec_dryrun",
          team_id: team.id,
          scope,
          slug,
          title,
          domain_tags: commonTags,
          preconditions,
          strategies,
          anti_patterns: antiPatterns,
          confidence: 0.7,
          evidence_count: successes.length,
          status: "active",
          created_by: principal.user.id,
          created_at: core.nowIso(),
          updated_at: core.nowIso(),
        });
      } else {
        const out = core.upsertDecisionModel(db, principal, {
          team_id: team.id,
          scope,
          slug,
          title,
          domain_tags: commonTags,
          preconditions,
          strategies,
          anti_patterns: antiPatterns,
          confidence: 0.7,
        });
        decisionsEvolved.push(out.decision);
        publishSwarmEvent(db, {
          type: "decision.evolved",
          team_id: team.id,
          scope,
          decision_id: out.decision.id,
          visibility: "team",
          actor_user_id: principal.user.id,
          summary: out.decision.title,
        });
      }
    }

    if (failures.length >= 1) {
      const f = failures[0]!;
      const title = `备选路径假设：突破「${f.goal.slice(0, 42)}」阻塞`;
      const paths: HypothesisPath[] = [
        {
          title: "隔离前置假设与最小对照验证",
          rationale: `历史尝试「${f.approach.slice(0, 90)}」未完全成功，需拆解隐含边界条件而非沿原路重试。`,
          verification: "在最小沙盒环境中逐一翻转单个约束变量并记录观测信号。",
        },
        ...(f.constraints.length > 0
          ? [
              {
                title: "沿负约束反推替代入口",
                rationale: `避开已确认死路（${f.constraints[0]!.slice(0, 80)}），从相邻组件/协议层切入。`,
                verification: "检查实体图谱 2-hop 邻居与关联记忆，验证是否存在旁路或替代配置。",
              },
            ]
          : []),
      ];
      if (dryRun) {
        hypothesesCreated.push({
          id: "hyp_dryrun",
          team_id: team.id,
          scope,
          title,
          problem_pattern: `${f.goal} (${f.outcome})`,
          reasoning: f.lessons || `基于 ${failures.length} 条未完成/失败轨迹归纳的盲区替代推演。`,
          suggested_paths: paths,
          novelty_score: 0.72,
          confidence: 0.6,
          status: "open",
          visibility: personal ? "private" : "team",
          source_ids: failures.slice(0, 5).map((x) => x.id),
          created_by: principal.user.id,
          validated_note: null,
          created_at: core.nowIso(),
          updated_at: core.nowIso(),
        });
      } else {
        const created = core.createHypothesisRecord(db, principal, {
          team_id: team.id,
          scope,
          title,
          problem_pattern: `${f.goal} (${f.outcome})`,
          reasoning: f.lessons || `基于 ${failures.length} 条未完成/失败轨迹归纳的盲区替代推演。`,
          suggested_paths: paths,
          novelty_score: 0.72,
          confidence: 0.6,
          visibility: personal ? "private" : "team",
          source_ids: failures.slice(0, 5).map((x) => x.id),
        });
        hypothesesCreated.push(created);
        publishSwarmEvent(db, {
          type: "hypothesis.dreamed",
          team_id: team.id,
          scope,
          hypothesis_id: created.id,
          visibility: created.visibility,
          actor_user_id: principal.user.id,
          summary: created.title,
        });
      }
    }
  }

  if (!dryRun && (decisionsEvolved.length > 0 || hypothesesCreated.length > 0)) {
    core.writeAudit(db, {
      action: "brain/dream",
      request_id: requestId,
      actor_user_id: principal.user.id,
      actor_agent_id: principal.agent?.id ?? null,
      target_type: "team",
      target_id: team.id,
      detail: {
        mode,
        personal,
        scope,
        trajectories: trajectories.length,
        decisions: decisionsEvolved.length,
        hypotheses: hypothesesCreated.length,
      },
    });
    if (!personal && hypothesesCreated.length > 0) {
      void dispatchWebhook(config, "brain.hypothesis", {
        team_id: team.id,
        scope,
        count: hypothesesCreated.length,
        titles: hypothesesCreated.map((h) => h.title),
      });
    }
  }

  return {
    mode,
    model,
    trajectories_analyzed: trajectories.length,
    decisions_evolved: decisionsEvolved,
    hypotheses_created: hypothesesCreated,
  };
}
