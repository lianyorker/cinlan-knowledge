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
ck import --git . --team my-team --bootstrap-pages`,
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

// Interactive 4D Cognitive Memory Graph
function buildGraph() {
  const labels = [
    ["硬铁律: 禁止重载防火墙", "Directive: No Firewall Reload", "causal"],
    ["活页: 系统架构拓扑", "Living Page: Component Map", "semantic"],
    ["实体: postgres-pgvector", "Entity: postgres-pgvector", "entity"],
    ["推演假设: 多路径超时隔离", "Hypothesis: Multi-Path Timeout", "causal"],
    ["决策树: 高并发反压策略", "Decision Model: Backpressure", "causal"],
    ["时间窗: 2026-12 发布变更", "Temporal: 2026-12 Rollout", "temporal"],
    ["实体: redis-pubsub-bus", "Entity: redis-pubsub-bus", "entity"],
    ["经验: Symlink 零停机回滚", "Experience: Symlink Rollback", "semantic"],
    ["技能: 自动故障自愈 SOP", "Skill: Self-Healing Runbook", "semantic"],
    ["轨迹: 连接池耗尽复盘", "Trajectory: Pool Exhaustion", "temporal"],
    ["实体: context-compiler", "Entity: context-compiler", "entity"],
    ["防护: Prompt Injection 拦截", "Guard: Injection Defense", "causal"],
    ["观察: 向量召回 p50 11ms", "Observation: Vector p50 11ms", "temporal"],
    ["实体: sqlite-vec-hnsw", "Entity: sqlite-vec-hnsw", "entity"],
    ["决策树: 跨节点 SSE 广播", "Decision: Cross-Node SSE", "causal"],
    ["活页: 关键架构决策记录", "Living Page: Key Decisions", "semantic"],
    ["时间窗: 昨日权限策略校准", "Temporal: ACL Calibration", "temporal"],
    ["假设: 冷记忆自动降级目录", "Hypothesis: Cold Downgrade", "causal"],
    ["实体: mcp-18-tools", "Entity: mcp-18-tools", "entity"],
    ["经验: 跨语言混合重排 RRF", "Experience: Bilingual RRF", "semantic"],
    ["轨迹: 增量构建缓存优化", "Trajectory: Build Caching", "temporal"],
    ["实体: nginx-sse-upstream", "Entity: nginx-sse-upstream", "entity"],
    ["观察: 内存峰值稳定 168MB", "Observation: 168MB Peak RSS", "temporal"],
    ["技能: Git 仓库冷启动索引", "Skill: Git Cold-Start Index", "semantic"],
    ["决策树: 隐私可见边界隔离", "Decision: Privacy Boundary", "causal"],
    ["活页: 线上运维与备份手册", "Living Page: Ops Runbook", "semantic"],
    ["实体: trajectory-dreamer", "Entity: trajectory-dreamer", "entity"],
    ["假设: 替代边自动降权旧知", "Hypothesis: Supersedes Decay", "causal"],
  ];

  const nodes = labels.map(([zh, en, kind], i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / labels.length);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    const radius = 0.62 + ((i * 37) % 10) * 0.036;
    return {
      zh,
      en,
      kind,
      x: radius * Math.sin(phi) * Math.cos(theta),
      y: radius * Math.cos(phi),
      z: radius * Math.sin(phi) * Math.sin(theta),
      r: i % 5 === 0 ? 6.2 : i % 3 === 0 ? 4.8 : 3.6,
    };
  });

  const edges = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dist = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y, nodes[i].z - nodes[j].z);
      if (dist < 0.72 || (nodes[i].kind === nodes[j].kind && dist < 0.96 && (i + j) % 2 === 0)) {
        edges.push({ a: i, b: j, kind: nodes[i].kind });
      }
    }
  }
  return { nodes, edges };
}

function initCanvas() {
  const canvas = document.getElementById("brain-canvas");
  const tooltip = document.getElementById("graph-tooltip");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const graph = buildGraph();
  const active = { semantic: true, temporal: true, entity: true, causal: true };
  let paused = false;
  let rotY = 0.35;
  let rotX = 0.22;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let projected = [];

  document.getElementById("graph-pause")?.addEventListener("click", (e) => {
    paused = !paused;
    const btn = e.currentTarget;
    btn.setAttribute("data-zh", paused ? "继续" : "暂停");
    btn.setAttribute("data-en", paused ? "Play" : "Pause");
    btn.textContent = lang === "en" ? (paused ? "Play" : "Pause") : (paused ? "继续" : "暂停");
  });

  document.getElementById("graph-reset")?.addEventListener("click", () => {
    rotX = 0.22;
    rotY = 0.35;
  });

  for (const chip of document.querySelectorAll(".legend-chip")) {
    chip.addEventListener("click", () => {
      const k = chip.getAttribute("data-kind");
      active[k] = !active[k];
      chip.setAttribute("data-on", String(active[k]));
    });
  }

  canvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (dragging) {
      rotY += (e.clientX - lastX) * 0.008;
      rotX = Math.max(-1.2, Math.min(1.2, rotX + (e.clientY - lastY) * 0.008));
      lastX = e.clientX;
      lastY = e.clientY;
      if (tooltip) tooltip.hidden = true;
      return;
    }
    let best = null;
    for (const p of projected) {
      if (!active[p.node.kind]) continue;
      const d = Math.hypot(p.sx - mx, p.sy - my);
      if (d < 18 && (!best || d < best.d)) best = { p, d };
    }
    if (tooltip) {
      if (best) {
        tooltip.hidden = false;
        tooltip.style.left = `${best.p.sx}px`;
        tooltip.style.top = `${best.p.sy}px`;
        tooltip.querySelector("i").style.background = EDGE_COLORS[best.p.node.kind];
        tooltip.querySelector("span").textContent = lang === "en" ? best.p.node.en : best.p.node.zh;
      } else {
        tooltip.hidden = true;
      }
    }
  });
  canvas.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("pointerleave", () => {
    dragging = false;
    if (tooltip) tooltip.hidden = true;
  });

  function render() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(260, Math.round(rect.width));
    const h = Math.max(260, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    if (!paused && !dragging) rotY += 0.0038;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const radiusPx = Math.min(w, h) * 0.42;
    const aura = ctx.createRadialGradient(cx, cy, 12, cx, cy, radiusPx * 1.25);
    if (dark) {
      aura.addColorStop(0, "rgba(56, 189, 248, 0.16)");
      aura.addColorStop(0.55, "rgba(139, 92, 246, 0.08)");
      aura.addColorStop(1, "rgba(15, 23, 42, 0)");
    } else {
      aura.addColorStop(0, "rgba(83, 68, 220, 0.11)");
      aura.addColorStop(0.55, "rgba(14, 165, 233, 0.05)");
      aura.addColorStop(1, "rgba(255, 255, 255, 0)");
    }
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, w, h);

    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX);
    const sinX = Math.sin(rotX);

    projected = graph.nodes.map((node) => {
      const x1 = node.x * cosY - node.z * sinY;
      const z1 = node.x * sinY + node.z * cosY;
      const y2 = node.y * cosX - z1 * sinX;
      const z2 = node.y * sinX + z1 * cosX;
      const scale = 2.6 / (2.6 - z2);
      return { node, sx: cx + x1 * radiusPx * scale, sy: cy + y2 * radiusPx * scale, z: z2, scale };
    });

    for (const e of graph.edges) {
      if (!active[e.kind]) continue;
      const pa = projected[e.a];
      const pb = projected[e.b];
      ctx.beginPath();
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
      ctx.strokeStyle = EDGE_COLORS[e.kind];
      ctx.globalAlpha = Math.max(0.08, Math.min(0.45, ((pa.z + pb.z) / 2 + 1.1) * 0.24));
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }

    const sorted = [...projected].sort((a, b) => a.z - b.z);
    for (const p of sorted) {
      if (!active[p.node.kind]) continue;
      const color = EDGE_COLORS[p.node.kind];
      const alpha = Math.max(0.32, Math.min(1, (p.z + 1.15) * 0.52));
      const r = p.node.r * (0.72 + p.scale * 0.28);
      ctx.globalAlpha = alpha * 0.35;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r * 2.1, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r * 0.42, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }

    ctx.restore();
    requestAnimationFrame(render);
  }
  requestAnimationFrame(render);
}

applyTheme();
applyLocale();
renderCode();
initCanvas();
