import { readFileSync } from "node:fs";
import type { AskCitation, AssetLink, ExtractedCandidate, MemoryLayer, User } from "@cinlan/knowledge-sdk";
import * as core from "@cinlan/knowledge-core";
import type { Db, Principal } from "@cinlan/knowledge-core";
import type { CognitiveConfig, CognitiveLlmConfig, EmbeddingConfig, HubConfig } from "./config.js";
import { dispatchWebhook } from "./notify.js";
import { distillSkillsFromExperiences, refreshLivingPages } from "./brain.js";
import { runDreamCycle } from "./dreaming.js";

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
  ["memory", "knowledge", "note", "fact", "remember", "recall", "记忆", "知识", "沉淀", "回顾"],
  ["auth", "token", "key", "bearer", "secret", "login", "timingsafeequal", "认证", "鉴权", "密钥", "令牌", "登录", "校验"],
  ["permission", "acl", "rbac", "role", "admin", "权限", "角色", "隔离"],
  ["proxy", "socks", "socks5h", "tunnel", "egress", "allowlist", "ipset", "代理", "出口", "白名单", "隧道"],
  ["gateway", "ingress", "nginx", "upstream", "网关", "入口"],
  ["database", "sqlite", "postgres", "sql", "schema", "migration", "数据库", "迁移", "表结构"],
  ["backup", "vacuum", "snapshot", "restore", "wal", "备份", "快照", "恢复"],
  ["firewall", "firewalld", "iptables", "reload", "guardrail", "防火墙", "重载", "红线"],
  ["bug", "error", "fix", "crash", "rootcause", "incident", "timeout", "fail", "故障", "报错", "根因", "修复", "异常", "超时", "排障"],
  ["test", "e2e", "unit", "smoke", "verify", "assert", "check", "测试", "验证", "实证", "验收", "冒烟", "复验"],
  ["ops", "systemd", "service", "linux", "ssh", "vps", "运维", "服务器", "重启", "巡检"],
  ["ui", "panel", "canvas", "css", "layout", "mobile", "dark", "render", "界面", "面板", "前端", "样式", "暗色", "布局"],
  ["galaxy", "spiral", "nebula", "cosmos", "mobius", "star", "星云", "轨道", "星图", "莫比乌斯", "视觉"],
  ["loadout", "inject", "catalog", "budget", "downgrade", "prompt", "context", "配装", "注入", "目录", "预算", "超限", "降级", "上下文", "工作记忆"],
  ["evolution", "salience", "decay", "feedback", "reflect", "consolidate", "自进化", "显著性", "遗忘", "反馈", "巩固", "整理"],
  ["git", "commit", "push", "branch", "merge", "diff", "提交", "推送", "分支", "合并"],
  ["crlf", "lf", "eol", "line", "endings", "换行", "换行符", "规范"],
  ["vector", "embedding", "semantic", "hybrid", "rrf", "cosine", "rerank", "lexical", "bm25", "向量", "语义", "检索", "混合", "重排"],
  ["llm", "model", "agent", "mcp", "tool", "模型", "智能体", "工具"],
  ["audit", "trail", "append-only", "mutating", "rpc", "审计", "留痕", "流水", "日志"],
  ["review", "approve", "reject", "draft", "inbox", "share", "审批", "审核", "草稿", "收件箱", "共享"],
  ["security", "pentest", "sandbox", "pii", "leak", "isolate", "安全", "渗透", "脱敏", "泄露", "沙箱"],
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
// M2：服务端向量化（支持 local & openai-compatible、自动 dimensions 协商、多段分块）
// ---------------------------------------------------------------------------

const CHUNK_MAX_CHARS = 1200;
const CHUNK_OVERLAP_CHARS = 160;
const CHUNK_MAX_COUNT = 12;

/**
 * Markdown 感知分块器：
 * - 短资产（≤1400 字）保持单块，零额外开销；
 * - 长 SOP / 架构文档按标题与段落切分，每块带标题+小节面包屑前缀与 160 字重叠，最多 12 块，彻底消除 6000 字硬截断。
 */
export function chunkAssetForEmbedding(title: string, summary: string, tagsText: string, content: string): string[] {
  const header = [title.trim(), tagsText.trim(), summary.trim()].filter(Boolean).join("\n");
  const body = content.trim();
  if (!body) return [header || title || "empty"];
  if (header.length + body.length <= 1400) {
    return [`${header}\n${body}`.trim()];
  }

  // 先按 Markdown 二/三级标题切小节
  const lines = body.split(/\r?\n/);
  const sections: { heading: string; text: string }[] = [];
  let curHeading = "";
  let buf: string[] = [];
  const flushSection = () => {
    const joined = buf.join("\n").trim();
    if (joined) sections.push({ heading: curHeading, text: joined });
    buf = [];
  };
  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line)) {
      flushSection();
      curHeading = line.replace(/^#{1,3}\s+/, "").trim().slice(0, 80);
    } else {
      buf.push(line);
    }
  }
  flushSection();

  const chunks: string[] = [];
  for (const sec of sections) {
    const prefix = [title.trim(), sec.heading ? `## ${sec.heading}` : "", chunks.length === 0 ? tagsText.trim() : ""]
      .filter(Boolean)
      .join("\n");
    const budget = Math.max(400, CHUNK_MAX_CHARS - prefix.length - 2);
    if (sec.text.length <= budget) {
      chunks.push(`${prefix}\n${sec.text}`.trim());
    } else {
      let start = 0;
      while (start < sec.text.length && chunks.length < CHUNK_MAX_COUNT) {
        const end = Math.min(sec.text.length, start + budget);
        let slice = sec.text.slice(start, end);
        // 尽量在换行或句末对齐断点
        if (end < sec.text.length) {
          const nl = slice.lastIndexOf("\n");
          const punc = Math.max(slice.lastIndexOf("。"), slice.lastIndexOf(". "));
          const cut = Math.max(nl, punc);
          if (cut > budget * 0.55) slice = slice.slice(0, cut + 1);
        }
        chunks.push(`${prefix}\n${slice.trim()}`.trim());
        const step = Math.max(200, slice.length - CHUNK_OVERLAP_CHARS);
        start += step;
      }
    }
    if (chunks.length >= CHUNK_MAX_COUNT) break;
  }
  return chunks.length > 0 ? chunks.slice(0, CHUNK_MAX_COUNT) : [`${header}\n${body.slice(0, CHUNK_MAX_CHARS)}`.trim()];
}

