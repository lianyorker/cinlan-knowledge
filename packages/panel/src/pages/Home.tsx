import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Brain,
  Check,
  Compass,
  Copy,
  Cpu,
  Database,
  GitBranch,
  Globe,
  Layers,
  Lightbulb,
  Pause,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { MoonIcon, SunnyIcon } from "tdesign-icons-react";
import { BrandMark } from "../app/BrandMark.js";
import { useNavigate } from "../app/context.js";
import { useI18n } from "../lib/i18n.js";
import "./home.css";

const GITHUB_URL = "https://github.com/lianyorker/cinlan-knowledge";

// Exact Phase C measured results from `pnpm bench:accuracy` (60 cases × 6 categories)
const ACCURACY_ROWS = [
  {
    id: "single",
    zh: "1. 单会话精确事实召回 (R@5)",
    en: "1. Single-Session Fact Recall (R@5)",
    cinlan: 100.0,
    fts: 100.0,
    detail: "10/10 vs 10/10",
  },
  {
    id: "multihop",
    zh: "2. 跨会话 2-Hop 实体与图谱联想 (R@5)",
    en: "2. Multi-Session 2-Hop Entity Synthesis (R@5)",
    cinlan: 80.0,
    fts: 80.0,
    detail: "8/10 vs 8/10",
  },
  {
    id: "temporal",
    zh: "3. 双语自然语言时间窗推理 (Top-1)",
    en: "3. Temporal Window Reasoning (Top-1)",
    cinlan: 100.0,
    fts: 40.0,
    detail: "10/10 vs 4/10",
  },
  {
    id: "update",
    zh: "4. 知识迭代与 Supersedes 替代消歧 (Top-1)",
    en: "4. Knowledge Update & Superseding (Top-1)",
    cinlan: 100.0,
    fts: 0.0,
    detail: "10/10 vs 0/10",
  },
  {
    id: "crosslingual",
    zh: "5. 零 API 本地跨语言语义召回 (R@5)",
    en: "5. Zero-API Cross-Lingual Semantic Recall (R@5)",
    cinlan: 80.0,
    fts: 0.0,
    detail: "8/10 vs 0/10",
  },
  {
    id: "guard",
    zh: "6. 隐私隔离、过期阻断与投毒防护",
    en: "6. Privacy Isolation, Expiration & Guard Defense",
    cinlan: 100.0,
    fts: 0.0,
    detail: "10/10 vs 0/10",
  },
];

type CodeTab = "cli" | "cluster" | "sdk" | "mcp";

function getCodeSnippets(hubOrigin: string): Record<CodeTab, { labelZh: string; labelEn: string; code: string }> {
  return {
    cli: {
      labelZh: "CLI 3分钟接入",
      labelEn: "CLI Quickstart",
      code: `# 1. Install zero-native-dependency CLI (Linux / macOS / Windows)
npm install -g ${hubOrigin}/dl/ck.tgz

# 2. Authenticate once (saved with 0600 permissions)
ck login --hub ${hubOrigin}

# 3. Auto-bind 8+ coding hosts (Claude Code / Codex / Windsurf / Gemini CLI / OpenCode)
ck bind --team my-team

# 4. Cold-start any Git repo + bootstrap 4 Living Pages
ck import --git . --team my-team --bootstrap-pages`,
    },
    cluster: {
      labelZh: "Docker HA 集群",
      labelEn: "Docker HA Cluster",
      code: `# Spin up 2x Hub Nodes + Nginx LB (SSE-ready) + PostgreSQL 17 (pgvector) + Redis 7 Bus
export CK_PG_PASSWORD="strong_random_password"
docker compose -f docker-compose.cluster.yml up -d --build

# Verify cluster topology & Redis Pub/Sub cross-node fan-out
curl -s -X POST http://127.0.0.1:8424/api/v1/cluster/status \\
  -H "Authorization: Bearer $CK_ADMIN_KEY" -H "Content-Type: application/json" -d '{}'`,
    },
    sdk: {
      labelZh: "TypeScript SDK (3行接入)",
      labelEn: "TypeScript SDK",
      code: `import OpenAI from "openai";
import { CinlanBrainClient, wrapOpenAI } from "@cinlan/knowledge-sdk";

const brain = new CinlanBrainClient({
  hubUrl: "${hubOrigin}",
  apiKey: process.env.CK_USER_KEY!,
  team: "engineering",
  scope: "project:core-api",
});

// Transparently compiles directives + Living Pages + Decision Models + Dreamed Hypotheses
const openai = wrapOpenAI(new OpenAI(), brain);`,
    },
    mcp: {
      labelZh: "18 同源 MCP 工具",
      labelEn: "18 Isomorphic MCP Tools",
      code: `// Streamable HTTP (/mcp) & Local stdio (ck mcp) expose the exact same 18 tools:
//
// Core Memory & Retrieval (7):
//   knowledge_search · knowledge_open · knowledge_history · knowledge_ask
//   knowledge_save   · knowledge_forget · knowledge_restore
//
// Governance & Collaboration (5):
//   knowledge_share · knowledge_status · knowledge_feedback
//   knowledge_link  · knowledge_session_report
//
// Cognitive Brain & Autonomous Thinking v3.0 (6):
//   knowledge_extract · knowledge_pages · knowledge_compile_context
//   knowledge_record_trajectory · knowledge_hypotheses · knowledge_dream`,
    },
  };
}

