import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Expand, Minimize, Minus, Orbit, Pause, Play, Plus, RotateCw } from "lucide-react";
import type { Asset, AssetLink } from "@cinlan/knowledge-sdk";
import BinaryOrbits, {
  type BinaryOrbitsHandle,
  type GalaxyGraphEdge,
  type GalaxyMemoryNode,
  type GalaxyTopicAnchor,
  type ProjectedNode,
  type ProjectedTopic,
} from "../components/cosmos/BinaryOrbits.js";
import { assetTypeLabel } from "../lib/format.js";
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
    return { tier: "warn", tierNum: 3, label: expired ? "已过期" : "已弃用" };
  }
  const d = deliveryStatus(receipt ?? null, asset);
  if (d.tone === "direct") return { tier: "direct", tierNum: 2, label: d.label };
  if (d.tone === "catalog") return { tier: "catalog", tierNum: 1, label: d.label };
  if (d.tone === "warn") return { tier: "warn", tierNum: 3, label: d.label };
  return { tier: "pool", tierNum: 0, label: "检索池" };
}

/** 确定性字符串哈希 -> [0, 1)，确保同一记忆在星系中的三维坐标稳定可复现。 */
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

/** 估算极简主题微标实际 CSS 像素宽度（含圆点、间距与计数），供 3D 投影防重叠精确避让。 */
function estimateTopicLabelWidth(name: string, count: number): number {
  let w = 28;
  for (const ch of name) w += ch.charCodeAt(0) > 127 ? 11.5 : 7.0;
  w += String(count).length * 6.8;
  return Math.min(168, Math.max(68, Math.ceil(w)));
}

interface GalaxyBuildResult {
  memoryNodes: GalaxyMemoryNode[];
  topicAnchors: GalaxyTopicAnchor[];
  nodeDiskPos: Map<string, { x: number; y: number; z: number }>;
  assetById: Map<string, Asset>;
  topicColorHex: Map<string, string>;
}

