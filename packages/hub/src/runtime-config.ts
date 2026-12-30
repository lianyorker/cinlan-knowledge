import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ActionReq, ActionRes, AssetType, AuditRecord, MemoryLayer, Visibility, WebhookEvent } from "@cinlan/knowledge-sdk";
import * as core from "@cinlan/knowledge-core";
import type { Db } from "@cinlan/knowledge-core";
import { WEBHOOK_EVENTS, type CognitiveConfig, type EmbeddingConfig, type EvolutionConfig, type HubConfig, type WebhookConfig } from "./config.js";
import { backfillEmbeddings, computeLocalEmbedding, embedText, LOCAL_EMBED_MODEL, resolveSecret } from "./cognitive.js";
import { deliverWebhook, resolveWebhookSecret } from "./notify.js";
import { assertSafeOutboundUrl } from "./ssrf.js";

/**
 * 认知与自进化控制面（SA 专属热配置 + 运行时状态总览 + 端点连通测试）。
 *
 * 持久化边界（兼容 systemd ProtectSystem=strict + ReadWritePaths=<dataDir>）：
 * - 非密钥覆盖项落 `<dataDir>/cognitive.runtime.json`；
 * - API Key 独立落 `<dataDir>/cognitive.key` / `<dataDir>/embedding.key`（0600），永不写进 JSON，永不回显明文；
 * - 保存时原地热更新进程内 `config` 对象，无需重启即可对后续请求与定时任务生效。
 */

const RUNTIME_FILE = "cognitive.runtime.json";
const LLM_KEY_FILE = "cognitive.key";
const EMBED_KEY_FILE = "embedding.key";
const WEBHOOK_KEY_FILE = "webhook.key";

type StatusConfigView = ActionRes<"cognitive/status">["config"];
type StatusRes = ActionRes<"cognitive/status">;
type ConfigSetReq = ActionReq<"cognitive/config-set">;
type TestConnReq = ActionReq<"cognitive/test-connection">;
type TestConnRes = ActionRes<"cognitive/test-connection">;

interface RuntimeOverrideFile {
  evolution?: EvolutionConfig;
  embedding?: EmbeddingConfig | null;
  cognitive?: CognitiveConfig;
  webhook?: WebhookConfig | null;
}

function runtimePath(dataDir: string): string {
  return join(dataDir, RUNTIME_FILE);
}

function keyPath(dataDir: string, kind: "llm" | "embedding" | "webhook"): string {
  if (kind === "llm") return join(dataDir, LLM_KEY_FILE);
  if (kind === "embedding") return join(dataDir, EMBED_KEY_FILE);
  return join(dataDir, WEBHOOK_KEY_FILE);
}

function maskKey(secret: string | undefined, viaEnv?: string): { has: boolean; hint: string | null } {
  if (!secret) return { has: false, hint: null };
  if (viaEnv && process.env[viaEnv]?.trim()) {
    return { has: true, hint: `env:${viaEnv}` };
  }
  const s = secret.trim();
  if (s.length <= 8) return { has: true, hint: "已配置" };
  return { has: true, hint: `${s.slice(0, 4)}…${s.slice(-4)}` };
}

function writeSecretFile(file: string, secret: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${secret.trim()}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows 下忽略 POSIX chmod
  }
}

/** 启动时将 `<dataDir>/cognitive.runtime.json` 合并到主 HubConfig（原地修改，保引用一致）。 */
export function loadRuntimeOverride(config: HubConfig): boolean {
  const file = runtimePath(config.dataDir);
  if (!existsSync(file)) return false;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as RuntimeOverrideFile;
    if (raw.evolution !== undefined) config.evolution = raw.evolution;
    if (raw.embedding === null) delete config.embedding;
    else if (raw.embedding !== undefined) config.embedding = raw.embedding;
    if (raw.cognitive !== undefined) config.cognitive = raw.cognitive;
    if (raw.webhook === null) delete config.webhook;
    else if (raw.webhook !== undefined) config.webhook = raw.webhook;
    return true;
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", msg: "failed to load cognitive.runtime.json", error: (err as Error).message })}\n`,
    );
    return false;
  }
}

