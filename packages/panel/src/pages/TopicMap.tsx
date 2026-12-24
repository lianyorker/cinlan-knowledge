import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, Expand, Minimize, Minus, Orbit, Pause, Play, Plus, RotateCw } from "lucide-react";
import type { Asset, AssetLink } from "@cinlan/knowledge-sdk";
import type {
  BinaryOrbitsHandle,
  GalaxyGraphEdge,
  GalaxyMemoryNode,
  ProjectedNode,
} from "../components/cosmos/BinaryOrbits.js";

/** 按需懒加载 Three.js 旋涡星云引擎（546KB），列表/检索/控制台首屏零加载开销。 */
const BinaryOrbits = lazy(() => import("../components/cosmos/BinaryOrbits.js"));
import { assetTypeLabel, memoryLayerLabel } from "../lib/format.js";
import { tr } from "../lib/i18n.js";
import { deliveryStatus, MAX_STARS, primaryTopic, topicName, total, type Receipt, type Topic } from "../lib/space.js";
import {
  computeConstellationLayout,
  computeStarHeat,
  renderCosmosCanvas,
  spectralColor,
  type CognitiveTier,
  type LayoutTopicInput,
} from "../lib/nebula.js";

interface MapProps {
  topics: Topic[];
  rows: Asset[];
  links?: AssetLink[];
  receipt?: Receipt | null;
  topic?: string;
  selected?: string;
  select(id: string): void;
  filter(topic?: string): void;
  toList(): void;
}

const colors = ["#6457dc", "#099689", "#dc8238", "#bd5db4", "#4684ce", "#879444"];
export function hue(index: number): CSSProperties {
  return { "--topic": colors[Math.max(0, index) % colors.length] } as CSSProperties;
}

function tierOf(asset: Asset, receipt: Receipt | null | undefined): { tier: CognitiveTier; tierNum: number; label: string } {
  const expired = asset.expires_at !== null && Date.parse(asset.expires_at) <= Date.now();
  if (expired || asset.status === "deprecated") {
    return { tier: "warn", tierNum: 3, label: expired ? tr("已过期", "Expired") : tr("已弃用", "Deprecated") };
  }
  const d = deliveryStatus(receipt ?? null, asset);
  if (d.tone === "direct") return { tier: "direct", tierNum: 2, label: d.label };
  if (d.tone === "catalog") return { tier: "catalog", tierNum: 1, label: d.label };
  if (d.tone === "warn") return { tier: "warn", tierNum: 3, label: d.label };
  return { tier: "pool", tierNum: 0, label: tr("检索池", "Search Pool") };
}

