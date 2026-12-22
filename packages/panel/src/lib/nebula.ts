import { topicMass } from "./space.js";
import { tr } from "./i18n.js";

/**
 * 认知记忆星图引擎 v2（深空星云 × 3D 莫比乌斯环 × 跨主题神经突触）。
 *
 * 1. 参数化真 3D 莫比乌斯环（单侧曲面，4π 连续外缘流光）+ 鼠标自由 3D 旋转（yaw/pitch）；
 * 2. 认知层级视觉编码：direct(全文常驻恒星日冕+十字星芒) / catalog(目录轨道星) / warn(琥珀脉冲告警) / pool(检索池星尘) + heat 生命力亮度；
 * 3. 多标签跨主题神经突触连线（Cross-Topic Synapses）：悬停任一记忆时沿突触点亮跨主题关联星云与星点；
 * 4. 确定性屏幕空间防重叠解算器，确保 320~1920px 全宽星点零遮挡、100% 命中。
 */

export interface SpectralColor {
  hex: string;
  rgb: readonly [number, number, number];
}

export const COSMOS_PALETTE: readonly SpectralColor[] = [
  { hex: "#8e7dff", rgb: [142, 125, 255] }, // 星澜紫
  { hex: "#2ee6c9", rgb: [46, 230, 201] },  // 青碧星云
  { hex: "#ffa15c", rgb: [255, 161, 92] },  // 琥珀恒星
  { hex: "#f478c9", rgb: [244, 120, 201] }, // 玫瑰星尘
  { hex: "#5ab8ff", rgb: [90, 184, 255] },  // 脉冲星蓝
  { hex: "#a2e054", rgb: [162, 224, 84] },  // 极光翡翠
];

const WARN_RGB: readonly [number, number, number] = [255, 164, 72];

export function spectralColor(index: number): SpectralColor {
  return COSMOS_PALETTE[Math.max(0, index) % COSMOS_PALETTE.length]!;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
  scale: number;
}

export interface Rotation3D {
  pitch: number;
  yaw: number;
  roll: number;
}

/** 标准参数化 3D 莫比乌斯曲面：u ∈ [0, 2π) 沿主环一周，v ∈ [-1, 1] 横跨带宽（半扭转）。 */
export function mobiusPoint(u: number, v: number, radius: number, halfWidth: number): Vec3 {
  const half = u * 0.5;
  const r = radius + v * halfWidth * Math.cos(half);
  return {
    x: r * Math.cos(u),
    y: r * Math.sin(u),
    z: v * halfWidth * Math.sin(half),
  };
}

export function rotate3D(p: Vec3, rot: Rotation3D): Vec3 {
  const cy = Math.cos(rot.yaw), sy = Math.sin(rot.yaw);
  const x1 = p.x * cy + p.z * sy;
  const z1 = -p.x * sy + p.z * cy;
  const cp = Math.cos(rot.pitch), sp = Math.sin(rot.pitch);
  const y2 = p.y * cp - z1 * sp;
  const z2 = p.y * sp + z1 * cp;
  const cr = Math.cos(rot.roll), sr = Math.sin(rot.roll);
  return {
    x: x1 * cr - y2 * sr,
    y: x1 * sr + y2 * cr,
    z: z2,
  };
}

export function project3D(
  p: Vec3,
  rot: Rotation3D,
  cx: number,
  cy: number,
  scaleX: number,
  scaleY: number,
  camDist = 3.6,
): ProjectedPoint {
  const r = rotate3D(p, rot);
  const scale = camDist / Math.max(0.6, camDist - r.z);
  return {
    x: cx + r.x * scaleX * scale,
    y: cy + r.y * scaleY * scale,
    z: r.z,
    scale,
  };
}

export type CognitiveTier = "direct" | "catalog" | "warn" | "pool";

export interface LayoutStarInput {
  id: string;
  title: string;
  type: string;
  tier?: CognitiveTier;
  /** 记忆生命力/显著度 [0.2, 1]，越大越亮越靠内环。 */
  heat?: number;
  /** 全部标签（用于构建跨主题神经突触连线）。 */
  tags?: string[];
}

export interface LayoutTopicInput {
  topic: string;
  count: number;
  colorIndex: number;
  stars: LayoutStarInput[];
}

export interface LayoutTopic {
  topic: string;
  count: number;
  colorIndex: number;
  color: SpectralColor;
  mass: number;
  x: number;
  y: number;
  z: number;
  depthScale: number;
  halfW: number;
  halfH: number;
  orbitRadius: number;
}

export interface LayoutStar {
  id: string;
  title: string;
  type: string;
  tier: CognitiveTier;
  heat: number;
  tags: string[];
  topic: string;
  topicIndex: number;
  color: SpectralColor;
  x: number;
  y: number;
  z: number;
  depthScale: number;
  ctrlX: number;
  ctrlY: number;
}

export interface NeuralSynapse {
  kind: "topic-bridge" | "star-bridge";
  fromStarId: string;
  toStarId?: string;
  toTopic?: string;
  tag: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ctrlX: number;
  ctrlY: number;
  rgb1: readonly [number, number, number];
  rgb2: readonly [number, number, number];
}

export interface MobiusGeometry {
  cx: number;
  cy: number;
  scaleX: number;
  scaleY: number;
  radius: number;
  halfWidth: number;
  rot: Rotation3D;
  camDist: number;
}

