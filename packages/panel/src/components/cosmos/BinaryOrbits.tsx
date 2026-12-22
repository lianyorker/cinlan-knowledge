import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import * as THREE from "three";
import "./binary-orbits.css";

export type BinaryOrbitsMode = "auto" | "glow" | "ink";

/** 嵌入三维旋涡星云中的单条记忆星粒（坐标在星系三维盘面坐标系中，与 5.6 万颗背景星尘完全同空间投影）。 */
export interface GalaxyMemoryNode {
  id: string;
  /** 三维星盘坐标：半径 r = hypot(x, y) ∈ [0.10, 0.96]，z 为星盘厚度 ∈ [-0.14, 0.14] */
  x: number;
  y: number;
  z: number;
  /** 线性或 sRGB [0..1] 光谱色 */
  color: readonly [number, number, number];
  /** 视觉光度 / 体积权重 [0.55..1.55] */
  size: number;
  /** 0 = 检索池, 1 = 目录按需, 2 = 核心全文注入（4 芒衍射星辉）, 3 = 过期/弃用警示 */
  tier: number;
  /** 0 = 常态, 1 = 关联邻居高亮, 2 = 悬停, 3 = 选中 */
  emphasis: number;
  /** 独立闪烁相位种子 [0..1] */
  seed: number;
}

/** 嵌入三维星云臂中的主题星团核心（渲染柔和局部星云辉光，并同步投影极简标签坐标）。 */
export interface GalaxyTopicAnchor {
  topic: string;
  x: number;
  y: number;
  z: number;
  color: readonly [number, number, number];
  mass: number;
  emphasized?: boolean;
  /** 主题标签预估 CSS 像素宽度，用于 100% 精准零重叠避让 */
  labelWidth?: number;
}

/** 仅在悬停/选中某颗记忆星粒时点亮的 3D 显式知识图谱弧线（零常态蜘蛛网）。 */
export interface GalaxyGraphEdge {
  fromId: string;
  toId: string;
  color: readonly [number, number, number];
}

export interface ProjectedNode {
  id: string;
  x: number;
  y: number;
  depth: number;
  scale: number;
}

export interface ProjectedTopic {
  topic: string;
  x: number;
  y: number;
  depth: number;
  scale: number;
}

export interface BinaryOrbitsHandle {
  ripple: () => void;
  rippleAt: (clientX: number, clientY: number) => void;
  rippleAtDisk: (x: number, y: number) => void;
}

export interface BinaryOrbitsProps {
  colors?: [string, string];
  backgroundColor?: string;
  mode?: BinaryOrbitsMode;
  stars?: number;
  starSize?: number;
  sparkle?: number;
  arms?: number;
  twist?: number;
  armStrength?: number;
  dust?: number;
  core?: number;
  coreSize?: number;
  innerVoid?: number;
  thickness?: number;
  /** 三维星系方位角（弧度），拖动星图时带动全部星尘 + 记忆星粒 + 主题云核同步 3D 旋转 */
  yaw?: number;
  tilt?: number;
  roll?: number;
  scale?: number;
  /** 3D 摄像机飞入缩放倍率（滚轮控制，内部弹性阻尼平滑插值） */
  cameraZoom?: number;
  /** 选中记忆星粒的星盘坐标，驱动摄像机平滑微聚焦 */
  focusDisk?: { x: number; y: number } | null;
  centerX?: number;
  centerY?: number;
  speed?: number;
  twinkle?: number;
  depth?: number;
  glow?: number;
  intensity?: number;
  interactive?: boolean;
  hoverWake?: boolean;
  clickRipple?: boolean;
  wakeStrength?: number;
  rippleStrength?: number;
  hoverBoost?: number;
  paused?: boolean;
  quality?: number;
  /** 嵌入三维星云里的记忆星粒 */
  memoryNodes?: GalaxyMemoryNode[];
  /** 嵌入三维星云里的主题星团云核 */
  topicAnchors?: GalaxyTopicAnchor[];
  /** 悬停/选中时临时点亮的 3D 图谱关联光弧 */
  activeEdges?: GalaxyGraphEdge[];
  /** 每帧三维投影完成回调（用于 60 FPS 零重渲染同步透明星粒命中层与极简标签） */
  onProject?: (nodes: ProjectedNode[], topics: ProjectedTopic[]) => void;
  className?: string;
  style?: CSSProperties;
  onFallback?: () => void;
  children?: ReactNode;
}

interface Settings {
  colors: [string, string];
  backgroundColor: string;
  mode: BinaryOrbitsMode;
  stars: number;
  starSize: number;
  sparkle: number;
  arms: number;
  twist: number;
  armStrength: number;
  dust: number;
  core: number;
  coreSize: number;
  innerVoid: number;
  thickness: number;
  yaw: number;
  tilt: number;
  roll: number;
  scale: number;
  cameraZoom: number;
  focusDisk: { x: number; y: number } | null;
  centerX: number;
  centerY: number;
  speed: number;
  twinkle: number;
  depth: number;
  glow: number;
  intensity: number;
  interactive: boolean;
  hoverWake: boolean;
  clickRipple: boolean;
  wakeStrength: number;
  rippleStrength: number;
  hoverBoost: number;
  paused: boolean;
  quality: number;
  reduced: boolean;
  memoryNodes: GalaxyMemoryNode[];
  topicAnchors: GalaxyTopicAnchor[];
  activeEdges: GalaxyGraphEdge[];
  onProject?: (nodes: ProjectedNode[], topics: ProjectedTopic[]) => void;
}

interface Controller {
  sync: () => void;
  destroy: () => void;
  ripple: () => void;
  rippleAt: (clientX: number, clientY: number) => void;
  rippleAtDisk: (x: number, y: number) => void;
}

const STRIDE = 512;
const RIPPLES = 6;
const DISTANCE = 3.6;
const RELAX = 3.5;
const RING_LIFE = 7;
const WAKE_WIDTH = 0.09;
const TAU = Math.PI * 2;
const MAX_MEMORY_NODES = 128;
const MAX_TOPIC_ANCHORS = 64;
const MAX_EDGE_VERTS = 1024;

