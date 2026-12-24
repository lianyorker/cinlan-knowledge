/* Zero-dependency WebGL2 spiral galaxy star map (matches Console BinaryOrbits shader + Dual-Kawase HDR Bloom) */
(function () {
  "use strict";

  const TAU = Math.PI * 2;
  const RIPPLES = 6;
  const DISTANCE = 3.6;
  const RING_LIFE = 7;
  const SPIRAL_ARMS = 3;
  const SPIRAL_TWIST = 3.45;
  const MAX_MEMORY_NODES = 64;
  const MAX_EDGE_VERTS = 512;

  const ORBIT_CHUNK = `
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

  const STAR_VS = `#version 300 es
in vec4 aOrbit;
in vec4 aTraits;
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
uniform float uSize;
uniform float uSizeScale;
uniform float uSparkle;
uniform float uTwinkle;
uniform float uBack;
uniform float uEnergy;
uniform vec3 uLabA;
uniform vec3 uLabB;
uniform vec4 uRipples[${RIPPLES}];
uniform float uActive;
${ORBIT_CHUNK}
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
  vec3 p = vec3(at.xy, aOrbit.z);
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
  float depth = max(0.45, uDistance - q.z);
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
  float kindled = clamp(ring * 1.5, 0.0, 0.75) * (1.0 - bulge * 0.7);
  color = mix(color, youngColor, max(young * 0.75, kindled));
  float bright = step(1.0 - uSparkle, aTraits.y) * (1.0 - bulge * 0.6);
  color = mix(color, vec3(1.0, 0.97, 1.0), bright * 0.35);

  float twinkle = 1.0 - uTwinkle * 0.55 * (0.5 + 0.5 * sin(uRealTime * (0.6 + 1.6 * aTraits.w) + aTraits.w * 61.0));
  float body = mix(0.5 + 1.2 * arm + young * 1.4, uCore * 1.1, bulge) * (1.0 + bright * 2.2);
  body *= 1.0 - uDust * 0.8 * lane;
  float edge = 1.0 - smoothstep(0.82, 1.08, a);
  float near = clamp(0.5 + 0.5 * q.z / 0.9, 0.0, 1.0);
  float gain = body * edge * twinkle * mix(uBack, 1.0, near) * (1.0 + uEnergy * 0.15);
  gain *= 1.0 + 0.5 * min(ring, 1.0);

  vColor = color;
  vGain = gain;
  float size = uSize * uSizeScale * uPixelRatio * mix(0.6, 1.1, fract(aTraits.y * 7.31)) * (1.0 + bright * 0.7 + young * 0.4);
  gl_PointSize = max(size * uDistance / depth, 1.0);
  gl_Position = vec4(screen / uResolution * 2.0 - 1.0, 0.0, 1.0);
}
`;

  const STAR_FS = `#version 300 es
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

  const MEM_VS = `#version 300 es
in vec4 aScreen;
in vec4 aColor;
in vec4 aMeta;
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
  vTwinkle = 0.93 + 0.07 * sin(uRealTime * (0.9 + aMeta.z * 0.9) + aMeta.z * 43.0);

  float basePx = 7.4 + aColor.a * 4.2;
  if (vTier > 1.5) basePx *= 1.3;
  if (vEmphasis > 1.5) basePx *= 1.72;
  else if (vEmphasis > 0.5) basePx *= 1.32;

  gl_PointSize = clamp(basePx * aScreen.z * uPixelRatio, 6.5 * uPixelRatio, 52.0 * uPixelRatio);
  vec2 ndc = (aScreen.xy / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

  const MEM_FS = `#version 300 es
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

  float core = exp(-r2 * 80.0);
  float halo = exp(-r2 * 17.5);
  float mist = exp(-r2 * 5.2) * 0.12;
  float ax = exp(-abs(q.y) * 38.0) * exp(-abs(q.x) * 4.8);
  float ay = exp(-abs(q.x) * 38.0) * exp(-abs(q.y) * 4.8);
  float diag = (exp(-abs(q.x - q.y) * 40.0) + exp(-abs(q.x + q.y) * 40.0)) * exp(-r2 * 12.0) * 0.14;
  float flareAmp = vTier > 1.5 ? 0.72 : vTier > 0.5 ? 0.28 : 0.1;
  if (vEmphasis > 1.5) flareAmp = 1.25;
  else if (vEmphasis > 0.5) flareAmp = max(flareAmp, 0.62);
  float flare = (ax + ay + diag) * flareAmp;

  float r = sqrt(r2);
  float ring = 0.0;
  if (vEmphasis > 1.5) {
    float dr = (r - 0.64) / 0.038;
    ring = exp(-dr * dr) * 0.62;
  }

  float energy = (core * 1.9 + halo * 0.44 + mist + flare * 0.7 + ring) * vTwinkle * vDepthGain;
  if (vEmphasis > 1.5) energy *= 1.5;
  else if (vEmphasis > 0.5) energy *= 1.22;

  vec3 tint = mix(vColor, vec3(1.0, 0.99, 1.0), clamp(core * 0.9 + halo * 0.24 + flare * 0.32, 0.0, 0.95));
  fragColor = vec4(tint * energy, energy);
}
`;

  const EDGE_VS = `#version 300 es
in vec2 aScreen;
in vec4 aColor;
uniform vec2 uResolution;
out vec4 vColor;