export async function embedTexts(
  cfg: EmbeddingConfig,
  texts: string[],
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; allowAnyDims?: boolean } = {},
): Promise<{ model: string; vectors: number[][] }> {
  if (texts.length === 0) return { model: cfg.provider === "local" ? LOCAL_EMBED_MODEL : (cfg.model ?? ""), vectors: [] };
  if (cfg.provider === "local") {
    return { model: LOCAL_EMBED_MODEL, vectors: texts.map((t) => computeLocalEmbedding(t, cfg.dims)) };
  }
  if (cfg.provider !== "openai" || !cfg.url || !cfg.model) {
    throw new Error("embedding provider is not configured for server-side vectorization");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiKey = resolveSecret(cfg);
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs ?? 2500;
  const rawBase = cfg.url.replace(/\/+$/, "");
  const endpoint = rawBase.endsWith("/embeddings") ? rawBase : `${rawBase}/embeddings`;

  const callOnce = async (withDimensions: boolean): Promise<{ ok: boolean; status: number; raw: string }> => {
    const payload: Record<string, unknown> = {
      model: cfg.model,
      input: texts.length === 1 ? texts[0]! : texts,
      ...(withDimensions ? { dimensions: cfg.dims } : {}),
    };
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: res.ok, status: res.status, raw: await res.text() };
  };

  // 先尝试携带 dimensions（支持 OpenAI / Gemini Matryoshka 降维）；若上游不支持该参数则自动回退不带 dimensions 重试一次。
  let attempt = await callOnce(true);
  if (!attempt.ok && (attempt.status === 400 || attempt.status === 422) && /dimension/i.test(attempt.raw)) {
    attempt = await callOnce(false);
  }
  if (!attempt.ok) {
    const openRouterHint =
      /openrouter\.ai/i.test(endpoint) && !cfg.model.includes("/")
        ? "（提示：OpenRouter 模型名须带厂商前缀，例如 baai/bge-m3 或 google/gemini-embedding-001）"
        : "";
    throw new Error(`embeddings endpoint ${attempt.status}: ${attempt.raw.slice(0, 200)}${openRouterHint}`);
  }

  const parsed = JSON.parse(attempt.raw) as { data?: { index?: number; embedding?: unknown }[] };
  const items = Array.isArray(parsed.data) ? [...parsed.data] : [];
  items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (items.length !== texts.length) {
    throw new Error(`embeddings endpoint returned ${items.length} vectors for ${texts.length} inputs`);
  }
  const vectors: number[][] = [];
  for (const item of items) {
    const vec = item.embedding;
    if (!Array.isArray(vec) || vec.length === 0 || !vec.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new Error("embeddings endpoint returned non-numeric vector");
    }
    if (!opts.allowAnyDims && vec.length !== cfg.dims) {
      throw new Error(
        `embeddings endpoint returned ${vec.length} dims (expected dims=${cfg.dims}); 请在控制台测试端点并保存以自动对齐维度并重建索引`,
      );
    }
    vectors.push(vec as number[]);
  }
  return { model: cfg.model, vectors };
}

export async function embedText(
  cfg: EmbeddingConfig,
  text: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; allowAnyDims?: boolean } = {},
): Promise<{ model: string; vector: number[] }> {
  const { model, vectors } = await embedTexts(cfg, [text], opts);
  return { model, vector: vectors[0]! };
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
  const tableDims = core.getVecDims(db);
  if (tableDims !== null && tableDims !== cfg.dims) return undefined;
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

/** 为单条活跃资产补算并写入现行版本的多分块向量。 */
export async function embedAssetById(
  db: Db,
  cfg: EmbeddingConfig,
  assetId: string,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  if (!cfg.provider) return false;
  const tableDims = core.getVecDims(db);
  if (tableDims !== null && tableDims !== cfg.dims) {
    core.rebuildVec0(db, cfg.dims);
  } else if (!core.ensureVec0(db, cfg.dims)) {
    return false;
  }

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
  const chunks = chunkAssetForEmbedding(row.title, row.summary, tagsText, row.content);
  const { model, vectors } = await embedTexts(cfg, chunks, {
    fetchImpl,
    timeoutMs: Math.max(cfg.timeoutMs ?? 2500, 20_000),
  });
  core.putEmbeddings(db, {
    asset_id: row.id,
    version: row.current_version,
    model,
    vectors,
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
  const tableDims = core.getVecDims(db);
  if (tableDims !== null && tableDims !== cfg.dims) {
    core.rebuildVec0(db, cfg.dims);
  } else if (!core.ensureVec0(db, cfg.dims)) {
    return { embedded: 0, errors: ["sqlite-vec unavailable"] };
  }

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
  // 并发 4 路加速远端向量回填（本地哈希几乎瞬时），单条失败自动退避重试 1 次防止瞬时限速中断
  const concurrency = cfg.provider === "openai" ? 4 : 1;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < rows.length) {
      const idx = cursor++;
      const r = rows[idx]!;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const wrote = await embedAssetById(db, cfg, r.id, options.fetchImpl);
          if (wrote) embedded++;
          break;
        } catch (err) {
          const msg = (err as Error).message;
          const retryable = attempt === 0 && /429|timeout|aborted|ECONNRESET|50[0234]/i.test(msg);
          if (retryable) {
            await new Promise((res) => setTimeout(res, 1200));
            continue;
          }
          errors.push(`embed ${r.id}: ${msg.slice(0, 160)}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => worker()));
  return { embedded, errors };
}

// ---------------------------------------------------------------------------
// M3：LLM Chat 客户端 + 自动归类标签 + Auto-Reflect 主题巩固
// ---------------------------------------------------------------------------

/**
 * 容错解析大模型输出的 JSON 对象：
 * 1. 剥离 Markdown 代码围栏与前后推理闲话；
 * 2. 修复慢思考模型常见的 JSON 字符串内未转义原始换行符 / 制表符 / 控制字符（彻底根治
 *    `Bad control character in string literal in JSON` 线上故障）；
 * 3. 安全剔除字符串字面量之外的尾逗号（trailing comma）。
 */
export function parseLlmJsonObject(raw: string): Record<string, unknown> {
  let cleaned = raw.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?```\s*$/, "").trim();
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("llm reply contains no JSON object");
  }
  const slice = cleaned.slice(start, end + 1);
  try {
    const direct = JSON.parse(slice) as unknown;
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // 进入状态机修复路径
  }

  // 第一步：转义字符串字面量内部的原始控制字符（\n / \r / \t / 0x00..0x1f）
  let escapedCtrl = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i]!;
    const code = ch.charCodeAt(0);
    if (inStr) {
      if (esc) {
        escapedCtrl += ch;
        esc = false;
        continue;
      }
      if (ch === "\\") {
        escapedCtrl += ch;
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = false;
        escapedCtrl += ch;
        continue;
      }
      if (ch === "\n") {
        escapedCtrl += "\\n";
        continue;
      }
      if (ch === "\r") {
        escapedCtrl += "\\r";
        continue;
      }
      if (ch === "\t") {
        escapedCtrl += "\\t";
        continue;
      }
      if (code < 0x20) {
        escapedCtrl += `\\u${code.toString(16).padStart(4, "0")}`;
        continue;
      }
      escapedCtrl += ch;
    } else {
      if (ch === '"') inStr = true;
      escapedCtrl += ch;
    }
  }

  // 第二步：剔除字符串外部紧贴 `}` 或 `]` 的尾逗号
  let repaired = "";
  inStr = false;
  esc = false;
  for (let i = 0; i < escapedCtrl.length; i++) {
    const ch = escapedCtrl[i]!;
    if (inStr) {
      repaired += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      repaired += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < escapedCtrl.length && /\s/.test(escapedCtrl[j]!)) j++;
      if (escapedCtrl[j] === "}" || escapedCtrl[j] === "]") {
        continue;
      }
    }
    repaired += ch;
  }

  try {
    const parsed = JSON.parse(repaired) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("llm reply JSON root is not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    // 第三步兜底：修复中文散文里未转义的裸 ASCII 双引号（如 "排查 "502" 超时"）
    let quoteFixed = "";
    let inS = false;
    let isEsc = false;
    for (let i = 0; i < repaired.length; i++) {
      const ch = repaired[i]!;
      if (!inS) {
        if (ch === '"') inS = true;
        quoteFixed += ch;
        continue;
      }
      if (isEsc) {
        quoteFixed += ch;
        isEsc = false;
        continue;
      }
      if (ch === "\\") {
        quoteFixed += ch;
        isEsc = true;
        continue;
      }
      if (ch === '"') {
        let j = i + 1;
        while (j < repaired.length && /\s/.test(repaired[j]!)) j++;
        const next = repaired[j];
        if (next === ":" || next === "," || next === "}" || next === "]" || next === undefined) {
          inS = false;
          quoteFixed += ch;
        } else {
          quoteFixed += '\\"';
        }
        continue;
      }
      quoteFixed += ch;
    }
    const parsed = JSON.parse(quoteFixed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("llm reply JSON root is not an object");
    }
    return parsed as Record<string, unknown>;
  }
}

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
  return parseLlmJsonObject(raw);
}