export interface ConstellationLayout {
  width: number;
  height: number;
  compact: boolean;
  grouped: boolean;
  single: boolean;
  mobius: MobiusGeometry;
  topics: LayoutTopic[];
  stars: LayoutStar[];
  synapses: NeuralSynapse[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 计算单条记忆的视觉生命力权重 [0.22, 1]（层权重 + 近期新鲜度 + 使用热度 + 信念印证）。 */
export function computeStarHeat(input: {
  layer?: string | null;
  type?: string;
  tier: CognitiveTier;
  usageCount?: number;
  proofCount?: number;
  updatedAt?: string;
  nowMs?: number;
}): number {
  const now = input.nowMs ?? Date.now();
  const updatedMs = input.updatedAt ? Date.parse(input.updatedAt) : NaN;
  const ageDays = Number.isFinite(updatedMs) ? Math.max(0, (now - updatedMs) / 86_400_000) : 14;
  const recency = Math.exp(-ageDays / 21); // 21 天半衰衰减
  const layerBoost =
    input.layer === "core" ? 0.32
    : input.layer === "profile" ? 0.22
    : input.type === "wiki" || input.type === "skill" ? 0.18
    : 0.08;
  const tierBoost = input.tier === "direct" ? 0.28 : input.tier === "catalog" ? 0.14 : 0;
  const usageBoost = Math.min(0.24, Math.log1p(Math.max(0, input.usageCount ?? 0)) * 0.09);
  const proofBoost = Math.min(0.18, Math.log1p(Math.max(0, (input.proofCount ?? 1) - 1)) * 0.1);
  return Number(clamp(0.22 + layerBoost + tierBoost + recency * 0.24 + usageBoost + proofBoost, 0.22, 1).toFixed(3));
}

/**
 * 确定性 3D 莫比乌斯星座 + 跨主题神经突触布局：
 * - 主题节点沿 3D 莫比乌斯环主脊（或单主题居中核心）投影；
 * - 记忆星点按认知层级（direct 靠内亮环 / pool 外环）环绕各自主题，再经防重叠解算器保障 320~1920px 全宽零遮挡；
 * - 提取共享次级标签的跨主题突触（star → topic 或 star ↔ star）。
 */
export interface LayoutGraphLinkInput {
  from: string;
  to: string;
  relation: string;
}

export function computeConstellationLayout(input: {
  width: number;
  height: number;
  topics: LayoutTopicInput[];
  yawOffset?: number;
  pitchOffset?: number;
  grouped: boolean;
  compact: boolean;
  graphLinks?: LayoutGraphLinkInput[];
}): ConstellationLayout {
  const width = Math.max(260, input.width);
  const height = Math.max(300, input.height);
  const narrow = width < 520;
  const single = input.topics.length === 1;
  const maxSize = Math.max(1, ...input.topics.map((t) => t.count));
  const yawOffset = input.yawOffset ?? 0;
  const pitchOffset = clamp(input.pitchOffset ?? 0, -0.45, 0.45);

  const rot: Rotation3D = single
    ? { pitch: 1.06 + pitchOffset, yaw: 0.24 + yawOffset, roll: -0.18 }
    : narrow
      ? { pitch: 0.62 + pitchOffset * 0.6, yaw: 0.22 + yawOffset, roll: 1.38 }
      : { pitch: 0.94 + pitchOffset, yaw: 0.26 + yawOffset, roll: -0.15 };

  const minDim = Math.min(width, height);
  const mobius: MobiusGeometry = {
    cx: width * 0.5,
    cy: height * 0.5,
    scaleX: single ? minDim * 0.41 : narrow ? width * 0.36 : width * 0.38,
    scaleY: single ? minDim * 0.41 : narrow ? height * 0.42 : height * 0.42,
    radius: 0.92,
    halfWidth: single ? 0.34 : 0.27,
    rot,
    camDist: 3.4,
  };

  const count = input.topics.length;
  const pillHalfH = narrow ? 14 : 17;
  const starR = narrow ? 10 : 12;
  const padX = starR + 8;
  const padY = starR + 8;

  // 1) 主题锚点沿 3D 莫比乌斯环分布
  const topics: LayoutTopic[] = input.topics.map((t, idx) => {
    const mass = topicMass(t.count, maxSize);
    const color = spectralColor(t.colorIndex);
    const labelLen = Math.min(8, Math.max(2, [...(t.topic || tr("未分类", "Untagged"))].length));
    const halfW = narrow
      ? clamp(22 + labelLen * 5.2, 34, Math.min(58, width * 0.2))
      : clamp(28 + labelLen * 6.4, 46, Math.min(82, width * 0.16));

    let x = width * 0.5;
    let y = height * 0.5;
    let z = 0;
    let depthScale = 1;

    if (!single) {
      const u = (idx / count) * Math.PI * 2 - Math.PI * 0.62;
      const vBias = count > 4 ? (idx % 2 === 0 ? -0.22 : 0.22) : 0;
      const p3 = mobiusPoint(u, vBias, mobius.radius, mobius.halfWidth);
      const proj = project3D(p3, mobius.rot, mobius.cx, mobius.cy, mobius.scaleX * 0.88, mobius.scaleY * 0.96, mobius.camDist);
      x = proj.x;
      y = proj.y;
      z = proj.z;
      depthScale = clamp(proj.scale, 0.82, 1.18);
    }

    const baseOrbit = single
      ? clamp(minDim * 0.36, 98, 175)
      : narrow
        ? clamp(minDim * (count <= 3 ? 0.24 : 0.175), 42, 68)
        : clamp(minDim * (count <= 4 ? 0.24 : count <= 6 ? 0.2 : 0.165), 54, 108);

    return {
      topic: t.topic,
      count: t.count,
      colorIndex: t.colorIndex,
      color,
      mass,
      x: clamp(x, halfW + 18, width - halfW - 18),
      y: clamp(y, pillHalfH + 22, height - pillHalfH - 22),
      z,
      depthScale,
      halfW,
      halfH: pillHalfH,
      orbitRadius: baseOrbit * (0.86 + mass * 0.22),
    };
  });

  if (!single && topics.length > 1) {
    const topicMarginX = narrow ? 34 : 54;
    const topicMarginY = narrow ? 46 : 64;
    for (let iter = 0; iter < 24; iter++) {
      for (let i = 0; i < topics.length; i++) {
        for (let j = i + 1; j < topics.length; j++) {
          const a = topics[i]!;
          const b = topics[j]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const minX = a.halfW + b.halfW + topicMarginX;
          const minY = a.halfH + b.halfH + topicMarginY;
          const nx = dx / minX;
          const ny = dy / minY;
          const d2 = nx * nx + ny * ny;
          if (d2 < 1) {
            const d = Math.sqrt(d2) || 0.01;
            const push = (1 - d) * 0.45;
            const ux = (nx / d) * minX * push;
            const uy = (ny / d) * minY * push;
            a.x -= ux;
            a.y -= uy;
            b.x += ux;
            b.y += uy;
          }
        }
      }
      for (const t of topics) {
        const edgeX = Math.min(width * 0.28, t.halfW + (input.grouped ? 16 : narrow ? 36 : 52));
        const edgeY = Math.min(height * 0.26, t.halfH + (input.grouped ? 16 : narrow ? 38 : 54));
        t.x = clamp(t.x, edgeX, width - edgeX);
        t.y = clamp(t.y, edgeY, height - edgeY);
      }
    }
  }

  // 2) 为每个主题排布环绕星点（按认知层级排序，direct/高热更靠近核心亮带）
  const stars: LayoutStar[] = [];
  if (!input.grouped) {
    topics.forEach((topic, tIdx) => {
      const entries = input.topics[tIdx]!.stars;
      const n = entries.length;
      if (n === 0) return;

      if (single) {
        const innerCount = n > 10 ? Math.floor(n * 0.42) : 0;
        entries.forEach((entry, i) => {
          const inside = i < innerCount;
          const ringN = inside ? innerCount : n - innerCount;
          const ringIdx = inside ? i : i - innerCount;
          const angle = ((ringIdx + (inside ? 0.5 : 0)) / ringN) * Math.PI * 2 - Math.PI * 0.5 + yawOffset * 0.6;
          const tier = entry.tier ?? "pool";
          const heat = entry.heat ?? 0.55;
          const tierPull = tier === "direct" ? 0.92 : tier === "catalog" ? 0.98 : 1.04;
          const rx = (inside ? 0.64 : 0.98) * tierPull * Math.min(width * 0.4, height * 0.4);
          const ry = (inside ? 0.64 : 0.98) * tierPull * Math.min(width * 0.4, height * 0.4);
          const sx = topic.x + Math.cos(angle) * rx;
          const sy = topic.y + Math.sin(angle) * ry;
          const z = Math.sin(angle * 0.5) * (inside ? -0.35 : 0.35);
          stars.push({
            id: entry.id,
            title: entry.title,
            type: entry.type,
            tier,
            heat,
            tags: entry.tags ?? [],
            topic: topic.topic,
            topicIndex: tIdx,
            color: topic.color,
            x: clamp(sx, padX, width - padX),
            y: clamp(sy, padY, height - padY),
            z,
            depthScale: 1 + z * 0.16,
            ctrlX: topic.x,
            ctrlY: topic.y,
          });
        });
      } else {
        const phase = (tIdx * 1.15) % (Math.PI * 2);
        entries.forEach((entry, i) => {
          const tier = entry.tier ?? "pool";
          const heat = entry.heat ?? 0.55;
          const tierFactor = tier === "direct" ? 0.9 : tier === "catalog" ? 0.98 : 1.06;
          const rx = Math.max(topic.halfW + starR + 12, topic.orbitRadius * tierFactor);
          const ry = Math.max(topic.halfH + starR + 16, topic.orbitRadius * 0.88 * tierFactor);
          const angle = phase + (i / n) * Math.PI * 2 - Math.PI * 0.5;
          const sx = topic.x + Math.cos(angle) * rx;
          const sy = topic.y + Math.sin(angle) * ry;
          const z = topic.z + Math.sin(angle) * 0.18;
          stars.push({
            id: entry.id,
            title: entry.title,
            type: entry.type,
            tier,
            heat,
            tags: entry.tags ?? [],
            topic: topic.topic,
            topicIndex: tIdx,
            color: topic.color,
            x: clamp(sx, padX, width - padX),
            y: clamp(sy, padY, height - padY),
            z,
            depthScale: clamp(topic.depthScale + Math.sin(angle) * 0.08, 0.84, 1.18),
            ctrlX: topic.x,
            ctrlY: topic.y,
          });
        });
      }
    });
  }

  // 3) 确定性屏幕空间防重叠解算器（星点-星点 + 星点-主题胶囊 + 边界收敛）
  const minStarDist = narrow ? 24 : 28;
  const pillPadX = starR + 7;
  const pillPadY = starR + 7;

  for (let iter = 0; iter < 36; iter++) {
    for (const s of stars) {
      const t = topics[s.topicIndex]!;
      const dx = s.x - t.x;
      const dy = s.y - t.y;
      const dist = Math.hypot(dx, dy) || 1;
      const maxR = single ? Math.min(width, height) * 0.44 : Math.max(t.orbitRadius * 1.25, t.halfW + 32);
      if (dist > maxR) {
        const pull = (dist - maxR) * 0.18;
        s.x -= (dx / dist) * pull;
        s.y -= (dy / dist) * pull;
      }
    }

    for (let i = 0; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        const a = stars[i]!;
        const b = stars[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < minStarDist) {
          if (d < 0.01) {
            const ang = (i * 2.39996 + j * 0.7) % (Math.PI * 2);
            dx = Math.cos(ang);
            dy = Math.sin(ang);
          } else {
            dx /= d;
            dy /= d;
          }
          const push = (minStarDist - d) * 0.56;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
      }
    }

    for (const s of stars) {
      for (const t of topics) {
        const dx = s.x - t.x;
        const dy = s.y - t.y;
        const limX = t.halfW + pillPadX;
        const limY = t.halfH + pillPadY;
        if (Math.abs(dx) < limX && Math.abs(dy) < limY) {
          const penX = limX - Math.abs(dx);
          const penY = limY - Math.abs(dy);
          if (penX < penY) {
            s.x += (dx >= 0 ? 1 : -1) * (penX + 1.5);
          } else {
            s.y += (dy >= 0 ? 1 : -1) * (penY + 1.5);
          }
        }
      }
      s.x = clamp(s.x, padX, width - padX);
      s.y = clamp(s.y, padY, height - padY);
    }
  }

  // 4) 主引力光丝控制点
  for (const s of stars) {
    const t = topics[s.topicIndex]!;
    const mx = (t.x + s.x) * 0.5;
    const my = (t.y + s.y) * 0.5;
    const dx = s.x - t.x;
    const dy = s.y - t.y;
    s.ctrlX = mx + dy * 0.16;
    s.ctrlY = my - dx * 0.16;
  }

  // 5) 多标签跨主题神经突触连线（Cross-Topic Neural Synapses）
  const synapses: NeuralSynapse[] = [];
  if (!input.grouped && stars.length > 1) {
    const topicByName = new Map(topics.map((tp) => [tp.topic, tp]));
    const bySecondaryTag = new Map<string, LayoutStar[]>();
    const seenEdge = new Set<string>();

    for (const s of stars) {
      for (const rawTag of s.tags) {
        if (!rawTag || rawTag === s.topic) continue;
        // 情况 A：次级标签命中当前图上另一个主题 → 星点直连该主题星云核
        const targetTopic = topicByName.get(rawTag);
        if (targetTopic && targetTopic.topic !== s.topic) {
          const key = `T:${s.id}->${targetTopic.topic}`;
          if (!seenEdge.has(key)) {
            seenEdge.add(key);
            const mx = (s.x + targetTopic.x) * 0.5;
            const my = (s.y + targetTopic.y) * 0.5;
            // 轻微向宇宙中心弯曲，沿莫比乌斯曲面弧度穿梭
            const ctrlX = mx + (mobius.cx - mx) * 0.24;
            const ctrlY = my + (mobius.cy - my) * 0.24;
            synapses.push({
              kind: "topic-bridge",
              fromStarId: s.id,
              toTopic: targetTopic.topic,
              tag: rawTag,
              x1: s.x,
              y1: s.y,
              x2: targetTopic.x,
              y2: targetTopic.y,
              ctrlX,
              ctrlY,
              rgb1: s.color.rgb,
              rgb2: targetTopic.color.rgb,
            });
          }
        } else {
          if (!bySecondaryTag.has(rawTag)) bySecondaryTag.set(rawTag, []);
          bySecondaryTag.get(rawTag)!.push(s);
        }
      }
    }

    // 情况 B：不同主题下的星点共享同一个非主主题次级标签 → 星点间拉突触丝（每标签链式最多 6 条防过密）
    for (const [tag, list] of bySecondaryTag) {
      if (list.length < 2) continue;
      let added = 0;
      for (let i = 0; i < list.length - 1 && added < 6; i++) {
        const a = list[i]!;
        const b = list[i + 1]!;
        if (a.topic === b.topic) continue;
        const pair = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (seenEdge.has(pair)) continue;
        seenEdge.add(pair);
        added++;
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        synapses.push({
          kind: "star-bridge",
          fromStarId: a.id,
          toStarId: b.id,
          tag,
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          ctrlX: mx + (mobius.cx - mx) * 0.28,
          ctrlY: my + (mobius.cy - my) * 0.28,
          rgb1: a.color.rgb,
          rgb2: b.color.rgb,
        });
      }
    }

    // 情况 C：显式知识图谱关联边（asset_link：derived_from / supersedes / contradicts / depends_on / relates_to）
    if (input.graphLinks && input.graphLinks.length > 0) {
      const starById = new Map(stars.map((s) => [s.id, s]));
      const relColor = (rel: string): readonly [number, number, number] => {
        if (rel === "derived_from") return [255, 206, 86];
        if (rel === "supersedes") return [255, 134, 96];
        if (rel === "contradicts") return [255, 84, 112];
        if (rel === "depends_on") return [76, 232, 188];
        return [104, 212, 255];
      };
      for (const gl of input.graphLinks) {
        const a = starById.get(gl.from);
        const b = starById.get(gl.to);
        if (!a || !b || a.id === b.id) continue;
        const key = `G:${a.id}->${b.id}:${gl.relation}`;
        if (seenEdge.has(key)) continue;
        seenEdge.add(key);
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const rgb = relColor(gl.relation);
        synapses.push({
          kind: "star-bridge",
          fromStarId: a.id,
          toStarId: b.id,
          tag: gl.relation,
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          ctrlX: mx + (mobius.cx - mx) * 0.18,
          ctrlY: my + (mobius.cy - my) * 0.18,
          rgb1: rgb,
          rgb2: rgb,
        });
      }
    }
  }

  return { width, height, compact: input.compact, grouped: input.grouped, single, mobius, topics, stars, synapses };
}

function hash01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

interface BgStar {
  nx: number;
  ny: number;
  r: number;
  alpha: number;
  phase: number;
  speed: number;
  tint: string;
  cross: boolean;
}

const BG_TINTS = ["#ffffff", "#dbe8ff", "#d4c8ff", "#b8fff1", "#ffe6c7"];
const BG_STARS: BgStar[] = Array.from({ length: 165 }, (_, i) => {
  const bright = hash01(i * 19 + 3) > 0.9;
  return {
    nx: hash01(i * 7 + 1),
    ny: hash01(i * 13 + 5),
    r: bright ? 1.5 + hash01(i * 23) * 0.9 : 0.45 + hash01(i * 17) * 0.95,
    alpha: bright ? 0.58 + hash01(i * 29) * 0.32 : 0.14 + hash01(i * 31) * 0.42,
    phase: hash01(i * 37) * Math.PI * 2,
    speed: 0.4 + hash01(i * 41) * 1.1,
    tint: BG_TINTS[i % BG_TINTS.length]!,
    cross: bright && i % 2 === 0,
  };
});

interface MobiusParticle {
  u0: number;
  v: number;
  speed: number;
  size: number;
}

const MOBIUS_PARTICLES: MobiusParticle[] = Array.from({ length: 64 }, (_, i) => ({
  u0: hash01(i * 53 + 11) * Math.PI * 4,
  v: (hash01(i * 67 + 19) * 2 - 1) * 0.88,
  speed: 0.14 + hash01(i * 71 + 23) * 0.22,
  size: 1.0 + hash01(i * 79 + 29) * 1.6,
}));

function rgba(rgb: readonly [number, number, number], a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(4)})`;
}

export interface CosmosGradient {
  addColorStop(offset: number, color: string): void;
}

export interface CosmosCanvasContext {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  globalCompositeOperation: unknown;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void;
  fill(): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CosmosGradient;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CosmosGradient;
}

/** 渲染完整深空星云 × 3D 莫比乌斯环 × 跨主题神经突触与恒星日冕（Canvas 2D）。 */
export function renderCosmosCanvas(
  ctx: CosmosCanvasContext,
  layout: ConstellationLayout,
  state: { timeSec: number; dark: boolean; hoveredId?: string; selectedId?: string; hoveredTopic?: string },
): void {
  const { width, height, mobius, topics, stars, synapses } = layout;
  const t = state.timeSec;
  const focusId = state.hoveredId ?? state.selectedId;

  // 收集被当前悬停/选中星点通过突触激活的关联主题
  const synTopics = new Set<string>();
  if (focusId) {
    for (const syn of synapses) {
      if (syn.fromStarId === focusId && syn.toTopic) synTopics.add(syn.toTopic);
    }
  }

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // 1) 深空天文台底色
  const bg = ctx.createRadialGradient(
    width * 0.5,
    height * 0.46,
    Math.min(width, height) * 0.04,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.78,
  );
  if (state.dark) {
    bg.addColorStop(0, "#101633");
    bg.addColorStop(0.52, "#080b1c");
    bg.addColorStop(1, "#040610");
  } else {
    bg.addColorStop(0, "#151d42");
    bg.addColorStop(0.55, "#0b1028");
    bg.addColorStop(1, "#070a1a");
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2) 中央银河底云
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const mw1 = ctx.createRadialGradient(width * 0.34, height * 0.42, 0, width * 0.34, height * 0.42, Math.max(width, height) * 0.56);
  mw1.addColorStop(0, "rgba(116, 88, 255, 0.16)");
  mw1.addColorStop(0.45, "rgba(74, 64, 184, 0.07)");
  mw1.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = mw1;
  ctx.fillRect(0, 0, width, height);

  const mw2 = ctx.createRadialGradient(width * 0.7, height * 0.58, 0, width * 0.7, height * 0.58, Math.max(width, height) * 0.52);
  mw2.addColorStop(0, "rgba(38, 210, 214, 0.13)");
  mw2.addColorStop(0.48, "rgba(44, 118, 210, 0.06)");
  mw2.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = mw2;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // 3) 3 层深空背景微星海
  for (const st of BG_STARS) {
    const sx = st.nx * width;
    const sy = st.ny * height;
    const tw = 0.7 + 0.3 * Math.sin(t * st.speed + st.phase);
    const alpha = st.alpha * tw;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = st.tint;
    ctx.beginPath();
    ctx.arc(sx, sy, st.r, 0, Math.PI * 2);
    ctx.fill();
    if (st.cross) {
      ctx.strokeStyle = st.tint;
      ctx.globalAlpha = alpha * 0.45;
      ctx.lineWidth = 0.7;
      const arm = st.r * 3.4;
      ctx.beginPath();
      ctx.moveTo(sx - arm, sy);
      ctx.lineTo(sx + arm, sy);
      ctx.moveTo(sx, sy - arm);
      ctx.lineTo(sx, sy + arm);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // 4) 主题体积星云
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < topics.length; i++) {
    const tp = topics[i]!;
    const active = state.hoveredTopic === tp.topic || synTopics.has(tp.topic);
    const baseR = (layout.single ? Math.min(width, height) * 0.38 : Math.max(72, tp.orbitRadius * 1.48)) * (0.72 + tp.mass * 0.46);
    const boost = active ? 1.28 : 1;

    const g0 = ctx.createRadialGradient(tp.x, tp.y, 0, tp.x, tp.y, baseR);
    g0.addColorStop(0, rgba(tp.color.rgb, (0.2 + tp.mass * 0.14) * boost));
    g0.addColorStop(0.38, rgba(tp.color.rgb, (0.09 + tp.mass * 0.08) * boost));
    g0.addColorStop(0.75, rgba(tp.color.rgb, 0.025 * boost));
    g0.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g0;
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, baseR, 0, Math.PI * 2);
    ctx.fill();

    for (let lobe = 0; lobe < 2; lobe++) {
      const ang = i * 1.9 + lobe * 2.6 + Math.sin(t * 0.25 + i) * 0.08;
      const ox = tp.x + Math.cos(ang) * baseR * 0.24;
      const oy = tp.y + Math.sin(ang) * baseR * 0.18;
      const lr = baseR * (0.64 - lobe * 0.12);
      const gl = ctx.createRadialGradient(ox, oy, 0, ox, oy, lr);
      gl.addColorStop(0, rgba(tp.color.rgb, (0.1 + tp.mass * 0.08) * boost));
      gl.addColorStop(0.55, rgba(tp.color.rgb, 0.03 * boost));
      gl.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gl;
      ctx.beginPath();
      ctx.arc(ox, oy, lr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // 5) 参数化真 3D 莫比乌斯环
  renderMobiusRibbon(ctx, mobius, topics, t);

  // 6) 主题星核微光环
  for (const tp of topics) {
    const active = state.hoveredTopic === tp.topic || synTopics.has(tp.topic);
    ctx.save();
    ctx.strokeStyle = rgba(tp.color.rgb, active ? 0.46 : 0.14 + tp.mass * 0.12);
    ctx.lineWidth = active ? 1.3 : 0.9;
    ctx.setLineDash([2, 6]);
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, layout.single ? Math.min(width, height) * 0.395 : tp.orbitRadius * 0.92, 0, Math.PI * 2);
    ctx.stroke();
    if (layout.single) {
      ctx.strokeStyle = rgba(tp.color.rgb, 0.16);
      ctx.setLineDash([1.5, 5]);
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, Math.min(width, height) * 0.265, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 7) 跨主题神经突触连线（多标签共享 → 跨星云脉冲放电）
  if (synapses.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const syn of synapses) {
      const lit = Boolean(
        focusId && (syn.fromStarId === focusId || syn.toStarId === focusId),
      ) || Boolean(state.hoveredTopic && syn.toTopic === state.hoveredTopic);

      const grad = ctx.createLinearGradient(syn.x1, syn.y1, syn.x2, syn.y2);
      if (lit) {
        grad.addColorStop(0, rgba(syn.rgb1, 0.85));
        grad.addColorStop(0.5, "rgba(255,255,255,0.85)");
        grad.addColorStop(1, rgba(syn.rgb2, 0.85));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.1;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(syn.x1, syn.y1);
        ctx.quadraticCurveTo(syn.ctrlX, syn.ctrlY, syn.x2, syn.y2);
        ctx.stroke();
      } else {
        const baseA = focusId ? 0.05 : 0.17;
        grad.addColorStop(0, rgba(syn.rgb1, baseA));
        grad.addColorStop(1, rgba(syn.rgb2, baseA));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 0.95;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(syn.x1, syn.y1);
        ctx.quadraticCurveTo(syn.ctrlX, syn.ctrlY, syn.x2, syn.y2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 8) 主题核心 → 记忆星点主引力光丝 + 认知层级恒星日冕 / 十字星芒 / 告警脉冲
  const hasLit = Boolean(focusId);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const s of stars) {
    const tp = topics[s.topicIndex]!;
    const lit = s.id === state.hoveredId || s.id === state.selectedId;
    const topicLit = state.hoveredTopic === tp.topic;
    const beamRgb = s.tier === "warn" ? WARN_RGB : s.color.rgb;

    // 8a) 引力光丝
    if (lit) {
      ctx.strokeStyle = rgba(beamRgb, 0.48);
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      const alpha = hasLit ? 0.11 : topicLit ? 0.52 : 0.2 + s.heat * 0.22;
      const grad = ctx.createLinearGradient(tp.x, tp.y, s.x, s.y);
      grad.addColorStop(0, rgba(beamRgb, alpha * 0.42));
      grad.addColorStop(0.65, rgba(beamRgb, alpha));
      grad.addColorStop(1, rgba(beamRgb, alpha * 1.15));
      ctx.strokeStyle = grad;
      ctx.lineWidth = s.tier === "direct" ? 1.45 : topicLit ? 1.3 : 1.0;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
    }

    // 8b) 认知层级星晕：全文注入(direct)恒星日冕+十字衍射星芒 / 告警(warn)脉冲环 / 悬停耀斑
    if (s.tier === "direct") {
      const pulse = 0.88 + 0.12 * Math.sin(t * 2.1 + s.x * 0.05);
      const coronaR = (18 + s.heat * 10) * pulse;
      const cg = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, coronaR);
      cg.addColorStop(0, "rgba(255,255,255,0.42)");
      cg.addColorStop(0.35, rgba(s.color.rgb, 0.34));
      cg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(s.x, s.y, coronaR, 0, Math.PI * 2);
      ctx.fill();
      // 十字衍射星芒
      const arm = (11 + s.heat * 6) * pulse;
      ctx.strokeStyle = rgba(mixRgb(s.color.rgb, [255, 255, 255], 0.65), 0.65);
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(s.x - arm, s.y);
      ctx.lineTo(s.x + arm, s.y);
      ctx.moveTo(s.x, s.y - arm);
      ctx.lineTo(s.x, s.y + arm);
      ctx.stroke();
    } else if (s.tier === "warn") {
      const wave = (t * 0.85 + s.y * 0.02) % 1;
      const ringR = 8 + wave * 14;
      ctx.strokeStyle = rgba(WARN_RGB, (1 - wave) * 0.72);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(s.x, s.y, ringR, 0, Math.PI * 2);
      ctx.stroke();
    } else if (lit) {
      const flare = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, 24);
      flare.addColorStop(0, rgba(s.color.rgb, 0.52));
      flare.addColorStop(0.45, rgba(s.color.rgb, 0.18));
      flare.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = flare;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 24, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  ctx.restore();
}

/**
 * 透明星座覆盖层：叠加在 Three.js WebGL2（BinaryOrbits / PhotonKnot）HDR 舞台之上。
 * 不填充不透明底色，仅绘制克制的主题微光环、跨主题神经突触、星点引力丝与恒星日冕星芒。
 */
export function renderCosmosOverlay(
  ctx: CosmosCanvasContext,
  layout: ConstellationLayout,
  state: { timeSec: number; hoveredId?: string; selectedId?: string; hoveredTopic?: string },
): void {
  const { width, height, topics, stars, synapses } = layout;
  const t = state.timeSec;
  const focusId = state.hoveredId ?? state.selectedId;

  const synTopics = new Set<string>();
  if (focusId) {
    for (const syn of synapses) {
      if (syn.fromStarId === focusId && syn.toTopic) synTopics.add(syn.toTopic);
    }
  }

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // 1) 克制的主题微光环与轨道虚线（不遮挡底层的 WebGL2 旋涡星系 / 光子莫比乌斯环）
  for (const tp of topics) {
    const active = state.hoveredTopic === tp.topic || synTopics.has(tp.topic);
    if (active) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const glowR = layout.single ? Math.min(width, height) * 0.34 : Math.max(62, tp.orbitRadius * 1.15);
      const g = ctx.createRadialGradient(tp.x, tp.y, 0, tp.x, tp.y, glowR);
      g.addColorStop(0, rgba(tp.color.rgb, 0.22));
      g.addColorStop(0.5, rgba(tp.color.rgb, 0.08));
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, glowR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = rgba(tp.color.rgb, active ? 0.52 : 0.14 + tp.mass * 0.1);
    ctx.lineWidth = active ? 1.25 : 0.85;
    ctx.setLineDash([2, 7]);
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, layout.single ? Math.min(width, height) * 0.39 : tp.orbitRadius * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 2) 跨主题神经突触连线
  if (synapses.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const syn of synapses) {
      const lit =
        Boolean(focusId && (syn.fromStarId === focusId || syn.toStarId === focusId)) ||
        Boolean(state.hoveredTopic && syn.toTopic === state.hoveredTopic);
      const grad = ctx.createLinearGradient(syn.x1, syn.y1, syn.x2, syn.y2);
      if (lit) {
        grad.addColorStop(0, rgba(syn.rgb1, 0.92));
        grad.addColorStop(0.5, "rgba(255,255,255,0.92)");
        grad.addColorStop(1, rgba(syn.rgb2, 0.92));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.0;
        ctx.setLineDash([]);
      } else {
        const baseA = focusId ? 0.05 : 0.16;
        grad.addColorStop(0, rgba(syn.rgb1, baseA));
        grad.addColorStop(1, rgba(syn.rgb2, baseA));
        ctx.strokeStyle = grad;
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 6]);
      }
      ctx.beginPath();
      ctx.moveTo(syn.x1, syn.y1);
      ctx.quadraticCurveTo(syn.ctrlX, syn.ctrlY, syn.x2, syn.y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3) 主题核心 → 记忆星点引力光丝 + 恒星日冕星芒
  const hasLit = Boolean(focusId);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const s of stars) {
    const tp = topics[s.topicIndex]!;
    const lit = s.id === state.hoveredId || s.id === state.selectedId;
    const topicLit = state.hoveredTopic === tp.topic;
    const beamRgb = s.tier === "warn" ? WARN_RGB : s.color.rgb;

    if (lit) {
      ctx.strokeStyle = rgba(beamRgb, 0.52);
      ctx.lineWidth = 4.6;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      const alpha = hasLit ? 0.09 : topicLit ? 0.48 : 0.16 + s.heat * 0.18;
      const grad = ctx.createLinearGradient(tp.x, tp.y, s.x, s.y);
      grad.addColorStop(0, rgba(beamRgb, alpha * 0.35));
      grad.addColorStop(0.65, rgba(beamRgb, alpha));
      grad.addColorStop(1, rgba(beamRgb, alpha * 1.15));
      ctx.strokeStyle = grad;
      ctx.lineWidth = s.tier === "direct" ? 1.35 : topicLit ? 1.2 : 0.9;
      ctx.beginPath();
      ctx.moveTo(tp.x, tp.y);
      ctx.quadraticCurveTo(s.ctrlX, s.ctrlY, s.x, s.y);
      ctx.stroke();
    }

    if (s.tier === "direct") {
      const pulse = 0.88 + 0.12 * Math.sin(t * 2.1 + s.x * 0.05);
      const coronaR = (16 + s.heat * 9) * pulse;
      const cg = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, coronaR);
      cg.addColorStop(0, "rgba(255,255,255,0.44)");
      cg.addColorStop(0.38, rgba(s.color.rgb, 0.34));
      cg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(s.x, s.y, coronaR, 0, Math.PI * 2);
      ctx.fill();
      const arm = (11 + s.heat * 5) * pulse;
      ctx.strokeStyle = rgba(mixRgb(s.color.rgb, [255, 255, 255], 0.7), 0.72);
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(s.x - arm, s.y);
      ctx.lineTo(s.x + arm, s.y);
      ctx.moveTo(s.x, s.y - arm);
      ctx.lineTo(s.x, s.y + arm);
      ctx.stroke();
    } else if (s.tier === "warn") {
      const wave = (t * 0.85 + s.y * 0.02) % 1;
      ctx.strokeStyle = rgba(WARN_RGB, (1 - wave) * 0.75);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 8 + wave * 14, 0, Math.PI * 2);
      ctx.stroke();
    } else if (lit) {
      const flare = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, 24);
      flare.addColorStop(0, rgba(s.color.rgb, 0.56));
      flare.addColorStop(0.45, rgba(s.color.rgb, 0.2));
      flare.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = flare;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 24, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  ctx.restore();
}

function mixRgb(a: readonly [number, number, number], b: readonly [number, number, number], k: number): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function mobiusHueAt(u: number, topics: LayoutTopic[]): [number, number, number] {
  const norm = ((u % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const ratio = norm / (Math.PI * 2);
  if (topics.length >= 2) {
    const pos = ratio * topics.length;
    const i0 = Math.floor(pos) % topics.length;
    const i1 = (i0 + 1) % topics.length;
    return mixRgb(topics[i0]!.color.rgb, topics[i1]!.color.rgb, pos - Math.floor(pos));
  }
  const c0: readonly [number, number, number] = topics[0]?.color.rgb ?? [142, 125, 255];
  const c1: readonly [number, number, number] = [56, 224, 212];
  return mixRgb(c0, c1, 0.5 + 0.5 * Math.sin(u));
}

function renderMobiusRibbon(
  ctx: CosmosCanvasContext,
  mobius: MobiusGeometry,
  topics: LayoutTopic[],
  timeSec: number,
): void {
  const segU = 96;
  const segV = 5;
  const grid: ProjectedPoint[][] = [];

  for (let iu = 0; iu <= segU; iu++) {
    const u = (iu / segU) * Math.PI * 2;
    const col: ProjectedPoint[] = [];
    for (let iv = 0; iv <= segV; iv++) {
      const v = (iv / segV) * 2 - 1;
      const p = mobiusPoint(u, v, mobius.radius, mobius.halfWidth);
      col.push(project3D(p, mobius.rot, mobius.cx, mobius.cy, mobius.scaleX, mobius.scaleY, mobius.camDist));
    }
    grid.push(col);
  }

  interface Quad {
    p00: ProjectedPoint;
    p10: ProjectedPoint;
    p11: ProjectedPoint;
    p01: ProjectedPoint;
    z: number;
    u: number;
    vMid: number;
  }
  const quads: Quad[] = [];
  for (let iu = 0; iu < segU; iu++) {
    const u = ((iu + 0.5) / segU) * Math.PI * 2;
    for (let iv = 0; iv < segV; iv++) {
      const p00 = grid[iu]![iv]!;
      const p10 = grid[iu + 1]![iv]!;
      const p11 = grid[iu + 1]![iv + 1]!;
      const p01 = grid[iu]![iv + 1]!;
      quads.push({
        p00, p10, p11, p01,
        z: (p00.z + p10.z + p11.z + p01.z) * 0.25,
        u,
        vMid: ((iv + 0.5) / segV) * 2 - 1,
      });
    }
  }
  quads.sort((a, b) => a.z - b.z);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  for (const q of quads) {
    const rgb = mobiusHueAt(q.u, topics);
    const edgeGlow = 0.45 + 0.55 * Math.pow(Math.abs(q.vMid), 1.4);
    const depthFade = clamp(0.45 + (q.z + 1.1) * 0.28, 0.22, 1);
    const shimmer = 0.88 + 0.12 * Math.sin(q.u * 2 - timeSec * 0.9);
    const alpha = 0.075 * edgeGlow * depthFade * shimmer;
    ctx.fillStyle = rgba(rgb, alpha);
    ctx.beginPath();
    ctx.moveTo(q.p00.x, q.p00.y);
    ctx.lineTo(q.p10.x, q.p10.y);
    ctx.lineTo(q.p11.x, q.p11.y);
    ctx.lineTo(q.p01.x, q.p01.y);
    ctx.closePath();
    ctx.fill();
  }

  for (let iu = 0; iu < segU; iu += 4) {
    const u = (iu / segU) * Math.PI * 2;
    const rgb = mobiusHueAt(u, topics);
    const a = grid[iu]![0]!;
    const b = grid[iu]![segV]!;
    const depthAlpha = clamp(0.08 + ((a.z + b.z) * 0.5 + 1) * 0.07, 0.05, 0.22);
    ctx.strokeStyle = rgba(rgb, depthAlpha);
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  const lanes = [-1, -0.6, -0.2, 0.2, 0.6, 1];
  for (const v of lanes) {
    const isEdge = Math.abs(v) === 1;
    const steps = isEdge ? 144 : 96;
    const span = isEdge ? Math.PI * 4 : Math.PI * 2;
    if (isEdge && v < 0) continue;

    for (let i = 0; i < steps; i++) {
      const u0 = (i / steps) * span;
      const u1 = ((i + 1) / steps) * span;
      const p0 = project3D(mobiusPoint(u0, v, mobius.radius, mobius.halfWidth), mobius.rot, mobius.cx, mobius.cy, mobius.scaleX, mobius.scaleY, mobius.camDist);
      const p1 = project3D(mobiusPoint(u1, v, mobius.radius, mobius.halfWidth), mobius.rot, mobius.cx, mobius.cy, mobius.scaleX, mobius.scaleY, mobius.camDist);
      const rgb = mobiusHueAt(u0, topics);
      const zMid = (p0.z + p1.z) * 0.5;
      const depth = clamp(0.35 + (zMid + 1) * 0.34, 0.2, 1);
      const wave = 0.72 + 0.28 * Math.sin(u0 * 1.5 - timeSec * 1.3);

      if (isEdge) {
        ctx.strokeStyle = rgba(rgb, 0.2 * depth * wave);
        ctx.lineWidth = 4.2 * p0.scale;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        ctx.strokeStyle = rgba(mixRgb(rgb, [255, 255, 255], 0.45), 0.58 * depth * wave);
        ctx.lineWidth = 1.2 * p0.scale;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      } else {
        ctx.strokeStyle = rgba(rgb, 0.2 * depth * wave);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
    }
  }

  for (const pt of MOBIUS_PARTICLES) {
    const u = (pt.u0 + timeSec * pt.speed) % (Math.PI * 4);
    const pNow = project3D(mobiusPoint(u, pt.v, mobius.radius, mobius.halfWidth), mobius.rot, mobius.cx, mobius.cy, mobius.scaleX, mobius.scaleY, mobius.camDist);
    const pTail = project3D(mobiusPoint(u - 0.14, pt.v, mobius.radius, mobius.halfWidth), mobius.rot, mobius.cx, mobius.cy, mobius.scaleX, mobius.scaleY, mobius.camDist);
    const rgb = mobiusHueAt(u, topics);
    const depth = clamp(0.3 + (pNow.z + 1) * 0.36, 0.18, 1);

    const tg = ctx.createLinearGradient(pTail.x, pTail.y, pNow.x, pNow.y);
    tg.addColorStop(0, "rgba(0,0,0,0)");
    tg.addColorStop(1, rgba(rgb, 0.65 * depth));
    ctx.strokeStyle = tg;
    ctx.lineWidth = pt.size * 0.9 * pNow.scale;
    ctx.beginPath();
    ctx.moveTo(pTail.x, pTail.y);
    ctx.lineTo(pNow.x, pNow.y);
    ctx.stroke();

    ctx.fillStyle = rgba(mixRgb(rgb, [255, 255, 255], 0.6), 0.85 * depth);
    ctx.beginPath();
    ctx.arc(pNow.x, pNow.y, pt.size * pNow.scale, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}