/**
 * 把全部主题与记忆粒子直接编织进三维对数旋涡星系臂中（与 6.2 万颗星尘同空间共存）：
 * - 多主题：每个主题占据旋涡星系一条旋臂区段的真实 3D 星云簇；
 * - 单主题钻取：该主题记忆沿三条主旋臂舒展成专属光谱星系；
 * - 核心全文注入（direct）靠旋臂亮脊与星核，目录（catalog）居中臂，检索池（pool）散落外臂星雾。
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

  const single = shown.length === 1;
  const maxCount = Math.max(1, ...shown.map((t) => t.count));
  const memoryNodes: GalaxyMemoryNode[] = [];
  const topicAnchors: GalaxyTopicAnchor[] = [];
  const nodeDiskPos = new Map<string, { x: number; y: number; z: number }>();
  const assetById = new Map<string, Asset>();
  const topicColorHex = new Map<string, string>();
  const arms = 3;
  const twist = 2.65;

  shown.forEach((tp, ti) => {
    const colorIdx = Math.max(0, allTopics.findIndex((x) => x.topic === tp.topic));
    const spec = spectralColor(colorIdx);
    const rgb01: [number, number, number] = [spec.rgb[0] / 255, spec.rgb[1] / 255, spec.rgb[2] / 255];
    topicColorHex.set(tp.topic, spec.hex);

    const mass = 0.25 + 0.75 * Math.sqrt(tp.count / maxCount);
    const entries = grouped ? [] : (groupedRows.get(tp.topic) ?? []).slice(0, perTopic);

    if (single) {
      // 单主题钻取：主题微标锚于上方星晕，全部记忆沿 3 条大旋臂立体铺开
      topicAnchors.push({
        topic: tp.topic,
        x: 0,
        y: -0.06,
        z: 0.08,
        color: rgb01,
        mass: 1,
        emphasized: hoveredTopic === tp.topic,
        labelWidth: estimateTopicLabelWidth(topicName(tp.topic), tp.count),
      });

      entries.forEach((asset, idx) => {
        assetById.set(asset.id, asset);
        const tMeta = tierOf(asset, receipt);
        const heat = computeStarHeat({
          layer: asset.layer,
          type: asset.type,
          tier: tMeta.tier,
          usageCount: asset.usage_count,
          proofCount: asset.source.proof_count ?? asset.source.session_ids?.length ?? 1,
          updatedAt: asset.updated_at,
        });
        const frac = (idx + 0.5) / Math.max(1, entries.length);
        const arm = idx % arms;
        const rBase = tMeta.tier === "direct" ? 0.20 + frac * 0.44 : 0.24 + frac * 0.62;
        const r = Math.min(0.92, Math.max(0.16, rBase + (hashStr(asset.id, 1) - 0.5) * 0.08));
        const theta = (arm * TAU) / arms - twist * Math.log(Math.max(r, 0.14)) + (hashStr(asset.id, 2) - 0.5) * 0.34;
        const x = r * Math.cos(theta);
        const y = r * Math.sin(theta);
        const z = (hashStr(asset.id, 3) - 0.5) * (0.18 - r * 0.06);

        const emphasis =
          asset.id === selectedId ? 3 : asset.id === hoveredId ? 2 : linkedNeighbors.has(asset.id) ? 1 : 0;
        const nodeColor: [number, number, number] =
          tMeta.tier === "warn" ? [1.0, 0.65, 0.28] : tMeta.tier === "direct" ? [Math.min(1, rgb01[0] * 0.55 + 0.45), Math.min(1, rgb01[1] * 0.55 + 0.45), Math.min(1, rgb01[2] * 0.55 + 0.45)] : rgb01;

        nodeDiskPos.set(asset.id, { x, y, z });
        memoryNodes.push({
          id: asset.id,
          x,
          y,
          z,
          color: nodeColor,
          size: 0.65 + heat * 0.85,
          tier: tMeta.tierNum,
          emphasis,
          seed: hashStr(asset.id, 7),
        });
      });
      return;
    }

    // 多主题星系：各主题沿 360° 旋涡星盘均衡错落分布成独立星云簇，星系核自然透气
    const fracT = (ti + 0.5) / Math.max(1, shown.length);
    const rTopic = shown.length <= 6
      ? 0.42 + (ti % 2) * 0.24 + (hashStr(tp.topic || "untagged", 19) - 0.5) * 0.08
      : 0.28 + Math.sqrt(fracT) * 0.54;
    const armAngle = (ti / Math.max(1, shown.length)) * TAU + 0.42 - 1.1 * Math.log(Math.max(rTopic, 0.2));
    const tx = rTopic * Math.cos(armAngle);
    const ty = rTopic * Math.sin(armAngle);
    const tz = (hashStr(tp.topic || "untagged", 11) - 0.5) * 0.15;

    topicAnchors.push({
      topic: tp.topic,
      x: tx,
      y: ty,
      z: tz,
      color: rgb01,
      mass,
      emphasized: hoveredTopic === tp.topic,
      labelWidth: estimateTopicLabelWidth(topicName(tp.topic), tp.count),
    });

    // 把该主题的每条记忆粒子嵌在该星团的 3D 旋臂星雾中
    const nStars = entries.length;
    const clusterSpread = nStars <= 2 ? 0.11 : Math.min(0.22, 0.11 + Math.sqrt(nStars) * 0.042);
    entries.forEach((asset, idx) => {
      assetById.set(asset.id, asset);
      const tMeta = tierOf(asset, receipt);
      const heat = computeStarHeat({
        layer: asset.layer,
        type: asset.type,
        tier: tMeta.tier,
        usageCount: asset.usage_count,
        proofCount: asset.source.proof_count ?? asset.source.session_ids?.length ?? 1,
        updatedAt: asset.updated_at,
      });

      const localAngle = armAngle + (idx / Math.max(1, nStars)) * TAU + hashStr(asset.id, 5) * 0.7;
      const radialScale = tMeta.tier === "direct" ? 0.52 : tMeta.tier === "catalog" ? 0.78 : 1.0;
      const localR = clusterSpread * (0.38 + 0.62 * Math.sqrt((idx + 0.4) / Math.max(1, nStars))) * radialScale;
      // 略微沿旋臂切线方向拉伸，让记忆星粒顺着旋涡流势分布
      const tangentX = -Math.sin(armAngle);
      const tangentY = Math.cos(armAngle);
      const radX = Math.cos(armAngle);
      const radY = Math.sin(armAngle);
      const along = Math.cos(localAngle) * localR * 1.22;
      const across = Math.sin(localAngle) * localR * 0.78;

      let x = tx + tangentX * along + radX * across;
      let y = ty + tangentY * along + radY * across;
      const mag = Math.hypot(x, y);
      if (mag > 0.94) {
        x = (x / mag) * 0.94;
        y = (y / mag) * 0.94;
      }
      const z = tz + (hashStr(asset.id, 9) - 0.5) * 0.13;

      const emphasis =
        asset.id === selectedId
          ? 3
          : asset.id === hoveredId
            ? 2
            : linkedNeighbors.has(asset.id) || hoveredTopic === tp.topic
              ? 1
              : 0;
      const nodeColor: [number, number, number] =
        tMeta.tier === "warn" ? [1.0, 0.65, 0.28] : rgb01;

      nodeDiskPos.set(asset.id, { x, y, z });
      memoryNodes.push({
        id: asset.id,
        x,
        y,
        z,
        color: nodeColor,
        size: 0.62 + heat * 0.88,
        tier: tMeta.tierNum,
        emphasis,
        seed: hashStr(asset.id, 13),
      });
    });
  });

  return { memoryNodes, topicAnchors, nodeDiskPos, assetById, topicColorHex };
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
  focusDisk: { x: number; y: number } | null;
  onFocusDisk(pos: { x: number; y: number } | null): void;
  yaw: number;
  tilt: number;
  onOrbitDelta(dYaw: number, dTilt: number): void;
  flowing: boolean;
  pulseSeq: number;
  selected?: string;
  hover?: Asset;
  setHover(asset?: Asset): void;
  onSelect(asset: Asset): void;
  onTopicClick(tag: string): void;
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
  focusDisk,
  onFocusDisk,
  yaw,
  tilt,
  onOrbitDelta,
  flowing,
  pulseSeq,
  selected,
  hover,
  setHover,
  onSelect,
  onTopicClick,
}: StageViewportProps) {
  const skyRef = useRef<HTMLDivElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const orbitsRef = useRef<BinaryOrbitsHandle>(null);
  const starElRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const topicElRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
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
  const [hoveredTopic, setHoveredTopic] = useState<string>();
  const [webglFailed, setWebglFailed] = useState(false);

  // 触发中心星波（复位/脉冲按钮）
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
      if (rel === "derived_from") return [1.0, 0.82, 0.36];
      if (rel === "supersedes") return [1.0, 0.54, 0.38];
      if (rel === "contradicts") return [1.0, 0.34, 0.46];
      if (rel === "depends_on") return [0.32, 0.92, 0.76];
      return [0.46, 0.86, 1.0];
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

  // 单主题钻取时把整座星系切入该主题光谱色；全览用经典的深紫/粉白旋涡配色
  const palette: [string, string] = useMemo(() => {
    if (shown.length === 1 && shown[0]) {
      const idx = Math.max(0, topics.findIndex((x) => x.topic === shown[0]!.topic));
      return [spectralColor(idx).hex, "#FFE4F7"];
    }
    return ["#7B4DFF", "#FFC2EE"];
  }, [shown, topics]);

  // 60 FPS 零重渲染同步：直接把每帧 3D 投影坐标写入透明星粒命中区与极简主题标签的 DOM transform
  const handleProject = useCallback((nodes: ProjectedNode[], projTopics: ProjectedTopic[]) => {
    const posMap = projPosRef.current;
    posMap.clear();
    for (const n of nodes) {
      posMap.set(n.id, { x: n.x, y: n.y });
      const el = starElRefs.current.get(n.id);
      if (el) {
        el.style.left = `${n.x.toFixed(1)}px`;
        el.style.top = `${n.y.toFixed(1)}px`;
        el.style.setProperty("--depth", n.scale.toFixed(3));
      }
    }
    for (const t of projTopics) {
      const el = topicElRefs.current.get(t.topic);
      if (el) {
        el.style.left = `${t.x.toFixed(1)}px`;
        el.style.top = `${t.y.toFixed(1)}px`;
        el.style.setProperty("--depth", Math.min(1.12, Math.max(0.8, t.scale)).toFixed(3));
        el.style.setProperty("--fade", Math.min(1, Math.max(0.54, 0.35 + 0.65 * t.scale)).toFixed(3));
      }
    }
    // 跟随悬停星粒定位轻量浮窗
    const tipEl = tooltipRef.current;
    if (tipEl && tipEl.dataset.starId) {
      const p = posMap.get(tipEl.dataset.starId);
      if (p) {
        tipEl.style.left = `${p.x.toFixed(1)}px`;
        tipEl.style.top = `${p.y.toFixed(1)}px`;
      }
    }
  }, []);

  // WebGL2 不可用时的 Canvas 2D 回退（极少见的老旧环境）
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
      fallbackLayout.topics.map((t) => ({ topic: t.topic, x: t.x, y: t.y, depth: 3.4, scale: t.depthScale })),
    );
  }, [webglFailed, fallbackLayout, stageW, stageH, hover?.id, selected, hoveredTopic, handleProject]);

  const hoverMeta = hover ? tierOf(hover, receipt) : null;
  const hoverPos = hover ? projPosRef.current.get(hover.id) : undefined;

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
      aria-label="3D 旋涡记忆星图，可拖动立体旋转或缩放后平移"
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
            arms={3}
            twist={3.45}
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
            focusDisk={focusDisk}
            centerX={0.5}
            centerY={0.5}
            speed={0.78}
            twinkle={0.38}
            depth={0.46}
            glow={0.58}
            intensity={1.15}
            hoverWake
            clickRipple
            hoverBoost={0.4}
            paused={!flowing}
            memoryNodes={galaxy.memoryNodes}
            topicAnchors={galaxy.topicAnchors}
            activeEdges={activeEdges}
            onProject={handleProject}
            onFallback={() => setWebglFailed(true)}
          />
        ) : (
          <canvas ref={fallbackCanvasRef} className="sp-cosmos-canvas" aria-hidden="true" />
        )}

        {/* 极简星云主题微标（无厚重边框，随 3D 旋臂同步投影与淡入淡出） */}
        {shown.map((tp) => {
          const hex = galaxy.topicColorHex.get(tp.topic) ?? "#8E7DFF";
          return (
            <button
              key={tp.topic}
              ref={(el) => {
                if (el) topicElRefs.current.set(tp.topic, el);
                else topicElRefs.current.delete(tp.topic);
              }}
              type="button"
              className="sp-topic sp-cosmos-topic"
              title={topicName(tp.topic)}
              data-active={hoveredTopic === tp.topic || undefined}
              style={{ "--cosmos": hex } as CSSProperties}
              onMouseEnter={() => setHoveredTopic(tp.topic)}
              onMouseLeave={() => setHoveredTopic(undefined)}
              onFocus={() => setHoveredTopic(tp.topic)}
              onBlur={() => setHoveredTopic(undefined)}
              onClick={(e) => {
                orbitsRef.current?.rippleAt(e.clientX, e.clientY);
                onTopicClick(tp.topic);
              }}
            >
              <i className="sp-topic-pin" aria-hidden="true" />
              <span>{topicName(tp.topic)}</span>
              <b>{tp.count}</b>
            </button>
          );
        })}

        {/* 透明星粒命中层（0px 对齐 GPU 三维 HDR 记忆星粒；常态隐形，悬停/选中点亮精巧星环） */}
        {galaxy.memoryNodes.map((node) => {
          const asset = galaxy.assetById.get(node.id);
          if (!asset) return null;
          const tMeta = tierOf(asset, receipt);
          const hex = galaxy.topicColorHex.get(primaryTopic(asset)) ?? "#9C7BFF";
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
                const dpos = galaxy.nodeDiskPos.get(node.id);
                if (dpos) {
                  orbitsRef.current?.rippleAtDisk(dpos.x, dpos.y);
                  onFocusDisk({ x: dpos.x, y: dpos.y });
                } else {
                  orbitsRef.current?.ripple();
                }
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

        {/* 悬停记忆星粒的轻量玻璃浮标（紧贴星粒，零遮挡星海） */}
        {hover && hoverMeta && (
          <div
            ref={tooltipRef}
            data-star-id={hover.id}
            className="sp-star-tip"
            role="status"
            style={hoverPos ? { left: `${hoverPos.x}px`, top: `${hoverPos.y}px` } : undefined}
          >
            <div className="sp-star-tip-head">
              <span className="sp-cosmos-hud-tier" data-tier={hoverMeta.tier}>{hoverMeta.label}</span>
              <small>{assetTypeLabel(hover.type)}{hover.layer ? ` · ${hover.layer}` : ""} · v{hover.current_version}</small>
            </div>
            <strong>{hover.title}</strong>
            {hover.summary && <p>{hover.summary}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export function TopicMap({ topics, rows, links = [], receipt = null, topic, selected, select, filter, toList }: MapProps) {
  const [hover, setHover] = useState<Asset>();
  const [zoom, setZoom] = useState(1);
  const [cameraZoom, setCameraZoom] = useState(1);
  const [focusDisk, setFocusDisk] = useState<{ x: number; y: number } | null>(null);
  const [yaw, setYaw] = useState(DEFAULT_YAW);
  const [tilt, setTilt] = useState(DEFAULT_TILT);
  const [flowing, setFlowing] = useState(true);
  const [pulseSeq, setPulseSeq] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const mapRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!selected) setFocusDisk(null);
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
    setFocusDisk(null);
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
        <h2 className="sp-cosmos-title"><Orbit />主题星图</h2>
        <small>{shown.length} 个主题 · {count} 条知识</small>
        {topic !== undefined && (
          <button className="sp-link" onClick={() => { if (large) dialog.current?.close(); filter(); }}>全部主题</button>
        )}
        <div className="sp-cosmos-tools">
          <button
            className="sp-icon sp-tool-rot"
            title="重置 3D 视角并触发引力波"
            aria-label="旋转星图视角"
            onClick={() => {
              setYaw((v) => v + Math.PI / 5);
              setPulseSeq((n) => n + 1);
            }}
          >
            <RotateCw />
          </button>
          <button
            className="sp-icon"
            title={flowing ? "暂停星云流转" : "开启星云流转"}
            aria-label={flowing ? "暂停星云流光" : "开启星云流光"}
            onClick={() => setFlowing((v) => !v)}
          >
            {flowing ? <Pause /> : <Play />}
          </button>
          <button
            className="sp-icon"
            aria-label={large ? "收起星图" : "展开星图"}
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
        focusDisk={focusDisk}
        onFocusDisk={setFocusDisk}
        yaw={yaw}
        tilt={tilt}
        onOrbitDelta={onOrbitDelta}
        flowing={flowing}
        pulseSeq={pulseSeq}
        selected={selected}
        hover={hover}
        setHover={setHover}
        onSelect={onSelect}
        onTopicClick={(tag) => {
          if (large) dialog.current?.close();
          if (topic === tag) toList(); else filter(tag);
        }}
      />
      <footer>
        <div className="sp-map-caption">
          {hover ? (
            `${hover.title} · v${hover.current_version}`
          ) : grouped ? (
            "知识量较多，已按星团聚合为旋涡星云 · 点击主题钻取全部记忆星粒"
          ) : (
            <span className="sp-cosmos-legend">
              <span><i className="lg-direct" />核心星辉</span>
              <span><i className="lg-catalog" />目录星粒</span>
              <span><i className="lg-pool" />检索星尘</span>
              <span className="lg-meta">· 拖动 3D 旋转 · 滚轮飞入星云 · 点击星粒查看记忆 · {rows.length} 颗星粒</span>
            </span>
          )}
        </div>
        <div className="sp-scale" role="group" aria-label="星图缩放">
          <button aria-label="缩小星图" disabled={zoom <= 0.75} onClick={() => zoomTo(zoom - 0.25)}><Minus /></button>
          <button aria-label="复位星图" onClick={resetView}>{Math.round(zoom * 100)}%</button>
          <button aria-label="放大星图" disabled={zoom >= 2} onClick={() => zoomTo(zoom + 0.25)}><Plus /></button>
        </div>
      </footer>
    </div>
  );

  return (
    <section ref={mapRef} className="sp-card space-atlas">
      {plot(false)}
      <dialog ref={dialog} aria-label="展开的主题星图" onClose={() => setExpanded(false)}>
        {expanded && plot(true)}
      </dialog>
    </section>
  );
}