const HEURISTIC_TAG_RULES: readonly { tag: string; re: RegExp }[] = [
  { tag: "cinlan-knowledge", re: /cinlan-knowledge|记忆中枢|星澜记忆|knowledge-hub|knowledge-panel/i },
  { tag: "cinlan-keygen", re: /cinlan-keygen|keygen|zkky|发卡/i },
  { tag: "deploy", re: /deploy|release|symlink|发版|发布|上线|回滚/i },
  { tag: "ops", re: /systemd|firewall|vps|ssh|nginx|backup|运维|服务器|备份/i },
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

    // 演练预览（dryRun）直接秒级返回待蒸馏清单，无需空耗 60s 让 LLM 写长文再丢弃
    if (options.dryRun === true) {
      reflected.push({ team_id: cluster.team_id, topic: cluster.topic, asset_id: existingRow?.id ?? null, action: "dry_run" });
      continue;
    }

    const atomExcerpt = cluster.items
      .slice(0, 10)
      .map((item, idx) => `${idx + 1}. [${item.title}] (${item.updated_at.slice(0, 10)})\n   ${item.content.slice(0, 320)}`)
      .join("\n\n");

    try {
      // 心智模型蒸馏需要长文本推理（如思考型模型），超时下限自动放宽到 90s 防止中途被截断
      const reflectLlm: CognitiveLlmConfig = {
        ...cfg.llm,
        timeoutMs: Math.max(cfg.llm.timeoutMs ?? 45_000, 90_000),
      };
      const json = await callLlmJson(
        reflectLlm,
        [
          "你是记忆中枢的睡眠巩固引擎。把同一主题的多条零散记忆碎片蒸馏成一份精炼、结构化、可直接注入工作记忆的常青心智模型（core 层）。",
          "保留关键事实、约束、红线和验证方式；剔除重复与陈旧措辞；若发现明显矛盾，写进 contradictions 字段并在正文标注。",
          "只输出合法 JSON：{\"summary\":\"80字内摘要\",\"content\":\"Markdown 正文（建议 400-1200 字）\",\"contradictions\":[\"...\"]}。",
        ].join("\n"),
        [
          `主题：${cluster.topic}`,
          existingRow ? `既有心智模型（v${existingRow.current_version}）：\n${existingRow.content.slice(0, 1400)}` : "（尚无既有心智模型，首次创建）",
          "",
          `本主题活跃碎片（共 ${cluster.items.length} 条，展示最新 ${Math.min(10, cluster.items.length)} 条）：`,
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
        for (const item of cluster.items) {
          core.upsertAutoLink(db, {
            teamId: cluster.team_id,
            fromAssetId: created.asset.id,
            toAssetId: item.id,
            relation: "derived_from",
            weight: 1.0,
            note: `auto-reflect:${cluster.topic}`,
            createdBy: cluster.owner_user_id,
          });
        }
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
        for (const item of cluster.items) {
          core.upsertAutoLink(db, {
            teamId: cluster.team_id,
            fromAssetId: asset.id,
            toAssetId: item.id,
            relation: "derived_from",
            weight: 1.0,
            note: `auto-reflect:${cluster.topic}`,
            createdBy: cluster.owner_user_id,
          });
        }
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
  refreshPages?: boolean;
  dream?: boolean;
  distillSkills?: boolean;
  limit?: number;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  onPhase?: (
    phase: "auto_tag" | "auto_reflect" | "embed" | "auto_link" | "living_pages" | "dream" | "skill_distill" | "done",
  ) => void;
}

export interface ConsolidateResult {
  embedded: number;
  tagged: { asset_id: string; tags: string[] }[];
  reflected: ReflectTopicOutcome[];
  links_created: number;
  pages_refreshed: number;
  decisions_evolved: number;
  hypotheses_created: number;
  skills_distilled: number;
  errors: string[];
}

/** 认知睡眠整理总入口（SA 手动触发 `evolution/consolidate` 或 hub 定时器，v3.1 贯通全链路自主演化）。 */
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
  let linksCreated = 0;
  let pagesRefreshed = 0;
  let decisionsEvolved = 0;
  let hypothesesCreated = 0;
  let skillsDistilled = 0;

  const doEmbed = options.embed ?? (config.embedding?.provider !== undefined);
  const doTag = options.autoTag ?? (config.cognitive?.autoTag === true);
  const doReflect = options.autoReflect ?? (config.cognitive?.autoReflect === true);
  const doPages = options.refreshPages ?? true;
  const doDream = options.dream ?? true;
  const doSkillDistill = options.distillSkills ?? true;

  if (doTag) {
    options.onPhase?.("auto_tag");
    const tagOut = await autoTagUntaggedAssets(db, actor, config.cognitive, {
      limit: options.limit ?? 20,
      dryRun: options.dryRun,
      fetchImpl: options.fetchImpl,
    });
    tagged = tagOut.tagged;
    errors.push(...tagOut.errors);
  }

  if (doReflect) {
    options.onPhase?.("auto_reflect");
    const reflectOut = await autoReflectTopics(db, config.cognitive, {
      limit: Math.min(options.limit ?? 5, 10),
      dryRun: options.dryRun,
      fetchImpl: options.fetchImpl,
    });
    reflected = reflectOut.reflected;
    errors.push(...reflectOut.errors);
  }

  if (doEmbed && config.embedding?.provider && options.dryRun !== true) {
    options.onPhase?.("embed");
    const embOut = await backfillEmbeddings(db, config.embedding, {
      limit: options.limit ?? 50,
      fetchImpl: options.fetchImpl,
    });
    embedded = embOut.embedded;
    errors.push(...embOut.errors);
  }

  // 知识图谱语义关系自动发现：优先用 LLM 识别 supersedes / contradicts / depends_on / relates_to，再用向量高相似度兜底
  if (options.dryRun !== true && core.vecAvailable(db) && core.vecTableExists(db)) {
    options.onPhase?.("auto_link");
    if (config.cognitive?.llm?.url && config.cognitive.llm.model) {
      const llmLinkOut = await autoClassifyGraphRelations(db, actor.id, config.cognitive, {
        limit: Math.min(options.limit ?? 12, 18),
        fetchImpl: options.fetchImpl,
      });
      linksCreated += llmLinkOut.created;
      errors.push(...llmLinkOut.errors);
    }
    linksCreated += autoLinkSimilarAssets(db, actor.id, { limit: Math.min(options.limit ?? 40, 80) });
  }

  // v3.1 Phase 5：自动刷新脏活页面（仅扫描 dirty = 1 的活跃 Living Pages，零浪费）
  if (doPages && options.dryRun !== true) {
    const dirtyTeams = db
      .prepare("SELECT DISTINCT team_id FROM living_page WHERE status = 'active' AND dirty = 1 LIMIT 6")
      .all() as unknown as { team_id: string }[];
    if (dirtyTeams.length > 0) {
      options.onPhase?.("living_pages");
      for (const { team_id } of dirtyTeams) {
        try {
          const out = await refreshLivingPages(
            db,
            { user: { id: actor.id } },
            config,
            { team_id, force: false },
            options.fetchImpl,
          );
          pagesRefreshed += out.refreshed.length;
          for (const e of out.errors) errors.push(`living-page ${e.page_id}: ${e.error}`);
        } catch (err) {
          errors.push(`living-pages ${team_id}: ${(err as Error).message.slice(0, 140)}`);
        }
      }
    }
  }

  // v3.1 Phase 6：自动后台推演（Autonomous Dreaming：团队模式与个人私有模式严格隔离运行）
  if (doDream && options.dryRun !== true) {
    const lastDreamRows = db
      .prepare(
        `SELECT target_id AS team_id, actor_user_id, detail, MAX(at) AS last_at
           FROM audit
          WHERE action = 'brain/dream'
          GROUP BY target_id, actor_user_id, json_extract(detail, '$.personal')`,
      )
      .all() as unknown as { team_id: string; actor_user_id: string | null; detail: string; last_at: string }[];
    const lastTeamDream = new Map<string, string>();
    const lastPersonalDream = new Map<string, string>();
    for (const r of lastDreamRows) {
      try {
        const d = JSON.parse(r.detail) as { personal?: boolean };
        if (d.personal === true && r.actor_user_id) {
          lastPersonalDream.set(`${r.team_id}:${r.actor_user_id}`, r.last_at);
        } else if (d.personal !== true) {
          const prev = lastTeamDream.get(r.team_id);
          if (!prev || r.last_at > prev) lastTeamDream.set(r.team_id, r.last_at);
        }
      } catch {
        // ignore
      }
    }

    // 6a. 团队推演候选：仅存在未消化新 team 轨迹（或手动显式 dream=true 且存在团队轨迹）的团队
    const teamCandidates = db
      .prepare(
        `SELECT team_id, MAX(created_at) AS latest_at
           FROM trajectory
          WHERE status = 'active' AND visibility = 'team'
          GROUP BY team_id
          ORDER BY latest_at DESC
          LIMIT 4`,
      )
      .all() as unknown as { team_id: string; latest_at: string }[];
    const teamsToDream = teamCandidates.filter((c) => {
      const last = lastTeamDream.get(c.team_id);
      return options.dream === true || !last || c.latest_at > last;
    });

    // 6b. 个人私有推演候选：存在未消化新 private 轨迹的活跃成员（以本人 principal 跑，严守隔离）
    const personalCandidates = db
      .prepare(
        `SELECT team_id, actor_user_id, MAX(created_at) AS latest_at
           FROM trajectory
          WHERE status = 'active' AND visibility = 'private'
          GROUP BY team_id, actor_user_id
          ORDER BY latest_at DESC
          LIMIT 4`,
      )
      .all() as unknown as { team_id: string; actor_user_id: string; latest_at: string }[];
    const ownersToDream = personalCandidates.filter((c) => {
      const last = lastPersonalDream.get(`${c.team_id}:${c.actor_user_id}`);
      return options.dream === true || !last || c.latest_at > last;
    });

    if (teamsToDream.length > 0 || ownersToDream.length > 0) {
      options.onPhase?.("dream");
      for (const { team_id } of teamsToDream) {
        try {
          const out = await runDreamCycle(
            db,
            { user: { id: actor.id } },
            config,
            { team_id, personal: false },
            undefined,
            options.fetchImpl,
          );
          decisionsEvolved += out.decisions_evolved.length;
          hypothesesCreated += out.hypotheses_created.length;
        } catch (err) {
          errors.push(`dream team ${team_id}: ${(err as Error).message.slice(0, 140)}`);
        }
      }
      for (const { team_id, actor_user_id } of ownersToDream) {
        try {
          const out = await runDreamCycle(
            db,
            { user: { id: actor_user_id } },
            config,
            { team_id, personal: true },
            undefined,
            options.fetchImpl,
          );
          decisionsEvolved += out.decisions_evolved.length;
          hypothesesCreated += out.hypotheses_created.length;
        } catch (err) {
          errors.push(`dream personal ${team_id}/${actor_user_id}: ${(err as Error).message.slice(0, 140)}`);
        }
      }
    }
  }

  // v3.1 Phase 7：Experience → Skill 自动技能蒸馏（仅针对明确 experience 记忆，min_experiences=3，幂等去重入收件箱）
  if (doSkillDistill && options.dryRun !== true) {
    const expTeams = db
      .prepare(
        `SELECT team_id, COUNT(*) AS n
           FROM asset
          WHERE status = 'active' AND type = 'memory' AND memory_kind = 'experience'
            AND (expires_at IS NULL OR expires_at > ?)
          GROUP BY team_id
         HAVING n >= 3
          LIMIT 4`,
      )
      .all(core.nowIso()) as unknown as { team_id: string; n: number }[];
    if (expTeams.length > 0) {
      options.onPhase?.("skill_distill");
      for (const { team_id } of expTeams) {
        try {
          const out = await distillSkillsFromExperiences(
            db,
            { user: { id: actor.id } },
            config,
            { team_id, min_experiences: 3, save_drafts: true, _autonomous_only: true },
            undefined,
            options.fetchImpl,
          );
          skillsDistilled += out.created_draft_ids.length;
        } catch (err) {
          errors.push(`skill-distill ${team_id}: ${(err as Error).message.slice(0, 140)}`);
        }
      }
    }
  }

  // 如果启用了自动配装且整理产出了新 core 或新标签，顺手刷新受影响的自动工作记忆
  if (config.evolution?.autoLoadout === true && options.dryRun !== true && (tagged.length > 0 || reflected.length > 0)) {
    core.autoScheduleLoadouts(db, {
      autoBudgetChars: config.evolution.autoBudgetChars,
      autoInjectMax: config.evolution.autoInjectMax,
      autoCatalogMax: config.evolution.autoCatalogMax,
    });
  }

  if (options.dryRun !== true) {
    if (reflected.length > 0 || pagesRefreshed > 0 || decisionsEvolved > 0 || hypothesesCreated > 0 || skillsDistilled > 0) {
      const digestLines = [
        `### 星澜记忆大脑睡眠进化简报 (${core.nowIso().slice(0, 16).replace("T", " ")} UTC)`,
        `- 心智模型蒸馏：${reflected.length} 个主题`,
        `- 常驻活页面刷新：${pagesRefreshed} 份`,
        `- 策略决策树演化：${decisionsEvolved} 个`,
        `- 新增盲区假设：${hypothesesCreated} 条`,
        `- 经验→技能蒸馏草稿：${skillsDistilled} 份`,
        `- 向量回填 / 图谱新边：${embedded} / +${linksCreated}`,
        ...(errors.length > 0 ? [`- 异常告警：${errors.length} 条（${errors[0]}）`] : []),
      ];
      void dispatchWebhook(
        config,
        "evolution.reflect",
        {
          reflected_count: reflected.length,
          topics: reflected.map((r) => ({ team_id: r.team_id, topic: r.topic, action: r.action, asset_id: r.asset_id })),
          links_created: linksCreated,
          pages_refreshed: pagesRefreshed,
          decisions_evolved: decisionsEvolved,
          hypotheses_created: hypothesesCreated,
          skills_distilled: skillsDistilled,
          embedded,
          digest_markdown: digestLines.join("\n"),
        },
        options.fetchImpl,
      );
    }
    if (errors.length > 0) {
      void dispatchWebhook(
        config,
        "system.error",
        { component: "cognitive.consolidation", error_count: errors.length, errors: errors.slice(0, 5) },
        options.fetchImpl,
      );
    }
  }

  options.onPhase?.("done");
  return {
    embedded,
    tagged,
    reflected,
    links_created: linksCreated,
    pages_refreshed: pagesRefreshed,
    decisions_evolved: decisionsEvolved,
    hypotheses_created: hypothesesCreated,
    skills_distilled: skillsDistilled,
    errors,
  };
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

// ---------------------------------------------------------------------------
// 知识图谱自动连边（基于 sqlite-vec 高相似度近邻，严守团队与私有可见性隔离）
// ---------------------------------------------------------------------------

export function autoLinkSimilarAssets(
  db: Db,
  actorUserId: string,
  options: { limit?: number; maxDistance?: number } = {},
): number {
  if (!core.vecAvailable(db) || !core.vecTableExists(db)) return 0;
  const maxDist = options.maxDistance ?? 0.24; // cosine >= 0.76
  const cap = options.limit ?? 50;

  const seeds = db
    .prepare(
      `SELECT ec.id AS chunk_id, ec.asset_id, a.team_id, a.visibility, a.owner_user_id
         FROM embedding_chunk ec
         JOIN asset a ON a.id = ec.asset_id AND ec.version = a.current_version
        WHERE ec.seq_in_asset = 0 AND a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > ?)
        ORDER BY a.updated_at DESC
        LIMIT CAST(? AS INTEGER)`,
    )
    .all(core.nowIso(), cap) as unknown as {
    chunk_id: number;
    asset_id: string;
    team_id: string;
    visibility: string;
    owner_user_id: string;
  }[];

  let added = 0;
  for (const s of seeds) {
    try {
      const vecRow = db
        .prepare("SELECT embedding FROM embedding_vec WHERE rowid = CAST(? AS INTEGER)")
        .get(s.chunk_id) as { embedding?: Uint8Array } | undefined;
      if (!vecRow?.embedding) continue;

      const neighbors = db
        .prepare(
          `SELECT ec.asset_id, a.team_id, a.visibility, a.owner_user_id, v.distance
             FROM (SELECT rowid, distance FROM embedding_vec WHERE embedding MATCH ? AND k = 8) v
             JOIN embedding_chunk ec ON ec.id = v.rowid
             JOIN asset a ON a.id = ec.asset_id AND ec.version = a.current_version
            WHERE a.team_id = ? AND a.id != ? AND a.status = 'active'
            ORDER BY v.distance`,
        )
        .all(vecRow.embedding, s.team_id, s.asset_id) as unknown as {
        asset_id: string;
        team_id: string;
        visibility: string;
        owner_user_id: string;
        distance: number;
      }[];

      const seen = new Set<string>();
      for (const n of neighbors) {
        if (n.distance > maxDist || seen.has(n.asset_id)) continue;
        // 隔离：仅在两条均 team 可见，或同一 owner 之间自动连边，绝不跨用户混连 private
        const safePair =
          (s.visibility === "team" && n.visibility === "team") ||
          s.owner_user_id === n.owner_user_id;
        if (!safePair) continue;
        seen.add(n.asset_id);
        const [a, b] = s.asset_id < n.asset_id ? [s.asset_id, n.asset_id] : [n.asset_id, s.asset_id];
        const created = core.upsertAutoLink(db, {
          teamId: s.team_id,
          fromAssetId: a,
          toAssetId: b,
          relation: "relates_to",
          weight: Math.max(0.5, Math.min(1, 1 - n.distance)),
          note: `semantic-cosine:${(1 - n.distance).toFixed(2)}`,
          createdBy: actorUserId,
        });
        if (created) added++;
        if (seen.size >= 2) break;
      }
    } catch {
      // 忽略单条损坏向量，不中断全库整理
    }
  }
  return added;
}

interface CandidateGraphPair {
  team_id: string;
  older: { id: string; title: string; updated_at: string; excerpt: string };
  newer: { id: string; title: string; updated_at: string; excerpt: string };
  distance: number;
}

const VALID_LLM_RELATIONS = new Set(["supersedes", "contradicts", "depends_on", "relates_to"] as const);
type LlmGraphRelation = "supersedes" | "contradicts" | "depends_on" | "relates_to";

/**
 * 基于语义向量近邻 + LLM 批量语义判别，自动发现记忆间的有向演化与冲突关系
 * （supersedes / contradicts / depends_on / relates_to）。
 * 严守可见性隔离：仅比较同团队 team↔team 或同 owner 的资产对，绝不跨用户泄漏私有内容。
 */
export async function autoClassifyGraphRelations(
  db: Db,
  actorUserId: string,
  cfg: CognitiveConfig | undefined,
  options: { limit?: number; maxDistance?: number; dryRun?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<{ created: number; errors: string[] }> {
  if (!cfg?.llm?.url || !cfg.llm.model) return { created: 0, errors: [] };
  if (!core.vecAvailable(db) || !core.vecTableExists(db)) return { created: 0, errors: [] };

  const maxPairs = Math.max(1, Math.min(24, options.limit ?? 12));
  const maxDist = options.maxDistance ?? 0.36; // cosine >= 0.64

  const seeds = db
    .prepare(
      `SELECT ec.id AS chunk_id, ec.asset_id, a.team_id, a.visibility, a.owner_user_id,
              a.title, a.summary, a.updated_at, v.content
         FROM embedding_chunk ec
         JOIN asset a ON a.id = ec.asset_id AND ec.version = a.current_version
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE ec.seq_in_asset = 0 AND a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > ?)
        ORDER BY a.updated_at DESC
        LIMIT 60`,
    )
    .all(core.nowIso()) as unknown as {
    chunk_id: number;
    asset_id: string;
    team_id: string;
    visibility: string;
    owner_user_id: string;
    title: string;
    summary: string;
    updated_at: string;
    content: string;
  }[];

  const existingEdgeStmt = db.prepare(
    `SELECT relation, note FROM asset_link
      WHERE (from_asset_id = ? AND to_asset_id = ?) OR (from_asset_id = ? AND to_asset_id = ?)`,
  );

  const pairKeys = new Set<string>();
  const candidates: CandidateGraphPair[] = [];

  for (const s of seeds) {
    if (candidates.length >= maxPairs) break;
    try {
      const vecRow = db
        .prepare("SELECT embedding FROM embedding_vec WHERE rowid = CAST(? AS INTEGER)")
        .get(s.chunk_id) as { embedding?: Uint8Array } | undefined;
      if (!vecRow?.embedding) continue;

      const neighbors = db
        .prepare(
          `SELECT ec.asset_id, a.team_id, a.visibility, a.owner_user_id,
                  a.title, a.summary, a.updated_at, v.content, v_knn.distance
             FROM (SELECT rowid, distance FROM embedding_vec WHERE embedding MATCH ? AND k = 8) v_knn
             JOIN embedding_chunk ec ON ec.id = v_knn.rowid
             JOIN asset a ON a.id = ec.asset_id AND ec.version = a.current_version
             JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
            WHERE a.team_id = ? AND a.id != ? AND a.status = 'active'
            ORDER BY v_knn.distance`,
        )
        .all(vecRow.embedding, s.team_id, s.asset_id) as unknown as {
        asset_id: string;
        team_id: string;
        visibility: string;
        owner_user_id: string;
        title: string;
        summary: string;
        updated_at: string;
        content: string;
        distance: number;
      }[];

      for (const n of neighbors) {
        if (candidates.length >= maxPairs) break;
        if (n.distance > maxDist) continue;
        const safePair =
          (s.visibility === "team" && n.visibility === "team") || s.owner_user_id === n.owner_user_id;
        if (!safePair) continue;

        const [lo, hi] = s.asset_id < n.asset_id ? [s.asset_id, n.asset_id] : [n.asset_id, s.asset_id];
        const key = `${lo}::${hi}`;
        if (pairKeys.has(key)) continue;
        pairKeys.add(key);

        // 已有语义判别或明确非通用边（supersedes/contradicts/depends_on/derived_from）则跳过，避免重复调 LLM
        const existing = existingEdgeStmt.all(lo, hi, hi, lo) as unknown as { relation: string; note: string }[];
        const alreadyClassified = existing.some(
          (e) =>
            e.relation === "supersedes" ||
            e.relation === "contradicts" ||
            e.relation === "depends_on" ||
            e.relation === "derived_from" ||
            e.note.startsWith("llm-classified:"),
        );
        if (alreadyClassified) continue;

        const sObj = {
          id: s.asset_id,
          title: s.title,
          updated_at: s.updated_at,
          excerpt: (s.summary || s.content).replace(/\s+/g, " ").slice(0, 260),
        };
        const nObj = {
          id: n.asset_id,
          title: n.title,
          updated_at: n.updated_at,
          excerpt: (n.summary || n.content).replace(/\s+/g, " ").slice(0, 260),
        };
        const sIsOlder =
          sObj.updated_at < nObj.updated_at || (sObj.updated_at === nObj.updated_at && sObj.id < nObj.id);
        candidates.push({
          team_id: s.team_id,
          older: sIsOlder ? sObj : nObj,
          newer: sIsOlder ? nObj : sObj,
          distance: n.distance,
        });
      }
    } catch {
      // 忽略单条损坏向量
    }
  }

  if (candidates.length === 0) return { created: 0, errors: [] };

  let created = 0;
  const errors: string[] = [];
  const BATCH_SIZE = 6;

  for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + BATCH_SIZE);
    const promptLines = batch.map(
      (p, idx) =>
        `[${idx + 1}] 相似度 ${(1 - p.distance).toFixed(2)}\n` +
        `  A（较早 ${p.older.updated_at.slice(0, 10)}）：《${p.older.title}》 — ${p.older.excerpt}\n` +
        `  B（较新 ${p.newer.updated_at.slice(0, 10)}）：《${p.newer.title}》 — ${p.newer.excerpt}`,
    );

    try {
      const json = await callLlmJson(
        cfg.llm,
        [
          "你是工程知识图谱语义关系分类器。判断每对高相似记忆之间的精确关系：",
          "- supersedes：B（新版/后续决策）取代、升级或替代了 A（旧方案/旧版本）",
          "- contradicts：两条记忆存在明确事实冲突或操作规矩矛盾",
          "- depends_on：其中一条的实现/操作依赖另一条的前置架构、工具或规范（用 direction 标明 B_to_A 表示 B 依赖 A，A_to_B 表示 A 依赖 B）",
          "- relates_to：同域密切相关但无替代/冲突/强依赖关系",
          "- none：只是字面偶合，不应建边",
          "严格输出 JSON：{\"pairs\":[{\"pair\":1,\"relation\":\"supersedes|contradicts|depends_on|relates_to|none\",\"direction\":\"B_to_A|A_to_B\",\"reason\":\"<=28字简短中文理由\"}]}。",
        ].join("\n"),
        promptLines.join("\n\n"),
        options.fetchImpl,
      );

      const items = Array.isArray(json["pairs"]) ? json["pairs"] : [];
      for (const raw of items) {
        const obj = (raw ?? {}) as Record<string, unknown>;
        const pairIdx = typeof obj["pair"] === "number" ? Math.round(obj["pair"]) - 1 : -1;
        if (pairIdx < 0 || pairIdx >= batch.length) continue;
        const pair = batch[pairIdx]!;
        const rel = typeof obj["relation"] === "string" ? obj["relation"].trim() : "";
        if (!VALID_LLM_RELATIONS.has(rel as LlmGraphRelation)) continue;
        const relation = rel as LlmGraphRelation;
        const direction = obj["direction"] === "A_to_B" ? "A_to_B" : "B_to_A";
        const reason =
          typeof obj["reason"] === "string" && obj["reason"].trim()
            ? obj["reason"].trim().slice(0, 100)
            : `cosine:${(1 - pair.distance).toFixed(2)}`;

        let fromId = pair.newer.id;
        let toId = pair.older.id;
        if (relation === "supersedes" || relation === "depends_on") {
          if (direction === "A_to_B") {
            fromId = pair.older.id;
            toId = pair.newer.id;
          }
        } else {
          [fromId, toId] = pair.older.id < pair.newer.id ? [pair.older.id, pair.newer.id] : [pair.newer.id, pair.older.id];
        }

        if (options.dryRun === true) {
          created++;
          continue;
        }

        const wrote = core.upsertAutoLink(db, {
          teamId: pair.team_id,
          fromAssetId: fromId,
          toAssetId: toId,
          relation,
          weight: Math.max(0.6, Math.min(1, 1 - pair.distance)),
          note: `llm-classified:${reason}`,
          createdBy: actorUserId,
        });
        if (wrote) {
          created++;
          core.writeAudit(db, {
            action: "evolution/auto-link",
            actor_user_id: actorUserId,
            target_type: "asset",
            target_id: fromId,
            detail: { to_asset_id: toId, relation, reason },
          });
        }
      }
    } catch (err) {
      errors.push(`auto-link llm batch ${offset}: ${(err as Error).message.slice(0, 140)}`);
    }
  }

  return { created, errors };
}

// ---------------------------------------------------------------------------
// AI 记忆综合问答（RAG：混合检索 + 1-hop 知识图谱扩展 + LLM 溯源综合回答）
// ---------------------------------------------------------------------------

async function callLlmText(
  llm: CognitiveLlmConfig,
  system: string,
  user: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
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
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 45_000),
  });
  const bodyText = await res.text();
  if (!res.ok) throw new Error(`llm endpoint ${res.status}: ${bodyText.slice(0, 200)}`);
  const parsed = JSON.parse(bodyText) as { choices?: { message?: { content?: string } }[] };
  const raw = parsed.choices?.[0]?.message?.content?.trim();
  if (!raw) throw new Error("llm returned empty text");
  return raw;
}

