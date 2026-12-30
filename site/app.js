const ACCURACY_ROWS = [
  { zh: "1. 单会话精确事实召回 (R@5)", en: "1. Single-Session Fact Recall (R@5)", ck: 100, fts: 100, detail: "10/10 vs 10/10" },
  { zh: "2. 跨会话 2-Hop 实体与图谱联想 (R@5)", en: "2. Multi-Session 2-Hop Entity Synthesis (R@5)", ck: 80, fts: 80, detail: "8/10 vs 8/10" },
  { zh: "3. 双语自然语言时间窗推理 (Top-1)", en: "3. Temporal Window Reasoning (Top-1)", ck: 100, fts: 40, detail: "10/10 vs 4/10" },
  { zh: "4. 知识迭代与 Supersedes 替代消歧 (Top-1)", en: "4. Knowledge Update & Superseding (Top-1)", ck: 100, fts: 0, detail: "10/10 vs 0/10" },
  { zh: "5. 零 API 本地跨语言语义召回 (R@5)", en: "5. Zero-API Cross-Lingual Semantic Recall (R@5)", ck: 80, fts: 0, detail: "8/10 vs 0/10" },
  { zh: "6. 隐私隔离、过期阻断与投毒防护", en: "6. Privacy Isolation, Expiration & Guard Defense", ck: 100, fts: 0, detail: "10/10 vs 0/10" },
];

const SNIPPETS = {
  cli: `# 1. Install zero-native-dependency CLI (Linux / macOS / Windows)
npm install -g https://<your-hub-domain>/dl/ck.tgz

# 2. Authenticate once (saved with 0600 permissions)
ck login --hub https://<your-hub-domain>

# 3. Auto-bind 8+ coding hosts (Claude Code / Codex / Windsurf / Gemini CLI / OpenCode)
ck bind --team my-team

# 4. Cold-start any Git repo + bootstrap 4 Living Pages
ck import --git . --team my-team --bootstrap-pages

# 5. Pure-MCP hosts (Windsurf / Cursor / Antigravity): sync local sessions
ck watch --team my-team --once --dry-run`,
  cluster: `# Spin up 2x Hub Nodes + Nginx LB (SSE-ready) + PostgreSQL 17 (pgvector) + Redis 7 Bus
export CK_PG_PASSWORD="strong_random_password"
docker compose -f docker-compose.cluster.yml up -d --build

# Verify cluster topology & Redis Pub/Sub cross-node fan-out
curl -s -X POST http://127.0.0.1:8424/api/v1/cluster/status \\
  -H "Authorization: Bearer $CK_ADMIN_KEY" -H "Content-Type: application/json" -d '{}'`,
  sdk: `import OpenAI from "openai";
import { CinlanBrainClient, wrapOpenAI } from "@cinlan/knowledge-sdk";

const brain = new CinlanBrainClient({
  hubUrl: "https://<your-hub-domain>",
  apiKey: process.env.CK_USER_KEY!,
  team: "engineering",
  scope: "project:core-api",
});

// Transparently compiles directives + Living Pages + Decision Models + Dreamed Hypotheses
const openai = wrapOpenAI(new OpenAI(), brain);`,
  mcp: `// Streamable HTTP (/mcp) & Local stdio (ck mcp) expose the exact same 18 tools:
//
// Retrieval & Reflect (4):
//   knowledge_search · knowledge_open · knowledge_history · knowledge_ask
//
// Ingestion & Guard (4):
//   knowledge_save · knowledge_forget · knowledge_restore · knowledge_extract
//
// Governance & Graph (5):
//   knowledge_share · knowledge_status · knowledge_feedback
//   knowledge_link  · knowledge_session_report
//
// Pages, Compiler & Autonomous Thinking v3 (5):
//   knowledge_pages · knowledge_compile_context
//   knowledge_record_trajectory · knowledge_hypotheses · knowledge_dream`,
};

const EDGE_COLORS = {
  semantic: "#38bdf8",
  temporal: "#34d399",
  entity: "#f59e0b",
  causal: "#a78bfa",
};

let lang = localStorage.getItem("ck.site.lang") === "en" ? "en" : "zh";
let dark = localStorage.getItem("ck.site.theme") !== "light";
let activeTab = "cli";