const subscribeToMotion = (notify: () => void) => {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

const readMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

let colorContext: CanvasRenderingContext2D | null = null;

const parseColor = (value: string, fallback: [number, number, number]): [number, number, number] => {
  if (!colorContext) colorContext = document.createElement("canvas").getContext("2d");
  if (!colorContext) return fallback;
  colorContext.fillStyle = "#010203";
  colorContext.fillStyle = value;
  const read = String(colorContext.fillStyle);
  if (read === "#010203" && value.trim().toLowerCase() !== "#010203") return fallback;
  if (read.startsWith("#")) {
    const hex = read.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const parts = read.match(/[\d.]+/g);
  if (!parts || parts.length < 3) return fallback;
  return [Number(parts[0]) / 255, Number(parts[1]) / 255, Number(parts[2]) / 255];
};

const toLinear = (value: number) => (value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));

const toOklab = ([r, g, b]: [number, number, number]): [number, number, number] => {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

const orbitChunk = `
uniform float uTime;
uniform float uSpin;
uniform float uCoreRadius;
uniform float uArms;
uniform float uTwist;
uniform float uEps;
uniform float uPattern;

float omega(float a) {
  return uSpin / sqrt(a * a + uCoreRadius * uCoreRadius);
}

vec3 orbit(float a, float psi, float bulge, out float phase) {
  float th = psi + omega(a) * uTime;
  phase = uArms * (th + uTwist * log(max(a, 1e-3)) - uPattern * uTime);
  float r = a * (1.0 - uEps * cos(phase) * (1.0 - bulge));
  return vec3(r * cos(th), r * sin(th), th);
}
`;

const stateFragment = `
precision highp float;
uniform sampler2D uStatic;
uniform sampler2D uState;
uniform vec4 uSegment;
uniform float uGather;
uniform float uDrag;
uniform float uWidth;
uniform float uDecay;
${orbitChunk}
out vec4 fragColor;

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  vec2 offset = texelFetch(uState, cell, 0).xy;
  if (uGather > 0.0) {
    vec4 star = texelFetch(uStatic, cell, 0);
    float phase;
    vec3 at = orbit(star.x, star.y, star.z, phase);
    vec2 radial = vec2(cos(at.z), sin(at.z));
    vec2 tangent = vec2(-radial.y, radial.x);
    vec2 p = at.xy + radial * offset.x + tangent * offset.y;
    vec2 d = uSegment.zw - uSegment.xy;
    float len = length(d);
    vec2 dir = len > 1e-6 ? d / len : vec2(1.0, 0.0);
    float along = clamp(dot(p - uSegment.xy, dir), 0.0, len);
    vec2 n = p - uSegment.xy - dir * along;
    float w = exp(-dot(n, n) / (uWidth * uWidth)) * (1.0 - 0.7 * star.z) * smoothstep(0.05, 0.3, star.x);
    vec2 delta = (dir * uDrag * uWidth - n * uGather) * w;
    offset += vec2(dot(delta, radial), dot(delta, tangent));
  }
  fragColor = vec4(offset * uDecay, 0.0, 1.0);
}
`;

const starVertex = `
in vec4 aOrbit;
in vec4 aTraits;
uniform sampler2D uState;
uniform int uStride;
uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uFocal;
uniform float uDistance;
uniform float uYaw;
uniform float uIncline;
uniform float uRoll;
uniform float uPixelRatio;
uniform float uRealTime;
uniform float uDust;
uniform float uCore;
uniform float uVoid;
uniform float uSize;
uniform float uSizeScale;
uniform float uSparkle;
uniform float uTwinkle;
uniform float uBack;
uniform float uEnergy;
uniform float uInk;
uniform vec3 uLabA;
uniform vec3 uLabB;
uniform vec4 uRipples[${RIPPLES}];
uniform float uActive;
${orbitChunk}
out vec3 vColor;
out float vGain;

vec3 labToLinear(vec3 lab) {
  float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return max(vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ), 0.0);
}

void main() {
  float a = aOrbit.x;
  float bulge = aTraits.x;
  float phase;
  vec3 at = orbit(a, aOrbit.y, bulge, phase);
  vec2 radial = vec2(cos(at.z), sin(at.z));
  vec2 tangent = vec2(-radial.y, radial.x);
  vec2 offset = texelFetch(uState, ivec2(gl_VertexID % uStride, gl_VertexID / uStride), 0).xy;
  vec3 p = vec3(at.xy + radial * offset.x + tangent * offset.y, aOrbit.z);
  float tidal = smoothstep(0.004, 0.03, length(offset));
  float ring = 0.0;
  if (uActive > 0.5) {
    for (int k = 0; k < ${RIPPLES}; k++) {
      vec4 wave = uRipples[k];
      if (wave.w <= 0.0) continue;
      float age = uRealTime - wave.z;
      if (age < 0.0 || age > ${RING_LIFE}.0) continue;
      vec2 rel = p.xy - wave.xy;
      float rr = length(rel);
      float front = 0.05 + 0.32 * age;
      float width = 0.07 + 0.03 * age;
      float g = (rr - front) / width;
      float band = exp(-g * g);
      float envelope = wave.w * smoothstep(0.0, 0.7, age) * exp(-age / 2.2) * smoothstep(0.03, 0.2, front + length(wave.xy));
      p.xy -= rel / max(rr, 1e-4) * (rr - front) * 0.55 * envelope * band;
      p.z += 0.03 * envelope * band;
      ring += envelope * band;
    }
  }

  float cy = cos(uYaw);
  float sy = sin(uYaw);
  vec3 pYaw = vec3(cy * p.x - sy * p.y, sy * p.x + cy * p.y, p.z);
  float ci = cos(uIncline);
  float si = sin(uIncline);
  vec3 q = vec3(pYaw.x, pYaw.y * ci + pYaw.z * si, -pYaw.y * si + pYaw.z * ci);
  float cr = cos(uRoll);
  float sr = sin(uRoll);
  q.xy = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  float depth = uDistance - q.z;
  vec2 screen = uCenter + uFocal * q.xy / depth;

  float mk = uArms * uTwist;
  float crest = (cos(phase) - mk * sin(phase)) / sqrt(1.0 + mk * mk);
  float arm = pow(max(crest, 0.0), 2.0) * (1.0 - bulge);
  float laneCrest = (cos(phase - 0.55) - mk * sin(phase - 0.55)) / sqrt(1.0 + mk * mk);
  float lane = pow(max(laneCrest, 0.0), 8.0) * (1.0 - arm) * (1.0 - bulge) * smoothstep(0.1, 0.3, a);

  float reach = smoothstep(0.02, 0.55, a);
  vec3 tone = labToLinear(mix(uLabB, uLabA, reach));
  vec3 core = labToLinear(vec3(min(uLabB.x * 1.08 + 0.06, 0.98), uLabB.yz * 0.45));
  vec3 color = mix(tone, core, bulge * 0.75);
  vec3 youngColor = labToLinear(vec3(min(uLabB.x * 0.92, 0.9), uLabB.yz * 1.25));
  float young = smoothstep(0.84, 0.97, aTraits.z) * arm;
  float kindled = clamp(tidal * 0.7 + ring * 1.5, 0.0, 0.75) * (1.0 - bulge * 0.7);
  color = mix(color, youngColor, max(young * 0.75, kindled));
  float bright = step(1.0 - uSparkle, aTraits.y) * (1.0 - bulge * 0.6);
  color = mix(color, vec3(1.0, 0.97, 1.0), bright * 0.35);

  float twinkle = 1.0 - uTwinkle * 0.55 * (0.5 + 0.5 * sin(uRealTime * (0.6 + 1.6 * aTraits.w) + aTraits.w * 61.0));
  float body = mix(0.5 + 1.2 * arm + young * 1.4, uCore * 1.1, bulge) * (1.0 + bright * 2.2);
  body *= 1.0 - uDust * 0.8 * lane;
  float edge = 1.0 - smoothstep(0.82, 1.08, a);
  float hollow = smoothstep(uVoid * 0.85, uVoid * 1.15 + 0.01, a);
  float near = clamp(0.5 + 0.5 * q.z / 0.9, 0.0, 1.0);
  float gain = body * edge * hollow * twinkle * mix(uBack, 1.0, near) * (1.0 + uEnergy * 0.15);
  gain *= 1.0 + 0.9 * tidal * (1.0 - bulge * 0.7) + 0.5 * min(ring, 1.0);

  vColor = mix(color, labToLinear(vec3(uLabA.x * 0.62, uLabA.yz * 1.15)), uInk * 0.35);
  vGain = gain;
  float size = uSize * uSizeScale * uPixelRatio * mix(0.6, 1.1, fract(aTraits.y * 7.31)) * (1.0 + bright * 0.7 + young * 0.4);
  gl_PointSize = max(size * uDistance / depth, 1.0);
  gl_Position = vec4(screen / uResolution * 2.0 - 1.0, 0.0, 1.0);
}
`;

const starFragment = `
precision highp float;
uniform float uStarGain;
in vec3 vColor;
in float vGain;
out vec4 fragColor;

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  float e = (exp(-r2 * 6.0) + 0.25 * exp(-r2 * 2.0)) * vGain * uStarGain;
  fragColor = vec4(vColor * e, e);
}
`;

/** 嵌入三维旋涡星云中的记忆星粒着色器（与背景 5.6 万颗星尘共用同一 HDR Bloom 管线）。 */
const memoryVertex = `
in vec4 aScreen;   // xy = 物理像素坐标 (px from bottom-left), z = 透视缩放 scale, w = 深度明暗 [0.5..1.1]
in vec4 aColor;    // rgb = 线性光谱色, a = 尺寸倍率
in vec4 aMeta;     // x = tier (0 pool / 1 catalog / 2 direct / 3 warn), y = emphasis (0..3), z = seed, w = alive
uniform vec2 uResolution;
uniform float uPixelRatio;
uniform float uRealTime;
out vec3 vColor;
out float vTier;
out float vEmphasis;
out float vTwinkle;
out float vDepthGain;

void main() {
  if (aMeta.w < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vColor = aColor.rgb;
  vTier = aMeta.x;
  vEmphasis = aMeta.y;
  vDepthGain = aScreen.w;
  float pulse = 0.93 + 0.07 * sin(uRealTime * (0.9 + aMeta.z * 0.9) + aMeta.z * 43.0);
  vTwinkle = pulse;

  float basePx = (11.5 + aColor.a * 7.5);
  if (vTier > 1.5 && vTier < 2.5) basePx *= 1.38; // core/direct 核心星辉更具四芒星存在感
  if (vEmphasis > 1.5) basePx *= 1.52;            // 悬停/选中时璀璨绽放
  else if (vEmphasis > 0.5) basePx *= 1.24;       // 图谱邻居高亮

  gl_PointSize = clamp(basePx * aScreen.z * uPixelRatio, 8.0 * uPixelRatio, 72.0 * uPixelRatio);
  vec2 ndc = (aScreen.xy / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const memoryFragment = `
precision highp float;
in vec3 vColor;
in float vTier;
in float vEmphasis;
in float vTwinkle;
in float vDepthGain;
out vec4 fragColor;

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;

  // 哈勃级锐利恒星针尖内核 + 紧凑光谱星冕（绝不发虚过曝，完美融入旋涡星尘）
  float core = exp(-r2 * 64.0);
  float halo = exp(-r2 * 13.5);
  float mist = exp(-r2 * 4.2) * 0.16;

  // 锐利四芒光学衍射尖峰（core/direct 记忆与悬停/选中星粒呈现精致星芒）
  float ax = exp(-abs(q.y) * 32.0) * exp(-abs(q.x) * 4.2);
  float ay = exp(-abs(q.x) * 32.0) * exp(-abs(q.y) * 4.2);
  float diag = (exp(-abs(q.x - q.y) * 34.0) + exp(-abs(q.x + q.y) * 34.0)) * exp(-r2 * 10.0) * 0.18;
  float flareAmp = 0.16;
  if (vTier > 1.5 && vTier < 2.5) flareAmp = 0.85;
  else if (vTier > 0.5 && vTier < 1.5) flareAmp = 0.36;
  if (vEmphasis > 1.5) flareAmp = 1.25;
  else if (vEmphasis > 0.5) flareAmp = max(flareAmp, 0.72);
  float flare = (ax + ay + diag) * flareAmp;

  // 选中/悬停时点亮精致星环
  float r = sqrt(r2);
  float ring = 0.0;
  if (vEmphasis > 1.5) {
    float dr = (r - 0.62) / 0.04;
    ring = exp(-dr * dr) * 0.65;
  } else if (vTier > 0.5 && vTier < 1.5) {
    float dr = (r - 0.42) / 0.036;
    ring = exp(-dr * dr) * 0.16;
  }

  float energy = (core * 1.65 + halo * 0.52 + mist + flare * 0.72 + ring) * vTwinkle * vDepthGain;
  if (vEmphasis > 1.5) energy *= 1.52;
  else if (vEmphasis > 0.5) energy *= 1.22;

  // 中心冷白星核，外晕保持饱和的主题光谱色
  vec3 tint = mix(vColor, vec3(1.0, 0.99, 1.0), clamp(core * 0.86 + flare * 0.3, 0.0, 0.92));
  fragColor = vec4(tint * energy, energy);
}
`;

/** 主题星团柔和星云云核（让每个主题在旋涡臂上形成真实的彩色星云气体团）。 */
const nebulaPuffVertex = `
in vec4 aScreen; // xy = px, z = scale, w = mass
in vec4 aColor;  // rgb = linear color, a = emphasis
uniform vec2 uResolution;
uniform float uPixelRatio;
out vec3 vColor;
out float vAmp;

void main() {
  if (aScreen.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vColor = aColor.rgb;
  vAmp = (0.065 + aColor.a * 0.11) * clamp(aScreen.z, 0.6, 1.35);
  gl_PointSize = clamp((64.0 + aScreen.w * 48.0) * aScreen.z * uPixelRatio, 32.0 * uPixelRatio, 180.0 * uPixelRatio);
  vec2 ndc = (aScreen.xy / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const nebulaPuffFragment = `
precision highp float;
in vec3 vColor;
in float vAmp;
out vec4 fragColor;

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float e = exp(-r2 * 3.4) * vAmp;
  fragColor = vec4(vColor * e, e * 0.4);
}
`;

/** 悬停/选中时临时点亮的 3D 图谱光弧（平常数量为 0，零杂乱线条）。 */
const edgeVertex = `
in vec2 aScreen;
in vec4 aColor; // rgb + alpha
uniform vec2 uResolution;
out vec4 vColor;

void main() {
  vColor = aColor;
  vec2 ndc = (aScreen / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const edgeFragment = `
precision highp float;
in vec4 vColor;
out vec4 fragColor;

void main() {
  fragColor = vec4(vColor.rgb * vColor.a, vColor.a);
}
`;

const passVertex = `
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const downFragment = `
precision highp float;
uniform sampler2D uSource;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec4 a = texture(uSource, vUv + uTexel * vec2(-1.0, -1.0));
  vec4 b = texture(uSource, vUv + uTexel * vec2(1.0, -1.0));
  vec4 c = texture(uSource, vUv + uTexel * vec2(-1.0, 1.0));
  vec4 d = texture(uSource, vUv + uTexel * vec2(1.0, 1.0));
  fragColor = (a + b + c + d) * 0.125 + texture(uSource, vUv) * 0.5;
}
`;

const upFragment = `
precision highp float;
uniform sampler2D uSource;
uniform sampler2D uBase;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec4 sum = texture(uSource, vUv) * 4.0;
  sum += texture(uSource, vUv + uTexel * vec2(-1.0, 0.0)) * 2.0;
  sum += texture(uSource, vUv + uTexel * vec2(1.0, 0.0)) * 2.0;
  sum += texture(uSource, vUv + uTexel * vec2(0.0, -1.0)) * 2.0;
  sum += texture(uSource, vUv + uTexel * vec2(0.0, 1.0)) * 2.0;
  sum += texture(uSource, vUv + uTexel * vec2(-1.0, -1.0));
  sum += texture(uSource, vUv + uTexel * vec2(1.0, -1.0));
  sum += texture(uSource, vUv + uTexel * vec2(-1.0, 1.0));
  sum += texture(uSource, vUv + uTexel * vec2(1.0, 1.0));
  fragColor = texture(uBase, vUv) + sum / 16.0;
}
`;

const compositeFragment = `
precision highp float;
uniform sampler2D uLines;
uniform sampler2D uBloom;
uniform vec3 uBackground;
uniform float uGlow;
uniform float uExposure;
uniform float uMode;
uniform float uGrain;
in vec2 vUv;
out vec4 fragColor;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

void main() {
  vec4 lines = texture(uLines, vUv);
  vec4 bloom = texture(uBloom, vUv);
  vec3 color;
  if (uMode < 0.5) {
    vec3 light = (lines.rgb + bloom.rgb * uGlow) * uExposure;
    vec3 exposed = 1.0 - exp(-light);
    float peak = max(exposed.r, max(exposed.g, exposed.b));
    exposed = mix(exposed, vec3(peak), smoothstep(0.75, 1.0, peak) * 0.35);
    color = uBackground + (1.0 - uBackground) * exposed;
  } else {
    float energy = lines.a + bloom.a * uGlow * 0.2;
    vec3 hue = (lines.rgb + bloom.rgb * uGlow * 0.2) / max(energy, 1e-4);
    float cover = clamp(1.0 - exp(-energy * uExposure * 1.4), 0.0, 0.94);
    color = mix(uBackground, clamp(hue * 0.8, 0.0, 1.0), cover);
  }
  float grain = hash(gl_FragCoord.xy + uGrain * 311.0) - 0.5;
  fragColor = vec4(encode(color) + grain * (1.2 / 255.0), 1.0);
}
`;

const seeded = (start: number) => {
  let state = start;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
};

const buildStars = (count: number, coreSize: number, thickness: number) => {
  const random = seeded(23);
  const gauss = () => {
    const u = Math.max(random(), 1e-9);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * random());
  };
  const stride = 8;
  const rows = Math.ceil(count / STRIDE);
  const data = new Float32Array(count * stride);
  const fixed = new Float32Array(STRIDE * rows * 4);
  for (let i = 0; i < count; i++) {
    const bulge = random() < 0.16;
    const base = i * stride;
    let a: number;
    let psi: number;
    let z: number;
    if (bulge) {
      const rr = Math.pow(random(), 0.72) * coreSize * 2.2;
      const th = random() * TAU;
      const ph = Math.acos(2 * random() - 1);
      a = Math.max(rr * Math.sin(ph), 0.002);
      psi = th;
      z = rr * Math.cos(ph) * 0.62;
    } else {
      a = Math.min(-0.34 * Math.log(Math.max(1 - random() * 0.97, 1e-5)), 1.05);
      psi = random() * TAU;
      z = gauss() * (thickness * (0.4 + 0.6 * Math.exp(-a / 0.35)));
    }
    data[base] = a;
    data[base + 1] = psi;
    data[base + 2] = z;
    data[base + 3] = 0;
    data[base + 4] = bulge ? 1 : 0;
    data[base + 5] = random();
    data[base + 6] = random();
    data[base + 7] = random();
    const cell = i * 4;
    fixed[cell] = a;
    fixed[cell + 1] = psi;
    fixed[cell + 2] = bulge ? 1 : 0;
  }
  const geometry = new THREE.BufferGeometry();
  const buffer = new THREE.InterleavedBuffer(data, stride);
  geometry.setAttribute("aOrbit", new THREE.InterleavedBufferAttribute(buffer, 4, 0));
  geometry.setAttribute("aTraits", new THREE.InterleavedBufferAttribute(buffer, 4, 4));
  geometry.setAttribute("position", new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  const texture = new THREE.DataTexture(fixed, STRIDE, rows, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return { geometry, texture, rows };
};

const createGalaxy = (root: HTMLDivElement, settingsRef: { current: Settings }): Controller | null => {
  const canvas = document.createElement("canvas");
  canvas.className = "binary-orbits__canvas";
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.pointerEvents = "none";
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  if (!gl) return null;
  const floatBuffer = gl.getExtension("EXT_color_buffer_float");
  const halfBuffer = gl.getExtension("EXT_color_buffer_half_float");
  const floatLinear = gl.getExtension("OES_texture_float_linear");
  const halfLinear = gl.getExtension("OES_texture_half_float_linear");
  const texelType = halfBuffer && halfLinear
    ? THREE.HalfFloatType
    : floatBuffer && floatLinear
      ? THREE.FloatType
      : THREE.UnsignedByteType;
  const stateType = floatBuffer
    ? THREE.FloatType
    : halfBuffer
      ? THREE.HalfFloatType
      : THREE.UnsignedByteType;
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: false });
  renderer.autoClear = false;
  root.prepend(canvas);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const plane = new THREE.PlaneGeometry(2, 2);
  const pass = <U extends Record<string, THREE.IUniform>>(fragment: string, uniforms: U) =>
    new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: passVertex,
      fragmentShader: fragment,
      uniforms,
      depthTest: false,
      depthWrite: false,
    });

  const orbitUniforms = {
    uTime: { value: 0 },
    uSpin: { value: 0.08 },
    uCoreRadius: { value: 0.16 },
    uArms: { value: 3 },
    uTwist: { value: 3.5 },
    uEps: { value: 0.05 },
    uPattern: { value: 0.12 },
  };
  const ripples = Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0));

  const starUniforms = {
    ...orbitUniforms,
    uState: { value: null as THREE.Texture | null },
    uStride: { value: STRIDE },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uCenter: { value: new THREE.Vector2() },
    uFocal: { value: 1 },
    uDistance: { value: DISTANCE },
    uYaw: { value: 0 },
    uIncline: { value: 1 },
    uRoll: { value: 0 },
    uPixelRatio: { value: 1 },
    uRealTime: { value: 0 },
    uDust: { value: 0.5 },
    uCore: { value: 1 },
    uVoid: { value: 0 },
    uSize: { value: 1.7 },
    uSizeScale: { value: 1 },
    uSparkle: { value: 0.1 },
    uTwinkle: { value: 0.35 },
    uBack: { value: 0.6 },
    uEnergy: { value: 0 },
    uInk: { value: 0 },
    uLabA: { value: new THREE.Vector3() },
    uLabB: { value: new THREE.Vector3() },
    uStarGain: { value: 0.3 },
    uRipples: { value: ripples },
    uActive: { value: 0 },
  };

  const starMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: starVertex,
    fragmentShader: starFragment,
    uniforms: starUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  // --- 嵌入星云的记忆星粒 GPU 几何体与着色器 ---
  const memScreenBuf = new Float32Array(MAX_MEMORY_NODES * 4);
  const memColorBuf = new Float32Array(MAX_MEMORY_NODES * 4);
  const memMetaBuf = new Float32Array(MAX_MEMORY_NODES * 4);
  const memPosDummy = new Float32Array(MAX_MEMORY_NODES * 3);
  const memGeo = new THREE.BufferGeometry();
  const memScreenAttr = new THREE.BufferAttribute(memScreenBuf, 4);
  const memColorAttr = new THREE.BufferAttribute(memColorBuf, 4);
  const memMetaAttr = new THREE.BufferAttribute(memMetaBuf, 4);
  memGeo.setAttribute("position", new THREE.BufferAttribute(memPosDummy, 3));
  memGeo.setAttribute("aScreen", memScreenAttr);
  memGeo.setAttribute("aColor", memColorAttr);
  memGeo.setAttribute("aMeta", memMetaAttr);
  memGeo.setDrawRange(0, 0);

  const memUniforms = {
    uResolution: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: 1 },
    uRealTime: { value: 0 },
  };
  const memMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: memoryVertex,
    fragmentShader: memoryFragment,
    uniforms: memUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const memPoints = new THREE.Points(memGeo, memMaterial);
  memPoints.frustumCulled = false;

  // --- 主题星团柔和云核 GPU 几何体 ---
  const puffScreenBuf = new Float32Array(MAX_TOPIC_ANCHORS * 4);
  const puffColorBuf = new Float32Array(MAX_TOPIC_ANCHORS * 4);
  const puffPosDummy = new Float32Array(MAX_TOPIC_ANCHORS * 3);
  const puffGeo = new THREE.BufferGeometry();
  const puffScreenAttr = new THREE.BufferAttribute(puffScreenBuf, 4);
  const puffColorAttr = new THREE.BufferAttribute(puffColorBuf, 4);
  puffGeo.setAttribute("position", new THREE.BufferAttribute(puffPosDummy, 3));
  puffGeo.setAttribute("aScreen", puffScreenAttr);
  puffGeo.setAttribute("aColor", puffColorAttr);
  puffGeo.setDrawRange(0, 0);
  const puffUniforms = {
    uResolution: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: 1 },
  };
  const puffMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: nebulaPuffVertex,
    fragmentShader: nebulaPuffFragment,
    uniforms: puffUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const puffPoints = new THREE.Points(puffGeo, puffMaterial);
  puffPoints.frustumCulled = false;

  // --- 悬停/选中时临时点亮的 3D 图谱关联弧线 ---
  const edgeScreenBuf = new Float32Array(MAX_EDGE_VERTS * 2);
  const edgeColorBuf = new Float32Array(MAX_EDGE_VERTS * 4);
  const edgePosDummy = new Float32Array(MAX_EDGE_VERTS * 3);
  const edgeGeo = new THREE.BufferGeometry();
  const edgeScreenAttr = new THREE.BufferAttribute(edgeScreenBuf, 2);
  const edgeColorAttr = new THREE.BufferAttribute(edgeColorBuf, 4);
  edgeGeo.setAttribute("position", new THREE.BufferAttribute(edgePosDummy, 3));
  edgeGeo.setAttribute("aScreen", edgeScreenAttr);
  edgeGeo.setAttribute("aColor", edgeColorAttr);
  edgeGeo.setDrawRange(0, 0);
  const edgeUniforms = { uResolution: { value: new THREE.Vector2(1, 1) } };
  const edgeMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: edgeVertex,
    fragmentShader: edgeFragment,
    uniforms: edgeUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const edgeLines = new THREE.LineSegments(edgeGeo, edgeMaterial);
  edgeLines.frustumCulled = false;

  const stateUniforms = {
    ...orbitUniforms,
    uStatic: { value: null as THREE.Texture | null },
    uState: { value: null as THREE.Texture | null },
    uSegment: { value: new THREE.Vector4() },
    uGather: { value: 0 },
    uDrag: { value: 0 },
    uWidth: { value: WAKE_WIDTH },
    uDecay: { value: 1 },
  };
  const stateMaterial = pass(stateFragment, stateUniforms);

  const downUniforms = { uSource: { value: null as THREE.Texture | null }, uTexel: { value: new THREE.Vector2() } };
  const downMaterial = pass(downFragment, downUniforms);
  const upUniforms = {
    uSource: { value: null as THREE.Texture | null },
    uBase: { value: null as THREE.Texture | null },
    uTexel: { value: new THREE.Vector2() },
  };
  const upMaterial = pass(upFragment, upUniforms);
  const compositeUniforms = {
    uLines: { value: null as THREE.Texture | null },
    uBloom: { value: null as THREE.Texture | null },
    uBackground: { value: new THREE.Vector3() },
    uGlow: { value: 0.5 },
    uExposure: { value: 1 },
    uMode: { value: 0 },
    uGrain: { value: 0 },
  };
  const compositeMaterial = pass(compositeFragment, compositeUniforms);

  const starPoints = new THREE.Points(new THREE.BufferGeometry(), starMaterial);
  starPoints.frustumCulled = false;
  const starScene = new THREE.Scene();
  // 同场景叠加顺序：先主题星云气体云核 -> 5.6万旋涡星尘 -> 悬停图谱微光弧 -> 记忆星粒（同进 Dual-Kawase HDR Bloom!）
  starScene.add(puffPoints);
  starScene.add(starPoints);
  starScene.add(edgeLines);
  starScene.add(memPoints);

  const quad = new THREE.Mesh(plane, compositeMaterial);
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);

  let starKey = "";
  let staticTexture: THREE.DataTexture | null = null;
  let stateTargets: THREE.WebGLRenderTarget[] = [];
  let stateIndex = 0;

  const target = (w: number, h: number) =>
    new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
      type: texelType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });

  let lineTarget: THREE.WebGLRenderTarget | null = null;
  let downTargets: THREE.WebGLRenderTarget[] = [];
  let upTargets: THREE.WebGLRenderTarget[] = [];

  let destroyed = false;
  let raf = 0;
  let last = 0;
  let visible = true;
  let clock = 40;
  let realClock = 0;
  let energy = 0;
  let smoothCamZoom = clamp(settingsRef.current.cameraZoom, 0.68, 2.6);
  let smoothFocusX = 0;
  let smoothFocusY = 0;
  let lastLayoutSig = "";
  let lastNodesRef: GalaxyMemoryNode[] | null = null;
  let lastTopicsRef: GalaxyTopicAnchor[] | null = null;
  let lastEdgesRef: GalaxyGraphEdge[] | null = null;
  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  let grain = 0;
  let lastTouch = -100;
  const pointer = {
    inside: false,
    disc: null as { x: number; y: number } | null,
    trail: null as { x: number; y: number } | null,
  };

  const release = () => {
    lineTarget?.dispose();
    downTargets.forEach((item) => item.dispose());
    upTargets.forEach((item) => item.dispose());
    lineTarget = null;
    downTargets = [];
    upTargets = [];
  };

  const draw = (material: THREE.ShaderMaterial, output: THREE.WebGLRenderTarget | null) => {
    quad.material = material;
    renderer.setRenderTarget(output);
    renderer.render(quadScene, camera);
  };

  const clearState = () => {
    for (const item of stateTargets) {
      renderer.setRenderTarget(item);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
    }
  };

  const ensureStars = () => {
    const settings = settingsRef.current;
    const count = Math.round(clamp(settings.stars, 2000, 250000));
    const coreSize = clamp(settings.coreSize, 0.02, 0.3);
    const thickness = clamp(settings.thickness, 0, 0.2);
    const key = [count, coreSize, thickness].join("|");
    if (key === starKey) return;
    starKey = key;
    starPoints.geometry.dispose();
    staticTexture?.dispose();
    stateTargets.forEach((item) => item.dispose());
    const built = buildStars(count, coreSize, thickness);
    starPoints.geometry = built.geometry;
    staticTexture = built.texture;
    stateTargets = [0, 1].map(
      () =>
        new THREE.WebGLRenderTarget(STRIDE, built.rows, {
          type: stateType,
          format: THREE.RGBAFormat,
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          depthBuffer: false,
          stencilBuffer: false,
          generateMipmaps: false,
        }),
    );
    stateIndex = 0;
    clearState();
    stateUniforms.uStatic.value = staticTexture;
    starUniforms.uState.value = stateTargets[0]!.texture;
  };

  const focusGoal = (): [number, number] => {
    const s = settingsRef.current;
    const fd = s.focusDisk;
    if (!fd) return [0, 0];
    const cy = Math.cos(s.yaw);
    const sy = Math.sin(s.yaw);
    const x1 = cy * fd.x - sy * fd.y;
    const y1 = sy * fd.x + cy * fd.y;
    const inc = (clamp(s.tilt, 8, 84) * Math.PI) / 180;
    const roll = (clamp(s.roll, -180, 180) * Math.PI) / 180;
    const qx = x1;
    const qy = y1 * Math.cos(inc);
    const rx = Math.cos(roll) * qx - Math.sin(roll) * qy;
    const ry = Math.sin(roll) * qx + Math.cos(roll) * qy;
    return [clamp(-rx * 0.14, -0.14, 0.14), clamp(ry * 0.14, -0.14, 0.14)];
  };

  const view = () => {
    const settings = settingsRef.current;
    const w = width * pixelRatio;
    const h = height * pixelRatio;
    const dist = clamp(DISTANCE / (0.72 + 0.28 * smoothCamZoom), 1.95, 4.4);
    const span = clamp(settings.scale, 0.2, 4) * smoothCamZoom * 0.39 * Math.min(w, h * 1.65);
    return {
      yaw: settings.yaw,
      incline: (clamp(settings.tilt, 8, 84) * Math.PI) / 180,
      roll: (clamp(settings.roll, -180, 180) * Math.PI) / 180,
      distance: dist,
      focal: span * dist,
      center: [
        clamp(settings.centerX + smoothFocusX, -0.5, 1.5) * w,
        (1 - clamp(settings.centerY + smoothFocusY, -0.5, 1.5)) * h,
      ] as const,
      w,
      h,
    };
  };

  /** 与 starVertex 完全一致的三维盘面点 → CSS 像素坐标投影（左上角为原点）。 */
  const projectPoint = (
    px: number,
    py: number,
    pz: number,
    lens: ReturnType<typeof view>,
  ): { cssX: number; cssY: number; depth: number; scale: number; qz: number } => {
    const cy = Math.cos(lens.yaw);
    const sy = Math.sin(lens.yaw);
    const x1 = cy * px - sy * py;
    const y1 = sy * px + cy * py;
    const ci = Math.cos(lens.incline);
    const si = Math.sin(lens.incline);
    const qx = x1;
    const qy = y1 * ci + pz * si;
    const qz = -y1 * si + pz * ci;
    const cr = Math.cos(lens.roll);
    const sr = Math.sin(lens.roll);
    const rx = cr * qx - sr * qy;
    const ry = sr * qx + cr * qy;
    const depth = Math.max(0.45, lens.distance - qz);
    const sx = lens.center[0] + (lens.focal * rx) / depth;
    const syGl = lens.center[1] + (lens.focal * ry) / depth;
    return {
      cssX: sx / pixelRatio,
      cssY: (lens.h - syGl) / pixelRatio,
      depth,
      scale: lens.distance / depth,
      qz,
    };
  };

  const toDisc = (clientX: number, clientY: number) => {
    const rect = root.getBoundingClientRect();
    const camera2 = view();
    const px = (clientX - rect.left) * pixelRatio;
    const py = (rect.height - (clientY - rect.top)) * pixelRatio;
    const ux = (px - camera2.center[0]) / camera2.focal;
    const uy = (py - camera2.center[1]) / camera2.focal;
    const cr = Math.cos(camera2.roll);
    const sr = Math.sin(camera2.roll);
    const rx = cr * ux + sr * uy;
    const ry = -sr * ux + cr * uy;
    const ci = Math.cos(camera2.incline);
    const si = Math.sin(camera2.incline);
    const denominator = ci - ry * si;
    if (denominator <= 0.02) return null;
    const y0 = (ry * camera2.distance) / denominator;
    const x0 = rx * (camera2.distance + y0 * si);
    // 反旋转 uYaw 回到星系盘面局部坐标系
    const cy = Math.cos(-camera2.yaw);
    const sy = Math.sin(-camera2.yaw);
    return { x: cy * x0 - sy * y0, y: sy * x0 + cy * y0 };
  };

  const ripple = (x = 0, y = 0) => {
    const settings = settingsRef.current;
    if (settings.reduced || settings.paused) return;
    const strength = clamp(settings.rippleStrength, 0, 3);
    let newest = 0;
    let oldest = 0;
    for (let k = 1; k < RIPPLES; k++) {
      if (ripples[k]!.z > ripples[newest]!.z) newest = k;
      if (ripples[k]!.z < ripples[oldest]!.z) oldest = k;
    }
    const recent = ripples[newest]!;
    if (recent.w > 0 && realClock - recent.z < 0.35 && Math.hypot(recent.x - x, recent.y - y) < 0.15) {
      recent.w = Math.min(recent.w + strength * 0.3, strength * 1.6);
    } else if (realClock - ripples[oldest]!.z > RING_LIFE) {
      ripples[oldest]!.set(x, y, realClock, strength);
    } else {
      recent.w = Math.min(recent.w + strength * 0.25, strength * 1.6);
    }
    wake();
  };

  const disturbed = () => ripples.some((item) => item.w > 0 && realClock - item.z < RING_LIFE);

  /**
   * 仅当摄像机姿态 / 视口尺寸 / 节点或边集合实际变化时才重新投影并同步 GPU 缓冲与 DOM 命中层：
   * - 静止态 0 碰撞计算、0 缓冲上传、0 DOM 写入（消灭 60 FPS 重排与坐标抖动）；
   * - 去掉坐标正弦抖动与硬跳变避让，星粒与主题标签 100% 稳如磐石。
   */
  const syncEmbeddedNodes = (lens: ReturnType<typeof view>) => {
    memUniforms.uRealTime.value = realClock;
    const settings = settingsRef.current;
    const nodes = settings.memoryNodes;
    const topics = settings.topicAnchors;
    const edges = settings.activeEdges;

    const layoutSig = `${lens.yaw.toFixed(4)}|${lens.incline.toFixed(4)}|${lens.roll.toFixed(4)}|${lens.distance.toFixed(4)}|${lens.focal.toFixed(2)}|${lens.center[0].toFixed(2)}|${lens.center[1].toFixed(2)}|${width}|${height}|${pixelRatio.toFixed(3)}`;
    if (
      layoutSig === lastLayoutSig &&
      nodes === lastNodesRef &&
      topics === lastTopicsRef &&
      edges === lastEdgesRef
    ) {
      return;
    }
    lastLayoutSig = layoutSig;
    lastNodesRef = nodes;
    lastTopicsRef = topics;
    lastEdgesRef = edges;

    const padX = width < 420 ? 16 : 22;
    const padY = width < 420 ? 18 : 22;
    const minDist = width < 440 ? 20 : 24;

    // 1) 确定性投影全部三维记忆星粒（坐标零抖动，星光闪烁由片元着色器独立驱动）
    const projNodes: ProjectedNode[] = [];
    const count = Math.min(nodes.length, MAX_MEMORY_NODES);
    for (let i = 0; i < count; i++) {
      const n = nodes[i]!;
      const p = projectPoint(n.x, n.y, n.z, lens);
      projNodes.push({
        id: n.id,
        x: clamp(p.cssX, padX, Math.max(padX, width - padX)),
        y: clamp(p.cssY, padY, Math.max(padY, height - padY)),
        depth: p.depth,
        scale: p.scale,
      });
    }

    // 轻量级屏幕空间防重叠微调（仅在窄屏或侧视压扁时生效），保证 320..1920px 每颗星粒都可精确点中
    for (let iter = 0; iter < 12; iter++) {
      let moved = false;
      for (let i = 0; i < projNodes.length; i++) {
        for (let j = i + 1; j < projNodes.length; j++) {
          const a = projNodes[i]!;
          const b = projNodes[j]!;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d < minDist) {
            if (d < 0.01) {
              const ang = (i * 2.39996 + j * 0.7) % TAU;
              dx = Math.cos(ang);
              dy = Math.sin(ang);
            } else {
              dx /= d;
              dy /= d;
            }
            const push = (minDist - d) * 0.52;
            a.x = clamp(a.x - dx * push, padX, Math.max(padX, width - padX));
            a.y = clamp(a.y - dy * push, padY, Math.max(padY, height - padY));
            b.x = clamp(b.x + dx * push, padX, Math.max(padX, width - padX));
            b.y = clamp(b.y + dy * push, padY, Math.max(padY, height - padY));
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    // 写入 GPU 记忆星粒缓冲
    const nodePosMap = new Map<string, ProjectedNode>();
    for (let i = 0; i < count; i++) {
      const n = nodes[i]!;
      const pn = projNodes[i]!;
      nodePosMap.set(n.id, pn);
      const glX = pn.x * pixelRatio;
      const glY = (height - pn.y) * pixelRatio;
      const depthGain = clamp(0.62 + 0.48 * pn.scale, 0.58, 1.25);
      const i4 = i * 4;
      memScreenBuf[i4] = glX;
      memScreenBuf[i4 + 1] = glY;
      memScreenBuf[i4 + 2] = pn.scale;
      memScreenBuf[i4 + 3] = depthGain;

      memColorBuf[i4] = toLinear(n.color[0]);
      memColorBuf[i4 + 1] = toLinear(n.color[1]);
      memColorBuf[i4 + 2] = toLinear(n.color[2]);
      memColorBuf[i4 + 3] = n.size;

      memMetaBuf[i4] = n.tier;
      memMetaBuf[i4 + 1] = n.emphasis;
      memMetaBuf[i4 + 2] = n.seed;
      memMetaBuf[i4 + 3] = 1;
    }
    memScreenAttr.needsUpdate = true;
    memColorAttr.needsUpdate = true;
    memMetaAttr.needsUpdate = true;
    memGeo.setDrawRange(0, count);
    memUniforms.uResolution.value.set(lens.w, lens.h);
    memUniforms.uPixelRatio.value = pixelRatio;
    memUniforms.uRealTime.value = realClock;

    // 2) 投影三维主题云核（并按每个标签实际像素宽做精准零重叠避让）
    const projTopics: ProjectedTopic[] = [];
    const topicHalfW: number[] = [];
    const tCount = Math.min(topics.length, MAX_TOPIC_ANCHORS);
    const tPadY = 20;
    const clampTopicX = (x: number, hw: number) => {
      const minX = Math.min(width * 0.45, hw + 8);
      const maxX = Math.max(minX, width - hw - 8);
      return clamp(x, minX, maxX);
    };
    for (let i = 0; i < tCount; i++) {
      const tp = topics[i]!;
      const p = projectPoint(tp.x, tp.y, tp.z, lens);
      const i4 = i * 4;
      puffScreenBuf[i4] = p.cssX * pixelRatio;
      puffScreenBuf[i4 + 1] = (height - p.cssY) * pixelRatio;
      puffScreenBuf[i4 + 2] = p.scale;
      puffScreenBuf[i4 + 3] = tp.mass;
      puffColorBuf[i4] = toLinear(tp.color[0]);
      puffColorBuf[i4 + 1] = toLinear(tp.color[1]);
      puffColorBuf[i4 + 2] = toLinear(tp.color[2]);
      puffColorBuf[i4 + 3] = tp.emphasized ? 1 : 0;

      const hw = Math.min(width * 0.34, (tp.labelWidth ?? (width < 440 ? 88 : 116)) * 0.5);
      topicHalfW.push(hw);
      projTopics.push({
        topic: tp.topic,
        x: clampTopicX(p.cssX, hw),
        y: clamp(p.cssY - 14, tPadY, Math.max(tPadY, height - tPadY)),
        depth: p.depth,
        scale: p.scale,
      });
    }
    // 确定性 32 轮按每条标签实际像素宽度的精确 AABB 分离（无硬跳变翻转，19+ 主题零重叠且拖动不瞬移）
    const labelH = width < 440 ? 22 : 26;
    const maxY = Math.max(tPadY, height - tPadY);
    for (let iter = 0; iter < 32; iter++) {
      let moved = false;
      for (let i = 0; i < projTopics.length; i++) {
        for (let j = i + 1; j < projTopics.length; j++) {
          const a = projTopics[i]!;
          const b = projTopics[j]!;
          const needX = topicHalfW[i]! + topicHalfW[j]! + 10;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const ox = needX - Math.abs(dx);
          const oy = labelH - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            moved = true;
            const sy = Math.abs(dy) < 0.25 ? (i < j ? 1 : -1) : dy > 0 ? 1 : -1;
            const sx = Math.abs(dx) < 0.25 ? (i < j ? 1 : -1) : dx > 0 ? 1 : -1;
            const stuckY = (a.y <= tPadY + 1 && b.y <= tPadY + 1) || (a.y >= maxY - 1 && b.y >= maxY - 1);
            if (!stuckY && oy <= ox * 0.65) {
              const pushY = oy * 0.56 + 0.5;
              a.y = clamp(a.y - sy * pushY, tPadY, maxY);
              b.y = clamp(b.y + sy * pushY, tPadY, maxY);
            } else {
              const pushX = ox * 0.52 + 0.5;
              a.x = clampTopicX(a.x - sx * pushX, topicHalfW[i]!);
              b.x = clampTopicX(b.x + sx * pushX, topicHalfW[j]!);
              if (stuckY) {
                const kick = a.y <= tPadY + 1 ? 1 : -1;
                b.y = clamp(b.y + kick * (labelH * 0.45), tPadY, maxY);
              }
            }
          }
        }
      }
      if (!moved) break;
    }
    puffScreenAttr.needsUpdate = true;
    puffColorAttr.needsUpdate = true;
    puffGeo.setDrawRange(0, tCount);
    puffUniforms.uResolution.value.set(lens.w, lens.h);
    puffUniforms.uPixelRatio.value = pixelRatio;

    // 3) 仅在悬停/选中存在显式图谱关联时绘制柔和光弧（平常 0 条）
    let vertCursor = 0;
    const SEGMENTS = 16;
    const cxGl = lens.center[0];
    const cyGl = lens.center[1];
    for (const edge of edges) {
      if (vertCursor + SEGMENTS * 2 > MAX_EDGE_VERTS) break;
      const a = nodePosMap.get(edge.fromId);
      const b = nodePosMap.get(edge.toId);
      if (!a || !b) continue;
      const ax = a.x * pixelRatio;
      const ay = (height - a.y) * pixelRatio;
      const bx = b.x * pixelRatio;
      const by = (height - b.y) * pixelRatio;
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      const ctrlX = mx + (cxGl - mx) * 0.16;
      const ctrlY = my + (cyGl - my) * 0.16;
      const r = toLinear(edge.color[0]);
      const g = toLinear(edge.color[1]);
      const bl = toLinear(edge.color[2]);
      for (let s = 0; s < SEGMENTS; s++) {
        const t0 = s / SEGMENTS;
        const t1 = (s + 1) / SEGMENTS;
        const omt0 = 1 - t0;
        const omt1 = 1 - t1;
        const x0 = omt0 * omt0 * ax + 2 * omt0 * t0 * ctrlX + t0 * t0 * bx;
        const y0 = omt0 * omt0 * ay + 2 * omt0 * t0 * ctrlY + t0 * t0 * by;
        const x1 = omt1 * omt1 * ax + 2 * omt1 * t1 * ctrlX + t1 * t1 * bx;
        const y1 = omt1 * omt1 * ay + 2 * omt1 * t1 * ctrlY + t1 * t1 * by;
        const a0 = 0.25 + 0.55 * Math.sin(t0 * Math.PI);
        const a1 = 0.25 + 0.55 * Math.sin(t1 * Math.PI);
        edgeScreenBuf[vertCursor * 2] = x0;
        edgeScreenBuf[vertCursor * 2 + 1] = y0;
        edgeColorBuf[vertCursor * 4] = r;
        edgeColorBuf[vertCursor * 4 + 1] = g;
        edgeColorBuf[vertCursor * 4 + 2] = bl;
        edgeColorBuf[vertCursor * 4 + 3] = a0;
        vertCursor++;
        edgeScreenBuf[vertCursor * 2] = x1;
        edgeScreenBuf[vertCursor * 2 + 1] = y1;
        edgeColorBuf[vertCursor * 4] = r;
        edgeColorBuf[vertCursor * 4 + 1] = g;
        edgeColorBuf[vertCursor * 4 + 2] = bl;
        edgeColorBuf[vertCursor * 4 + 3] = a1;
        vertCursor++;
      }
    }
    edgeScreenAttr.needsUpdate = true;
    edgeColorAttr.needsUpdate = true;
    edgeGeo.setDrawRange(0, vertCursor);
    edgeUniforms.uResolution.value.set(lens.w, lens.h);

    settings.onProject?.(projNodes, projTopics);
  };

  const advance = (dt: number) => {
    const settings = settingsRef.current;
    if (!stateTargets.length || settings.paused || settings.reduced || dt <= 0) return;
    let gather = 0;
    let drag = 0;
    const from = pointer.trail;
    const to = pointer.disc;
    const uniforms = stateUniforms;
    if (pointer.inside && settings.interactive && settings.hoverWake && from && to) {
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      if (length > 1e-5) {
        const pace = length / Math.max(dt, 1 / 240);
        const t = clamp((pace - 0.05) / 1.15, 0, 1);
        const effect = 0.9 * clamp(settings.wakeStrength, 0, 3) * t * t * (3 - 2 * t);
        gather = (effect * length) / (length + WAKE_WIDTH * 1.772);
        drag = gather * 0.25;
        uniforms.uSegment.value.set(from.x, from.y, to.x, to.y);
        if (gather > 0) lastTouch = realClock;
      }
    }
    pointer.trail = to ? { x: to.x, y: to.y } : null;
    if (gather <= 0 && realClock - lastTouch > RELAX * 7) return;
    uniforms.uGather.value = gather;
    uniforms.uDrag.value = drag;
    uniforms.uDecay.value = Math.exp(-dt / RELAX);
    uniforms.uState.value = stateTargets[stateIndex]!.texture;
    uniforms.uTime.value = clock;
    quad.material = stateMaterial;
    renderer.setRenderTarget(stateTargets[1 - stateIndex]!);
    renderer.render(quadScene, camera);
    stateIndex = 1 - stateIndex;
    starUniforms.uState.value = stateTargets[stateIndex]!.texture;
  };

  const apply = () => {
    const settings = settingsRef.current;
    const uniforms = starUniforms;
    const lens = view();
    const background = parseColor(settings.backgroundColor, [0.02, 0.015, 0.045]);
    const luminance = 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];
    const ink = settings.mode === "ink" || (settings.mode === "auto" && luminance > 0.5);
    const labA = toOklab(parseColor(settings.colors[0], [0.48, 0.3, 1]));
    const labB = toOklab(parseColor(settings.colors[1], [1, 0.78, 0.95]));
    const arms = Math.round(clamp(settings.arms, 1, 8));
    const twist = clamp(settings.twist, 0.5, 8);
    const contrast = clamp(settings.armStrength, 0, 1);
    uniforms.uResolution.value.set(lens.w, lens.h);
    uniforms.uCenter.value.set(lens.center[0], lens.center[1]);
    uniforms.uFocal.value = lens.focal;
    uniforms.uDistance.value = lens.distance;
    uniforms.uYaw.value = lens.yaw;
    uniforms.uIncline.value = lens.incline;
    uniforms.uRoll.value = lens.roll;
    uniforms.uPixelRatio.value = pixelRatio;
    orbitUniforms.uTime.value = clock;
    uniforms.uRealTime.value = realClock;
    orbitUniforms.uArms.value = arms;
    orbitUniforms.uTwist.value = twist;
    orbitUniforms.uEps.value = (0.92 * contrast) / Math.sqrt(1 + arms * arms * twist * twist);
    uniforms.uDust.value = clamp(settings.dust, 0, 1);
    uniforms.uCore.value = clamp(settings.core, 0, 3);
    uniforms.uVoid.value = clamp(settings.innerVoid, 0, 0.6);
    uniforms.uSize.value = clamp(settings.starSize, 0.3, 6);
    uniforms.uSparkle.value = clamp(settings.sparkle, 0, 1) * 0.2;
    uniforms.uTwinkle.value = settings.reduced ? 0 : clamp(settings.twinkle, 0, 1);
    uniforms.uBack.value = 1 - clamp(settings.depth, 0, 1);
    uniforms.uEnergy.value = energy;
    uniforms.uInk.value = ink ? 1 : 0;
    uniforms.uLabA.value.set(labA[0], labA[1], labA[2]);
    uniforms.uLabB.value.set(labB[0], labB[1], labB[2]);
    uniforms.uActive.value = disturbed() ? 1 : 0;
    const count = Math.round(clamp(settings.stars, 2000, 250000));
    const area = Math.pow(lens.focal / lens.distance / pixelRatio / 380, 2);
    const share = clamp(area, 0.2, 1);
    const sizeScale = clamp(Math.pow(area, 0.25), 0.9, 1.22);
    starPoints.geometry.setDrawRange(0, Math.round(count * share));
    uniforms.uSizeScale.value = sizeScale;
    uniforms.uStarGain.value =
      Math.sqrt(60000 / count) * 0.3 * clamp(area / (share * sizeScale * sizeScale), 0.5, 1.5);
    const composite = compositeUniforms;
    composite.uBackground.value.set(toLinear(background[0]), toLinear(background[1]), toLinear(background[2]));
    composite.uGlow.value = clamp(settings.glow, 0, 3);
    composite.uExposure.value = (ink ? 4.5 : 1) * clamp(settings.intensity, 0, 4) * (1 + energy * 0.08);
    composite.uMode.value = ink ? 1 : 0;
    composite.uGrain.value = grain;

    syncEmbeddedNodes(lens);
  };

  const render = () => {
    if (!lineTarget || !downTargets.length) return;
    ensureStars();
    apply();
    renderer.setRenderTarget(lineTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(starScene, camera);
    let source = lineTarget;
    for (const item of downTargets) {
      downUniforms.uSource.value = source.texture;
      downUniforms.uTexel.value.set(1 / source.width, 1 / source.height);
      draw(downMaterial, item);
      source = item;
    }
    let accumulated = downTargets[downTargets.length - 1]!;
    for (let k = downTargets.length - 2; k >= 0; k--) {
      upUniforms.uSource.value = accumulated.texture;
      upUniforms.uBase.value = downTargets[k]!.texture;
      upUniforms.uTexel.value.set(1 / accumulated.width, 1 / accumulated.height);
      draw(upMaterial, upTargets[k]!);
      accumulated = upTargets[k]!;
    }
    compositeUniforms.uLines.value = lineTarget.texture;
    compositeUniforms.uBloom.value = accumulated.texture;
    draw(compositeMaterial, null);
  };

  const hoverGoal = () => {
    const settings = settingsRef.current;
    return pointer.inside && settings.interactive && !settings.reduced ? clamp(settings.hoverBoost, 0, 2) : 0;
  };

  const step = (dt: number) => {
    const settings = settingsRef.current;
    energy += (hoverGoal() - energy) * (1 - Math.exp(-dt / 0.5));
    const camEase = settings.reduced ? 1 : 1 - Math.exp(-dt * 8.5);
    const targetZoom = clamp(settings.cameraZoom, 0.68, 2.6);
    smoothCamZoom += (targetZoom - smoothCamZoom) * camEase;
    const [gx, gy] = focusGoal();
    smoothFocusX += (gx - smoothFocusX) * camEase;
    smoothFocusY += (gy - smoothFocusY) * camEase;
    if (settings.paused || settings.reduced) return;
    realClock += dt;
    clock += dt * clamp(settings.speed, -4, 4) * (1 + energy * 0.25);
    grain = (grain + 0.618034) % 1;
  };

  const tick = (now: number) => {
    raf = 0;
    if (destroyed) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    step(dt);
    ensureStars();
    advance(dt);
    render();
    const settings = settingsRef.current;
    const animating = !settings.paused && !settings.reduced;
    const [gx, gy] = focusGoal();
    const camSettling =
      Math.abs(smoothCamZoom - clamp(settings.cameraZoom, 0.68, 2.6)) > 0.002 ||
      Math.abs(smoothFocusX - gx) > 0.001 ||
      Math.abs(smoothFocusY - gy) > 0.001;
    const settling =
      Math.abs(energy - hoverGoal()) > 0.002 || camSettling || disturbed() || realClock - lastTouch < RELAX * 7;
    if (visible && !document.hidden && (animating || settling)) raf = requestAnimationFrame(tick);
  };

  function wake() {
    if (destroyed || raf || !visible) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  const computePixelRatio = (w: number) =>
    Math.min(window.devicePixelRatio || 1, w < 640 ? 1.5 : 2) * clamp(settingsRef.current.quality, 0.25, 1);

  const resize = () => {
    const rect = root.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    pixelRatio = computePixelRatio(width);
    lastLayoutSig = "";
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    const w = Math.round(width * pixelRatio);
    const h = Math.round(height * pixelRatio);
    release();
    lineTarget = target(w, h);
    const levels = clamp(Math.floor(Math.log2(Math.min(w, h) / 8)), 3, 7);
    for (let k = 1; k <= levels; k++) {
      downTargets.push(target(Math.max(1, w >> k), Math.max(1, h >> k)));
      upTargets.push(target(Math.max(1, w >> k), Math.max(1, h >> k)));
    }
    render();
    wake();
  };

  const onMove = (event: PointerEvent) => {
    const settings = settingsRef.current;
    if (event.pointerType === "touch" || !settings.interactive) return;
    if (!pointer.inside) {
      pointer.inside = true;
      pointer.trail = null;
      wake();
    }
    const point = toDisc(event.clientX, event.clientY);
    pointer.disc = point && Math.hypot(point.x, point.y) < 1.6 ? point : null;
    if (!pointer.disc) pointer.trail = null;
    wake();
  };

  const onLeave = () => {
    pointer.inside = false;
    pointer.disc = null;
    pointer.trail = null;
    wake();
  };

  const onDown = (event: PointerEvent) => {
    const settings = settingsRef.current;
    if (event.button !== 0 || !settings.interactive || !settings.clickRipple) return;
    const point = toDisc(event.clientX, event.clientY);
    const inside = point && Math.hypot(point.x, point.y) < 1.2;
    ripple(inside ? point.x : 0, inside ? point.y : 0);
  };

  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerleave", onLeave);
  root.addEventListener("pointercancel", onLeave);
  root.addEventListener("pointerdown", onDown);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(root);
  const intersection = new IntersectionObserver(
    (entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) wake();
    },
    { rootMargin: "80px" },
  );
  intersection.observe(root);
  const onVisibility = () => {
    if (!document.hidden) wake();
  };
  document.addEventListener("visibilitychange", onVisibility);
  const onLost = (event: Event) => event.preventDefault();
  canvas.addEventListener("webglcontextlost", onLost);
  resize();

  return {
    sync: () => {
      const ratio = computePixelRatio(width);
      if (Math.abs(ratio - pixelRatio) > 1e-3) resize();
      else render();
      wake();
    },
    destroy: () => {
      destroyed = true;
      cancelAnimationFrame(raf);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("pointercancel", onLeave);
      root.removeEventListener("pointerdown", onDown);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      resizeObserver.disconnect();
      intersection.disconnect();
      release();
      starPoints.geometry.dispose();
      memGeo.dispose();
      puffGeo.dispose();
      edgeGeo.dispose();
      staticTexture?.dispose();
      stateTargets.forEach((item) => item.dispose());
      plane.dispose();
      [
        starMaterial,
        memMaterial,
        puffMaterial,
        edgeMaterial,
        stateMaterial,
        downMaterial,
        upMaterial,
        compositeMaterial,
      ].forEach((item) => item.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
    ripple: () => ripple(0, 0),
    rippleAt: (clientX: number, clientY: number) => {
      const point = toDisc(clientX, clientY);
      const inside = point && Math.hypot(point.x, point.y) < 1.25;
      ripple(inside ? point.x : 0, inside ? point.y : 0);
    },
    rippleAtDisk: (x: number, y: number) => ripple(x, y),
  };
};

const EMPTY_NODES: GalaxyMemoryNode[] = [];
const EMPTY_TOPICS: GalaxyTopicAnchor[] = [];
const EMPTY_EDGES: GalaxyGraphEdge[] = [];

const BinaryOrbits = forwardRef<BinaryOrbitsHandle, BinaryOrbitsProps>(function BinaryOrbits(
  {
    colors = ["#7B4DFF", "#FFC2EE"],
    backgroundColor = "#04020B",
    mode = "glow",
    stars = 62000,
    starSize = 1.75,
    sparkle = 0.55,
    arms = 3,
    twist = 3.5,
    armStrength = 0.54,
    dust = 0.5,
    core = 1.05,
    coreSize = 0.075,
    innerVoid = 0,
    thickness = 0.032,
    yaw = 0,
    tilt = 58,
    roll = -6,
    scale = 1.05,
    cameraZoom = 1,
    focusDisk = null,
    centerX = 0.5,
    centerY = 0.5,
    speed = 0.82,
    twinkle = 0.36,
    depth = 0.44,
    glow = 0.55,
    intensity = 1.12,
    interactive = true,
    hoverWake = true,
    clickRipple = true,
    wakeStrength = 1,
    rippleStrength = 1.1,
    hoverBoost = 0.42,
    paused = false,
    quality = 1,
    memoryNodes = EMPTY_NODES,
    topicAnchors = EMPTY_TOPICS,
    activeEdges = EMPTY_EDGES,
    onProject,
    className,
    style,
    onFallback,
    children,
  },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<Controller | null>(null);
  const reduced = useSyncExternalStore(subscribeToMotion, readMotion, () => false);
  const settingsRef = useRef<Settings>({
    colors,
    backgroundColor,
    mode,
    stars,
    starSize,
    sparkle,
    arms,
    twist,
    armStrength,
    dust,
    core,
    coreSize,
    innerVoid,
    thickness,
    yaw,
    tilt,
    roll,
    scale,
    cameraZoom,
    focusDisk,
    centerX,
    centerY,
    speed,
    twinkle,
    depth,
    glow,
    intensity,
    interactive,
    hoverWake,
    clickRipple,
    wakeStrength,
    rippleStrength,
    hoverBoost,
    paused,
    quality,
    reduced,
    memoryNodes,
    topicAnchors,
    activeEdges,
    onProject,
  });

  useEffect(() => {
    settingsRef.current = {
      colors,
      backgroundColor,
      mode,
      stars,
      starSize,
      sparkle,
      arms,
      twist,
      armStrength,
      dust,
      core,
      coreSize,
      innerVoid,
      thickness,
      yaw,
      tilt,
      roll,
      scale,
      cameraZoom,
      focusDisk,
      centerX,
      centerY,
      speed,
      twinkle,
      depth,
      glow,
      intensity,
      interactive,
      hoverWake,
      clickRipple,
      wakeStrength,
      rippleStrength,
      hoverBoost,
      paused,
      quality,
      reduced,
      memoryNodes,
      topicAnchors,
      activeEdges,
      onProject,
    };
    controllerRef.current?.sync();
  });

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const controller = createGalaxy(root, settingsRef);
    controllerRef.current = controller;
    if (!controller) onFallback?.();
    return () => {
      controller?.destroy();
      controllerRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      ripple: () => controllerRef.current?.ripple(),
      rippleAt: (clientX: number, clientY: number) => controllerRef.current?.rippleAt(clientX, clientY),
      rippleAtDisk: (x: number, y: number) => controllerRef.current?.rippleAtDisk(x, y),
    }),
    [],
  );

  return (
    <div
      ref={rootRef}
      className={["binary-orbits", className].filter(Boolean).join(" ")}
      style={{ backgroundColor, ...style }}
    >
      {children && <div className="binary-orbits__content">{children}</div>}
    </div>
  );
});

BinaryOrbits.displayName = "BinaryOrbits";

export { BinaryOrbits };
export default BinaryOrbits;