export async function askKnowledge(
  db: Db,
  principal: Principal,
  config: HubConfig | undefined,
  body: Record<string, unknown>,
  fetchImpl?: typeof fetch,
): Promise<{
  answer: string;
  mode: "llm" | "extractive";
  model: string | null;
  citations: AskCitation[];
  related_links: AssetLink[];
}> {
  const question = typeof body["question"] === "string" ? body["question"].trim() : "";
  if (!question) throw core.invalid("question is required", ["question: non-empty string"]);
  if (question.length > 500) throw core.invalid("question too long", ["question: max 500 chars"]);
  const limit =
    typeof body["limit"] === "number" && Number.isInteger(body["limit"])
      ? Math.max(1, Math.min(12, body["limit"]))
      : 6;

  // 1) 混合检索 + 二阶段精排（长问句拆词 + 向量语义 + 图谱降权），过滤明显低相关尾巴噪声
  const qv = await embedQuerySafe(db, config?.embedding, question, fetchImpl);
  const fetchLimit = Math.min(12, Math.max(limit + 2, limit));
  const searchBody: Record<string, unknown> = {
    query: question.slice(0, 180),
    limit: fetchLimit,
    soft_or: true,
    ...(body["team_id"] !== undefined ? { team_id: body["team_id"] } : {}),
    ...(body["team"] !== undefined ? { team: body["team"] } : {}),
    ...(body["types"] !== undefined ? { types: body["types"] } : {}),
    ...(body["tags"] !== undefined ? { tags: body["tags"] } : {}),
    ...(qv !== undefined ? { query_embedding: qv } : {}),
  };
  const rawHits = core.searchAssets(db, principal, searchBody).hits;
  const topScore = rawHits[0]?.score ?? 0;
  // 若 Top1 显著高于尾部候选（例如词法+向量双中 vs 仅勉强向量擦边），过滤掉得分不足 Top1 42% 的尾部噪声
  const hits = rawHits
    .filter((h, idx) => idx < 2 || topScore <= 0 || h.score >= topScore * 0.42)
    .slice(0, limit);

  // 2) 读取命中全文片段 + 1-hop 知识图谱关联边
  const citations: AskCitation[] = [];
  const contextBlocks: string[] = [];
  const relatedLinksMap = new Map<string, AssetLink>();
  const neighborIds = new Set<string>();
  const hitIds = new Set(hits.map((h) => h.asset_id));

  hits.forEach((h, idx) => {
    citations.push({
      index: idx + 1,
      asset_id: h.asset_id,
      title: h.title,
      type: h.type,
      version: h.version,
      visibility: h.visibility,
      score: h.score,
      snippet: h.snippet || h.summary,
      ...(h.superseded_by ? { superseded_by: h.superseded_by } : {}),
      ...(h.contradicts_count ? { contradicts_count: h.contradicts_count } : {}),
    });
    const contentRow = db
      .prepare("SELECT content FROM asset_version WHERE asset_id = ? AND version = ?")
      .get(h.asset_id, h.version) as { content?: string } | undefined;
    const excerpt = (contentRow?.content ?? h.snippet ?? h.summary).slice(0, 1600);
    const notes: string[] = [];
    if (h.superseded_by) notes.push(`[注意：此记忆已被更新条目《${h.superseded_by.title}》替代，优先以新版为准]`);
    if (h.contradicts_count) notes.push(`[注意：此记忆存在 ${h.contradicts_count} 条冲突关联，请提醒核对]`);
    const noteBlock = notes.length > 0 ? `${notes.join("\n")}\n` : "";
    contextBlocks.push(`[${idx + 1}] 《${h.title}》（${h.type} v${h.version}，${h.visibility}）\n${noteBlock}${excerpt}`);

    if (idx < 3) {
      try {
        const { links } = core.listAssetLinks(db, principal, { asset_id: h.asset_id, limit: 10 });
        for (const lnk of links) {
          relatedLinksMap.set(lnk.id, lnk);
          const other = lnk.from_asset_id === h.asset_id ? lnk.to_asset_id : lnk.from_asset_id;
          if (!hitIds.has(other)) neighborIds.add(other);
        }
      } catch {
        // ignore
      }
    }
  });

  // 把 1-hop 关联记忆摘要一并补入图谱上下文（最多 3 条）
  let graphExtra = "";
  const extraIds = [...neighborIds].slice(0, 3);
  if (extraIds.length > 0) {
    const extraBlocks: string[] = [];
    for (const nid of extraIds) {
      // L-5 纵深防御：1-hop 关联补全独立二次校验 canRead，防止未来 link 查询调整引入跨用户泄露
      try {
        if (!core.canRead(db, principal, core.reloadAsset(db, nid))) continue;
      } catch {
        continue;
      }
      const row = db
        .prepare(
          `SELECT a.id, a.title, a.summary, v.content
             FROM asset a JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
            WHERE a.id = ? AND a.status = 'active'`,
        )
        .get(nid) as { id: string; title: string; summary: string; content: string } | undefined;
      if (row) {
        extraBlocks.push(`- 关联记忆《${row.title}》：${(row.summary || row.content).slice(0, 400)}`);
      }
    }
    if (extraBlocks.length > 0) {
      graphExtra = `\n\n## 1-hop 知识图谱关联上下文\n${extraBlocks.join("\n")}`;
    }
  }

  const relatedLinks = [...relatedLinksMap.values()];

  if (citations.length === 0) {
    return {
      answer: "当前团队可读记忆库中暂未检索到与该问题直接相关的记录，请尝试换一组关键词或先沉淀相关记忆。",
      mode: "extractive",
      model: null,
      citations: [],
      related_links: [],
    };
  }

  // 3) 若已配置 LLM，走严格溯源综合回答；否则优雅降级抽取式汇总
  const llm = config?.cognitive?.llm;
  if (llm?.url && llm.model) {
    try {
      const system =
        "你是星澜团队记忆大脑。请仅依据下方编号记忆片段（以及 1-hop 图谱关联）用中文简洁、准确地回答用户问题。" +
        "关键结论后必须用 [1]、[2] 标明出处；若记忆库未覆盖某些细节，必须如实说明缺口，严禁臆造命令、路径或数字。";
      const userPrompt = `问题：${question}\n\n## 检索到的记忆片段\n${contextBlocks.join("\n\n---\n\n")}${graphExtra}`;
      const answer = await callLlmText(llm, system, userPrompt, fetchImpl);
      return { answer, mode: "llm", model: llm.model, citations, related_links: relatedLinks };
    } catch {
      // LLM 暂时不可用时无感降级抽取式汇总，保证问答不断
    }
  }

  const extractiveLines = citations.map((c) => `- **[${c.index}] ${c.title}**：${c.snippet.slice(0, 220)}`);
  return {
    answer: `根据记忆库检索到 ${citations.length} 条相关记录（当前为抽取式汇总模式）：\n\n${extractiveLines.join("\n")}`,
    mode: "extractive",
    model: null,
    citations,
    related_links: relatedLinks,
  };
}