function renderBars() {
  const host = document.getElementById("accuracy-bars");
  if (!host) return;
  host.innerHTML = ACCURACY_ROWS.map(
    (r) => `
    <div>
      <div class="bar-meta">
        <span>${lang === "en" ? r.en : r.zh}</span>
        <strong>${r.ck}% <small>(${r.detail})</small></strong>
      </div>
      <div class="track"><div class="fill-ck" style="width:${r.ck}%"></div></div>
      <div class="track track-thin"><div class="fill-fts" style="width:${Math.max(2, r.fts)}%"></div></div>
    </div>`,
  ).join("");
}

function renderCode() {
  const el = document.getElementById("code-content");
  if (el) el.textContent = SNIPPETS[activeTab];
}

function applyLocale() {
  document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
  for (const el of document.querySelectorAll("[data-zh][data-en]")) {
    el.textContent = lang === "en" ? el.getAttribute("data-en") : el.getAttribute("data-zh");
  }
  const lt = document.getElementById("lang-toggle");
  if (lt) lt.textContent = lang === "zh" ? "EN" : "中";
  renderBars();
}

function applyTheme() {
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  const tt = document.getElementById("theme-toggle");
  if (tt) tt.textContent = dark ? "☀" : "☾";
}

document.getElementById("lang-toggle")?.addEventListener("click", () => {
  lang = lang === "zh" ? "en" : "zh";
  try { localStorage.setItem("ck.site.lang", lang); } catch {}
  applyLocale();
});

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  dark = !dark;
  try { localStorage.setItem("ck.site.theme", dark ? "dark" : "light"); } catch {}
  applyTheme();
});

for (const btn of document.querySelectorAll(".code-tab")) {
  btn.addEventListener("click", () => {
    activeTab = btn.getAttribute("data-tab") || "cli";
    for (const b of document.querySelectorAll(".code-tab")) {
      b.setAttribute("data-active", b === btn ? "true" : "false");
    }
    renderCode();
  });
}

document.getElementById("copy-code")?.addEventListener("click", async () => {
  const btn = document.getElementById("copy-code");
  try {
    await navigator.clipboard.writeText(SNIPPETS[activeTab]);
    if (btn) {
      btn.textContent = lang === "en" ? "Copied" : "已复制";
      setTimeout(() => {
        btn.textContent = lang === "en" ? "Copy" : "复制";
      }, 1600);
    }
  } catch {}
});

// Interactive 3D Spiral Galaxy Star Map (powered by ./galaxy.js)
const MEMORY_ITEMS = [
  { zh: "硬铁律: 禁止重载防火墙", en: "Directive: No Firewall Reload", kind: "causal" },
  { zh: "活页: 系统架构拓扑", en: "Living Page: Component Map", kind: "semantic" },
  { zh: "实体: postgres-pgvector", en: "Entity: postgres-pgvector", kind: "entity" },
  { zh: "推演假设: 多路径超时隔离", en: "Hypothesis: Multi-Path Timeout", kind: "causal" },
  { zh: "决策树: 高并发反压策略", en: "Decision Model: Backpressure", kind: "causal" },
  { zh: "时间窗: 2026-12 发布变更", en: "Temporal: 2026-12 Rollout", kind: "temporal" },
  { zh: "实体: redis-pubsub-bus", en: "Entity: redis-pubsub-bus", kind: "entity" },
  { zh: "经验: Symlink 零停机回滚", en: "Experience: Symlink Rollback", kind: "semantic" },
  { zh: "技能: 自动故障自愈 SOP", en: "Skill: Self-Healing Runbook", kind: "semantic" },
  { zh: "轨迹: 连接池耗尽复盘", en: "Trajectory: Pool Exhaustion", kind: "temporal" },
  { zh: "实体: context-compiler", en: "Entity: context-compiler", kind: "entity" },
  { zh: "防护: Prompt Injection 拦截", en: "Guard: Injection Defense", kind: "causal" },
  { zh: "观察: 向量召回 p50 11ms", en: "Observation: Vector p50 11ms", kind: "temporal" },
  { zh: "实体: sqlite-vec-hnsw", en: "Entity: sqlite-vec-hnsw", kind: "entity" },
  { zh: "决策树: 跨节点 SSE 广播", en: "Decision: Cross-Node SSE", kind: "causal" },
  { zh: "活页: 关键架构决策记录", en: "Living Page: Key Decisions", kind: "semantic" },
  { zh: "时间窗: 昨日权限策略校准", en: "Temporal: ACL Calibration", kind: "temporal" },
  { zh: "假设: 冷记忆自动降级目录", en: "Hypothesis: Cold Downgrade", kind: "causal" },
  { zh: "实体: mcp-18-tools", en: "Entity: mcp-18-tools", kind: "entity" },
  { zh: "经验: 跨语言混合重排 RRF", en: "Experience: Bilingual RRF", kind: "semantic" },
  { zh: "轨迹: 增量构建缓存优化", en: "Trajectory: Build Caching", kind: "temporal" },
  { zh: "实体: nginx-sse-upstream", en: "Entity: nginx-sse-upstream", kind: "entity" },
  { zh: "观察: 内存峰值稳定 168MB", en: "Observation: 168MB Peak RSS", kind: "temporal" },
  { zh: "技能: Git 仓库冷启动索引", en: "Skill: Git Cold-Start Index", kind: "semantic" },
  { zh: "决策树: 隐私可见边界隔离", en: "Decision: Privacy Boundary", kind: "causal" },
  { zh: "活页: 线上运维与备份手册", en: "Living Page: Ops Runbook", kind: "semantic" },
  { zh: "实体: trajectory-dreamer", en: "Entity: trajectory-dreamer", kind: "entity" },
  { zh: "假设: 替代边自动降权旧知", en: "Hypothesis: Supersedes Decay", kind: "causal" },
];