interface GraphNode {
  id: number;
  labelZh: string;
  labelEn: string;
  kind: "semantic" | "temporal" | "entity" | "causal";
  x: number;
  y: number;
  z: number;
  r: number;
}

interface GraphEdge {
  a: number;
  b: number;
  kind: "semantic" | "temporal" | "entity" | "causal";
}

const EDGE_COLORS: Record<GraphEdge["kind"], string> = {
  semantic: "#38bdf8",
  temporal: "#34d399",
  entity: "#f59e0b",
  causal: "#a78bfa",
};

function buildDemoGraph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const labels: { zh: string; en: string; kind: GraphNode["kind"] }[] = [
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

  // Deterministic Fibonacci sphere distribution for balanced 3D beauty
  const nodes: GraphNode[] = labels.map((item, i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / labels.length);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    const radius = 0.62 + ((i * 37) % 10) * 0.036;
    return {
      id: i,
      labelZh: item.zh,
      labelEn: item.en,
      kind: item.kind,
      x: radius * Math.sin(phi) * Math.cos(theta),
      y: radius * Math.cos(phi),
      z: radius * Math.sin(phi) * Math.sin(theta),
      r: i % 5 === 0 ? 6.2 : i % 3 === 0 ? 4.8 : 3.6,
    };
  });

  const edges: GraphEdge[] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = nodes[i]!.x - nodes[j]!.x;
      const dy = nodes[i]!.y - nodes[j]!.y;
      const dz = nodes[i]!.z - nodes[j]!.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 0.72 || (nodes[i]!.kind === nodes[j]!.kind && dist < 0.96 && (i + j) % 2 === 0)) {
        edges.push({ a: i, b: j, kind: nodes[i]!.kind });
      }
    }
  }
  return { nodes, edges };
}