/** 确定性字符串哈希 -> [0, 1)，确保同一记忆在旋臂里的轨道要素稳定可复现。 */
function hashStr(s: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

const TAU = Math.PI * 2;
const DEFAULT_TILT = 56;
const DEFAULT_YAW = 0;
const SPIRAL_ARMS = 3;
const SPIRAL_TWIST = 3.45;

/** 把主题色柔和混合进星系自身的白炽/淡紫恒星光谱，消除外贴彩色贴纸感。 */
function starlightTint(rgb01: readonly [number, number, number], tier: CognitiveTier): [number, number, number] {
  if (tier === "warn") return [1.0, 0.78, 0.48];
  const base: readonly [number, number, number] =
    tier === "direct" ? [0.98, 0.95, 1.0] : [0.92, 0.88, 1.0];
  const mix = tier === "direct" ? 0.28 : 0.4;
  return [
    base[0] * (1 - mix) + rgb01[0] * mix,
    base[1] * (1 - mix) + rgb01[1] * mix,
    base[2] * (1 - mix) + rgb01[2] * mix,
  ];
}

interface GalaxyBuildResult {
  memoryNodes: GalaxyMemoryNode[];
  assetById: Map<string, Asset>;
  topicColorHex: Map<string, string>;
}

/**
 * 把全部记忆直接编织进旋涡星系的三条对数旋臂亮脊中（与 5.6 万颗星尘同轨道方程共转）：
 * - 不再把主题排成外圈圆环，每条记忆直接生在 3 条明亮旋臂内部（a ∈ [0.16, 0.78]）；
 * - 核心全文注入（direct）靠内中段亮脊，目录（catalog）居中臂，检索池（pool）顺旋臂舒展；
 * - 一次性盘面反拥挤微调保证两星盘面间距 ≥ 0.145，共转全程彼此间距恒定不挤叠。
 */
function buildGalaxyEmbedding(input: {
  shown: Topic[];
  allTopics: Topic[];
  groupedRows: Map<string, Asset[]>;
  receipt: Receipt | null;
  grouped: boolean;
  perTopic: number;
  selectedId?: string;
  hoveredId?: string;
  hoveredTopic?: string;
  linkedNeighbors: Set<string>;
}): GalaxyBuildResult {
  const {
    shown,
    allTopics,
    groupedRows,
    receipt,
    grouped,
    perTopic,
    selectedId,
    hoveredId,
    hoveredTopic,
    linkedNeighbors,
  } = input;

  const assetById = new Map<string, Asset>();
  const topicColorHex = new Map<string, string>();
  const rawItems: {
    asset: Asset;
    topic: string;
    arm: number;
    rgb01: readonly [number, number, number];
    tier: CognitiveTier;
    tierNum: number;
    heat: number;
    a: number;
    psi: number;
    z: number;
  }[] = [];

  // 先为所有主题登记主题微色相
  for (const tp of shown) {
    const colorIdx = Math.max(0, allTopics.findIndex((x) => x.topic === tp.topic));
    topicColorHex.set(tp.topic, spectralColor(colorIdx).hex);
  }

  if (!grouped) {
    // 把各主题的记忆按所属旋臂分组，沿旋臂亮脊均匀延展（大主题靠核心亮臂，小主题自然穿插在中外臂）
    const armBuckets: { asset: Asset; topic: string; rgb01: readonly [number, number, number] }[][] = [[], [], []];
    const single = shown.length === 1;
    shown.forEach((tp, ti) => {
      const colorIdx = Math.max(0, allTopics.findIndex((x) => x.topic === tp.topic));
      const spec = spectralColor(colorIdx);
      const rgb01: [number, number, number] = [spec.rgb[0] / 255, spec.rgb[1] / 255, spec.rgb[2] / 255];
      const entries = (groupedRows.get(tp.topic) ?? []).slice(0, perTopic);
      entries.forEach((asset, idx) => {
        const arm = single ? idx % SPIRAL_ARMS : ti % SPIRAL_ARMS;
        armBuckets[arm]!.push({ asset, topic: tp.topic, rgb01 });
      });
    });

    armBuckets.forEach((bucket, arm) => {
      // 同条旋臂内：core/direct 靠内臂亮核，catalog 居中，pool 顺旋臂向外舒展
      const sorted = bucket
        .map((entry) => {
          const tMeta = tierOf(entry.asset, receipt);
          const heat = computeStarHeat({
            layer: entry.asset.layer,
            type: entry.asset.type,
            tier: tMeta.tier,
            usageCount: entry.asset.usage_count,
            proofCount: entry.asset.source.proof_count ?? entry.asset.source.session_ids?.length ?? 1,
            updatedAt: entry.asset.updated_at,
          });
          return { ...entry, tMeta, heat };
        })
        .sort((a, b) => b.tMeta.tierNum - a.tMeta.tierNum || b.heat - a.heat || a.asset.id.localeCompare(b.asset.id));

      const n = Math.max(1, sorted.length);
      sorted.forEach((entry, idx) => {
        assetById.set(entry.asset.id, entry.asset);
        const frac = (idx + 0.5) / n;
        // 沿星系径向指数密度落点：核心亮臂饱满，绝不挤在最外黑边
        const aBase = 0.16 + Math.pow(frac, 0.84) * 0.62;
        const a = Math.min(0.8, Math.max(0.14, aBase + (hashStr(entry.asset.id, 1) - 0.5) * 0.04));
        // 精确贴合 BinaryOrbits 的对数旋臂方程：th + uTwist * ln(a) = 2π * arm / 3
        const armCrest = (arm * TAU) / SPIRAL_ARMS - SPIRAL_TWIST * Math.log(Math.max(a, 1e-3));
        // 轻微横臂弥散，让星粒自然嵌在旋臂星带内部而非死板排成一线
        const crossSpread = (hashStr(entry.asset.id, 2) - 0.5) * (0.16 + a * 0.14);
        const psi = armCrest + crossSpread;
        const z = (hashStr(entry.asset.id, 3) - 0.5) * (0.065 * (0.45 + 0.55 * Math.exp(-a / 0.35)));

        rawItems.push({
          asset: entry.asset,
          topic: entry.topic,
          arm,
          rgb01: entry.rgb01,
          tier: entry.tMeta.tier,
          tierNum: entry.tMeta.tierNum,
          heat: entry.heat,
          a,
          psi,
          z,
        });
      });
    });

    // 一次性盘面防拥挤微调（运行于静态轨道要素空间，共转全程间距恒定零跳动）
    const pts = rawItems.map((item) => ({ x: item.a * Math.cos(item.psi), y: item.a * Math.sin(item.psi) }));
    const minDisk = 0.14;
    for (let iter = 0; iter < 16; iter++) {
      let moved = false;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const p = pts[i]!;
          const q = pts[j]!;
          let dx = q.x - p.x;
          let dy = q.y - p.y;
          const d = Math.hypot(dx, dy);
          if (d < minDisk) {
            if (d < 1e-4) {
              const ang = (i * 2.39996 + j) % TAU;
              dx = Math.cos(ang);
              dy = Math.sin(ang);
            } else {
              dx /= d;
              dy /= d;
            }
            const push = (minDisk - d) * 0.52;
            p.x -= dx * push;
            p.y -= dy * push;
            q.x += dx * push;
            q.y += dy * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    for (let i = 0; i < rawItems.length; i++) {
      const p = pts[i]!;
      const r = Math.min(0.84, Math.max(0.13, Math.hypot(p.x, p.y)));
      rawItems[i]!.a = r;
      rawItems[i]!.psi = Math.atan2(p.y, p.x);
    }
  }

  const memoryNodes: GalaxyMemoryNode[] = rawItems.map((item) => {
    const emphasis =
      item.asset.id === selectedId
        ? 3
        : item.asset.id === hoveredId
          ? 2
          : linkedNeighbors.has(item.asset.id) || (hoveredTopic !== undefined && hoveredTopic === item.topic)
            ? 1
            : 0;

    return {
      id: item.asset.id,
      a: item.a,
      psi: item.psi,
      z: item.z,
      color: starlightTint(item.rgb01, item.tier),
      size: 0.58 + item.heat * 0.78,
      tier: item.tierNum,
      emphasis,
      seed: hashStr(item.asset.id, 7),
    };
  });

  return { memoryNodes, assetById, topicColorHex };
}

interface StageViewportProps {
  large: boolean;
  shown: Topic[];
  topics: Topic[];
  groupedRows: Map<string, Asset[]>;
  links: AssetLink[];
  receipt: Receipt | null;
  grouped: boolean;
  compact: boolean;
  perTopic: number;
  zoom: number;
  cameraZoom: number;
  onCameraZoomWheel(deltaY: number): void;
  focusNodeId: string | null;
  onFocusNode(id: string | null): void;
  yaw: number;
  tilt: number;
  onOrbitDelta(dYaw: number, dTilt: number): void;
  flowing: boolean;
  pulseSeq: number;
  selected?: string;
  hover?: Asset;
  setHover(asset?: Asset): void;
  hoveredTopic?: string;
  onSelect(asset: Asset): void;
}

function GalaxyViewport({
  large,
  shown,
  topics,
  groupedRows,
  links,
  receipt,
  grouped,
  compact,
  perTopic,
  zoom,
  cameraZoom,
  onCameraZoomWheel,
  focusNodeId,
  onFocusNode,
  yaw,
  tilt,
  onOrbitDelta,
  flowing,
  pulseSeq,
  selected,
  hover,
  setHover,
  hoveredTopic,
  onSelect,
}: StageViewportProps) {
  const skyRef = useRef<HTMLDivElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const orbitsRef = useRef<BinaryOrbitsHandle>(null);
  const starElRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tooltipRef = useRef<HTMLDivElement>(null);
  const projPosRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{
    mode: "pan" | "orbit";
    x: number;
    y: number;
    left: number;
    top: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const inertiaRaf = useRef(0);
  const inertiaVel = useRef({ yaw: 0, tilt: 0 });
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 720, h: 440 });
  const [webglFailed, setWebglFailed] = useState(false);

  // 触发中心星波（复位/旋转按钮）
  useEffect(() => {
    if (pulseSeq > 0) orbitsRef.current?.ripple();
  }, [pulseSeq]);

  // 清理拖拽惯性动画
  useEffect(() => () => cancelAnimationFrame(inertiaRaf.current), []);

  // 滚轮 3D 摄像机飞入缩放（仅在 zoom === 1 时生效；zoom > 1 时保留原生滚动平移契约）
  useEffect(() => {
    const el = skyRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (zoom > 1 || Math.abs(event.deltaY) < 0.5) return;
      event.preventDefault();
      onCameraZoomWheel(event.deltaY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoom, onCameraZoomWheel]);

  // 同步量测容器可用宽高
  useLayoutEffect(() => {
    const el = skyRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(260, Math.round(el.clientWidth));
      const h = Math.max(320, Math.round(el.clientHeight || (large ? 620 : 448)));
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [large]);

  const stageW = Math.round(box.w * zoom);
  const stageH = Math.round(box.h * zoom);

  // 悬停或选中时仅高亮显式知识图谱关联的直接邻居（零常态蜘蛛网）
  const activeFocusId = hover?.id ?? selected;
  const { linkedNeighbors, activeEdges } = useMemo(() => {
    const neighbors = new Set<string>();
    const edges: GalaxyGraphEdge[] = [];
    if (!activeFocusId || links.length === 0) return { linkedNeighbors: neighbors, activeEdges: edges };
    const relColor = (rel: string): [number, number, number] => {
      if (rel === "derived_from") return [1.0, 0.85, 0.48];
      if (rel === "supersedes") return [1.0, 0.62, 0.46];
      if (rel === "contradicts") return [1.0, 0.42, 0.54];
      if (rel === "depends_on") return [0.46, 0.94, 0.84];
      return [0.64, 0.88, 1.0];
    };
    for (const l of links) {
      if (l.from_asset_id === activeFocusId) {
        neighbors.add(l.to_asset_id);
        edges.push({ fromId: l.from_asset_id, toId: l.to_asset_id, color: relColor(l.relation) });
      } else if (l.to_asset_id === activeFocusId) {
        neighbors.add(l.from_asset_id);
        edges.push({ fromId: l.from_asset_id, toId: l.to_asset_id, color: relColor(l.relation) });
      }
    }
    return { linkedNeighbors: neighbors, activeEdges: edges };
  }, [activeFocusId, links]);

  const galaxy = useMemo(
    () =>
      buildGalaxyEmbedding({
        shown,
        allTopics: topics,
        groupedRows,
        receipt,
        grouped,
        perTopic,
        selectedId: selected,
        hoveredId: hover?.id,
        hoveredTopic,
        linkedNeighbors,
      }),
    [shown, topics, groupedRows, receipt, grouped, perTopic, selected, hover?.id, hoveredTopic, linkedNeighbors],
  );

  // 单主题钻取时把整座星系切入该主题星光光谱；全览用深紫/粉白星系原色
  const palette: [string, string] = useMemo(() => {
    if (shown.length === 1 && shown[0]) {
      const idx = Math.max(0, topics.findIndex((x) => x.topic === shown[0]!.topic));
      return [spectralColor(idx).hex, "#FFE4F7"];
    }
    return ["#7B4DFF", "#FFC2EE"];
  }, [shown, topics]);

  // 纯 GPU 合成层同步（transform: translate3d）：零浏览器 Layout 重排，桌面/手机 60 FPS 丝滑共转
  const handleProject = useCallback((nodes: ProjectedNode[]) => {
    const posMap = projPosRef.current;
    posMap.clear();
    for (const n of nodes) {
      posMap.set(n.id, { x: n.x, y: n.y });
      const el = starElRefs.current.get(n.id);
      if (el) {
        el.style.transform = `translate3d(${n.x.toFixed(1)}px, ${n.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      }
    }
    const tipEl = tooltipRef.current;
    if (tipEl && tipEl.dataset.starId) {
      const p = posMap.get(tipEl.dataset.starId);
      if (p) {
        tipEl.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, calc(-100% - 16px))`;
      }
    }
  }, []);

  // WebGL2 不可用时的 Canvas 2D 回退
  const fallbackLayout = useMemo(() => {
    if (!webglFailed) return null;
    const topicInputs: LayoutTopicInput[] = shown.map((tp) => {
      const colorIndex = Math.max(0, topics.findIndex((x) => x.topic === tp.topic));
      const entries = grouped ? [] : (groupedRows.get(tp.topic) ?? []).slice(0, perTopic);
      return {
        topic: tp.topic,
        count: tp.count,
        colorIndex,
        stars: entries.map((a) => ({
          id: a.id,
          title: a.title,
          type: a.type,
          tier: tierOf(a, receipt).tier,
          heat: 0.7,
          tags: a.tags,
        })),
      };
    });
    return computeConstellationLayout({
      width: stageW,
      height: stageH,
      topics: topicInputs,
      yawOffset: yaw,
      pitchOffset: (tilt - DEFAULT_TILT) / 60,
      grouped,
      compact,
    });
  }, [webglFailed, shown, topics, groupedRows, grouped, perTopic, receipt, stageW, stageH, yaw, tilt, compact]);

  useEffect(() => {
    if (!webglFailed || !fallbackLayout) return;
    const canvas = fallbackCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(stageW * dpr);
    canvas.height = Math.round(stageH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderCosmosCanvas(ctx, fallbackLayout, {
      timeSec: 0,
      dark: true,
      hoveredId: hover?.id,
      selectedId: selected,
      hoveredTopic,
    });
    handleProject(
      fallbackLayout.stars.map((s) => ({ id: s.id, x: s.x, y: s.y, depth: 3.4, scale: s.depthScale })),
    );
  }, [webglFailed, fallbackLayout, stageW, stageH, hover?.id, selected, hoveredTopic, handleProject]);

  const hoverMeta = hover ? tierOf(hover, receipt) : null;
  const hoverPos = hover ? projPosRef.current.get(hover.id) : undefined;
  const hoverTopicLabel = hover ? topicName(primaryTopic(hover)) : "";

  const startInertia = () => {
    cancelAnimationFrame(inertiaRaf.current);
    const step = () => {
      const v = inertiaVel.current;
      if (Math.abs(v.yaw) < 0.0004 && Math.abs(v.tilt) < 0.015) return;
      onOrbitDelta(v.yaw, v.tilt);
      v.yaw *= 0.91;
      v.tilt *= 0.89;
      inertiaRaf.current = requestAnimationFrame(step);
    };
    inertiaRaf.current = requestAnimationFrame(step);
  };

  return (
    <div
      ref={skyRef}
      className="space-sky sp-cosmos-sky"
      tabIndex={0}
      role="region"
      aria-label={tr("3D 旋涡记忆星图，可拖动立体旋转、滚轮飞入或点击恒星查看记忆", "3D Spiral Memory Nebula — drag to orbit, scroll to zoom in, click stars to inspect")}
      data-zoomed={zoom > 1}
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest("button")) return;
        cancelAnimationFrame(inertiaRaf.current);
        inertiaVel.current = { yaw: 0, tilt: 0 };
        const el = event.currentTarget;
        dragRef.current = {
          mode: zoom > 1 ? "pan" : "orbit",
          x: event.clientX,
          y: event.clientY,
          left: el.scrollLeft,
          top: el.scrollTop,
          vx: 0,
          vy: 0,
          moved: false,
        };
        el.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const d = dragRef.current;
        if (!d) return;
        const dx = event.clientX - d.x;
        const dy = event.clientY - d.y;
        if (Math.hypot(dx, dy) > 2) d.moved = true;
        if (d.mode === "pan") {
          event.currentTarget.scrollLeft = d.left - dx;
          event.currentTarget.scrollTop = d.top - dy;
        } else {
          const dYaw = dx * 0.0075;
          const dTilt = dy * 0.28;
          onOrbitDelta(dYaw, dTilt);
          d.vx = dYaw;
          d.vy = dTilt;
          d.x = event.clientX;
          d.y = event.clientY;
        }
      }}
      onPointerUp={(event) => {
        const d = dragRef.current;
        if (d && d.mode === "orbit" && d.moved) {
          inertiaVel.current = { yaw: d.vx * 0.75, tilt: d.vy * 0.65 };
          startInertia();
        }
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          onOrbitDelta(0.18, 0);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          onOrbitDelta(-0.18, 0);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          onOrbitDelta(0, -6);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          onOrbitDelta(0, 6);
        }
      }}
    >
      <div className="sp-cosmos-stage" style={{ width: `${stageW}px`, height: `${stageH}px` }}>
        {!webglFailed ? (
          <Suspense fallback={<div className="sp-webgl-host" style={{ backgroundColor: "#04020B" }} />}>
            <BinaryOrbits
              ref={orbitsRef}
              className="sp-webgl-host"
              colors={palette}
              backgroundColor="#04020B"
              mode="glow"
              stars={large ? 72000 : box.w < 640 ? 22000 : 54000}
              quality={box.w < 640 ? 0.8 : 1}
              starSize={large ? 1.85 : 1.72}
              sparkle={0.56}
              arms={SPIRAL_ARMS}
              twist={SPIRAL_TWIST}
              armStrength={0.56}
              dust={0.52}
              core={1.08}
              coreSize={0.075}
              thickness={0.036}
              yaw={yaw}
              tilt={tilt}
              roll={-6}
              scale={large ? 1.08 : 1.04}
              cameraZoom={cameraZoom}
              focusNodeId={focusNodeId}
              orbitSlowdown={Boolean(hover)}
              centerX={0.5}
              centerY={0.5}
              speed={0.62}
              twinkle={0.34}
              depth={0.46}
              glow={0.58}
              intensity={1.15}
              hoverWake
              clickRipple
              hoverBoost={0.38}
              paused={!flowing}
              memoryNodes={galaxy.memoryNodes}
              activeEdges={activeEdges}
              onProject={handleProject}
              onFallback={() => setWebglFailed(true)}
            />
          </Suspense>
        ) : (
          <canvas ref={fallbackCanvasRef} className="sp-cosmos-canvas" aria-hidden="true" />
        )}

        {/* 透明恒星命中层：纯 GPU translate3d 与旋臂共转恒星 0px 对齐，平时完全隐形 */}
        {galaxy.memoryNodes.map((node) => {
          const asset = galaxy.assetById.get(node.id);
          if (!asset) return null;
          const tMeta = tierOf(asset, receipt);
          const hex = galaxy.topicColorHex.get(primaryTopic(asset)) ?? "#B9A7FF";
          return (
            <button
              key={node.id}
              ref={(el) => {
                if (el) starElRefs.current.set(node.id, el);
                else starElRefs.current.delete(node.id);
              }}
              type="button"
              className="sp-star sp-cosmos-star"
              data-kind={asset.type}
              data-tier={tMeta.tier}
              data-linked={linkedNeighbors.has(node.id) || undefined}
              style={{ "--cosmos": hex } as CSSProperties}
              aria-label={asset.title}
              aria-pressed={asset.id === selected}
              onClick={() => {
                orbitsRef.current?.rippleAtNode(node.id);
                onFocusNode(node.id);
                onSelect(asset);
              }}
              onMouseEnter={() => setHover(asset)}
              onMouseLeave={() => setHover(undefined)}
              onFocus={() => setHover(asset)}
              onBlur={() => setHover(undefined)}
            >
              <span aria-hidden="true" />
            </button>
          );
        })}

        {/* 悬停记忆恒星时的轻量玻璃浮标（平时完全隐藏，不遮挡纯星海） */}
        {hover && hoverMeta && (
          <div
            ref={tooltipRef}
            data-star-id={hover.id}
            className="sp-star-tip"
            role="status"
            style={
              hoverPos
                ? { transform: `translate3d(${hoverPos.x.toFixed(1)}px, ${hoverPos.y.toFixed(1)}px, 0) translate(-50%, calc(-100% - 16px))` }
                : undefined
            }
          >
            <div className="sp-star-tip-head">
              <span className="sp-cosmos-hud-tier" data-tier={hoverMeta.tier}>{hoverMeta.label}</span>
              <small>{hoverTopicLabel} · {assetTypeLabel(hover.type)}{hover.layer ? ` · ${memoryLayerLabel(hover.layer)}` : ""} · v{hover.current_version}</small>
            </div>
            <strong>{hover.title}</strong>
            {hover.summary && <p>{hover.summary}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** 可横向滚动的主题星带：支持鼠标滚轮横滚、鼠标拖拽横滑、左右翻页按钮与渐隐提示，移动端保留原生惯性滑动。 */
function TopicRibbon({
  shown,
  topics,
  activeTopic,
  hoveredTopic,
  onHoverTopic,
  onPickTopic,
}: {
  shown: Topic[];
  topics: Topic[];
  activeTopic?: string;
  hoveredTopic?: string;
  onHoverTopic(topic?: string): void;
  onPickTopic(topic: string): void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; left: number; dragged: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const [edges, setEdges] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const [dragging, setDragging] = useState(false);

  const syncEdges = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    syncEdges();
    const ro = new ResizeObserver(syncEdges);
    ro.observe(el);
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (Math.abs(delta) < 0.5) return;
      event.preventDefault();
      el.scrollLeft += delta;
      syncEdges();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
    };
  }, [shown, syncEdges]);

  const scrollByStep = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.55));
    el.scrollBy({ left: dir * step, behavior: "smooth" });
  };

  return (
    <div
      className="sp-topic-ribbon-wrap"
      data-fade-left={edges.left || undefined}
      data-fade-right={edges.right || undefined}
    >
      {edges.left && (
        <button
          type="button"
          className="sp-ribbon-nav sp-ribbon-nav-left"
          aria-label={tr("向左滚动主题", "Scroll topics left")}
          onClick={() => scrollByStep(-1)}
        >
          <ChevronLeft />
        </button>
      )}
      <div
        ref={scrollerRef}
        className="sp-topic-ribbon"
        data-dragging={dragging || undefined}
        role="list"
        aria-label={tr("星图主题索引", "Galaxy topic ribbon")}
        onScroll={syncEdges}
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse" || event.button !== 0) return;
          const el = scrollerRef.current;
          if (!el || el.scrollWidth <= el.clientWidth + 1) return;
          dragRef.current = { x: event.clientX, left: el.scrollLeft, dragged: false };
        }}
        onPointerMove={(event) => {
          const d = dragRef.current;
          const el = scrollerRef.current;
          if (!d || !el) return;
          const dx = event.clientX - d.x;
          if (!d.dragged && Math.abs(dx) > 5) {
            d.dragged = true;
            setDragging(true);
            el.setPointerCapture(event.pointerId);
          }
          if (d.dragged) {
            el.scrollLeft = d.left - dx;
            syncEdges();
          }
        }}
        onPointerUp={(event) => {
          const d = dragRef.current;
          const el = scrollerRef.current;
          dragRef.current = null;
          setDragging(false);
          if (d?.dragged) {
            suppressClickRef.current = true;
            setTimeout(() => {
              suppressClickRef.current = false;
            }, 0);
          }
          if (el?.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragging(false);
        }}
      >
        {shown.map((tp) => {
          const colorIdx = Math.max(0, topics.findIndex((x) => x.topic === tp.topic));
          const hex = spectralColor(colorIdx).hex;
          return (
            <button
              key={tp.topic}
              type="button"
              className="sp-topic sp-ribbon-chip"
              title={topicName(tp.topic)}
              data-active={hoveredTopic === tp.topic || activeTopic === tp.topic || undefined}
              style={{ "--cosmos": hex } as CSSProperties}
              onMouseEnter={() => onHoverTopic(tp.topic)}
              onMouseLeave={() => onHoverTopic(undefined)}
              onFocus={() => onHoverTopic(tp.topic)}
              onBlur={() => onHoverTopic(undefined)}
              onClick={() => {
                if (suppressClickRef.current) return;
                onPickTopic(tp.topic);
              }}
            >
              <i className="sp-topic-pin" aria-hidden="true" />
              <span>{topicName(tp.topic)}</span>
              <b>{tp.count}</b>
            </button>
          );
        })}
      </div>
      {edges.right && (
        <button
          type="button"
          className="sp-ribbon-nav sp-ribbon-nav-right"
          aria-label={tr("向右滚动主题", "Scroll topics right")}
          onClick={() => scrollByStep(1)}
        >
          <ChevronRight />
        </button>
      )}
    </div>
  );
}