function initCanvas() {
  const canvas = document.getElementById("brain-canvas");
  const tooltip = document.getElementById("graph-tooltip");
  if (!canvas || !window.CinlanGalaxy) return;

  const active = { semantic: true, temporal: true, entity: true, causal: true };
  let paused = false;

  const ctrl = window.CinlanGalaxy.mount(canvas, {
    items: MEMORY_ITEMS,
    colors: EDGE_COLORS,
    active,
    onHover: (hit) => {
      if (!tooltip) return;
      if (hit) {
        tooltip.hidden = false;
        tooltip.style.left = `${hit.x}px`;
        tooltip.style.top = `${hit.y}px`;
        tooltip.querySelector("i").style.background = EDGE_COLORS[hit.node.kind];
        tooltip.querySelector("span").textContent = lang === "en" ? hit.node.en : hit.node.zh;
      } else {
        tooltip.hidden = true;
      }
    },
  });

  document.getElementById("graph-pause")?.addEventListener("click", (e) => {
    paused = !paused;
    ctrl?.setPaused(paused);
    const btn = e.currentTarget;
    btn.setAttribute("data-zh", paused ? "继续" : "暂停");
    btn.setAttribute("data-en", paused ? "Play" : "Pause");
    btn.textContent = lang === "en" ? (paused ? "Play" : "Pause") : (paused ? "继续" : "暂停");
  });

  document.getElementById("graph-reset")?.addEventListener("click", () => {
    ctrl?.reset();
  });

  for (const chip of document.querySelectorAll(".legend-chip")) {
    chip.addEventListener("click", () => {
      const k = chip.getAttribute("data-kind");
      active[k] = !active[k];
      chip.setAttribute("data-on", String(active[k]));
    });
  }
}

// Sticky capsule header transition on scroll
function initCapsuleHeader() {
  const header = document.getElementById("site-header");
  const sentinel = document.querySelector(".scroll-sentinel");
  if (!header) return;
  let compact = false;
  const setCompact = (on) => {
    if (on === compact) return;
    compact = on;
    header.classList.toggle("is-compact", on);
  };
  if ("IntersectionObserver" in window && sentinel) {
    new IntersectionObserver(
      (entries) => setCompact(!entries[0].isIntersecting),
      { threshold: 0 },
    ).observe(sentinel);
  }
  let raf = 0;
  const sync = () => {
    raf = 0;
    setCompact((window.scrollY || 0) > 48);
  };
  window.addEventListener("scroll", () => {
    if (!raf) raf = window.requestAnimationFrame(sync);
  }, { passive: true });
  window.addEventListener("pageshow", sync);
  sync();
}

applyTheme();
applyLocale();
renderCode();
initCapsuleHeader();
initCanvas();