function InteractiveBrainCanvas({ dark }: { dark: boolean }) {
  const { lang, tr } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [activeKinds, setActiveKinds] = useState<Record<GraphEdge["kind"], boolean>>({
    semantic: true,
    temporal: true,
    entity: true,
    causal: true,
  });
  const [hovered, setHovered] = useState<{ label: string; kind: GraphEdge["kind"]; x: number; y: number } | null>(null);

  const stateRef = useRef({
    rotY: 0.35,
    rotX: 0.22,
    dragging: false,
    lastX: 0,
    lastY: 0,
    paused: false,
    activeKinds: { semantic: true, temporal: true, entity: true, causal: true },
    dark,
    lang,
    projected: [] as { node: GraphNode; sx: number; sy: number; scale: number }[],
  });

  stateRef.current.paused = paused;
  stateRef.current.activeKinds = activeKinds;
  stateRef.current.dark = dark;
  stateRef.current.lang = lang;

  const graphRef = useRef(buildDemoGraph());

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(260, Math.round(rect.width));
      const h = Math.max(260, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      const st = stateRef.current;
      if (!st.paused && !st.dragging) {
        st.rotY += 0.0038;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // Subtle atmospheric radial aura
      const cx = w / 2;
      const cy = h / 2;
      const radiusPx = Math.min(w, h) * 0.42;
      const aura = ctx.createRadialGradient(cx, cy, 12, cx, cy, radiusPx * 1.25);
      if (st.dark) {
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

      const cosY = Math.cos(st.rotY);
      const sinY = Math.sin(st.rotY);
      const cosX = Math.cos(st.rotX);
      const sinX = Math.sin(st.rotX);

      const proj = graphRef.current.nodes.map((node) => {
        const x1 = node.x * cosY - node.z * sinY;
        const z1 = node.x * sinY + node.z * cosY;
        const y2 = node.y * cosX - z1 * sinX;
        const z2 = node.y * sinX + z1 * cosX;
        const fov = 2.6;
        const scale = fov / (fov - z2);
        return {
          node,
          sx: cx + x1 * radiusPx * scale,
          sy: cy + y2 * radiusPx * scale,
          z: z2,
          scale,
        };
      });
      st.projected = proj;

      // Draw edges
      for (const e of graphRef.current.edges) {
        if (!st.activeKinds[e.kind]) continue;
        const pa = proj[e.a]!;
        const pb = proj[e.b]!;
        const depthAlpha = Math.max(0.08, Math.min(0.45, ((pa.z + pb.z) / 2 + 1.1) * 0.24));
        ctx.beginPath();
        ctx.moveTo(pa.sx, pa.sy);
        ctx.lineTo(pb.sx, pb.sy);
        ctx.strokeStyle = EDGE_COLORS[e.kind];
        ctx.globalAlpha = depthAlpha;
        ctx.lineWidth = 1.05;
        ctx.stroke();
      }

      // Draw nodes back-to-front
      const sorted = [...proj].sort((a, b) => a.z - b.z);
      for (const p of sorted) {
        if (!st.activeKinds[p.node.kind]) continue;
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
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  const toggleKind = (k: GraphEdge["kind"]) =>
    setActiveKinds((prev) => ({ ...prev, [k]: !prev[k] }));

  return (
    <div className="ck-home-canvas-card">
      <div className="ck-home-canvas-head">
        <div className="ck-home-canvas-meta">
          <span className="ck-home-live-dot" />
          <span>{tr("交互式 4 维认知记忆网络（可拖动旋转）", "Interactive 4D Cognitive Memory Graph (Drag to orbit)")}</span>
        </div>
        <div className="ck-home-canvas-actions">
          <button
            type="button"
            className="ck-home-pill-btn"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? tr("继续旋转", "Resume") : tr("暂停旋转", "Pause")}
          >
            {paused ? <Play size={13} /> : <Pause size={13} />}
            <span>{paused ? tr("继续", "Play") : tr("暂停", "Pause")}</span>
          </button>
          <button
            type="button"
            className="ck-home-pill-btn"
            onClick={() => {
              stateRef.current.rotX = 0.22;
              stateRef.current.rotY = 0.35;
            }}
            aria-label={tr("重置视角", "Reset view")}
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>

      <div className="ck-home-canvas-stage">
        <canvas
          ref={canvasRef}
          className="ck-home-canvas"
          onPointerDown={(e) => {
            stateRef.current.dragging = true;
            stateRef.current.lastX = e.clientX;
            stateRef.current.lastY = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            if (stateRef.current.dragging) {
              const dx = e.clientX - stateRef.current.lastX;
              const dy = e.clientY - stateRef.current.lastY;
              stateRef.current.rotY += dx * 0.008;
              stateRef.current.rotX = Math.max(-1.2, Math.min(1.2, stateRef.current.rotX + dy * 0.008));
              stateRef.current.lastX = e.clientX;
              stateRef.current.lastY = e.clientY;
              setHovered(null);
              return;
            }
            let best: { label: string; kind: GraphEdge["kind"]; x: number; y: number; d: number } | null = null;
            for (const p of stateRef.current.projected) {
              if (!stateRef.current.activeKinds[p.node.kind]) continue;
              const d = Math.hypot(p.sx - mx, p.sy - my);
              if (d < 18 && (!best || d < best.d)) {
                best = {
                  label: stateRef.current.lang === "en" ? p.node.labelEn : p.node.labelZh,
                  kind: p.node.kind,
                  x: p.sx,
                  y: p.sy,
                  d,
                };
              }
            }
            setHovered(best ? { label: best.label, kind: best.kind, x: best.x, y: best.y } : null);
          }}
          onPointerUp={() => {
            stateRef.current.dragging = false;
          }}
          onPointerLeave={() => {
            stateRef.current.dragging = false;
            setHovered(null);
          }}
        />
        {hovered && (
          <div className="ck-home-tooltip" style={{ left: hovered.x, top: hovered.y }}>
            <i style={{ background: EDGE_COLORS[hovered.kind] }} />
            <span>{hovered.label}</span>
          </div>
        )}
      </div>

      <div className="ck-home-canvas-legend">
        {(
          [
            ["semantic", tr("语义 Semantic", "Semantic")],
            ["temporal", tr("时间 Temporal", "Temporal")],
            ["entity", tr("实体 Entity", "Entity")],
            ["causal", tr("因果与假设 Causal", "Causal & Hypotheses")],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className="ck-home-legend-chip"
            data-on={activeKinds[k]}
            onClick={() => toggleKind(k)}
          >
            <i style={{ background: EDGE_COLORS[k] }} />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function HomePage(props: { dark: boolean; toggleTheme(): void; isSignedIn: boolean }) {
  const navigate = useNavigate();
  const { lang, toggleLang, tr } = useI18n();
  const [codeTab, setCodeTab] = useState<CodeTab>("cli");
  const [copied, setCopied] = useState(false);
  const hubOrigin = typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://your-hub.example.com";
  const snippets = getCodeSnippets(hubOrigin);

  const goConsole = () => navigate(props.isSignedIn ? "/panel/space" : "/panel/login");

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippets[codeTab].code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard may be blocked in insecure contexts */
    }
  };

  return (
    <div className="ck-home">
      {/* Top Navigation */}
      <header className="ck-home-nav">
        <div className="ck-home-nav-inner">
          <a
            href="/panel/home"
            className="ck-home-brand"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            <BrandMark size={30} />
            <strong>{tr("星澜记忆", "Cinlan Memory")}</strong>
            <span className="ck-home-ver">v3.0</span>
          </a>

          <nav className="ck-home-links" aria-label={tr("首页导航", "Homepage navigation")}>
            <a href="#benchmarks">{tr("实测基准", "Benchmarks")}</a>
            <a href="#autonomous">{tr("自主思考", "Autonomous Brain")}</a>
            <a href="#cluster">{tr("5平台与集群", "Cluster & OS")}</a>
            <a href="#quickstart">{tr("快速开始", "Quickstart")}</a>
          </nav>

          <div className="ck-home-nav-right">
            <a className="ck-home-icon-btn" href={GITHUB_URL} target="_blank" rel="noopener noreferrer" title="GitHub">
              <svg viewBox="0 0 16 16" width="17" height="17" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
              </svg>
            </a>
            <button type="button" className="ck-home-icon-btn" onClick={toggleLang} aria-label="Toggle language">
              {lang === "zh" ? "EN" : "中"}
            </button>
            <button type="button" className="ck-home-icon-btn" onClick={props.toggleTheme} aria-label="Toggle theme">
              {props.dark ? <SunnyIcon /> : <MoonIcon />}
            </button>
            <button type="button" className="ck-home-cta-sm" onClick={goConsole}>
              {props.isSignedIn ? tr("进入控制台", "Open Console") : tr("登录控制台", "Sign In")}
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </header>

      <main className="ck-home-main">
        {/* Hero */}
        <section className="ck-home-hero">
          <div className="ck-home-hero-copy">
            <div className="ck-home-eyebrow">
              <Sparkles size={14} />
              <span>{tr("v3.0 · 自主思考的云端认知大脑操作系统", "v3.0 · Autonomous Cognitive Cloud Brain OS")}</span>
            </div>
            <h1>
              {tr("不止记住过去，", "Agent Memory That ")}
              <span>{tr("更能自主推演未来。", "Thinks & Evolves.")}</span>
            </h1>
            <p className="ck-home-lead">
              {tr(
                "面向超级 Agent、多 Agent 蜂群与工程团队的云端长期记忆基础设施。融合四路并行检索、常驻活页面、领域无关的自主思考引擎（Trajectory → Decision Model → Dreaming）与 PostgreSQL + Redis 高可用集群，让每次会话越用越聪明。",
                "Enterprise-grade long-term memory infrastructure for autonomous agents and engineering swarms. Combines 4-way parallel retrieval, Living Pages, domain-agnostic autonomous dreaming, and PostgreSQL + Redis horizontal clustering.",
              )}
            </p>
            <div className="ck-home-hero-actions">
              <button type="button" className="ck-home-btn-primary" onClick={goConsole}>
                <span>{props.isSignedIn ? tr("进入记忆星图控制台", "Enter Memory Console") : tr("登录在线控制台", "Sign In to Console")}</span>
                <ArrowRight size={16} />
              </button>
              <a className="ck-home-btn-ghost" href="#quickstart">
                <Terminal size={15} />
                <span>{tr("3 分钟快速部署", "3-Min Quickstart")}</span>
              </a>
              <a className="ck-home-btn-ghost" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
                <GitBranch size={15} />
                <span>GitHub (Apache-2.0)</span>
              </a>
            </div>
            <div className="ck-home-stat-strip">
              <div>
                <strong>93.3%</strong>
                <span>{tr("60 题长程准确率", "60-Case Accuracy")}</span>
              </div>
              <div>
                <strong>0.67 ms</strong>
                <span>{tr("主动编译 p50", "Compile p50")}</span>
              </div>
              <div>
                <strong>18</strong>
                <span>{tr("双面同源 MCP", "Isomorphic MCP")}</span>
              </div>
              <div>
                <strong>5 OS</strong>
                <span>{tr("原生跨平台 + 集群", "Native + Cluster")}</span>
              </div>
            </div>
          </div>

          <InteractiveBrainCanvas dark={props.dark} />
        </section>

        {/* Section 1: Real Reproducible Benchmarks */}
        <section id="benchmarks" className="ck-home-section">
          <div className="ck-home-sec-head">
            <span className="ck-home-kicker">{tr("公开可复现基准 · 真实实测数据", "REPRODUCIBLE BENCHMARKS · REAL MEASURED NUMBERS")}</span>
            <h2>{tr("准确性、低延迟与极致内存控制", "Proven Retrieval Accuracy, Sub-50ms Latency & Lean Footprint")}</h2>
            <p>
              {tr(
                "所有数据均由仓库内置脚本 pnpm bench:accuracy 与 pnpm bench:perf 在本地离线隔离库实测得出，零云端刷分、零手工修饰。",
                "Every figure below is measured directly by pnpm bench:accuracy and pnpm bench:perf on isolated local databases — zero external API cherry-picking.",
              )}
            </p>
          </div>

          <div className="ck-home-bench-grid">
            {/* Left: 6-category accuracy bars */}
            <div className="ck-home-card">
              <div className="ck-home-card-top">
                <div>
                  <h3>{tr("60 题长程多会话准确性评测", "60-Case Long-Horizon Accuracy")}</h3>
                  <span className="ck-home-sub">{tr("Cinlan v3.0 四路认知引擎 vs 纯 FTS5 词面基线", "Cinlan v3.0 4-Way Engine vs Pure FTS5 Baseline")}</span>
                </div>
                <div className="ck-home-score-pill">
                  <strong>93.3%</strong>
                  <span>vs 36.7% FTS</span>
                </div>
              </div>
              <div className="ck-home-bars">
                {ACCURACY_ROWS.map((row) => (
                  <div key={row.id} className="ck-home-bar-row">
                    <div className="ck-home-bar-meta">
                      <span>{lang === "en" ? row.en : row.zh}</span>
                      <strong>
                        {row.cinlan.toFixed(0)}% <small>({row.detail})</small>
                      </strong>
                    </div>
                    <div className="ck-home-track">
                      <div className="ck-home-fill-ck" style={{ width: `${row.cinlan}%` }} />
                    </div>
                    <div className="ck-home-track ck-home-track-thin">
                      <div className="ck-home-fill-fts" style={{ width: `${Math.max(2, row.fts)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="ck-home-bar-foot">
                <span><i className="ck-dot-ck" />Cinlan v3.0 (56/60)</span>
                <span><i className="ck-dot-fts" />Pure FTS5 (22/60)</span>
                <code>pnpm bench:accuracy</code>
              </div>
            </div>

            {/* Right: Performance & Memory Footprint */}
            <div className="ck-home-perf-col">
              <div className="ck-home-perf-card">
                <div className="ck-home-perf-icon"><Zap size={18} /></div>
                <div>
                  <span className="ck-home-sub">{tr("四路混合检索延迟（BM25 + 向量 + 图谱 + 时间）", "4-Way Hybrid Search Latency")}</span>
                  <div className="ck-home-perf-val">10.99 ms <small>p50 @ 1k</small></div>
                  <p>{tr("5,000 条带向量资产：p50 44.36 ms · p95 51.72 ms · p99 57.45 ms", "At 5,000 vectorized assets: p50 44.36 ms · p95 51.72 ms · p99 57.45 ms")}</p>
                </div>
              </div>
              <div className="ck-home-perf-card">
                <div className="ck-home-perf-icon"><Cpu size={18} /></div>
                <div>
                  <span className="ck-home-sub">{tr("主动上下文编译（Directives + 活页 + 策略 + 假设）", "Proactive Context Compilation")}</span>
                  <div className="ck-home-perf-val">0.67 ms <small>p50 @ 1k</small></div>
                  <p>{tr("5,000 资产规模下仅 1.60 ms p50（p95 2.52 ms），含 XML 防闭合净化", "Only 1.60 ms p50 (p95 2.52 ms) at 5k scale with XML frame escaping")}</p>
                </div>
              </div>
              <div className="ck-home-perf-card">
                <div className="ck-home-perf-icon"><Database size={18} /></div>
                <div>
                  <span className="ck-home-sub">{tr("进程内存占用与磁盘体积", "Runtime Memory & Disk Footprint")}</span>
                  <div className="ck-home-perf-val">130.4 MB <small>RSS @ 1k</small></div>
                  <p>{tr("1k 资产 DB 仅 4.64 MB；5k 资产 RSS 168.4 MB、DB 21.43 MB（写入 233~392 ops/s）", "1k DB 4.64 MB · 5k RSS 168.4 MB, DB 21.43 MB (233–392 writes/s)")}</p>
                </div>
              </div>
              <div className="ck-home-perf-card">
                <div className="ck-home-perf-icon"><ShieldCheck size={18} /></div>
                <div>
                  <span className="ck-home-sub">{tr("企业级安全防线（100% 隔离与投毒防御）", "Zero-Leak RBAC & Prompt-Injection Guard")}</span>
                  <div className="ck-home-perf-val">100% <small>{tr("零越权 / 零闭合", "Isolation")}</small></div>
                  <p>{tr("每跳检索内嵌 ACCESSIBLE_SQL，PII 自动脱敏，集群总线永不广播私有记忆", "ACCESSIBLE_SQL enforced per hop, PII redaction, private rows never cross cluster bus")}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Autonomous Thinking Brain v3.0 */}
        <section id="autonomous" className="ck-home-section">
          <div className="ck-home-sec-head">
            <span className="ck-home-kicker">{tr("自主思考内核 v3.0 · 越用越会举一反三", "AUTONOMOUS THINKING ENGINE v3.0")}</span>
            <h2>{tr("从“记住用户说过的”进化为“推演你没想到的”", "From Passive Recall to Domain-Agnostic Autonomous Reasoning")}</h2>
            <p>
              {tr(
                "不写死任何单一领域规则：无论是研发架构、排障定位、安全攻防演练还是业务增长，大脑持续从历史成败轨迹中抽象策略树，在后台自主推演盲区备选路径并在新会话主动投喂。",
                "Completely domain-agnostic: across engineering, incident triage, security exercises, or research, the brain abstracts decision trees from trajectories, dreams novel paths offline, and injects proactive alternatives automatically.",
              )}
            </p>
          </div>

          <div className="ck-home-flow-grid">
            <article className="ck-home-flow-card">
              <div className="ck-home-step-badge">01</div>
              <Brain size={22} />
              <h3>{tr("任务推理轨迹 (Trajectory)", "Reasoning Trajectories")}</h3>
              <p>
                {tr(
                  "自动沉淀每次任务的目标、前提、尝试策略、成功/阻断结果与环境负约束（支持 private / team 隔离），让失败尝试同样转化为认知资产。",
                  "Records goals, preconditions, attempted approaches, outcomes (success/failure/partial), and observed constraints with strict privacy boundaries.",
                )}
              </p>
            </article>
            <article className="ck-home-flow-card">
              <div className="ck-home-step-badge">02</div>
              <Compass size={22} />
              <h3>{tr("抽象决策模型 (Decision Model)", "Abstract Decision Models")}</h3>
              <p>
                {tr(
                  "脱离具体表象，归纳可跨项目迁移的「前提条件 → 多分支策略 → 预期信号 → 规避反模式」演化树，新场景自动匹配复用。",
                  "Generalizes recurring trajectories into transferable precondition → strategy branches → expected signals → anti-patterns trees.",
                )}
              </p>
            </article>
            <article className="ck-home-flow-card">
              <div className="ck-home-step-badge">03</div>
              <Lightbulb size={22} />
              <h3>{tr("后台自主推演 (Brain Dream)", "Background Dreaming")}</h3>
              <p>
                {tr(
                  "离线空闲时交叉比对多领域轨迹与失败约束，提出用户尚未显式想到的备选方案 B/C 与验证步骤（支持 LLM + 零外部模型确定性兜底）。",
                  "Cross-pollinates multi-domain trajectories offline to synthesize unprompted alternative paths and verification steps — works with or without an LLM.",
                )}
              </p>
            </article>
            <article className="ck-home-flow-card">
              <div className="ck-home-step-badge">04</div>
              <Sparkles size={22} />
              <h3>{tr("主动编译投喂 + 实证转正", "Proactive Injection & Promotion")}</h3>
              <p>
                {tr(
                  "通过 context/compile 主动注入 <decision_models> 与 <proactive_hypotheses> 并经 SSE/Webhook 推送；假设一经实证立即晋升为高置信经验记忆。",
                  "Injects matched decision models & hypotheses into every session via context/compile + SSE push; validated hypotheses auto-promote into verified experience memories.",
                )}
              </p>
            </article>
          </div>
        </section>

        {/* Section 3: 5-Platform & Single-Node -> Enterprise Cluster */}
        <section id="cluster" className="ck-home-section">
          <div className="ck-home-sec-head">
            <span className="ck-home-kicker">{tr("全平台兼容 · 平滑水平扩展", "5-PLATFORM NATIVE & HORIZONTAL CLUSTERING")}</span>
            <h2>{tr("从个人笔记本到多节点高可用集群，一套架构无缝升级", "One Engine — From Embedded Single Binary to Multi-Node HA Cluster")}</h2>
          </div>

          <div className="ck-home-os-strip">
            {[
              "Linux x86_64",
              "Linux ARM64",
              "macOS Apple Silicon (arm64)",
              "macOS Intel (x86_64)",
              "Windows x86_64",
              "Docker linux/amd64 + arm64",
            ].map((os) => (
              <span key={os} className="ck-home-os-pill">
                <Globe size={13} />
                {os}
              </span>
            ))}
          </div>

          <div className="ck-home-arch-grid">
            <div className="ck-home-card">
              <div className="ck-home-arch-head">
                <Layers size={20} />
                <div>
                  <h3>{tr("单机极简模式（零外部依赖）", "Embedded Single-Node Mode")}</h3>
                  <span className="ck-home-sub">{tr("适合个人超级 Agent 与 1~50 人研发团队", "Ideal for personal super-agents & teams up to 50 engineers")}</span>
                </div>
              </div>
              <ul className="ck-home-check-list">
                <li>{tr("单进程、单端口（8424）、单 SQLite WAL 文件（内置 FTS5 + sqlite-vec）", "Single process, single port (8424), single SQLite WAL DB (FTS5 + sqlite-vec)")}</li>
                <li>{tr("5,000 资产含向量常驻内存仅 168 MB，VACUUM INTO 热备份零停机", "168 MB RSS at 5k vectorized assets with zero-downtime VACUUM INTO hot backup")}</li>
                <li>{tr("内置中英双语零 API 本地向量，也支持在线热切任意 OpenAI 兼容模型", "Built-in zero-API bilingual vectors + hot-swappable OpenAI-compatible models")}</li>
              </ul>
            </div>

            <div className="ck-home-card ck-home-card-accent">
              <div className="ck-home-arch-head">
                <Server size={20} />
                <div>
                  <h3>{tr("高并发多节点 HA 集群模式", "Enterprise Multi-Node HA Cluster")}</h3>
                  <span className="ck-home-sub">{tr("适合百人以上组织、大规模多 Agent 蜂群与 99.95% 高可用", "Built for large organizations, agent swarms & high availability")}</span>
                </div>
              </div>
              <ul className="ck-home-check-list">
                <li>{tr("无状态多 Hub 节点挂载 Nginx LB（least_conn + SSE 零缓冲透传）", "Stateless multi-Hub pool behind Nginx LB (least_conn + zero-buffering SSE)")}</li>
                <li>{tr("PostgreSQL 17 + pgvector HNSW 索引 + pg_trgm 共享存储适配器", "PostgreSQL 17 + pgvector HNSW + pg_trgm storage adapter with full Schema v8 DDL")}</li>
                <li>{tr("零依赖原生 TCP Redis 7 RESP2 Pub/Sub 事件总线，跨节点实时 SSE 广播与回声抑制", "Zero-dep native TCP Redis RESP2 Pub/Sub bus for cross-node SSE fan-out with echo suppression")}</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Section 4: Interactive Quickstart */}
        <section id="quickstart" className="ck-home-section">
          <div className="ck-home-sec-head">
            <span className="ck-home-kicker">{tr("开箱即用", "DEVELOPER EXPERIENCE")}</span>
            <h2>{tr("选择你喜欢的方式，3 分钟接入星澜记忆", "Plug Into Any Agent, Host, or Cluster in 3 Minutes")}</h2>
          </div>

          <div className="ck-home-code-box">
            <div className="ck-home-code-tabs">
              {(Object.keys(snippets) as CodeTab[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="ck-home-code-tab"
                  data-active={codeTab === k}
                  onClick={() => setCodeTab(k)}
                >
                  {lang === "en" ? snippets[k].labelEn : snippets[k].labelZh}
                </button>
              ))}
              <button type="button" className="ck-home-copy-btn" onClick={() => void copySnippet()}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? tr("已复制", "Copied") : tr("复制", "Copy")}</span>
              </button>
            </div>
            <pre className="ck-home-code-pre">
              <code>{snippets[codeTab].code}</code>
            </pre>
          </div>
        </section>
      </main>

      <footer className="ck-home-footer">
        <div className="ck-home-footer-inner">
          <div className="ck-home-brand">
            <BrandMark size={22} />
            <span>{tr("星澜记忆中枢 Cinlan Memory Hub v3.0 · Apache-2.0 开源协议", "Cinlan Memory Hub v3.0 · Apache-2.0 Open Source")}</span>
          </div>
          <div className="ck-home-footer-links">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a href={`${GITHUB_URL}/releases`} target="_blank" rel="noopener noreferrer">Releases</a>
            <button type="button" onClick={goConsole}>{tr("进入控制台 →", "Open Console →")}</button>
          </div>
        </div>
      </footer>
    </div>
  );
}