/** 构造脱敏后的配置视图（前端安全可见）。 */
export function sanitizedConfigView(config: HubConfig): StatusConfigView {
  const evo = config.evolution;
  const emb = config.embedding;
  const cog = config.cognitive;
  const wh = config.webhook;
  const embSecret = emb ? resolveSecret(emb) : undefined;
  const llmSecret = cog?.llm ? resolveSecret(cog.llm) : undefined;
  const whSecret = wh ? resolveWebhookSecret(wh) : undefined;
  const embMask = maskKey(embSecret, emb?.apiKeyEnv);
  const llmMask = maskKey(llmSecret, cog?.llm?.apiKeyEnv);
  const whMask = maskKey(whSecret, wh?.secretEnv);

  return {
    source: existsSync(runtimePath(config.dataDir)) ? "runtime_override" : "file",
    evolution: {
      enabled: evo !== undefined,
      every: evo?.every ?? "6h",
      adopt_after_hours: evo?.adoptAfterHours ?? 24,
      archive_after_days: evo?.archiveAfterDays ?? 14,
      superseded_archive_after_days: evo?.supersededArchiveAfterDays ?? 7,
      auto_loadout: evo?.autoLoadout === true,
      auto_budget_chars: evo?.autoBudgetChars ?? 4500,
      auto_inject_max: evo?.autoInjectMax ?? 6,
      auto_catalog_max: evo?.autoCatalogMax ?? 25,
    },
    embedding: {
      enabled: emb !== undefined && emb.provider !== undefined,
      dims: emb?.dims ?? 256,
      provider: emb?.provider ?? "none",
      url: emb?.url ?? "",
      model: emb?.model ?? (emb?.provider === "local" ? LOCAL_EMBED_MODEL : ""),
      timeout_ms: emb?.timeoutMs ?? 2500,
      has_api_key: embMask.has,
      api_key_hint: embMask.hint,
    },
    cognitive: {
      enabled: cog !== undefined && (cog.autoTag === true || cog.autoReflect === true),
      every: cog?.every ?? "12h",
      auto_tag: cog?.autoTag === true,
      auto_reflect: cog?.autoReflect === true,
      min_atoms_per_topic: cog?.minAtomsPerTopic ?? 5,
      llm: {
        url: cog?.llm?.url ?? "",
        model: cog?.llm?.model ?? "",
        timeout_ms: cog?.llm?.timeoutMs ?? 45000,
        has_api_key: llmMask.has,
        api_key_hint: llmMask.hint,
      },
    },
    webhook: {
      enabled: wh !== undefined && wh.enabled !== false && Boolean(wh.url),
      url: wh?.url ?? "",
      events: wh?.events ? [...wh.events] : [...WEBHOOK_EVENTS],
      timeout_ms: wh?.timeoutMs ?? 5000,
      has_secret: whMask.has,
      secret_hint: whMask.hint,
    },
  };
}

function validateHours(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !/^\d+h$/.test(raw)) {
    throw core.invalid("invalid argument", [`${field} must be "Nh" (e.g. "6h")`]);
  }
  const h = Number(raw.slice(0, -1));
  if (h < 1 || h > 8760) throw core.invalid("invalid argument", [`${field} must be 1..8760 hours`]);
  return raw;
}

function validateInt(raw: unknown, field: string, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw core.invalid("invalid argument", [`${field} must be an integer in ${min}..${max}`]);
  }
  return raw;
}

