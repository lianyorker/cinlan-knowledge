import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { WebhookEvent } from "@cinlan/knowledge-sdk";
import type { RateLimit } from "./ratelimit.js";

/** install.md §1 的配置形状。校验失败一次性列出全部问题，不猜默认值。 */
export interface EmbeddingConfig {
  dims: number;
  /** M2：缺省 = 外置 worker 模式；"local" = 零依赖中英语义哈希向量；"openai" = OpenAI 兼容 /embeddings 端点。 */
  provider?: "local" | "openai";
  url?: string;
  model?: string;
  /** API Key 只从环境变量或 0600 密钥文件读，不落明文到配置文件。 */
  apiKeyEnv?: string;
  apiKeyFile?: string;
  timeoutMs?: number;
}

export interface EvolutionConfig {
  every: string;
  adoptAfterHours: number;
  archiveAfterDays: number;
  /** 私有被替代（supersedes）旧条超过该天数后自动归档（默认 7；0 表示关闭）。团队共享资产绝不静默归档。 */
  supersededArchiveAfterDays?: number;
  /** M1：是否启用自动工作记忆配装调度（零手工绑定）。缺省 false 保持历史契约兼容。 */
  autoLoadout?: boolean;
  autoBudgetChars?: number;
  autoInjectMax?: number;
  autoCatalogMax?: number;
}

export interface CognitiveLlmConfig {
  url: string;
  model: string;
  /** API Key 只从环境变量或 0600 密钥文件读，不落明文到配置文件。 */
  apiKeyEnv?: string;
  apiKeyFile?: string;
  timeoutMs?: number;
}

export interface CognitiveConfig {
  /** 定时睡眠整理间隔（如 "12h"）；省略则只由 SA 手动调用 evolution/consolidate 触发。 */
  every?: string;
  /** 自动为无标签活跃记忆归类主题标签。 */
  autoTag?: boolean;
  /** 按主题把碎片 atom 定期巩固为 core 心智模型（需配置 llm）。 */
  autoReflect?: boolean;
  /** 单主题触发自动巩固所需的最少 active atom 条数，默认 5。 */
  minAtomsPerTopic?: number;
  llm?: CognitiveLlmConfig;
}

export const WEBHOOK_EVENTS: readonly WebhookEvent[] = ["review.pending", "evolution.reflect", "brain.hypothesis", "system.error"] as const;

export interface ClusterConfig {
  storage?: "sqlite" | "postgres";
  postgresUrl?: string;
  redisUrl?: string;
  nodeId?: string;
}

export interface WebhookConfig {
  /** 是否开启异步事件推送；缺省在存在 url 时视为 true。 */
  enabled?: boolean;
  url: string;
  events: WebhookEvent[];
  /** HMAC-SHA256 签名密钥来源（环境变量或 0600 文件，永不落明文到 JSON）。 */
  secretEnv?: string;
  secretFile?: string;
  timeoutMs?: number;
}

export interface HubConfig {
  dataDir: string;
  listen: { host: string; port: number; allowedOrigins: string[] };
  limits: {
    maxBodyBytes: number;
    maxContentBytes: number;
    maxFileBytes: number;
    /** 按 key 限流的额度；不写则用 ratelimit.ts 的 DEFAULT_RATE_LIMIT */
    rateLimit?: RateLimit;
  };
  log: { level: "debug" | "info" | "warn" | "error" };
  /** P3（O-9）+ M2：向量检索（sqlite-vec）与服务端常驻向量化。 */
  embedding?: EmbeddingConfig;
  /** P5（optimization-analysis §1.4）：自动备份。interval 格式 `every: 24h`（小时为单位），`keep` 控制保留最新份数（默认 14）。 */
  backup?: { every: string; keep?: number };
  /** 自进化闭环（v1/v2）：草稿自愈 + 负反馈降权 + M1 自动工作记忆调度。 */
  evolution?: EvolutionConfig;
  /** M3：认知睡眠整理（自动归类标签 + Auto-Reflect 心智模型巩固）。 */
  cognitive?: CognitiveConfig;
  /** 异步事件通知 Webhook（审批提醒 / 心智模型蒸馏完成 / 后台调度异常）。 */
  webhook?: WebhookConfig;
  /** 可选多节点集群配置（PostgreSQL + Redis Pub/Sub 跨节点事件扇出）。 */
  cluster?: ClusterConfig;
}

export interface ConfigLoadResult {
  config: HubConfig | null;
  problems: string[];
}

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
const EMBEDDING_PROVIDERS = ["local", "openai"] as const;

