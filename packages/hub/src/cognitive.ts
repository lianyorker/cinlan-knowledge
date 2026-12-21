import { readFileSync } from "node:fs";
import type { User } from "@cinlan/knowledge-sdk";
import * as core from "@cinlan/knowledge-core";
import type { Db, Principal } from "@cinlan/knowledge-core";
import type { CognitiveConfig, CognitiveLlmConfig, EmbeddingConfig, HubConfig } from "./config.js";

/**
 * 认知大脑模块（M2 常驻语义向量脑 + M3 睡眠整理：自动归类 + Auto-Reflect 心智模型巩固）。
 *
 * 设计红线：
 * 1. 所有外部 API Key 只从环境变量或 0600 密钥文件读，配置文件永不存明文密钥；
 * 2. 服务端查询向量化带短超时与优雅降级——任何外部抖动自动退回纯 FTS，绝不阻塞检索；
 * 3. 自动巩固严守权限边界：新建心智模型只落所有者私有 `core` 层，共享/更新团队资产仍走 review 门；
 * 4. 所有外部调用支持注入 `fetchImpl`，可 100% 离线单测与基准评测。
 */

export const LOCAL_EMBED_MODEL = "local-bilingual-hash-v1";

// ---------------------------------------------------------------------------
// 中英双语概念词表（零依赖语义对齐：解决纯字面 FTS 跨词/跨语言断层）
// ---------------------------------------------------------------------------

const CONCEPT_GROUPS: readonly (readonly string[])[] = [
  ["deploy", "release", "rollout", "rollback", "symlink", "publish", "部署", "发版", "发布", "上线", "回滚", "切换"],
  ["memory", "knowledge", "note", "fact", "remember", "recall", "记忆", "知识", "沉淀", "回顾", "检索", "星图"],
  ["auth", "token", "key", "bearer", "secret", "login", "permission", "acl", "认证", "鉴权", "密钥", "权限", "令牌", "登录"],
  ["proxy", "socks", "gateway", "tunnel", "egress", "vpn", "clash", "mihomo", "代理", "网关", "出口", "白名单", "梯子"],
  ["database", "sqlite", "postgres", "sql", "schema", "migration", "fts", "vec", "数据库", "迁移", "索引", "表结构", "备份"],
  ["bug", "error", "fix", "crash", "rootcause", "incident", "timeout", "fail", "故障", "报错", "根因", "修复", "异常", "超时", "排障"],
  ["test", "e2e", "unit", "smoke", "verify", "assert", "check", "测试", "验证", "实证", "验收", "冒烟", "复验"],
  ["ops", "systemd", "service", "linux", "ssh", "nginx", "firewall", "vps", "运维", "服务器", "重启", "防火墙", "日志", "巡检"],
  ["ui", "panel", "canvas", "css", "layout", "mobile", "dark", "render", "界面", "面板", "前端", "样式", "暗色", "星云", "视觉"],
  ["loadout", "inject", "catalog", "budget", "prompt", "context", "配装", "注入", "目录", "预算", "上下文", "工作记忆"],
  ["evolution", "salience", "decay", "feedback", "reflect", "consolidate", "自进化", "显著性", "遗忘", "反馈", "巩固", "整理"],
  ["git", "commit", "push", "branch", "merge", "diff", "crlf", "lf", "提交", "推送", "分支", "合并", "换行符"],
  ["llm", "model", "embedding", "vector", "agent", "mcp", "tool", "模型", "向量", "语义", "智能体", "工具"],
  ["review", "approve", "reject", "draft", "inbox", "audit", "share", "审批", "审核", "草稿", "收件箱", "审计", "共享"],
  ["security", "pentest", "sandbox", "pii", "leak", "isolate", "安全", "渗透", "隔离", "脱敏", "泄露", "沙箱"],
  ["architecture", "design", "module", "pipeline", "sdk", "cli", "hub", "架构", "设计", "模块", "管线", "契约"],
  ["schedule", "cron", "timer", "daemon", "worker", "queue", "定时", "调度", "后台", "守护", "轮询", "异步"],
  ["payment", "checkout", "order", "billing", "invoice", "支付", "收银台", "账单", "订单", "结算"],
];