/** SA 热更新运行时认知配置并落盘到 `<dataDir>/cognitive.runtime.json`。 */
export function applyRuntimeConfig(
  db: Db,
  config: HubConfig,
  body: ConfigSetReq,
): {
  saved: true;
  config: StatusConfigView;
  rebuilt_index?: boolean;
  backfill_triggered?: boolean;
  detail: Record<string, unknown>;
} {
  const detail: Record<string, unknown> = {};

  if (body.evolution !== undefined) {
    const prev = config.evolution;
    const g = body.evolution;
    const nextEvo: EvolutionConfig = {
      every: g.every !== undefined ? validateHours(g.every, "evolution.every") : (prev?.every ?? "6h"),
      adoptAfterHours:
        g.adopt_after_hours !== undefined
          ? validateInt(g.adopt_after_hours, "evolution.adopt_after_hours", 1, 8760)
          : (prev?.adoptAfterHours ?? 24),
      archiveAfterDays:
        g.archive_after_days !== undefined
          ? validateInt(g.archive_after_days, "evolution.archive_after_days", 1, 3650)
          : (prev?.archiveAfterDays ?? 14),
      supersededArchiveAfterDays:
        g.superseded_archive_after_days !== undefined
          ? validateInt(g.superseded_archive_after_days, "evolution.superseded_archive_after_days", 0, 3650)
          : (prev?.supersededArchiveAfterDays ?? 7),
      autoLoadout: g.auto_loadout !== undefined ? Boolean(g.auto_loadout) : (prev?.autoLoadout ?? false),
      autoBudgetChars:
        g.auto_budget_chars !== undefined
          ? validateInt(g.auto_budget_chars, "evolution.auto_budget_chars", 500, 50000)
          : (prev?.autoBudgetChars ?? 4500),
      autoInjectMax:
        g.auto_inject_max !== undefined
          ? validateInt(g.auto_inject_max, "evolution.auto_inject_max", 0, 50)
          : (prev?.autoInjectMax ?? 6),
      autoCatalogMax:
        g.auto_catalog_max !== undefined
          ? validateInt(g.auto_catalog_max, "evolution.auto_catalog_max", 0, 50)
          : (prev?.autoCatalogMax ?? 25),
    };
    config.evolution = nextEvo;
    detail["evolution"] = {
      every: nextEvo.every,
      superseded_archive_after_days: nextEvo.supersededArchiveAfterDays,
      auto_loadout: nextEvo.autoLoadout,
      auto_budget_chars: nextEvo.autoBudgetChars,
    };
  }

  let rebuiltIndex = false;
  let backfillTriggered = false;

  if (body.embedding !== undefined) {
    const prev = config.embedding;
    const g = body.embedding;
    const provider = g.provider ?? prev?.provider ?? "none";
    if (!["none", "local", "openai"].includes(provider)) {
      throw core.invalid("invalid argument", ["embedding.provider must be none | local | openai"]);
    }
    if (provider === "none") {
      delete config.embedding;
      if (g.clear_api_key) rmSync(keyPath(config.dataDir, "embedding"), { force: true });
      detail["embedding"] = { provider: "none" };
    } else {
      const dims = g.dims !== undefined ? validateInt(g.dims, "embedding.dims", 1, 4096) : (prev?.dims ?? (provider === "local" ? 256 : 1536));
      const url = g.url !== undefined ? g.url.trim() : (prev?.url ?? "");
      const model = g.model !== undefined ? g.model.trim() : (prev?.model ?? "");
      const timeoutMs =
        g.timeout_ms !== undefined ? validateInt(g.timeout_ms, "embedding.timeout_ms", 200, 60000) : (prev?.timeoutMs ?? 2500);
      if (provider === "openai") {
        if (!url) throw core.invalid("invalid argument", ["embedding.url is required for openai provider"]);
        if (!model) throw core.invalid("invalid argument", ["embedding.model is required for openai provider"]);
      }
      const kfile = keyPath(config.dataDir, "embedding");
      let apiKeyFile = prev?.apiKeyFile ?? (existsSync(kfile) ? kfile : undefined);
      if (g.clear_api_key === true) {
        rmSync(kfile, { force: true });
        apiKeyFile = undefined;
      } else if (typeof g.api_key === "string" && g.api_key.trim() !== "") {
        writeSecretFile(kfile, g.api_key);
        apiKeyFile = kfile;
      }
      const changed =
        prev?.provider !== provider ||
        prev?.dims !== dims ||
        (provider === "openai" && (prev?.url !== url || prev?.model !== model));
      config.embedding = {
        dims,
        provider: provider as "local" | "openai",
        ...(provider === "openai" ? { url, model } : {}),
        ...(prev?.apiKeyEnv ? { apiKeyEnv: prev.apiKeyEnv } : {}),
        ...(apiKeyFile ? { apiKeyFile } : {}),
        timeoutMs,
      };
      // 维度变更时自动重建 vec0 虚表并清空旧维度分块；否则确保表已就绪
      const curDims = core.getVecDims(db);
      if (curDims !== null && curDims !== dims) {
        rebuiltIndex = core.rebuildVec0(db, dims);
      } else {
        core.ensureVec0(db, dims);
      }
      if ((changed || rebuiltIndex) && core.vecAvailable(db)) {
        backfillTriggered = true;
        const embCfg = config.embedding;
        void backfillEmbeddings(db, embCfg, { limit: 200 }).catch((err) => {
          process.stderr.write(
            `${JSON.stringify({ level: "warn", msg: "post-config embedding backfill failed", error: (err as Error).message })}\n`,
          );
        });
      }
      detail["embedding"] = {
        provider,
        dims,
        model: provider === "local" ? LOCAL_EMBED_MODEL : model,
        rebuilt_index: rebuiltIndex,
        backfill_triggered: backfillTriggered,
      };
    }
  }

  if (body.cognitive !== undefined) {
    const prev = config.cognitive;
    const g = body.cognitive;
    const every = g.every !== undefined ? validateHours(g.every, "cognitive.every") : (prev?.every ?? "12h");
    const autoTag = g.auto_tag !== undefined ? Boolean(g.auto_tag) : (prev?.autoTag ?? false);
    const autoReflect = g.auto_reflect !== undefined ? Boolean(g.auto_reflect) : (prev?.autoReflect ?? false);
    const minAtomsPerTopic =
      g.min_atoms_per_topic !== undefined
        ? validateInt(g.min_atoms_per_topic, "cognitive.min_atoms_per_topic", 2, 50)
        : (prev?.minAtomsPerTopic ?? 5);

    let llm = prev?.llm;
    if (g.llm !== undefined) {
      const lg = g.llm;
      const url = lg.url !== undefined ? lg.url.trim() : (prev?.llm?.url ?? "");
      const model = lg.model !== undefined ? lg.model.trim() : (prev?.llm?.model ?? "");
      const timeoutMs =
        lg.timeout_ms !== undefined
          ? validateInt(lg.timeout_ms, "cognitive.llm.timeout_ms", 1000, 180000)
          : (prev?.llm?.timeoutMs ?? 45000);
      const kfile = keyPath(config.dataDir, "llm");
      let apiKeyFile = prev?.llm?.apiKeyFile;
      if (lg.clear_api_key === true) {
        rmSync(kfile, { force: true });
        apiKeyFile = undefined;
      } else if (typeof lg.api_key === "string" && lg.api_key.trim() !== "") {
        writeSecretFile(kfile, lg.api_key);
        apiKeyFile = kfile;
      }
      if (url && model) {
        llm = {
          url,
          model,
          ...(prev?.llm?.apiKeyEnv ? { apiKeyEnv: prev.llm.apiKeyEnv } : {}),
          ...(apiKeyFile ? { apiKeyFile } : {}),
          timeoutMs,
        };
      } else if (!url && !model) {
        llm = undefined;
      } else {
        throw core.invalid("invalid argument", ["cognitive.llm.url and cognitive.llm.model must both be set or both empty"]);
      }
    }

    config.cognitive = {
      every,
      autoTag,
      autoReflect,
      minAtomsPerTopic,
      ...(llm ? { llm } : {}),
    };
    detail["cognitive"] = { every, auto_tag: autoTag, auto_reflect: autoReflect, llm_model: llm?.model ?? null };
  }

  if (body.webhook !== undefined) {
    const prev = config.webhook;
    const g = body.webhook;
    const enabled = g.enabled !== undefined ? Boolean(g.enabled) : (prev?.enabled ?? true);
    const url = g.url !== undefined ? g.url.trim() : (prev?.url ?? "");
    const timeoutMs =
      g.timeout_ms !== undefined ? validateInt(g.timeout_ms, "webhook.timeout_ms", 500, 30000) : (prev?.timeoutMs ?? 5000);
    let events: WebhookEvent[] = prev?.events ? [...prev.events] : [...WEBHOOK_EVENTS];
    if (g.events !== undefined) {
      if (!Array.isArray(g.events) || g.events.some((e) => typeof e !== "string" || !WEBHOOK_EVENTS.includes(e as WebhookEvent))) {
        throw core.invalid("invalid argument", [`webhook.events must be subset of ${WEBHOOK_EVENTS.join(" | ")}`]);
      }
      events = [...new Set(g.events as WebhookEvent[])];
    }
    if (url && !/^https?:\/\//i.test(url)) {
      throw core.invalid("invalid argument", ["webhook.url must start with http:// or https://"]);
    }
    if (enabled && !url) {
      throw core.invalid("invalid argument", ["webhook.url is required when webhook is enabled"]);
    }
    const kfile = keyPath(config.dataDir, "webhook");
    let secretFile = prev?.secretFile ?? (existsSync(kfile) ? kfile : undefined);
    if (g.clear_signing_secret === true) {
      rmSync(kfile, { force: true });
      secretFile = undefined;
    } else if (typeof g.signing_secret === "string" && g.signing_secret.trim() !== "") {
      writeSecretFile(kfile, g.signing_secret);
      secretFile = kfile;
    }
    if (!url && !enabled) {
      delete config.webhook;
      detail["webhook"] = { enabled: false, url_host: null, events: [], has_hmac_key: false };
    } else {
      config.webhook = {
        enabled,
        url,
        events,
        ...(prev?.secretEnv ? { secretEnv: prev.secretEnv } : {}),
        ...(secretFile ? { secretFile } : {}),
        timeoutMs,
      };
      let urlHost: string | null = null;
      try {
        urlHost = new URL(url).host;
      } catch {
        urlHost = null;
      }
      detail["webhook"] = { enabled, url_host: urlHost, events, has_hmac_key: Boolean(secretFile || prev?.secretEnv) };
    }
  }

  // 持久化非密钥运行时覆盖配置
  mkdirSync(config.dataDir, { recursive: true });
  const payload: RuntimeOverrideFile = {
    ...(config.evolution ? { evolution: config.evolution } : {}),
    embedding: config.embedding ?? null,
    ...(config.cognitive ? { cognitive: config.cognitive } : {}),
    webhook: config.webhook ?? null,
  };
  writeFileSync(runtimePath(config.dataDir), `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });

  // 修改自进化调度参数且自动工作记忆处于开启状态时，立刻重排一次自动槽位
  if (body.evolution !== undefined && config.evolution?.autoLoadout === true) {
    core.autoScheduleLoadouts(db, {
      autoBudgetChars: config.evolution.autoBudgetChars,
      autoInjectMax: config.evolution.autoInjectMax,
      autoCatalogMax: config.evolution.autoCatalogMax,
    });
  }

  return {
    saved: true,
    config: sanitizedConfigView(config),
    ...(rebuiltIndex ? { rebuilt_index: true } : {}),
    ...(backfillTriggered ? { backfill_triggered: true } : {}),
    detail,
  };
}

/** 采集全库认知引擎遥测、显著性 Top 15 预览与最近 20 条自进化审计流水。 */
export function buildCognitiveStatus(
  db: Db,
  config: HubConfig,
  teamId?: string,
): StatusRes {
  const now = new Date();
  const nowStr = now.toISOString();
  const targetModel =
    config.embedding?.provider === "local" ? LOCAL_EMBED_MODEL : (config.embedding?.model ?? "");
  const targetDims = config.embedding?.dims ?? 256;

  const activeAssets = (
    db
      .prepare("SELECT COUNT(*) AS n FROM asset WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)")
      .get(nowStr) as { n: number }
  ).n;

  const embeddedAssets = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.id) AS n
           FROM asset a
           JOIN embedding_chunk ec ON ec.asset_id = a.id AND ec.version = a.current_version
          WHERE a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > ?)
            ${targetModel ? "AND ec.model = ? AND ec.dims = ?" : ""}`,
      )
      .get(...(targetModel ? [nowStr, targetModel, targetDims] : [nowStr])) as { n: number }
  ).n;

  const untaggedMemories = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM asset
          WHERE status = 'active' AND type = 'memory' AND (tags = '[]' OR tags = '')
            AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .get(nowStr) as { n: number }
  ).n;

  const draftRows = db
    .prepare(
      `SELECT a.title, v.content
         FROM asset a JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.status = 'draft'`,
    )
    .all() as unknown as { title: string; content: string }[];
  const draftsWithEvidence = draftRows.filter((r) => core.hasEvidenceMarker(r.title, r.content)).length;

  const mentalModels = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM asset
          WHERE status = 'active' AND type = 'memory' AND layer = 'core' AND tags LIKE '%"mental-model"%'`,
      )
      .get() as { n: number }
  ).n;

  const bindingRows = db
    .prepare("SELECT source, injection_mode, COUNT(*) AS n FROM agent_asset GROUP BY source, injection_mode")
    .all() as unknown as { source: string; injection_mode: string; n: number }[];
  const bindings = { manual: 0, template: 0, auto_inject: 0, auto_tool: 0 };
  for (const r of bindingRows) {
    if (r.source === "manual") bindings.manual += r.n;
    else if (r.source === "template") bindings.template += r.n;
    else if (r.source === "auto") {
      if (r.injection_mode === "inject") bindings.auto_inject += r.n;
      else bindings.auto_tool += r.n;
    }
  }

  const fbSince = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  const fbRows = db
    .prepare("SELECT outcome, COUNT(*) AS n FROM asset_feedback WHERE created_at >= ? GROUP BY outcome")
    .all(fbSince) as unknown as { outcome: string; n: number }[];
  const feedback90d = { helpful: 0, outdated: 0, wrong: 0 };
  for (const r of fbRows) {
    if (r.outcome === "helpful") feedback90d.helpful = r.n;
    else if (r.outcome === "outdated") feedback90d.outdated = r.n;
    else if (r.outcome === "wrong") feedback90d.wrong = r.n;
  }

  // 计算 Top 15 显著性预览（供控制台实时可视化）
  const usageFrom = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const usageRows = db
    .prepare("SELECT asset_id, SUM(injected) AS injected, SUM(opened) AS opened FROM usage_daily WHERE day >= ? GROUP BY asset_id")
    .all(usageFrom) as unknown as { asset_id: string; injected: number; opened: number }[];
  const usageMap = new Map(usageRows.map((r) => [r.asset_id, { injected: Number(r.injected ?? 0), opened: Number(r.opened ?? 0) }]));
  const fbMap = core.feedbackScoresByAsset(db, 90, now);

  const autoBindCounts = new Map<string, number>();
  for (const r of db
    .prepare("SELECT asset_id, COUNT(*) AS n FROM agent_asset WHERE source = 'auto' GROUP BY asset_id")
    .all() as unknown as { asset_id: string; n: number }[]) {
    autoBindCounts.set(r.asset_id, r.n);
  }

  const assetRows = db
    .prepare(
      `SELECT id, title, type, layer, visibility, tags, status, updated_at, last_used_at, source
         FROM asset
        WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)
          ${teamId ? "AND team_id = ?" : ""}`,
    )
    .all(...(teamId ? [nowStr, teamId] : [nowStr])) as unknown as {
    id: string;
    title: string;
    type: string;
    layer: string | null;
    visibility: string;
    tags: string;
    status: string;
    updated_at: string;
    last_used_at: string | null;
    source: string;
  }[];

  const graphSignals = core.graphSignalMaps(
    db,
    assetRows.map((a) => a.id),
    nowStr,
  );

  const salienceTop = assetRows
    .map((a) => {
      let tags: string[] = [];
      let proofCount = 1;
      try { tags = JSON.parse(a.tags) as string[]; } catch { /* ignore */ }
      try {
        const src = JSON.parse(a.source) as { proof_count?: number; session_ids?: string[] };
        proofCount = src.proof_count ?? src.session_ids?.length ?? 1;
      } catch { /* ignore */ }
      const u = usageMap.get(a.id);
      const fb = fbMap.get(a.id);
      const salience = core.computeSalience({
        type: a.type,
        layer: (a.layer as MemoryLayer | null) ?? null,
        status: a.status,
        visibility: a.visibility,
        updated_at: a.updated_at,
        last_used_at: a.last_used_at,
        proof_count: proofCount,
        usage30d: u,
        feedback: fb,
        superseded: graphSignals.supersededBy.has(a.id),
        now,
      });
      return {
        asset_id: a.id,
        title: a.title,
        type: a.type as AssetType,
        layer: (a.layer as MemoryLayer | null) ?? null,
        visibility: a.visibility as Visibility,
        tags,
        salience,
        usage_30d: (u?.opened ?? 0) + (u?.injected ?? 0),
        feedback_net: fb?.net ?? 0,
        auto_bound_agents: autoBindCounts.get(a.id) ?? 0,
      };
    })
    .sort((a, b) => b.salience - a.salience || a.asset_id.localeCompare(b.asset_id))
    .slice(0, 15);

  const auditRows = db
    .prepare(
      `SELECT id, at, request_id, actor_user_id, actor_agent_id, action, target_type, target_id, detail
         FROM audit
        WHERE action LIKE 'evolution/%' OR action LIKE 'cognitive/%' OR action IN ('asset/feedback', 'loadout/release-manual', 'brain/dream', 'page/refresh', 'session/extract')
        ORDER BY id DESC
        LIMIT 20`,
    )
    .all() as unknown as {
    id: number;
    at: string;
    request_id: string | null;
    actor_user_id: string | null;
    actor_agent_id: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    detail: string;
  }[];

  const recentRuns: AuditRecord[] = auditRows.map((r) => {
    let detailObj: Record<string, unknown> = {};
    try { detailObj = JSON.parse(r.detail) as Record<string, unknown>; } catch { /* ignore */ }
    return {
      id: r.id,
      at: r.at,
      request_id: r.request_id,
      actor_user_id: r.actor_user_id,
      actor_agent_id: r.actor_agent_id,
      action: r.action,
      target_type: r.target_type,
      target_id: r.target_id,
      detail: detailObj,
    };
  });

  const trajectoriesTotal = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM trajectory WHERE status = 'active' ${teamId ? "AND team_id = ?" : ""}`)
      .get(...(teamId ? [teamId] : [])) as { n: number }
  ).n;
  const decisionModelsTotal = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM decision_model WHERE status = 'active' ${teamId ? "AND team_id = ?" : ""}`)
      .get(...(teamId ? [teamId] : [])) as { n: number }
  ).n;
  const hypothesesOpen = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM hypothesis WHERE status = 'open' ${teamId ? "AND team_id = ?" : ""}`)
      .get(...(teamId ? [teamId] : [])) as { n: number }
  ).n;
  const hypothesesValidated = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM hypothesis WHERE status = 'validated' ${teamId ? "AND team_id = ?" : ""}`)
      .get(...(teamId ? [teamId] : [])) as { n: number }
  ).n;

  return {
    config: sanitizedConfigView(config),
    telemetry: {
      sqlite_vec_available: core.vecAvailable(db),
      vec_table_ready: core.vecTableExists(db),
      vec_dims: core.getVecDims(db),
      active_assets: activeAssets,
      embedded_assets: embeddedAssets,
      pending_embeddings: Math.max(0, activeAssets - embeddedAssets),
      untagged_memories: untaggedMemories,
      drafts_total: draftRows.length,
      drafts_with_evidence: draftsWithEvidence,
      mental_models: mentalModels,
      links_total: core.countAssetLinks(db, teamId),
      trajectories_total: trajectoriesTotal,
      decision_models_total: decisionModelsTotal,
      hypotheses_open: hypothesesOpen,
      hypotheses_validated: hypothesesValidated,
      bindings,
      feedback_90d: feedback90d,
    },
    salience_top: salienceTop,
    recent_runs: recentRuns,
  };
}

/** 测试 LLM、Embedding 或 Webhook 端点连通性（支持未保存草稿覆盖，缺省复用已保存密钥）。 */
export async function testCognitiveConnection(
  config: HubConfig,
  body: TestConnReq,
  fetchImpl: typeof fetch = fetch,
): Promise<TestConnRes> {
  const start = Date.now();
  if (body.target !== "llm" && body.target !== "embedding" && body.target !== "webhook") {
    throw core.invalid("invalid argument", ["target must be llm | embedding | webhook"]);
  }

  if (body.target === "webhook") {
    const url = (body.url ?? config.webhook?.url ?? "").trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      return { ok: false, latency_ms: Date.now() - start, detail: "请填写有效的 http(s) Webhook URL" };
    }
    if (fetchImpl === fetch) {
      try {
        await assertSafeOutboundUrl(url);
      } catch (err) {
        return { ok: false, latency_ms: Date.now() - start, detail: `安全策略拦截：${(err as Error).message}` };
      }
    }
    const whKeyFile = keyPath(config.dataDir, "webhook");
    const signingKey =
      body.signing_secret?.trim() ||
      (config.webhook ? resolveWebhookSecret(config.webhook) : undefined) ||
      (existsSync(whKeyFile) ? resolveWebhookSecret({ secretFile: whKeyFile }) : undefined);
    const out = await deliverWebhook({
      url,
      event: "webhook.test",
      payload: { message: "星澜记忆 Hub Webhook 连通测试", signed: Boolean(signingKey) },
      secret: signingKey,
      timeoutMs: body.timeout_ms ?? config.webhook?.timeoutMs ?? 5000,
      fetchImpl,
    });
    return {
      ok: out.ok,
      latency_ms: out.latency_ms,
      detail: out.ok
        ? `${out.detail}${signingKey ? "（已附带 HMAC-SHA256 签名）" : "（未签名）"}`
        : out.detail,
    };
  }

  if (body.target === "embedding") {
    const provider = body.provider ?? config.embedding?.provider ?? "local";
    const dims = body.dims ?? config.embedding?.dims ?? 256;
    if (provider === "local") {
      const vec = computeLocalEmbedding("星澜记忆连通测试", dims);
      return {
        ok: true,
        latency_ms: Date.now() - start,
        detail: `本地双语哈希向量引擎就绪（零外部依赖，返回 ${vec.length} 维单位向量）`,
        model: LOCAL_EMBED_MODEL,
        dims: vec.length,
      };
    }
    const url = (body.url ?? config.embedding?.url ?? "").trim();
    const model = (body.model ?? config.embedding?.model ?? "").trim();
    if (!url || !model) {
      return { ok: false, latency_ms: Date.now() - start, detail: "请填写 Embeddings Base URL 与模型名称" };
    }
    const embKeyFile = keyPath(config.dataDir, "embedding");
    const apiKey =
      body.api_key?.trim() ||
      (config.embedding ? resolveSecret(config.embedding) : undefined) ||
      (existsSync(embKeyFile) ? resolveSecret({ apiKeyFile: embKeyFile }) : undefined);
    try {
      const res = await embedText(
        { dims, provider: "openai", url, model, timeoutMs: body.timeout_ms ?? 10000 },
        "cinlan knowledge connectivity probe",
        {
          fetchImpl: async (input, init) => {
            const headers = { ...(init?.headers as Record<string, string>), ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
            return fetchImpl(input, { ...init, headers });
          },
          timeoutMs: body.timeout_ms ?? 10000,
          allowAnyDims: true,
        },
      );
      const actualDims = res.vector.length;
      const mismatch = actualDims !== dims;
      return {
        ok: true,
        latency_ms: Date.now() - start,
        detail: mismatch
          ? `端点连通成功，但模型实际返回 ${actualDims} 维（表单当前为 ${dims} 维，已自动探测对齐；点「保存向量配置」将自动重建向量索引）`
          : `端点连通成功，返回 ${actualDims} 维向量`,
        model: res.model,
        dims: actualDims,
        dims_mismatch: mismatch,
        requested_dims: dims,
      };
    } catch (err) {
      return { ok: false, latency_ms: Date.now() - start, detail: (err as Error).message.slice(0, 260) };
    }
  }

  // target === "llm"
  const url = (body.url ?? config.cognitive?.llm?.url ?? "").trim();
  const model = (body.model ?? config.cognitive?.llm?.model ?? "").trim();
  if (!url || !model) {
    return { ok: false, latency_ms: Date.now() - start, detail: "请填写 LLM Base URL 与模型名称" };
  }
  const apiKey = body.api_key?.trim() || (config.cognitive?.llm ? resolveSecret(config.cognitive.llm) : undefined);
  const rawBase = url.replace(/\/+$/, "");
  const endpoint = rawBase.endsWith("/chat/completions") ? rawBase : `${rawBase}/chat/completions`;
  if (fetchImpl === fetch) {
    let configuredOrigin: string | null = null;
    try {
      if (config.cognitive?.llm?.url) configuredOrigin = new URL(config.cognitive.llm.url).origin;
    } catch {
      configuredOrigin = null;
    }
    try {
      await assertSafeOutboundUrl(endpoint, { allowConfiguredLoopbackOrigin: configuredOrigin });
    } catch (err) {
      return { ok: false, latency_ms: Date.now() - start, detail: `安全策略拦截：${(err as Error).message}`, model };
    }
  }
  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: 'Reply with JSON only: {"ok":true}' }],
        max_tokens: 24,
        temperature: 0,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(body.timeout_ms ?? 30000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, latency_ms: Date.now() - start, detail: `HTTP ${res.status}: ${text.slice(0, 200)}`, model };
    }
    const parsed = JSON.parse(text) as { model?: string; choices?: { message?: { content?: string } }[] };
    const reply = parsed.choices?.[0]?.message?.content?.trim().slice(0, 80) ?? "";
    return {
      ok: true,
      latency_ms: Date.now() - start,
      detail: reply ? `连通成功，模型应答：${reply}` : "连通成功（HTTP 200）",
      model: parsed.model ?? model,
    };
  } catch (err) {
    return { ok: false, latency_ms: Date.now() - start, detail: (err as Error).message.slice(0, 240), model };
  }
}
