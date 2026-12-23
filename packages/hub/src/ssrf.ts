import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

function parseV4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let v = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    v = v * 256 + n;
  }
  return v >>> 0;
}

function isPrivateV4(ip: string): boolean {
  const v = parseV4(ip);
  if (v === null) return true;
  const a = (v >>> 24) & 0xff;
  const b = (v >>> 16) & 0xff;
  const c = (v >>> 8) & 0xff;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return a >= 224;
}

function isPrivateV6(raw: string): boolean {
  let ip = raw.trim().toLowerCase();
  const z = ip.indexOf("%");
  if (z >= 0) ip = ip.slice(0, z);
  const lc = ip.lastIndexOf(":");
  if (lc >= 0 && ip.slice(lc + 1).includes(".")) {
    const v4 = parseV4(ip.slice(lc + 1));
    if (v4 === null) return true;
    ip = `${ip.slice(0, lc + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return true;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return true;
  const full = [...left, ...Array<string>(Math.max(0, missing)).fill("0"), ...right];
  if (full.length !== 8) return true;
  const g = full.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : -1));
  if (g.some((x) => x < 0)) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
  if (
    g0 === undefined || g1 === undefined || g2 === undefined || g3 === undefined ||
    g4 === undefined || g5 === undefined || g6 === undefined || g7 === undefined
  ) return true;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) return true;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true;
  const isV4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0);
  if (isV4Mapped) {
    return isPrivateV4(`${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`);
  }
  if (g0 === 0x0064 && g1 === 0xff9b) return true; // NAT64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x2002) return true; // 6to4
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true; // ULA
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link/site local
  return (g0 & 0xff00) === 0xff00; // multicast
}

export function isPrivateIp(raw: string): boolean {
  const clean = raw.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(clean);
  if (kind === 4) return isPrivateV4(clean);
  if (kind === 6) return isPrivateV6(clean);
  return true;
}

/**
 * 校验外部出站 URL（L-1 SSRF 加固）：
 * - 强制 http(s)，禁止 userinfo 与云元数据/私网/回环/IPv6 映射/NAT64；
 * - allowConfiguredLoopbackOrigin 仅允许与当前配置完全一致的本机回环 origin（如 165 同机 sub2api 127.0.0.1:8080）。
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: { allowConfiguredLoopbackOrigin?: string | null } = {},
): Promise<URL> {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL 格式无效");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("仅允许 http/https 协议");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL 不允许包含认证凭据");
  }
  if (options.allowConfiguredLoopbackOrigin && parsed.origin === options.allowConfiguredLoopbackOrigin) {
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
      return parsed;
    }
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    process.env["CK_ALLOW_LOCAL_WEBHOOK"] === "1" &&
    (host === "127.0.0.1" || host === "::1")
  ) {
    return parsed;
  }
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("禁止访问回环或内网主机");
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error("禁止访问私网、回环或保留 IP 地址");
    return parsed;
  }
  let records: { address: string }[];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("目标主机 DNS 解析失败");
  }
  if (records.length === 0) throw new Error("目标主机未返回 IP");
  for (const r of records) {
    if (isPrivateIp(r.address)) {
      throw new Error("目标域名解析到私网/受限地址，已拦截");
    }
  }
  return parsed;
}