const TERM_TO_CONCEPTS = new Map<string, string[]>();
CONCEPT_GROUPS.forEach((group, idx) => {
  const tag = `$c${idx}`;
  for (const term of group) {
    const key = term.toLowerCase();
    const list = TERM_TO_CONCEPTS.get(key) ?? [];
    list.push(tag);
    TERM_TO_CONCEPTS.set(key, list);
  }
});

function fnv1a(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * 零依赖中英双语多尺度语义哈希向量（local-bilingual-hash-v1）。
 * 混合词元、英文 3-gram 词干容错、中文 1/2/3-gram 以及双语概念簇对齐，输出单位 L2 归一化向量。
 */
export function computeLocalEmbedding(text: string, dims: number): number[] {
  const vec = new Float64Array(dims);
  const norm = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (norm === "") {
    vec[0] = 1;
    return Array.from(vec);
  }

  const tf = new Map<string, number>();
  const bump = (feat: string, weight: number): void => {
    tf.set(feat, (tf.get(feat) ?? 0) + weight);
  };

  // 1) 英文/数字词元 + 3-gram + 概念对齐
  const latinWords = norm.match(/[a-z0-9][a-z0-9_-]{1,31}/g) ?? [];
  for (const word of latinWords) {
    bump(`w:${word}`, 2.2);
    const stem = word.replace(/(ing|ed|es|s|tion|ment)$/, "");
    if (stem.length >= 3 && stem !== word) bump(`w:${stem}`, 1.4);
    if (word.length >= 4 && word.length <= 16) {
      for (let i = 0; i <= word.length - 3; i++) {
        bump(`g:${word.slice(i, i + 3)}`, 0.55);
      }
    }
    const concepts = TERM_TO_CONCEPTS.get(word) ?? (stem !== word ? TERM_TO_CONCEPTS.get(stem) : undefined);
    if (concepts) for (const c of concepts) bump(c, 2.8);
  }

  // 2) 中文连续片断：1/2/3-gram + 双语概念对齐
  const cjkRuns = norm.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    const chars = [...run];
    for (let i = 0; i < chars.length; i++) {
      bump(`c1:${chars[i]!}`, 0.45);
      if (i + 1 < chars.length) {
        const bg = chars[i]! + chars[i + 1]!;
        bump(`c2:${bg}`, 2.4);
        const concepts = TERM_TO_CONCEPTS.get(bg);
        if (concepts) for (const c of concepts) bump(c, 2.8);
      }
      if (i + 2 < chars.length) {
        const tg = chars[i]! + chars[i + 1]! + chars[i + 2]!;
        bump(`c3:${tg}`, 1.8);
        const concepts = TERM_TO_CONCEPTS.get(tg);
        if (concepts) for (const c of concepts) bump(c, 2.8);
      }
    }
  }

  // 3) 符号投影（双哈希降低冲突）+ log-tf 阻尼
  for (const [feat, rawWeight] of tf) {
    const w = Math.log1p(rawWeight);
    const h1 = fnv1a(feat, 0x811c9dc5);
    const h2 = fnv1a(feat, 0x9e3779b1);
    const i1 = h1 % dims;
    const i2 = h2 % dims;
    const s1 = (h1 & 0x80000000) === 0 ? 1 : -1;
    const s2 = (h2 & 0x80000000) === 0 ? 1 : -1;
    vec[i1]! += s1 * w;
    vec[i2]! += s2 * w * 0.7;
  }

  let mag2 = 0;
  for (let i = 0; i < dims; i++) mag2 += vec[i]! * vec[i]!;
  const mag = Math.sqrt(mag2) || 1;
  const out = new Array<number>(dims);
  for (let i = 0; i < dims; i++) {
    out[i] = Math.round((vec[i]! / mag) * 1e6) / 1e6;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 密钥解析（绝不从 config 明文读取）
// ---------------------------------------------------------------------------

export function resolveSecret(opts: { apiKeyEnv?: string; apiKeyFile?: string }): string | undefined {
  if (opts.apiKeyEnv) {
    const fromEnv = process.env[opts.apiKeyEnv]?.trim();
    if (fromEnv) return fromEnv;
  }
  if (opts.apiKeyFile) {
    try {
      const fromFile = readFileSync(opts.apiKeyFile, "utf8").trim();
      if (fromFile) return fromFile;
    } catch {
      // 文件不存在或不可读时返回 undefined，由外层调用报清楚错误
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// M2：服务端向量化（支持 local & openai-compatible）
// ---------------------------------------------------------------------------

export async function embedText(
  cfg: EmbeddingConfig,
  text: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ model: string; vector: number[] }> {
  if (cfg.provider === "local") {
    return { model: LOCAL_EMBED_MODEL, vector: computeLocalEmbedding(text, cfg.dims) };
  }
  if (cfg.provider !== "openai" || !cfg.url || !cfg.model) {
    throw new Error("embedding provider is not configured for server-side vectorization");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiKey = resolveSecret(cfg);
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs ?? 2500;
  const rawBase = cfg.url.replace(/\/+$/, "");
  const endpoint = rawBase.endsWith("/embeddings") ? rawBase : `${rawBase}/embeddings`;
  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ model: cfg.model, input: text }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`embeddings endpoint ${res.status}: ${raw.slice(0, 200)}`);
  const parsed = JSON.parse(raw) as { data?: { embedding?: unknown }[] };
  const vec = parsed.data?.[0]?.embedding;
  if (!Array.isArray(vec) || vec.length !== cfg.dims || !vec.every((x) => typeof x === "number" && Number.isFinite(x))) {
    throw new Error(`embeddings endpoint returned invalid vector (expected dims=${cfg.dims})`);
  }
  return { model: cfg.model, vector: vec as number[] };
}

/** 查询侧服务端自动向量化：失败返回 undefined，调用方优雅降级为纯 FTS。 */
export async function embedQuerySafe(
  db: Db,
  cfg: EmbeddingConfig | undefined,
  query: string,
  fetchImpl?: typeof fetch,
): Promise<number[] | undefined> {
  if (!cfg?.provider) return undefined;
  if (!core.vecAvailable(db) || !core.vecTableExists(db)) return undefined;
  try {
    const out = await embedText(cfg, query, { fetchImpl, timeoutMs: cfg.timeoutMs ?? 2500 });
    return out.vector;
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", msg: "server-side query embedding failed, degrading to FTS", error: (err as Error).message })}\n`,
    );
    return undefined;
  }
}

interface AssetForEmbedRow {
  id: string;
  title: string;
  summary: string;
  tags: string;
  current_version: number;
  content: string;
}

/** 为单条活跃资产补算并写入现行版本的向量。 */
export async function embedAssetById(
  db: Db,
  cfg: EmbeddingConfig,
  assetId: string,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  if (!cfg.provider) return false;
  if (!core.ensureVec0(db, cfg.dims)) return false;

  const row = db
    .prepare(
      `SELECT a.id, a.title, a.summary, a.tags, a.current_version, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.id = ? AND a.status = 'active'`,
    )
    .get(assetId) as AssetForEmbedRow | undefined;
  if (!row) return false;

  const targetModel = cfg.provider === "local" ? LOCAL_EMBED_MODEL : (cfg.model ?? "");
  const existing = db
    .prepare("SELECT model, dims FROM embedding_chunk WHERE asset_id = ? AND version = ? LIMIT 1")
    .get(row.id, row.current_version) as { model: string; dims: number } | undefined;
  if (existing && existing.dims === cfg.dims && existing.model === targetModel) return false;

  let tagsText = "";
  try {
    const arr = JSON.parse(row.tags) as unknown;
    if (Array.isArray(arr)) tagsText = arr.join(" ");
  } catch {
    // ignore
  }
  const input = `${row.title}\n${tagsText}\n${row.summary}\n${row.content.slice(0, 6000)}`.trim();
  const { model, vector } = await embedText(cfg, input, {
    fetchImpl,
    timeoutMs: Math.max(cfg.timeoutMs ?? 2500, 15_000),
  });
  core.putEmbeddings(db, {
    asset_id: row.id,
    version: row.current_version,
    model,
    vectors: [vector],
  });
  return true;
}

/** 批量回填尚未向量化的活跃资产（现行版本缺向量或模型/维度变更）。 */
export async function backfillEmbeddings(
  db: Db,
  cfg: EmbeddingConfig,
  options: { limit?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ embedded: number; errors: string[] }> {
  if (!cfg.provider) return { embedded: 0, errors: [] };
  if (!core.ensureVec0(db, cfg.dims)) return { embedded: 0, errors: ["sqlite-vec unavailable"] };

  const limit = options.limit ?? 50;
  const targetModel = cfg.provider === "local" ? LOCAL_EMBED_MODEL : (cfg.model ?? "");
  const rows = db
    .prepare(
      `SELECT a.id
         FROM asset a
        WHERE a.status = 'active'
          AND (a.expires_at IS NULL OR a.expires_at > ?)
          AND NOT EXISTS (
            SELECT 1 FROM embedding_chunk ec
             WHERE ec.asset_id = a.id AND ec.version = a.current_version AND ec.dims = ? AND ec.model = ?
          )
        ORDER BY a.updated_at DESC, a.id ASC
        LIMIT CAST(? AS INTEGER)`,
    )
    .all(core.nowIso(), cfg.dims, targetModel, limit) as unknown as { id: string }[];

  let embedded = 0;
  const errors: string[] = [];
  for (const r of rows) {
    try {
      const wrote = await embedAssetById(db, cfg, r.id, options.fetchImpl);
      if (wrote) embedded++;
    } catch (err) {
      errors.push(`embed ${r.id}: ${(err as Error).message.slice(0, 160)}`);
    }
  }
  return { embedded, errors };
}

// ---------------------------------------------------------------------------
// M3：LLM Chat 客户端 + 自动归类标签 + Auto-Reflect 主题巩固
// ---------------------------------------------------------------------------

async function callLlmJson(
  llm: CognitiveLlmConfig,
  system: string,
  user: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const apiKey = resolveSecret(llm);
  const rawBase = llm.url.replace(/\/+$/, "");
  const endpoint = rawBase.endsWith("/chat/completions") ? rawBase : `${rawBase}/chat/completions`;
  const res = await fetchImpl(endpoint, {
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
      temperature: 0.1,
    }),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 45_000),
  });
  const bodyText = await res.text();
  if (!res.ok) throw new Error(`llm endpoint ${res.status}: ${bodyText.slice(0, 200)}`);
  const parsed = JSON.parse(bodyText) as { choices?: { message?: { content?: string } }[] };
  const raw = parsed.choices?.[0]?.message?.content;
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("llm returned empty text");
  let cleaned = raw.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?```\s*$/, "");
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("llm reply contains no JSON object");
  return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
}

const HEURISTIC_TAG_RULES: readonly { tag: string; re: RegExp }[] = [
  { tag: "cinlan-knowledge", re: /cinlan-knowledge|记忆中枢|星澜记忆|knowledge-hub|knowledge-panel|memory\.cinlan/i },
  { tag: "cinlan-keygen", re: /cinlan-keygen|keygen|zkky|发卡/i },
  { tag: "deploy", re: /deploy|release|symlink|发版|发布|上线|回滚/i },
  { tag: "ops", re: /systemd|firewall|vps|165\.154|ssh|nginx|backup|运维|服务器|备份/i },
  { tag: "security", re: /security|pentest|sandbox|pii|auth|token|密钥|权限|安全|渗透|隔离/i },
  { tag: "architecture", re: /architecture|design|schema|migration|monorepo|架构|设计|迁移|契约/i },
  { tag: "audit", re: /audit|sop|rule|sync-rules|合规|审计|规矩|规范/i },
  { tag: "network", re: /proxy|socks|clash|mihomo|flclash|代理|网关|白名单/i },
  { tag: "ui", re: /panel|canvas|css|nebula|mobius|星图|面板|前端|样式/i },
];

function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const t = item.trim().toLowerCase().slice(0, 32);
    if (!t || t === "未分类" || t === "uncategorized" || out.includes(t)) continue;
    out.push(t);
    if (out.length >= 2) break;
  }
  return out;
}

/** 无 LLM 时的零依赖主题推断（优先匹配团队既有主题，再匹配通用工程规则）。 */
export function inferHeuristicTags(title: string, content: string, existingTopics: string[]): string[] {
  const hay = `${title}\n${content.slice(0, 2000)}`.toLowerCase();
  const matched: string[] = [];
  for (const topic of existingTopics) {
    if (topic.length >= 2 && hay.includes(topic.toLowerCase())) {
      matched.push(topic);
      if (matched.length >= 2) return matched;
    }
  }
  for (const rule of HEURISTIC_TAG_RULES) {
    if (rule.re.test(hay) && !matched.includes(rule.tag)) {
      matched.push(rule.tag);
      if (matched.length >= 2) return matched;
    }
  }
  return matched.length > 0 ? matched : ["general"];
}

interface UntaggedAssetRow {
  id: string;
  team_id: string;
  owner_user_id: string;
  visibility: string;
  title: string;
  content: string;
  current_version: number;
}

/** M3a：为所有无标签活跃记忆自动归类 1-2 个主题标签，消灭「未分类」。 */
export async function autoTagUntaggedAssets(
  db: Db,
  actor: User,
  cfg: CognitiveConfig | undefined,
  options: { limit?: number; dryRun?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<{ tagged: { asset_id: string; tags: string[] }[]; errors: string[] }> {
  const limit = options.limit ?? 20;
  const rows = db
    .prepare(
      `SELECT a.id, a.team_id, a.owner_user_id, a.visibility, a.title, a.current_version, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.status = 'active'
          AND a.type = 'memory'
          AND (a.tags = '[]' OR a.tags = '')
          AND (a.expires_at IS NULL OR a.expires_at > ?)
        ORDER BY a.updated_at DESC, a.id ASC
        LIMIT CAST(? AS INTEGER)`,
    )
    .all(core.nowIso(), limit) as unknown as UntaggedAssetRow[];

  if (rows.length === 0) return { tagged: [], errors: [] };

  // 缓存每个团队既有主题标签（按频次排序），让分类自然收敛到团队已有星云
  const topicCache = new Map<string, string[]>();
  const getTeamTopics = (teamId: string): string[] => {
    const cached = topicCache.get(teamId);
    if (cached) return cached;
    const tagRows = db
      .prepare("SELECT tags FROM asset WHERE team_id = ? AND status = 'active' AND tags != '[]'")
      .all(teamId) as unknown as { tags: string }[];
    const counts = new Map<string, number>();
    for (const r of tagRows) {
      try {
        for (const t of JSON.parse(r.tags) as string[]) {
          if (typeof t === "string" && t.trim()) counts.set(t, (counts.get(t) ?? 0) + 1);
        }
      } catch {
        // ignore
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
    topicCache.set(teamId, sorted);
    return sorted;
  };

  const tagged: { asset_id: string; tags: string[] }[] = [];
  const errors: string[] = [];

  for (const row of rows) {
    const existingTopics = getTeamTopics(row.team_id);
    let picked: string[] = [];
    if (cfg?.llm) {
      try {
        const json = await callLlmJson(
          cfg.llm,
          [
            "你是知识库主题归类器。给一条记忆分配 1 到 2 个简短主题标签（优先复用已有团队主题）。",
            "只输出合法 JSON，格式：{\"tags\":[\"topic1\"]}。不要输出 markdown 代码块，不要输出「未分类」。",
          ].join("\n"),
          [
            `已有团队主题：${existingTopics.slice(0, 20).join(", ") || "无"}`,
            `标题：${row.title}`,
            `正文片段：${row.content.slice(0, 800)}`,
          ].join("\n"),
          options.fetchImpl,
        );
        picked = sanitizeTags(json["tags"]);
      } catch (err) {
        errors.push(`auto-tag llm ${row.id}: ${(err as Error).message.slice(0, 140)}`);
      }
    }
    if (picked.length === 0) {
      picked = inferHeuristicTags(row.title, row.content, existingTopics);
    }

    if (options.dryRun === true) {
      tagged.push({ asset_id: row.id, tags: picked });
      continue;
    }

    try {
      const asset = core.reloadAsset(db, row.id);
      const principal: Principal = { user: { id: asset.visibility === "private" ? asset.owner_user_id : actor.id } };
      // 尊重团队 review_mode：review_mode='all' 的共享资产走 updateThroughGate 审批门，不强行越权直写
      const out = core.updateThroughGate(db, principal, asset, {
        base_version: asset.current_version,
        tags: picked,
        change_note: "evolution/auto-tag",
      });
      if (out.applied) {
        core.writeAudit(db, {
          action: "evolution/auto-tag",
          actor_user_id: principal.user.id,
          target_type: "asset",
          target_id: asset.id,
          detail: { tags: picked, via: cfg?.llm ? "llm" : "heuristic" },
        });
        tagged.push({ asset_id: asset.id, tags: picked });
      }
    } catch (err) {
      errors.push(`auto-tag apply ${row.id}: ${(err as Error).message.slice(0, 140)}`);
    }
  }

  return { tagged, errors };
}

interface AtomClusterRow {
  id: string;
  team_id: string;
  owner_user_id: string;
  title: string;
  summary: string;
  tags: string;
  updated_at: string;
  content: string;
}

export interface ReflectTopicOutcome {
  team_id: string;
  topic: string;
  asset_id: string | null;
  action: "created" | "updated" | "pending_review" | "dry_run";
  review_id?: string | null;
}

/** M3b：睡眠巩固（Auto-Reflect）——把同主题下密集的 atom 碎片蒸馏为常青 `core` 心智模型。 */
export async function autoReflectTopics(
  db: Db,
  cfg: CognitiveConfig | undefined,
  options: { limit?: number; dryRun?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<{ reflected: ReflectTopicOutcome[]; errors: string[] }> {
  if (!cfg?.llm) return { reflected: [], errors: [] };

  const minAtoms = cfg.minAtomsPerTopic ?? 5;
  const maxTopics = options.limit ?? 5;
  const rows = db
    .prepare(
      `SELECT a.id, a.team_id, a.owner_user_id, a.title, a.summary, a.tags, a.updated_at, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.status = 'active'
          AND a.type = 'memory'
          AND (a.layer = 'atom' OR a.layer IS NULL)
          AND (a.expires_at IS NULL OR a.expires_at > ?)
        ORDER BY a.updated_at DESC, a.id ASC`,
    )
    .all(core.nowIso()) as unknown as AtomClusterRow[];

  // 按 (team_id, owner_user_id, primary_topic) 聚类
  const clusters = new Map<string, { team_id: string; owner_user_id: string; topic: string; items: AtomClusterRow[] }>();
  for (const r of rows) {
    let tags: string[] = [];
    try {
      tags = JSON.parse(r.tags) as string[];
    } catch {
      tags = [];
    }
    const primary = tags.find((t) => t && t !== "mental-model");
    if (!primary) continue;
    const key = `${r.team_id}::${r.owner_user_id}::${primary}`;
    const bucket = clusters.get(key) ?? { team_id: r.team_id, owner_user_id: r.owner_user_id, topic: primary, items: [] };
    bucket.items.push(r);
    clusters.set(key, bucket);
  }

  const eligible = [...clusters.values()]
    .filter((c) => c.items.length >= minAtoms)
    .sort((a, b) => b.items.length - a.items.length || a.topic.localeCompare(b.topic))
    .slice(0, maxTopics);

  const reflected: ReflectTopicOutcome[] = [];
  const errors: string[] = [];

  for (const cluster of eligible) {
    const modelTitle = `心智模型 · ${cluster.topic}`;
    const existingRow = db
      .prepare(
        `SELECT a.id, a.current_version, a.updated_at, v.content
           FROM asset a
           JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
          WHERE a.team_id = ? AND a.owner_user_id = ? AND a.type = 'memory'
            AND a.layer = 'core' AND a.status = 'active' AND a.title = ?
          LIMIT 1`,
      )
      .get(cluster.team_id, cluster.owner_user_id, modelTitle) as
      | { id: string; current_version: number; updated_at: string; content: string }
      | undefined;

    // 已有心智模型且比本主题所有碎片都新 → 无需重复蒸馏
    const newestAtomAt = cluster.items[0]!.updated_at;
    if (existingRow && existingRow.updated_at >= newestAtomAt) continue;

    const atomExcerpt = cluster.items
      .slice(0, 12)
      .map((item, idx) => `${idx + 1}. [${item.title}] (${item.updated_at.slice(0, 10)})\n   ${item.content.slice(0, 400)}`)
      .join("\n\n");

    try {
      const json = await callLlmJson(
        cfg.llm,
        [
          "你是记忆中枢的睡眠巩固引擎。把同一主题的多条零散记忆碎片蒸馏成一份精炼、结构化、可直接注入工作记忆的常青心智模型（core 层）。",
          "保留关键事实、约束、红线和验证方式；剔除重复与陈旧措辞；若发现明显矛盾，写进 contradictions 字段并在正文标注。",
          "只输出合法 JSON：{\"summary\":\"80字内摘要\",\"content\":\"Markdown 正文（建议 400-1400 字）\",\"contradictions\":[\"...\"]}。",
        ].join("\n"),
        [
          `主题：${cluster.topic}`,
          existingRow ? `既有心智模型（v${existingRow.current_version}）：\n${existingRow.content.slice(0, 1800)}` : "（尚无既有心智模型，首次创建）",
          "",
          `本主题活跃碎片（共 ${cluster.items.length} 条，展示最新 ${Math.min(12, cluster.items.length)} 条）：`,
          atomExcerpt,
        ].join("\n"),
        options.fetchImpl,
      );

      const content = typeof json["content"] === "string" ? json["content"].trim() : "";
      const summary = typeof json["summary"] === "string" ? json["summary"].trim().slice(0, 280) : "";
      const contradictions = Array.isArray(json["contradictions"]) ? json["contradictions"].filter((x): x is string => typeof x === "string") : [];
      if (content === "") {
        errors.push(`auto-reflect ${cluster.topic}: llm returned empty content`);
        continue;
      }

      if (options.dryRun === true) {
        reflected.push({ team_id: cluster.team_id, topic: cluster.topic, asset_id: existingRow?.id ?? null, action: "dry_run" });
        continue;
      }

      const ownerPrincipal: Principal = { user: { id: cluster.owner_user_id } };
      if (!existingRow) {
        const created = core.createAsset(db, ownerPrincipal, cluster.team_id, {
          type: "memory",
          title: modelTitle,
          summary,
          content,
          tags: [cluster.topic, "mental-model"],
          layer: "core",
        });
        core.writeAudit(db, {
          action: "evolution/auto-reflect",
          actor_user_id: cluster.owner_user_id,
          target_type: "asset",
          target_id: created.asset.id,
          detail: { topic: cluster.topic, atoms: cluster.items.length, action: "created", contradictions: contradictions.length },
        });
        reflected.push({ team_id: cluster.team_id, topic: cluster.topic, asset_id: created.asset.id, action: "created", review_id: null });
      } else {
        const asset = core.reloadAsset(db, existingRow.id);
        const out = core.updateThroughGate(db, ownerPrincipal, asset, {
          base_version: asset.current_version,
          summary,
          content,
          change_note: `evolution/auto-reflect (${cluster.items.length} atoms)`,
        });
        core.writeAudit(db, {
          action: "evolution/auto-reflect",
          actor_user_id: cluster.owner_user_id,
          target_type: "asset",
          target_id: asset.id,
          detail: {
            topic: cluster.topic,
            atoms: cluster.items.length,
            action: out.applied ? "updated" : "pending_review",
            review_id: out.review?.id ?? null,
            contradictions: contradictions.length,
          },
        });
        reflected.push({
          team_id: cluster.team_id,
          topic: cluster.topic,
          asset_id: asset.id,
          action: out.applied ? "updated" : "pending_review",
          review_id: out.review?.id ?? null,
        });
      }
    } catch (err) {
      errors.push(`auto-reflect ${cluster.topic}: ${(err as Error).message.slice(0, 160)}`);
    }
  }

  return { reflected, errors };
}

export interface ConsolidateOptions {
  embed?: boolean;
  autoTag?: boolean;
  autoReflect?: boolean;
  limit?: number;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
}

export interface ConsolidateResult {
  embedded: number;
  tagged: { asset_id: string; tags: string[] }[];
  reflected: ReflectTopicOutcome[];
  errors: string[];
}

/** 认知睡眠整理总入口（SA 手动触发 `evolution/consolidate` 或 hub 定时器）。 */
export async function runConsolidation(
  db: Db,
  config: HubConfig,
  actor: User,
  options: ConsolidateOptions = {},
): Promise<ConsolidateResult> {
  const errors: string[] = [];
  let embedded = 0;
  let tagged: { asset_id: string; tags: string[] }[] = [];
  let reflected: ReflectTopicOutcome[] = [];

  const doEmbed = options.embed ?? (config.embedding?.provider !== undefined);
  const doTag = options.autoTag ?? (config.cognitive?.autoTag === true);
  const doReflect = options.autoReflect ?? (config.cognitive?.autoReflect === true);

  if (doTag) {
    const tagOut = await autoTagUntaggedAssets(db, actor, config.cognitive, {
      limit: options.limit ?? 20,
      dryRun: options.dryRun,
      fetchImpl: options.fetchImpl,
    });
    tagged = tagOut.tagged;
    errors.push(...tagOut.errors);
  }

  if (doReflect) {
    const reflectOut = await autoReflectTopics(db, config.cognitive, {
      limit: Math.min(options.limit ?? 5, 10),
      dryRun: options.dryRun,
      fetchImpl: options.fetchImpl,
    });
    reflected = reflectOut.reflected;
    errors.push(...reflectOut.errors);
  }

  if (doEmbed && config.embedding?.provider && options.dryRun !== true) {
    const embOut = await backfillEmbeddings(db, config.embedding, {
      limit: options.limit ?? 50,
      fetchImpl: options.fetchImpl,
    });
    embedded = embOut.embedded;
    errors.push(...embOut.errors);
  }

  // 如果启用了自动配装且整理产出了新 core 或新标签，顺手刷新受影响的自动工作记忆
  if (config.evolution?.autoLoadout === true && options.dryRun !== true && (tagged.length > 0 || reflected.length > 0)) {
    core.autoScheduleLoadouts(db, {
      autoBudgetChars: config.evolution.autoBudgetChars,
      autoInjectMax: config.evolution.autoInjectMax,
      autoCatalogMax: config.evolution.autoCatalogMax,
    });
  }

  return { embedded, tagged, reflected, errors };
}

/** 写后轻钩子：当启用了服务端向量化时，后台异步为新建/更新资产补算向量（不阻塞 HTTP 返回）。 */
export function schedulePostWriteEmbed(db: Db, config: HubConfig | undefined, assetId: string): void {
  if (!config?.embedding?.provider) return;
  const emb = config.embedding;
  void embedAssetById(db, emb, assetId).catch((err) => {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", msg: "post-write embed failed", asset_id: assetId, error: (err as Error).message })}\n`,
    );
  });
}

/** 写后自动工作记忆刷新：仅在 config.evolution.autoLoadout === true 时同步刷新受影响的 Agent。 */
export function refreshAutoLoadoutIfEnabled(
  db: Db,
  config: HubConfig | undefined,
  scope: { teamId?: string; ownerUserId?: string; agentIds?: string[] },
): void {
  if (config?.evolution?.autoLoadout !== true) return;
  try {
    core.autoScheduleLoadouts(db, {
      autoBudgetChars: config.evolution.autoBudgetChars,
      autoInjectMax: config.evolution.autoInjectMax,
      autoCatalogMax: config.evolution.autoCatalogMax,
      teamId: scope.teamId,
      ownerUserId: scope.ownerUserId,
      agentIds: scope.agentIds,
    });
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", msg: "auto-loadout refresh failed", error: (err as Error).message })}\n`,
    );
  }
}