function parseEveryHours(raw: unknown, field: string, problems: string[], example = "6h"): string | undefined {
  if (typeof raw !== "string" || !/^\d+h$/.test(raw)) {
    problems.push(`${field}: "Nh" format (e.g. "${example}")`);
    return undefined;
  }
  const hours = Number(raw.slice(0, -1));
  if (hours < 1 || hours > 8760) {
    problems.push(`${field}: 1..8760 hours`);
    return undefined;
  }
  return raw;
}

function parseOptionalNonEmptyString(
  obj: Record<string, unknown>,
  field: string,
  prefix: string,
  problems: string[],
): string | undefined {
  const val = obj[field];
  if (val === undefined) return undefined;
  if (typeof val !== "string" || val.trim() === "") {
    problems.push(`${prefix}.${field}: non-empty string`);
    return undefined;
  }
  return val.trim();
}

export function loadConfig(file: string): ConfigLoadResult {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    return { config: null, problems: [`cannot read config ${file}: ${(err as Error).message}`] };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: null, problems: ["config must be a JSON object"] };
  }
  const src = raw as Record<string, unknown>;

  const dataDir = src.dataDir;
  if (typeof dataDir !== "string" || dataDir.trim() === "") {
    problems.push("dataDir: required non-empty string");
  }

  const listen = (src.listen ?? {}) as Record<string, unknown>;
  const host = typeof listen.host === "string" && listen.host !== "" ? listen.host : "127.0.0.1";
  const port = typeof listen.port === "number" && Number.isInteger(listen.port) && listen.port > 0 && listen.port < 65536 ? listen.port : 8424;
  if (listen.port !== undefined && port !== listen.port) problems.push("listen.port: integer 1..65535");
  const allowedOrigins = listen.allowedOrigins === undefined ? [] : listen.allowedOrigins;
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some((o) => typeof o !== "string")) {
    problems.push("listen.allowedOrigins: string[]");
  }

  const limits = (src.limits ?? {}) as Record<string, unknown>;
  const maxBodyBytes = typeof limits.maxBodyBytes === "number" ? limits.maxBodyBytes : 26214400;
  if (typeof limits.maxBodyBytes !== "undefined" && (typeof limits.maxBodyBytes !== "number" || limits.maxBodyBytes <= 0)) {
    problems.push("limits.maxBodyBytes: positive number");
  }
  const maxContentBytes = typeof limits.maxContentBytes === "number" ? limits.maxContentBytes : 262144;
  const maxFileBytes = typeof limits.maxFileBytes === "number" ? limits.maxFileBytes : 5242880;
  let rateLimit: RateLimit | undefined;
  if (limits.rateLimit !== undefined) {
    const given = limits.rateLimit as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("limits.rateLimit: object { windowSeconds, maxRequests }");
    } else {
      const positive = (field: "windowSeconds" | "maxRequests"): number => {
        const value = given[field];
        if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
        problems.push(`limits.rateLimit.${field}: positive integer`);
        return 0;
      };
      rateLimit = { windowSeconds: positive("windowSeconds"), maxRequests: positive("maxRequests") };
    }
  }

  const log = (src.log ?? {}) as Record<string, unknown>;
  const level = typeof log.level === "string" ? log.level : "info";
  if (!(LOG_LEVELS as readonly string[]).includes(level)) {
    problems.push(`log.level: one of ${LOG_LEVELS.join(" | ")}`);
  }

  let embedding: EmbeddingConfig | undefined;
  if (src.embedding !== undefined) {
    const given = src.embedding as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("embedding: object { dims }");
    } else {
      const dims = given.dims;
      if (typeof dims !== "number" || !Number.isInteger(dims) || dims < 1 || dims > 4096) {
        problems.push("embedding.dims: integer 1..4096");
      } else {
        const providerRaw = given.provider;
        let provider: "local" | "openai" | undefined;
        if (providerRaw !== undefined) {
          if (typeof providerRaw !== "string" || !(EMBEDDING_PROVIDERS as readonly string[]).includes(providerRaw)) {
            problems.push(`embedding.provider: one of ${EMBEDDING_PROVIDERS.join(" | ")}`);
          } else {
            provider = providerRaw as "local" | "openai";
          }
        }
        const url = parseOptionalNonEmptyString(given, "url", "embedding", problems);
        const model = parseOptionalNonEmptyString(given, "model", "embedding", problems);
        const apiKeyEnv = parseOptionalNonEmptyString(given, "apiKeyEnv", "embedding", problems);
        const apiKeyFile = parseOptionalNonEmptyString(given, "apiKeyFile", "embedding", problems);
        let timeoutMs: number | undefined;
        if (given.timeoutMs !== undefined) {
          if (typeof given.timeoutMs !== "number" || !Number.isInteger(given.timeoutMs) || given.timeoutMs < 200 || given.timeoutMs > 60_000) {
            problems.push("embedding.timeoutMs: integer 200..60000");
          } else {
            timeoutMs = given.timeoutMs;
          }
        }
        if (provider === "openai") {
          if (!url) problems.push("embedding.url: required when provider is openai");
          if (!model) problems.push("embedding.model: required when provider is openai");
        }
        embedding = {
          dims,
          ...(provider ? { provider } : {}),
          ...(url ? { url } : {}),
          ...(model ? { model } : {}),
          ...(apiKeyEnv ? { apiKeyEnv } : {}),
          ...(apiKeyFile ? { apiKeyFile } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        };
      }
    }
  }

  let backup: { every: string; keep?: number } | undefined;
  if (src.backup !== undefined) {
    const given = src.backup as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("backup: object { every }");
    } else {
      const every = parseEveryHours(given.every, "backup.every", problems, "24h");
      let keep: number | undefined;
      if (given.keep !== undefined) {
        if (typeof given.keep !== "number" || !Number.isInteger(given.keep) || given.keep < 1 || given.keep > 365) {
          problems.push("backup.keep: integer 1..365");
        } else {
          keep = given.keep;
        }
      }
      if (every) backup = { every, ...(keep !== undefined ? { keep } : {}) };
    }
  }

  let evolution: EvolutionConfig | undefined;
  if (src.evolution !== undefined) {
    const given = src.evolution as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("evolution: object { every, adopt_after_hours?, archive_after_days?, auto_loadout? }");
    } else {
      const every = parseEveryHours(given.every, "evolution.every", problems);
      const adoptAfterHours = given.adopt_after_hours === undefined ? 24 : given.adopt_after_hours;
      const archiveAfterDays = given.archive_after_days === undefined ? 14 : given.archive_after_days;
      const rawSupersededArchive = given.superseded_archive_after_days ?? given.supersededArchiveAfterDays;
      const supersededArchiveAfterDays = rawSupersededArchive === undefined ? 7 : rawSupersededArchive;
      const validAdopt = typeof adoptAfterHours === "number" && Number.isInteger(adoptAfterHours) && adoptAfterHours >= 1;
      const validArchive = typeof archiveAfterDays === "number" && Number.isInteger(archiveAfterDays) && archiveAfterDays >= 1;
      const validSupersededArchive =
        typeof supersededArchiveAfterDays === "number" &&
        Number.isInteger(supersededArchiveAfterDays) &&
        supersededArchiveAfterDays >= 0 &&
        supersededArchiveAfterDays <= 3650;
      if (!validAdopt) problems.push("evolution.adopt_after_hours: positive integer");
      if (!validArchive) problems.push("evolution.archive_after_days: positive integer");
      if (!validSupersededArchive) problems.push("evolution.superseded_archive_after_days: integer 0..3650");

      const rawAutoLoadout = given.auto_loadout ?? given.autoLoadout;
      let autoLoadout: boolean | undefined;
      if (rawAutoLoadout !== undefined) {
        if (typeof rawAutoLoadout !== "boolean") problems.push("evolution.auto_loadout: boolean");
        else autoLoadout = rawAutoLoadout;
      }
      const rawBudget = given.auto_budget_chars ?? given.autoBudgetChars;
      let autoBudgetChars: number | undefined;
      if (rawBudget !== undefined) {
        if (typeof rawBudget !== "number" || !Number.isInteger(rawBudget) || rawBudget < 500 || rawBudget > 50000) {
          problems.push("evolution.auto_budget_chars: integer 500..50000");
        } else autoBudgetChars = rawBudget;
      }
      const rawInjectMax = given.auto_inject_max ?? given.autoInjectMax;
      let autoInjectMax: number | undefined;
      if (rawInjectMax !== undefined) {
        if (typeof rawInjectMax !== "number" || !Number.isInteger(rawInjectMax) || rawInjectMax < 0 || rawInjectMax > 50) {
          problems.push("evolution.auto_inject_max: integer 0..50");
        } else autoInjectMax = rawInjectMax;
      }
      const rawCatalogMax = given.auto_catalog_max ?? given.autoCatalogMax;
      let autoCatalogMax: number | undefined;
      if (rawCatalogMax !== undefined) {
        if (typeof rawCatalogMax !== "number" || !Number.isInteger(rawCatalogMax) || rawCatalogMax < 0 || rawCatalogMax > 50) {
          problems.push("evolution.auto_catalog_max: integer 0..50");
        } else autoCatalogMax = rawCatalogMax;
      }

      if (every && validAdopt && validArchive && validSupersededArchive) {
        evolution = {
          every,
          adoptAfterHours,
          archiveAfterDays,
          supersededArchiveAfterDays,
          ...(autoLoadout !== undefined ? { autoLoadout } : {}),
          ...(autoBudgetChars !== undefined ? { autoBudgetChars } : {}),
          ...(autoInjectMax !== undefined ? { autoInjectMax } : {}),
          ...(autoCatalogMax !== undefined ? { autoCatalogMax } : {}),
        };
      }
    }
  }

  let cognitive: CognitiveConfig | undefined;
  if (src.cognitive !== undefined) {
    const given = src.cognitive as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("cognitive: object { every?, auto_tag?, auto_reflect?, min_atoms_per_topic?, llm? }");
    } else {
      const every = given.every !== undefined ? parseEveryHours(given.every, "cognitive.every", problems) : undefined;
      const rawAutoTag = given.auto_tag ?? given.autoTag;
      let autoTag: boolean | undefined;
      if (rawAutoTag !== undefined) {
        if (typeof rawAutoTag !== "boolean") problems.push("cognitive.auto_tag: boolean");
        else autoTag = rawAutoTag;
      }
      const rawAutoReflect = given.auto_reflect ?? given.autoReflect;
      let autoReflect: boolean | undefined;
      if (rawAutoReflect !== undefined) {
        if (typeof rawAutoReflect !== "boolean") problems.push("cognitive.auto_reflect: boolean");
        else autoReflect = rawAutoReflect;
      }
      const rawMinAtoms = given.min_atoms_per_topic ?? given.minAtomsPerTopic;
      let minAtomsPerTopic: number | undefined;
      if (rawMinAtoms !== undefined) {
        if (typeof rawMinAtoms !== "number" || !Number.isInteger(rawMinAtoms) || rawMinAtoms < 2 || rawMinAtoms > 50) {
          problems.push("cognitive.min_atoms_per_topic: integer 2..50");
        } else minAtomsPerTopic = rawMinAtoms;
      }

      let llm: CognitiveLlmConfig | undefined;
      if (given.llm !== undefined) {
        const llmObj = given.llm as Record<string, unknown> | null;
        if (llmObj === null || typeof llmObj !== "object" || Array.isArray(llmObj)) {
          problems.push("cognitive.llm: object { url, model, apiKeyEnv?, apiKeyFile?, timeoutMs? }");
        } else {
          const url = parseOptionalNonEmptyString(llmObj, "url", "cognitive.llm", problems);
          const model = parseOptionalNonEmptyString(llmObj, "model", "cognitive.llm", problems);
          const apiKeyEnv = parseOptionalNonEmptyString(llmObj, "apiKeyEnv", "cognitive.llm", problems);
          const apiKeyFile = parseOptionalNonEmptyString(llmObj, "apiKeyFile", "cognitive.llm", problems);
          let timeoutMs: number | undefined;
          if (llmObj.timeoutMs !== undefined) {
            if (typeof llmObj.timeoutMs !== "number" || !Number.isInteger(llmObj.timeoutMs) || llmObj.timeoutMs < 1000 || llmObj.timeoutMs > 180_000) {
              problems.push("cognitive.llm.timeoutMs: integer 1000..180000");
            } else timeoutMs = llmObj.timeoutMs;
          }
          if (!url) problems.push("cognitive.llm.url: required non-empty string");
          if (!model) problems.push("cognitive.llm.model: required non-empty string");
          if (url && model) {
            llm = {
              url,
              model,
              ...(apiKeyEnv ? { apiKeyEnv } : {}),
              ...(apiKeyFile ? { apiKeyFile } : {}),
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            };
          }
        }
      }

      cognitive = {
        ...(every ? { every } : {}),
        ...(autoTag !== undefined ? { autoTag } : {}),
        ...(autoReflect !== undefined ? { autoReflect } : {}),
        ...(minAtomsPerTopic !== undefined ? { minAtomsPerTopic } : {}),
        ...(llm ? { llm } : {}),
      };
    }
  }

  let webhook: WebhookConfig | undefined;
  if (src.webhook !== undefined) {
    const given = src.webhook as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("webhook: object { enabled?, url, events, secretEnv?, secretFile?, timeoutMs? }");
    } else {
      let enabled: boolean | undefined;
      if (given.enabled !== undefined) {
        if (typeof given.enabled !== "boolean") problems.push("webhook.enabled: boolean");
        else enabled = given.enabled;
      }
      const url = parseOptionalNonEmptyString(given, "url", "webhook", problems);
      if (url && !/^https?:\/\//i.test(url)) {
        problems.push("webhook.url: must start with http:// or https://");
      }
      if (enabled !== false && !url) {
        problems.push("webhook.url: required non-empty http(s) URL");
      }
      const eventsRaw = given.events;
      let events: WebhookEvent[] = [];
      if (eventsRaw !== undefined) {
        if (!Array.isArray(eventsRaw) || eventsRaw.some((e) => typeof e !== "string" || !WEBHOOK_EVENTS.includes(e as WebhookEvent))) {
          problems.push(`webhook.events: array of ${WEBHOOK_EVENTS.join(" | ")}`);
        } else {
          events = [...new Set(eventsRaw as WebhookEvent[])];
        }
      } else {
        events = [...WEBHOOK_EVENTS];
      }
      const secretEnv = parseOptionalNonEmptyString(given, "secretEnv", "webhook", problems);
      const secretFile = parseOptionalNonEmptyString(given, "secretFile", "webhook", problems);
      let timeoutMs: number | undefined;
      if (given.timeoutMs !== undefined) {
        if (typeof given.timeoutMs !== "number" || !Number.isInteger(given.timeoutMs) || given.timeoutMs < 500 || given.timeoutMs > 30_000) {
          problems.push("webhook.timeoutMs: integer 500..30000");
        } else timeoutMs = given.timeoutMs;
      }
      if (url) {
        webhook = {
          ...(enabled !== undefined ? { enabled } : {}),
          url,
          events,
          ...(secretEnv ? { secretEnv } : {}),
          ...(secretFile ? { secretFile } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        };
      }
    }
  }

  let cluster: ClusterConfig | undefined;
  if (src.cluster !== undefined) {
    const given = src.cluster as Record<string, unknown> | null;
    if (given === null || typeof given !== "object" || Array.isArray(given)) {
      problems.push("cluster: object { storage?, postgresUrl?, redisUrl?, nodeId? }");
    } else {
      const storage = given.storage === undefined ? "sqlite" : given.storage;
      if (storage !== "sqlite" && storage !== "postgres") {
        problems.push('cluster.storage: "sqlite" | "postgres"');
      }
      const postgresUrl = parseOptionalNonEmptyString(given, "postgresUrl", "cluster", problems);
      if (postgresUrl && !/^postgres(?:ql)?:\/\//i.test(postgresUrl)) {
        problems.push("cluster.postgresUrl: must start with postgres:// or postgresql://");
      }
      if (storage === "postgres" && !postgresUrl) {
        problems.push("cluster.postgresUrl: required when cluster.storage is postgres");
      }
      const redisUrl = parseOptionalNonEmptyString(given, "redisUrl", "cluster", problems);
      if (redisUrl && !/^redis:\/\//i.test(redisUrl)) {
        problems.push("cluster.redisUrl: must start with redis://");
      }
      const nodeId = parseOptionalNonEmptyString(given, "nodeId", "cluster", problems);
      cluster = {
        storage: storage === "postgres" ? "postgres" : "sqlite",
        ...(postgresUrl ? { postgresUrl } : {}),
        ...(redisUrl ? { redisUrl } : {}),
        ...(nodeId ? { nodeId } : {}),
      };
    }
  }

  if (problems.length > 0) return { config: null, problems };

  return {
    config: {
      dataDir: isAbsolute(dataDir as string) ? (dataDir as string) : resolve(dataDir as string),
      listen: { host, port, allowedOrigins: allowedOrigins as string[] },
      limits: { maxBodyBytes, maxContentBytes, maxFileBytes, ...(rateLimit ? { rateLimit } : {}) },
      log: { level: level as HubConfig["log"]["level"] },
      ...(embedding ? { embedding } : {}),
      ...(backup ? { backup } : {}),
      ...(evolution ? { evolution } : {}),
      ...(cognitive ? { cognitive } : {}),
      ...(webhook ? { webhook } : {}),
      ...(cluster ? { cluster } : {}),
    },
    problems: [],
  };
}