export function TopicMap({ topics, rows, links = [], receipt = null, topic, selected, select, filter, toList }: MapProps) {
  const [hover, setHover] = useState<Asset>();
  const [hoveredTopic, setHoveredTopic] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [cameraZoom, setCameraZoom] = useState(1);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [yaw, setYaw] = useState(DEFAULT_YAW);
  const [tilt, setTilt] = useState(DEFAULT_TILT);
  const [flowing, setFlowing] = useState(true);
  const [pulseSeq, setPulseSeq] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const mapRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!selected) setFocusNodeId(null);
  }, [selected, topic]);

  const count = topic === undefined ? total(topics) : topics.find((t) => t.topic === topic)?.count ?? 0;
  const shown = topic === undefined ? topics : topics.filter((t) => t.topic === topic);
  const grouped = topic === undefined && count > MAX_STARS;
  const compact = topic === undefined && shown.length > 6;
  const perTopic = compact ? 8 : MAX_STARS;

  const groupedRows = useMemo(() => {
    const map = new Map<string, Asset[]>();
    for (const row of rows) {
      const key = topic !== undefined && shown.length === 1 ? shown[0]!.topic : primaryTopic(row);
      const list = map.get(key) ?? [];
      list.push(row);
      map.set(key, list);
    }
    return map;
  }, [rows, topic, shown]);

  const zoomTo = (next: number) => setZoom(Math.round(Math.min(2, Math.max(0.75, next)) * 100) / 100);
  const onCameraZoomWheel = useCallback((deltaY: number) => {
    const step = deltaY > 0 ? 0.91 : 1.1;
    setCameraZoom((prev) => Math.round(Math.min(2.4, Math.max(0.72, prev * step)) * 1000) / 1000);
  }, []);
  const resetView = () => {
    setZoom(1);
    setCameraZoom(1);
    setFocusNodeId(null);
    setYaw(DEFAULT_YAW);
    setTilt(DEFAULT_TILT);
    setPulseSeq((n) => n + 1);
    const root = expanded ? dialog.current : mapRef.current;
    root?.querySelector(".space-sky")?.scrollTo(0, 0);
  };

  const onSelect = (asset: Asset) => {
    dialog.current?.close();
    select(asset.id);
  };

  const onOrbitDelta = useCallback((dYaw: number, dTilt: number) => {
    setYaw((prev) => prev + dYaw);
    setTilt((prev) => Math.max(14, Math.min(82, prev + dTilt)));
  }, []);

  const plot = (large: boolean) => (
    <div className="space-atlas-inner sp-cosmos-shell">
      <header>
        <h2 className="sp-cosmos-title"><Orbit />{tr("主题星图", "Topic Nebula")}</h2>
        <small>{tr(`${shown.length} 个主题 · ${count} 条知识`, `${shown.length} topics · ${count} items`)}</small>
        {topic !== undefined && (
          <button className="sp-link" onClick={() => { if (large) dialog.current?.close(); filter(); }}>{tr("全部主题", "All Topics")}</button>
        )}
        <div className="sp-cosmos-tools">
          <button
            className="sp-icon sp-tool-rot"
            title={tr("旋转 3D 视角并触发引力波", "Rotate 3D view & emit ripple")}
            aria-label={tr("旋转星图视角", "Rotate galaxy view")}
            onClick={() => {
              setYaw((v) => v + Math.PI / 5);
              setPulseSeq((n) => n + 1);
            }}
          >
            <RotateCw />
          </button>
          <button
            className="sp-icon"
            title={flowing ? tr("暂停旋涡公转", "Pause galaxy rotation") : tr("开启旋涡公转", "Resume galaxy rotation")}
            aria-label={flowing ? tr("暂停星云流光", "Pause nebula motion") : tr("开启星云流光", "Resume nebula motion")}
            onClick={() => setFlowing((v) => !v)}
          >
            {flowing ? <Pause /> : <Play />}
          </button>
          <button
            className="sp-icon"
            aria-label={large ? tr("收起星图", "Collapse galaxy") : tr("展开星图", "Expand galaxy")}
            onClick={() => {
              if (large) dialog.current?.close();
              else { setExpanded(true); dialog.current?.showModal(); }
            }}
          >
            {large ? <Minimize /> : <Expand />}
          </button>
        </div>
      </header>
      <GalaxyViewport
        large={large}
        shown={shown}
        topics={topics}
        groupedRows={groupedRows}
        links={links}
        receipt={receipt}
        grouped={grouped}
        compact={compact}
        perTopic={perTopic}
        zoom={zoom}
        cameraZoom={cameraZoom}
        onCameraZoomWheel={onCameraZoomWheel}
        focusNodeId={focusNodeId}
        onFocusNode={setFocusNodeId}
        yaw={yaw}
        tilt={tilt}
        onOrbitDelta={onOrbitDelta}
        flowing={flowing}
        pulseSeq={pulseSeq}
        selected={selected}
        hover={hover}
        setHover={setHover}
        hoveredTopic={hoveredTopic}
        onSelect={onSelect}
      />
      {/* 极简主题滤镜星带（置于星海画布之外，不遮挡纯旋涡星云；支持滚轮/拖拽/左右箭头横滑） */}
      {shown.length > 0 && (
        <TopicRibbon
          shown={shown}
          topics={topics}
          activeTopic={topic}
          hoveredTopic={hoveredTopic}
          onHoverTopic={setHoveredTopic}
          onPickTopic={(tp) => {
            if (large) dialog.current?.close();
            if (topic === tp) toList();
            else filter(tp);
          }}
        />
      )}
      <footer>
        <div className="sp-map-caption">
          {hover ? (
            `${hover.title} · v${hover.current_version}`
          ) : grouped ? (
            tr("知识量较多，点击下方主题钻取对应旋臂星系", "Large knowledge volume — click a topic chip above to drill into its spiral arm")
          ) : (
            <span className="sp-cosmos-legend">
              <span><i className="lg-direct" />{tr("核心恒星", "Core Stars")}</span>
              <span><i className="lg-catalog" />{tr("目录星粒", "Catalog Stars")}</span>
              <span><i className="lg-pool" />{tr("旋臂星尘", "Search Pool")}</span>
              <span className="lg-meta">{tr(`· 拖动 3D 旋转 · 滚轮飞入 · 悬停定格读卡 · ${rows.length} 颗记忆恒星`, `· Drag 3D orbit · Scroll zoom · Hover card · ${rows.length} memory stars`)}</span>
            </span>
          )}
        </div>
        <div className="sp-scale" role="group" aria-label={tr("星图缩放", "Galaxy zoom")}>
          <button aria-label={tr("缩小星图", "Zoom out")} disabled={zoom <= 0.75} onClick={() => zoomTo(zoom - 0.25)}><Minus /></button>
          <button aria-label={tr("复位星图", "Reset view")} onClick={resetView}>{Math.round(zoom * 100)}%</button>
          <button aria-label={tr("放大星图", "Zoom in")} disabled={zoom >= 2} onClick={() => zoomTo(zoom + 0.25)}><Plus /></button>
        </div>
      </footer>
    </div>
  );

  return (
    <section ref={mapRef} className="sp-card space-atlas">
      {plot(false)}
      <dialog ref={dialog} aria-label={tr("展开的主题星图", "Expanded Topic Nebula")} onClose={() => setExpanded(false)}>
        {expanded && plot(true)}
      </dialog>
    </section>
  );
}