void main() {
  vColor = aColor;
  vec2 ndc = (aScreen / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

  const EDGE_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;

void main() {
  fragColor = vec4(vColor.rgb * vColor.a, vColor.a);
}
`;

  const PASS_VS = `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;

void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

  const DOWN_FS = `#version 300 es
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

  const UP_FS = `#version 300 es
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

  const COMP_FS = `#version 300 es
precision highp float;
uniform sampler2D uLines;
uniform sampler2D uBloom;
uniform vec3 uBackground;
uniform float uGlow;
uniform float uExposure;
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
  vec3 light = (lines.rgb + bloom.rgb * uGlow) * uExposure;
  vec3 exposed = 1.0 - exp(-light);
  float peak = max(exposed.r, max(exposed.g, exposed.b));
  exposed = mix(exposed, vec3(peak), smoothstep(0.75, 1.0, peak) * 0.35);
  vec3 color = uBackground + (1.0 - uBackground) * exposed;
  float grain = hash(gl_FragCoord.xy + uGrain * 311.0) - 0.5;
  fragColor = vec4(encode(color) + grain * (1.2 / 255.0), 1.0);
}
`;

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

  const hexToRgb01 = (hex) => {
    const clean = hex.replace("#", "");
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  };

  const toOklab = ([r, g, b]) => {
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

  const seeded = (start) => {
    let state = start;
    return () => {
      state = (state * 16807) % 2147483647;
      return state / 2147483647;
    };
  };

  function hashStr(s, salt) {
    let h = (2166136261 ^ (salt || 0)) >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return (h >>> 0) / 4294967296;
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const msg = gl.getShaderInfoLog(sh) || "shader compile failed";
      gl.deleteShader(sh);
      throw new Error(msg);
    }
    return sh;
  }

  function linkProgram(gl, vsSrc, fsSrc) {
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const msg = gl.getProgramInfoLog(prog) || "program link failed";
      gl.deleteProgram(prog);
      throw new Error(msg);
    }
    return prog;
  }

  function buildGalaxyNodes(items, colors) {
    const out = items.slice(0, MAX_MEMORY_NODES).map((item, i) => {
      const arm = i % SPIRAL_ARMS;
      const frac = (i + 0.5) / Math.max(1, items.length);
      const a = clamp(0.18 + Math.pow(frac, 0.85) * 0.6 + (hashStr(item.en, 1) - 0.5) * 0.04, 0.16, 0.8);
      const armCrest = (arm * TAU) / SPIRAL_ARMS - SPIRAL_TWIST * Math.log(Math.max(a, 1e-3));
      const psi = armCrest + (hashStr(item.en, 2) - 0.5) * (0.14 + a * 0.12);
      const z = (hashStr(item.en, 3) - 0.5) * 0.055 * (0.45 + 0.55 * Math.exp(-a / 0.35));
      const rgb = hexToRgb01(colors[item.kind] || "#B9A7FF");
      const tier = i % 5 === 0 ? 2 : i % 3 === 0 ? 1 : 0;
      const base = tier === 2 ? [0.98, 0.95, 1.0] : [0.92, 0.88, 1.0];
      const mix = tier === 2 ? 0.36 : 0.48;
      return {
        id: "m" + i,
        zh: item.zh,
        en: item.en,
        kind: item.kind,
        a,
        psi,
        z,
        tier,
        size: tier === 2 ? 1.25 : tier === 1 ? 0.95 : 0.72,
        seed: hashStr(item.en, 9),
        rgb01: [
          base[0] * (1 - mix) + rgb[0] * mix,
          base[1] * (1 - mix) + rgb[1] * mix,
          base[2] * (1 - mix) + rgb[2] * mix,
        ],
      };
    });

    // One-time orbital-plane spacing pass (keeps stars crisp with zero jitter while orbiting)
    const pts = out.map((n) => ({ x: n.a * Math.cos(n.psi), y: n.a * Math.sin(n.psi) }));
    for (let iter = 0; iter < 12; iter++) {
      let moved = false;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          let dx = pts[j].x - pts[i].x;
          let dy = pts[j].y - pts[i].y;
          const d = Math.hypot(dx, dy);
          if (d < 0.145) {
            if (d < 1e-4) {
              const ang = (i * 2.39996 + j) % TAU;
              dx = Math.cos(ang);
              dy = Math.sin(ang);
            } else {
              dx /= d;
              dy /= d;
            }
            const push = (0.145 - d) * 0.5;
            pts[i].x -= dx * push;
            pts[i].y -= dy * push;
            pts[j].x += dx * push;
            pts[j].y += dy * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    for (let i = 0; i < out.length; i++) {
      out[i].a = clamp(Math.hypot(pts[i].x, pts[i].y), 0.15, 0.82);
      out[i].psi = Math.atan2(pts[i].y, pts[i].x);
    }
    return out;
  }

  function mountFallback2D(canvas, opts) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const nodes = buildGalaxyNodes(opts.items, opts.colors);
    const active = opts.active;
    const rng = seeded(23);
    const dust = Array.from({ length: 1600 }, () => {
      const bulge = rng() < 0.18;
      const a = bulge ? Math.pow(rng(), 0.72) * 0.16 : Math.min(-0.34 * Math.log(Math.max(1 - rng() * 0.96, 1e-4)), 1.0);
      const arm = Math.floor(rng() * SPIRAL_ARMS);
      const psi = bulge
        ? rng() * TAU
        : (arm * TAU) / SPIRAL_ARMS - SPIRAL_TWIST * Math.log(Math.max(a, 1e-3)) + (rng() - 0.5) * 0.55;
      return { a, psi, z: (rng() - 0.5) * 0.06, s: bulge ? 1.4 : 0.8 + rng() * 1.4, bulge };
    });

    let clock = 40;
    let yaw = 0;
    let tilt = (56 * Math.PI) / 180;
    let paused = false;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let projected = [];
    let hovered = null;

    const project = (a, psi, z, w, h) => {
      const th = psi + 0.12 * clock;
      const px = a * Math.cos(th);
      const py = a * Math.sin(th);
      const x1 = Math.cos(yaw) * px - Math.sin(yaw) * py;
      const y1 = Math.sin(yaw) * px + Math.cos(yaw) * py;
      const qy = y1 * Math.cos(tilt) + z * Math.sin(tilt);
      const qz = -y1 * Math.sin(tilt) + z * Math.cos(tilt);
      const rx = Math.cos(-0.105) * x1 - Math.sin(-0.105) * qy;
      const ry = Math.sin(-0.105) * x1 + Math.cos(-0.105) * qy;
      const scale = 3.2 / Math.max(0.6, 3.2 - qz);
      const span = 0.41 * Math.min(w, h * 1.45);
      return { x: w / 2 + rx * span * scale, y: h / 2 - ry * span * scale, scale };
    };

    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    });
    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      if (dragging) {
        yaw += (e.clientX - lastX) * 0.008;
        tilt = clamp(tilt + (e.clientY - lastY) * 0.006, 0.25, 1.35);
        lastX = e.clientX;
        lastY = e.clientY;
        opts.onHover?.(null);
        return;
      }
      let best = null;
      for (const p of projected) {
        if (!active[p.node.kind]) continue;
        const d = Math.hypot(p.x - mx, p.y - my);
        if (d < 16 && (!best || d < best.d)) best = { p, d };
      }
      hovered = best ? best.p.node.id : null;
      opts.onHover?.(best ? best.p : null);
    });
    canvas.addEventListener("pointerup", () => { dragging = false; });
    canvas.addEventListener("pointerleave", () => {
      dragging = false;
      hovered = null;
      opts.onHover?.(null);
    });

    function frame() {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(260, Math.round(rect.width));
      const h = Math.max(240, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      if (!paused && !dragging) clock += hovered ? 0.002 : 0.014;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#04020B";
      ctx.fillRect(0, 0, w, h);

      const coreGlow = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, Math.min(w, h) * 0.44);
      coreGlow.addColorStop(0, "rgba(255, 224, 248, 0.72)");
      coreGlow.addColorStop(0.18, "rgba(176, 134, 255, 0.34)");
      coreGlow.addColorStop(0.5, "rgba(123, 77, 255, 0.12)");
      coreGlow.addColorStop(1, "rgba(4, 2, 11, 0)");
      ctx.fillStyle = coreGlow;
      ctx.fillRect(0, 0, w, h);

      for (const s of dust) {
        const p = project(s.a, s.psi, s.z, w, h);
        ctx.fillStyle = s.bulge ? "rgba(255,232,248,0.65)" : "rgba(182,158,255,0.42)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, s.s * p.scale, 0, TAU);
        ctx.fill();
      }

      projected = [];
      for (const n of nodes) {
        if (!active[n.kind]) continue;
        const p = project(n.a, n.psi, n.z, w, h);
        projected.push({ node: n, x: p.x, y: p.y, scale: p.scale });
        const hex = opts.colors[n.kind] || "#ffffff";
        const r = (n.tier === 2 ? 3.2 : 2.1) * p.scale;
        ctx.fillStyle = hex;
        ctx.globalAlpha = hovered === n.id ? 0.95 : 0.42;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 2.8, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#fff8ff";
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return {
      setPaused: (v) => { paused = v; },
      reset: () => { yaw = 0; tilt = (56 * Math.PI) / 180; },
    };
  }

  function createTarget(gl, w, h, useHalf) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const internal = useHalf ? gl.RGBA16F : gl.RGBA8;
    const type = useHalf ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fb);
      return null;
    }
    return { fb, tex, w, h };
  }

  function mount(canvas, opts) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    if (!gl) return mountFallback2D(canvas, opts);

    let starProg, memProg, edgeProg, downProg, upProg, compProg;
    try {
      starProg = linkProgram(gl, STAR_VS, STAR_FS);
      memProg = linkProgram(gl, MEM_VS, MEM_FS);
      edgeProg = linkProgram(gl, EDGE_VS, EDGE_FS);
      downProg = linkProgram(gl, PASS_VS, DOWN_FS);
      upProg = linkProgram(gl, PASS_VS, UP_FS);
      compProg = linkProgram(gl, PASS_VS, COMP_FS);
    } catch {
      return mountFallback2D(canvas, opts);
    }

    const halfExt = Boolean(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    const halfLin = Boolean(gl.getExtension("OES_texture_half_float_linear"));
    let useHalf = halfExt && halfLin;
    // Probe RGBA16F FBO completeness once; fall back seamlessly to RGBA8 if unsupported (e.g. software WebGL)
    if (useHalf) {
      const probe = createTarget(gl, 8, 8, true);
      if (!probe) useHalf = false;
      else {
        gl.deleteTexture(probe.tex);
        gl.deleteFramebuffer(probe.fb);
      }
    }

    const nodes = buildGalaxyNodes(opts.items, opts.colors);
    const active = opts.active;
    const starCount = (typeof window !== "undefined" && window.innerWidth < 640) ? 18000 : 38000;
    const coreSize = 0.075;
    const thickness = 0.036;

    const rng = seeded(23);
    const gauss = () => Math.sqrt(-2 * Math.log(Math.max(rng(), 1e-9))) * Math.cos(TAU * rng());
    const starData = new Float32Array(starCount * 8);
    for (let i = 0; i < starCount; i++) {
      const bulge = rng() < 0.16;
      const b = i * 8;
      if (bulge) {
        const rr = Math.pow(rng(), 0.72) * coreSize * 2.2;
        const th = rng() * TAU;
        const ph = Math.acos(2 * rng() - 1);
        starData[b] = Math.max(rr * Math.sin(ph), 0.002);
        starData[b + 1] = th;
        starData[b + 2] = rr * Math.cos(ph) * 0.62;
      } else {
        const a = Math.min(-0.34 * Math.log(Math.max(1 - rng() * 0.97, 1e-5)), 1.05);
        starData[b] = a;
        starData[b + 1] = rng() * TAU;
        starData[b + 2] = gauss() * (thickness * (0.4 + 0.6 * Math.exp(-a / 0.35)));
      }
      starData[b + 3] = 0;
      starData[b + 4] = bulge ? 1 : 0;
      starData[b + 5] = rng();
      starData[b + 6] = rng();
      starData[b + 7] = rng();
    }

    const starVao = gl.createVertexArray();
    gl.bindVertexArray(starVao);
    const starBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, starBuf);
    gl.bufferData(gl.ARRAY_BUFFER, starData, gl.STATIC_DRAW);
    const locOrbit = gl.getAttribLocation(starProg, "aOrbit");
    const locTraits = gl.getAttribLocation(starProg, "aTraits");
    gl.enableVertexAttribArray(locOrbit);
    gl.vertexAttribPointer(locOrbit, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(locTraits);
    gl.vertexAttribPointer(locTraits, 4, gl.FLOAT, false, 32, 16);

    const memScreenData = new Float32Array(MAX_MEMORY_NODES * 4);
    const memColorData = new Float32Array(MAX_MEMORY_NODES * 4);
    const memMetaData = new Float32Array(MAX_MEMORY_NODES * 4);
    const memVao = gl.createVertexArray();
    gl.bindVertexArray(memVao);
    const memScreenBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, memScreenBuf);
    gl.bufferData(gl.ARRAY_BUFFER, memScreenData.byteLength, gl.DYNAMIC_DRAW);
    const locMS = gl.getAttribLocation(memProg, "aScreen");
    gl.enableVertexAttribArray(locMS);
    gl.vertexAttribPointer(locMS, 4, gl.FLOAT, false, 0, 0);
    const memColorBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, memColorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, memColorData.byteLength, gl.DYNAMIC_DRAW);
    const locMC = gl.getAttribLocation(memProg, "aColor");
    gl.enableVertexAttribArray(locMC);
    gl.vertexAttribPointer(locMC, 4, gl.FLOAT, false, 0, 0);
    const memMetaBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, memMetaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, memMetaData.byteLength, gl.DYNAMIC_DRAW);
    const locMM = gl.getAttribLocation(memProg, "aMeta");
    gl.enableVertexAttribArray(locMM);
    gl.vertexAttribPointer(locMM, 4, gl.FLOAT, false, 0, 0);

    const edgeScreenData = new Float32Array(MAX_EDGE_VERTS * 2);
    const edgeColorData = new Float32Array(MAX_EDGE_VERTS * 4);
    const edgeVao = gl.createVertexArray();
    gl.bindVertexArray(edgeVao);
    const edgeScreenBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeScreenBuf);
    gl.bufferData(gl.ARRAY_BUFFER, edgeScreenData.byteLength, gl.DYNAMIC_DRAW);
    const locES = gl.getAttribLocation(edgeProg, "aScreen");
    gl.enableVertexAttribArray(locES);
    gl.vertexAttribPointer(locES, 2, gl.FLOAT, false, 0, 0);
    const edgeColorBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeColorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, edgeColorData.byteLength, gl.DYNAMIC_DRAW);
    const locEC = gl.getAttribLocation(edgeProg, "aColor");
    gl.enableVertexAttribArray(locEC);
    gl.vertexAttribPointer(locEC, 4, gl.FLOAT, false, 0, 0);

    const quadVao = gl.createVertexArray();
    gl.bindVertexArray(quadVao);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const uStar = (n) => gl.getUniformLocation(starProg, n);
    const starLoc = {
      uTime: uStar("uTime"),
      uSpin: uStar("uSpin"),
      uCoreRadius: uStar("uCoreRadius"),
      uArms: uStar("uArms"),
      uTwist: uStar("uTwist"),
      uEps: uStar("uEps"),
      uPattern: uStar("uPattern"),
      uResolution: uStar("uResolution"),
      uCenter: uStar("uCenter"),
      uFocal: uStar("uFocal"),
      uDistance: uStar("uDistance"),
      uYaw: uStar("uYaw"),
      uIncline: uStar("uIncline"),
      uRoll: uStar("uRoll"),
      uPixelRatio: uStar("uPixelRatio"),
      uRealTime: uStar("uRealTime"),
      uDust: uStar("uDust"),
      uCore: uStar("uCore"),
      uSize: uStar("uSize"),
      uSizeScale: uStar("uSizeScale"),
      uSparkle: uStar("uSparkle"),
      uTwinkle: uStar("uTwinkle"),
      uBack: uStar("uBack"),
      uEnergy: uStar("uEnergy"),
      uLabA: uStar("uLabA"),
      uLabB: uStar("uLabB"),
      uStarGain: uStar("uStarGain"),
      uRipples: uStar("uRipples[0]"),
      uActive: uStar("uActive"),
    };
    const memLoc = {
      uResolution: gl.getUniformLocation(memProg, "uResolution"),
      uPixelRatio: gl.getUniformLocation(memProg, "uPixelRatio"),
      uRealTime: gl.getUniformLocation(memProg, "uRealTime"),
    };
    const edgeLoc = { uResolution: gl.getUniformLocation(edgeProg, "uResolution") };
    const downLoc = {
      uSource: gl.getUniformLocation(downProg, "uSource"),
      uTexel: gl.getUniformLocation(downProg, "uTexel"),
    };
    const upLoc = {
      uSource: gl.getUniformLocation(upProg, "uSource"),
      uBase: gl.getUniformLocation(upProg, "uBase"),
      uTexel: gl.getUniformLocation(upProg, "uTexel"),
    };
    const compLoc = {
      uLines: gl.getUniformLocation(compProg, "uLines"),
      uBloom: gl.getUniformLocation(compProg, "uBloom"),
      uBackground: gl.getUniformLocation(compProg, "uBackground"),
      uGlow: gl.getUniformLocation(compProg, "uGlow"),
      uExposure: gl.getUniformLocation(compProg, "uExposure"),
      uGrain: gl.getUniformLocation(compProg, "uGrain"),
    };

    const labA = toOklab(hexToRgb01("#7B4DFF"));
    const labB = toOklab(hexToRgb01("#FFC2EE"));
    const bgHex = hexToRgb01("#04020B");
    const bgLin = [toLinear(bgHex[0]), toLinear(bgHex[1]), toLinear(bgHex[2])];
    const eps = (0.92 * 0.56) / Math.sqrt(1 + SPIRAL_ARMS * SPIRAL_ARMS * SPIRAL_TWIST * SPIRAL_TWIST);
    const ripplesFlat = new Float32Array(RIPPLES * 4);
    for (let k = 0; k < RIPPLES; k++) ripplesFlat[k * 4 + 2] = -100;

    let lineTarget = null;
    let downTargets = [];
    let upTargets = [];
    let cssW = 1;
    let cssH = 1;
    let dpr = 1;
    let glW = 1;
    let glH = 1;
    let clock = 40;
    let realClock = 0;
    let grain = 0;
    let energy = 0;
    let inside = false;
    let orbitRate = 1;
    let yaw = 0;
    let tiltDeg = 56;
    let velYaw = 0;
    let velTilt = 0;
    let paused = false;
    let dragging = false;
    let moved = false;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;
    let hoveredId = null;
    let projected = [];
    let lastNow = performance.now();
    let destroyed = false;

    const releaseTargets = () => {
      for (const t of [lineTarget, ...downTargets, ...upTargets]) {
        if (t) {
          gl.deleteTexture(t.tex);
          gl.deleteFramebuffer(t.fb);
        }
      }
      lineTarget = null;
      downTargets = [];
      upTargets = [];
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      cssW = Math.max(260, Math.round(rect.width));
      cssH = Math.max(240, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, cssW < 640 ? 1.5 : 2);
      glW = Math.round(cssW * dpr);
      glH = Math.round(cssH * dpr);
      if (canvas.width === glW && canvas.height === glH && lineTarget) return;
      canvas.width = glW;
      canvas.height = glH;
      releaseTargets();
      lineTarget = createTarget(gl, glW, glH, useHalf);
      const levels = clamp(Math.floor(Math.log2(Math.min(glW, glH) / 8)), 3, 6);
      for (let k = 1; k <= levels; k++) {
        const dt = createTarget(gl, Math.max(1, glW >> k), Math.max(1, glH >> k), useHalf);
        const ut = createTarget(gl, Math.max(1, glW >> k), Math.max(1, glH >> k), useHalf);
        if (dt && ut) {
          downTargets.push(dt);
          upTargets.push(ut);
        }
      }
    };

    const getLens = () => {
      const inc = (clamp(tiltDeg, 16, 80) * Math.PI) / 180;
      const roll = (-6 * Math.PI) / 180;
      const span = 1.08 * 0.40 * Math.min(glW, glH * 1.6);
      return { yaw, inc, roll, dist: DISTANCE, focal: span * DISTANCE, cx: glW * 0.5, cy: glH * 0.5 };
    };

    const toDisc = (clientX, clientY, lens) => {
      const rect = canvas.getBoundingClientRect();
      const px = (clientX - rect.left) * dpr;
      const py = (rect.height - (clientY - rect.top)) * dpr;
      const ux = (px - lens.cx) / lens.focal;
      const uy = (py - lens.cy) / lens.focal;
      const cr = Math.cos(lens.roll);
      const sr = Math.sin(lens.roll);
      const rx = cr * ux + sr * uy;
      const ry = -sr * ux + cr * uy;
      const ci = Math.cos(lens.inc);
      const si = Math.sin(lens.inc);
      const denom = ci - ry * si;
      if (denom <= 0.02) return null;
      const y0 = (ry * lens.dist) / denom;
      const x0 = rx * (lens.dist + y0 * si);
      const cy = Math.cos(-lens.yaw);
      const sy = Math.sin(-lens.yaw);
      return { x: cy * x0 - sy * y0, y: sy * x0 + cy * y0 };
    };

    const spawnRipple = (x, y) => {
      let oldest = 0;
      let newest = 0;
      for (let k = 1; k < RIPPLES; k++) {
        if (ripplesFlat[k * 4 + 2] > ripplesFlat[newest * 4 + 2]) newest = k;
        if (ripplesFlat[k * 4 + 2] < ripplesFlat[oldest * 4 + 2]) oldest = k;
      }
      if (realClock - ripplesFlat[oldest * 4 + 2] > RING_LIFE) {
        ripplesFlat[oldest * 4] = x;
        ripplesFlat[oldest * 4 + 1] = y;
        ripplesFlat[oldest * 4 + 2] = realClock;
        ripplesFlat[oldest * 4 + 3] = 1.1;
      } else {
        ripplesFlat[newest * 4 + 3] = Math.min(ripplesFlat[newest * 4 + 3] + 0.35, 1.7);
      }
    };

    const rippleActive = () => {
      for (let k = 0; k < RIPPLES; k++) {
        if (ripplesFlat[k * 4 + 3] > 0 && realClock - ripplesFlat[k * 4 + 2] < RING_LIFE) return true;
      }
      return false;
    };

    const projectNode = (n, lens, activeRip) => {
      const th = n.psi + 0.12 * clock;
      const phase = SPIRAL_ARMS * (th + SPIRAL_TWIST * Math.log(Math.max(n.a, 1e-3)) - 0.12 * clock);
      const rrBase = n.a * (1 - eps * Math.cos(phase));
      let px = rrBase * Math.cos(th);
      let py = rrBase * Math.sin(th);
      let pz = n.z;
      let ringBoost = 0;
      if (activeRip) {
        for (let k = 0; k < RIPPLES; k++) {
          const w = ripplesFlat[k * 4 + 3];
          if (w <= 0) continue;
          const age = realClock - ripplesFlat[k * 4 + 2];
          if (age < 0 || age > RING_LIFE) continue;
          const rx = px - ripplesFlat[k * 4];
          const ry = py - ripplesFlat[k * 4 + 1];
          const rr = Math.hypot(rx, ry);
          const front = 0.05 + 0.32 * age;
          const band = Math.exp(-Math.pow((rr - front) / (0.07 + 0.03 * age), 2));
          const s1 = clamp(age / 0.7, 0, 1);
          const s2 = clamp((front + Math.hypot(ripplesFlat[k * 4], ripplesFlat[k * 4 + 1]) - 0.03) / 0.17, 0, 1);
          const env = w * (s1 * s1 * (3 - 2 * s1)) * Math.exp(-age / 2.2) * (s2 * s2 * (3 - 2 * s2));
          const f = ((rr - front) * 0.55 * env * band) / Math.max(rr, 1e-4);
          px -= rx * f;
          py -= ry * f;
          pz += 0.03 * env * band;
          ringBoost += env * band;
        }
      }
      const cy = Math.cos(lens.yaw);
      const sy = Math.sin(lens.yaw);
      const x1 = cy * px - sy * py;
      const y1 = sy * px + cy * py;
      const ci = Math.cos(lens.inc);
      const si = Math.sin(lens.inc);
      const qx = x1;
      const qy = y1 * ci + pz * si;
      const qz = -y1 * si + pz * ci;
      const cr = Math.cos(lens.roll);
      const sr = Math.sin(lens.roll);
      const rx = cr * qx - sr * qy;
      const ry = sr * qx + cr * qy;
      const depth = Math.max(0.45, lens.dist - qz);
      const sxGl = lens.cx + (lens.focal * rx) / depth;
      const syGl = lens.cy + (lens.focal * ry) / depth;
      return {
        node: n,
        sxGl,
        syGl,
        x: sxGl / dpr,
        y: (glH - syGl) / dpr,
        scale: lens.dist / depth,
        depthGain: clamp(0.68 + 0.42 * (lens.dist / depth), 0.62, 1.24) * (1 + Math.min(ringBoost, 1) * 0.45),
      };
    };

    const onPointerDown = (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      downX = lastX = e.clientX;
      downY = lastY = e.clientY;
      velYaw = 0;
      velTilt = 0;
      canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e) => {
      inside = true;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) moved = true;
        velYaw = dx * 0.0068;
        velTilt = dy * 0.28;
        yaw += velYaw;
        tiltDeg = clamp(tiltDeg + velTilt, 16, 80);
        lastX = e.clientX;
        lastY = e.clientY;
        opts.onHover?.(null);
        return;
      }
      let best = null;
      for (const p of projected) {
        if (!active[p.node.kind]) continue;
        const d = Math.hypot(p.x - mx, p.y - my);
        if (d < 18 && (!best || d < best.d)) best = { p, d };
      }
      hoveredId = best ? best.p.node.id : null;
      opts.onHover?.(best ? best.p : null);
    };

    const onPointerUp = (e) => {
      if (!moved && dragging) {
        const pt = toDisc(e.clientX, e.clientY, getLens());
        if (pt && Math.hypot(pt.x, pt.y) < 1.25) spawnRipple(pt.x, pt.y);
        else spawnRipple(0, 0);
      }
      dragging = false;
    };

    const onPointerLeave = () => {
      inside = false;
      dragging = false;
      hoveredId = null;
      opts.onHover?.(null);
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("pointercancel", onPointerLeave);

    function drawFullscreen(prog, target) {
      gl.useProgram(prog);
      gl.bindVertexArray(quadVao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
      gl.viewport(0, 0, target ? target.w : glW, target ? target.h : glH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function frame(now) {
      if (destroyed) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;
      resize();
      if (!lineTarget || !downTargets.length) {
        requestAnimationFrame(frame);
        return;
      }

      energy += ((inside ? 0.42 : 0) - energy) * (1 - Math.exp(-dt / 0.5));
      orbitRate += ((hoveredId ? 0.08 : 1) - orbitRate) * (1 - Math.exp(-dt * 7.5));
      if (!dragging) {
        yaw += velYaw;
        tiltDeg = clamp(tiltDeg + velTilt, 16, 80);
        velYaw *= Math.exp(-dt * 5.2);
        velTilt *= Math.exp(-dt * 5.2);
      }
      if (!paused) {
        realClock += dt;
        clock += dt * 0.62 * orbitRate * (1 + energy * 0.16);
        grain = (grain + 0.618034) % 1;
      }

      const lens = getLens();
      const actRip = rippleActive();

      // Update embedded memory stars
      projected = nodes.map((n) => projectNode(n, lens, actRip));
      const hoverItem = hoveredId ? projected.find((p) => p.node.id === hoveredId) : null;
      let memCount = 0;
      for (const p of projected) {
        const isOn = Boolean(active[p.node.kind]);
        const i4 = memCount * 4;
        memScreenData[i4] = p.sxGl;
        memScreenData[i4 + 1] = p.syGl;
        memScreenData[i4 + 2] = p.scale;
        memScreenData[i4 + 3] = p.depthGain;
        memColorData[i4] = toLinear(p.node.rgb01[0]);
        memColorData[i4 + 1] = toLinear(p.node.rgb01[1]);
        memColorData[i4 + 2] = toLinear(p.node.rgb01[2]);
        memColorData[i4 + 3] = p.node.size;
        const emp = p.node.id === hoveredId ? 2 : hoverItem && p.node.kind === hoverItem.node.kind ? 1 : 0;
        memMetaData[i4] = p.node.tier;
        memMetaData[i4 + 1] = emp;
        memMetaData[i4 + 2] = p.node.seed;
        memMetaData[i4 + 3] = isOn ? 1 : 0;
        memCount++;
      }

      // Temporary curved knowledge graph arcs when hovering a star
      let edgeVerts = 0;
      if (hoverItem && active[hoverItem.node.kind]) {
        const col = hexToRgb01(opts.colors[hoverItem.node.kind] || "#c4b5fd");
        const lr = toLinear(col[0]);
        const lg = toLinear(col[1]);
        const lb = toLinear(col[2]);
        for (const p of projected) {
          if (p.node.id === hoverItem.node.id || !active[p.node.kind] || p.node.kind !== hoverItem.node.kind) continue;
          if (edgeVerts + 24 > MAX_EDGE_VERTS) break;
          const ax = hoverItem.sxGl;
          const ay = hoverItem.syGl;
          const bx = p.sxGl;
          const by = p.syGl;
          const mx = (ax + bx) * 0.5;
          const my = (ay + by) * 0.5;
          const cx = mx + (lens.cx - mx) * 0.16;
          const cy = my + (lens.cy - my) * 0.16;
          const SEG = 12;
          for (let s = 0; s < SEG; s++) {
            const t0 = s / SEG;
            const t1 = (s + 1) / SEG;
            const o0 = 1 - t0;
            const o1 = 1 - t1;
            edgeScreenData[edgeVerts * 2] = o0 * o0 * ax + 2 * o0 * t0 * cx + t0 * t0 * bx;
            edgeScreenData[edgeVerts * 2 + 1] = o0 * o0 * ay + 2 * o0 * t0 * cy + t0 * t0 * by;
            edgeColorData[edgeVerts * 4] = lr;
            edgeColorData[edgeVerts * 4 + 1] = lg;
            edgeColorData[edgeVerts * 4 + 2] = lb;
            edgeColorData[edgeVerts * 4 + 3] = 0.18 + 0.42 * Math.sin(t0 * Math.PI);
            edgeVerts++;
            edgeScreenData[edgeVerts * 2] = o1 * o1 * ax + 2 * o1 * t1 * cx + t1 * t1 * bx;
            edgeScreenData[edgeVerts * 2 + 1] = o1 * o1 * ay + 2 * o1 * t1 * cy + t1 * t1 * by;
            edgeColorData[edgeVerts * 4] = lr;
            edgeColorData[edgeVerts * 4 + 1] = lg;
            edgeColorData[edgeVerts * 4 + 2] = lb;
            edgeColorData[edgeVerts * 4 + 3] = 0.18 + 0.42 * Math.sin(t1 * Math.PI);
            edgeVerts++;
          }
        }
      }

      // Pass 1: Spiral galaxy dust + hover arcs + embedded memory stars into lineTarget
      gl.bindFramebuffer(gl.FRAMEBUFFER, lineTarget.fb);
      gl.viewport(0, 0, glW, glH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);

      const area = Math.pow(lens.focal / lens.dist / dpr / 380, 2);
      const sizeScale = clamp(Math.pow(area, 0.25), 0.9, 1.22);
      const starGain = Math.sqrt(60000 / starCount) * (useHalf ? 0.3 : 0.24) * clamp(area / (sizeScale * sizeScale), 0.6, 1.5);

      gl.useProgram(starProg);
      gl.uniform1f(starLoc.uTime, clock);
      gl.uniform1f(starLoc.uSpin, 0.08);
      gl.uniform1f(starLoc.uCoreRadius, 0.16);
      gl.uniform1f(starLoc.uArms, SPIRAL_ARMS);
      gl.uniform1f(starLoc.uTwist, SPIRAL_TWIST);
      gl.uniform1f(starLoc.uEps, eps);
      gl.uniform1f(starLoc.uPattern, 0.12);
      gl.uniform2f(starLoc.uResolution, glW, glH);
      gl.uniform2f(starLoc.uCenter, lens.cx, lens.cy);
      gl.uniform1f(starLoc.uFocal, lens.focal);
      gl.uniform1f(starLoc.uDistance, lens.dist);
      gl.uniform1f(starLoc.uYaw, lens.yaw);
      gl.uniform1f(starLoc.uIncline, lens.inc);
      gl.uniform1f(starLoc.uRoll, lens.roll);
      gl.uniform1f(starLoc.uPixelRatio, dpr);
      gl.uniform1f(starLoc.uRealTime, realClock);
      gl.uniform1f(starLoc.uDust, 0.52);
      gl.uniform1f(starLoc.uCore, 1.08);
      gl.uniform1f(starLoc.uSize, 1.72);
      gl.uniform1f(starLoc.uSizeScale, sizeScale);
      gl.uniform1f(starLoc.uSparkle, 0.56 * 0.2);
      gl.uniform1f(starLoc.uTwinkle, 0.34);
      gl.uniform1f(starLoc.uBack, 0.54);
      gl.uniform1f(starLoc.uEnergy, energy);
      gl.uniform3f(starLoc.uLabA, labA[0], labA[1], labA[2]);
      gl.uniform3f(starLoc.uLabB, labB[0], labB[1], labB[2]);
      gl.uniform1f(starLoc.uStarGain, starGain);
      gl.uniform4fv(starLoc.uRipples, ripplesFlat);
      gl.uniform1f(starLoc.uActive, actRip ? 1 : 0);
      gl.bindVertexArray(starVao);
      gl.drawArrays(gl.POINTS, 0, starCount);

      if (edgeVerts > 0) {
        gl.useProgram(edgeProg);
        gl.uniform2f(edgeLoc.uResolution, glW, glH);
        gl.bindBuffer(gl.ARRAY_BUFFER, edgeScreenBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, edgeScreenData.subarray(0, edgeVerts * 2));
        gl.bindBuffer(gl.ARRAY_BUFFER, edgeColorBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, edgeColorData.subarray(0, edgeVerts * 4));
        gl.bindVertexArray(edgeVao);
        gl.drawArrays(gl.LINES, 0, edgeVerts);
      }

      gl.useProgram(memProg);
      gl.uniform2f(memLoc.uResolution, glW, glH);
      gl.uniform1f(memLoc.uPixelRatio, dpr);
      gl.uniform1f(memLoc.uRealTime, realClock);
      gl.bindBuffer(gl.ARRAY_BUFFER, memScreenBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, memScreenData.subarray(0, memCount * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, memColorBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, memColorData.subarray(0, memCount * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, memMetaBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, memMetaData.subarray(0, memCount * 4));
      gl.bindVertexArray(memVao);
      gl.drawArrays(gl.POINTS, 0, memCount);

      gl.disable(gl.BLEND);

      // Pass 2: Dual-Kawase HDR Bloom downsample + upsample
      let src = lineTarget;
      gl.useProgram(downProg);
      gl.uniform1i(downLoc.uSource, 0);
      for (const dt of downTargets) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform2f(downLoc.uTexel, 1 / src.w, 1 / src.h);
        drawFullscreen(downProg, dt);
        src = dt;
      }

      let acc = downTargets[downTargets.length - 1];
      gl.useProgram(upProg);
      gl.uniform1i(upLoc.uSource, 0);
      gl.uniform1i(upLoc.uBase, 1);
      for (let k = downTargets.length - 2; k >= 0; k--) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, acc.tex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, downTargets[k].tex);
        gl.uniform2f(upLoc.uTexel, 1 / acc.w, 1 / acc.h);
        drawFullscreen(upProg, upTargets[k]);
        acc = upTargets[k];
      }

      // Pass 3: Exposure tone mapping + grain composite to screen
      gl.useProgram(compProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, lineTarget.tex);
      gl.uniform1i(compLoc.uLines, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, acc.tex);
      gl.uniform1i(compLoc.uBloom, 1);
      gl.uniform3f(compLoc.uBackground, bgLin[0], bgLin[1], bgLin[2]);
      gl.uniform1f(compLoc.uGlow, 0.58);
      gl.uniform1f(compLoc.uExposure, 1.15 * (1 + energy * 0.08));
      gl.uniform1f(compLoc.uGrain, grain);
      drawFullscreen(compProg, null);

      requestAnimationFrame(frame);
    }

    resize();
    requestAnimationFrame(frame);

    return {
      setPaused: (v) => { paused = v; },
      reset: () => {
        yaw = 0;
        tiltDeg = 56;
        velYaw = 0;
        velTilt = 0;
        spawnRipple(0, 0);
      },
      destroy: () => {
        destroyed = true;
        releaseTargets();
      },
    };
  }

  window.CinlanGalaxy = { mount };
})();