// ---------------------------------------------------------------------------
// 原始对话/记录自动提炼记忆草稿（session/extract）
// ---------------------------------------------------------------------------

function normalizeLayer(raw: unknown): MemoryLayer {
  return raw === "core" || raw === "profile" || raw === "atom" ? raw : "atom";
}

function heuristicExtract(transcript: string): ExtractedCandidate[] {
  const blocks = transcript
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length >= 24);
  const out: ExtractedCandidate[] = [];
  for (const b of blocks.slice(0, 5)) {
    const firstLine = (b.split(/\r?\n/)[0] ?? "").replace(/^[-*#>\s]+/, "").trim();
    const title = (firstLine || b).slice(0, 48);
    out.push({
      title,
      summary: b.slice(0, 140),
      content: b.slice(0, 2000),
      layer: "atom",
      tags: [],
    });
  }
  return out;
}

export async function extractSessionMemories(
  db: Db,
  principal: Principal,
  config: HubConfig | undefined,
  body: Record<string, unknown>,
  requestId?: string,
  fetchImpl?: typeof fetch,
): Promise<{
  mode: "llm" | "heuristic";
  model: string | null;
  candidates: ExtractedCandidate[];
  created_draft_ids: string[];
  skipped: number;
}> {
  const transcript = typeof body["transcript"] === "string" ? body["transcript"].trim() : "";
  if (transcript.length < 16) {
    throw core.invalid("transcript must be at least 16 chars", ["transcript: min 16 chars"]);
  }
  if (transcript.length > 60_000) {
    throw core.invalid("transcript too long (max 60000 chars)", ["transcript: max 60000 chars"]);
  }
  const team = core.resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  core.requireTeamRole(db, team.id, principal.user.id, "member");
  const saveDrafts = body["save_drafts"] === true;
  const sessionId = typeof body["session_id"] === "string" && body["session_id"].trim() ? body["session_id"].trim().slice(0, 120) : `extract-${Date.now()}`;

  const llm = config?.cognitive?.llm;
  let mode: "llm" | "heuristic" = "heuristic";
  let model: string | null = null;
  let rawCandidates: ExtractedCandidate[] = [];

  if (llm?.url && llm.model) {
    try {
      const system =
        "你是团队工程记忆提炼专家。请从原始对话/排障日志中提取 1~5 条值得长期复用的独立知识点（根因、规矩、架构结论、操作红线、决策依据）。\n" +
        "严格输出 JSON：{\"candidates\":[{\"title\":\"简短标题(<=40字)\",\"summary\":\"一句摘要\",\"content\":\"脱离原对话也能独立看懂的完整正文，若含验证结果请保留实证说明\",\"layer\":\"core|profile|atom\",\"tags\":[\"最多3个小写短标签\"]}]}\n" +
        "不要提取闲聊、临时状态或明文密钥。";
      const parsed = await callLlmJson(llm, system, transcript.slice(0, 18_000), fetchImpl);
      const arr = Array.isArray(parsed["candidates"]) ? parsed["candidates"] : [];
      rawCandidates = arr
        .map((item) => {
          const obj = (item ?? {}) as Record<string, unknown>;
          const title = typeof obj["title"] === "string" ? obj["title"].trim().slice(0, 80) : "";
          const content = typeof obj["content"] === "string" ? obj["content"].trim().slice(0, 4000) : "";
          const summary = typeof obj["summary"] === "string" ? obj["summary"].trim().slice(0, 240) : content.slice(0, 140);
          const tags = Array.isArray(obj["tags"])
            ? obj["tags"].filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => t.trim().slice(0, 32)).slice(0, 5)
            : [];
          return { title, summary, content, layer: normalizeLayer(obj["layer"]), tags };
        })
        .filter((c) => c.title.length >= 2 && c.content.length >= 8)
        .slice(0, 5);
      mode = "llm";
      model = llm.model;
    } catch {
      rawCandidates = heuristicExtract(transcript);
    }
  } else {
    rawCandidates = heuristicExtract(transcript);
  }

  // 为每条候选附加 PII 脱敏扫描 + 已有相似记忆预警
  const candidates: ExtractedCandidate[] = rawCandidates.map((c) => {
    const pii = core.scanAssetPii({ title: c.title, summary: c.summary, content: c.content });
    const similar = core.findSimilarAssets(db, principal, {
      team_id: team.id,
      title: c.title,
      content: c.content,
    });
    const warnings =
      pii.length > 0 || similar.length > 0
        ? {
            ...(pii.length > 0 ? { pii: pii.map((p) => ({ kind: p.kind, count: 1, sample: p.kind })) } : {}),
            ...(similar.length > 0 ? { similar } : {}),
          }
        : undefined;
    return { ...c, ...(warnings ? { warnings } : {}) };
  });

  const createdDraftIds: string[] = [];
  let skipped = 0;

  if (saveDrafts && candidates.length > 0) {
    for (const c of candidates) {
      const before = db
        .prepare("SELECT id FROM asset WHERE team_id = ? AND owner_user_id = ? AND title = ? AND status IN ('draft', 'active') LIMIT 1")
        .get(team.id, principal.user.id, c.title) as { id: string } | undefined;
      const asset = core.captureCandidate(
        db,
        principal,
        team.id,
        {
          type: "memory",
          title: c.title,
          summary: c.summary,
          content: c.content,
          layer: c.layer,
          tags: c.tags,
        },
        sessionId,
      );
      if (before && before.id === asset.id) {
        skipped++;
      } else {
        createdDraftIds.push(asset.id);
      }
    }
    if (createdDraftIds.length > 0) {
      core.writeAudit(db, {
        request_id: requestId,
        actor_user_id: principal.user.id,
        actor_agent_id: principal.agent?.id ?? null,
        action: "session/extract",
        target_type: "asset",
        target_id: createdDraftIds[0]!,
        detail: { team: team.id, mode, count: createdDraftIds.length, skipped },
      });
    }
  }

  return { mode, model, candidates, created_draft_ids: createdDraftIds, skipped };
}
