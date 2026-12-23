/**
 * 零依赖中英双语时间表达解析器（Temporal Retrieval 维度）：
 * 从自然语言查询或显式 `since`/`until` 参数中提取精确 ISO-8601 时间窗口，
 * 支持：今天/today、昨天/yesterday、最近 N 天/last N days、上周/last week、本周/this week、
 * 本月/this month、上个月/last month、YYYY-MM-DD、YYYY-MM。
 */

export interface TemporalWindow {
  since?: string;
  until?: string;
  matchedText?: string;
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
}

function endOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

export function normalizeIsoBound(raw: unknown, edge: "start" | "end"): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (s === "") return undefined;
  // YYYY-MM
  const ym = /^(\d{4})-(\d{2})$/.exec(s);
  if (ym) {
    const y = Number(ym[1]);
    const m = Number(ym[2]);
    if (m < 1 || m > 12) return undefined;
    const d = edge === "start" ? new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0)) : new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
    return d.toISOString();
  }
  // YYYY-MM-DD
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const day = Number(ymd[3]);
    const d = edge === "start" ? new Date(Date.UTC(y, m - 1, day, 0, 0, 0, 0)) : new Date(Date.UTC(y, m - 1, day, 23, 59, 59, 999));
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

export function parseTemporalQuery(query: string, now = new Date()): TemporalWindow | null {
  const q = query.trim();
  if (!q) return null;

  // 1) 显式 YYYY-MM-DD
  const dayMatch = /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/.exec(q);
  if (dayMatch) {
    return {
      since: normalizeIsoBound(dayMatch[0], "start"),
      until: normalizeIsoBound(dayMatch[0], "end"),
      matchedText: dayMatch[0],
    };
  }

  // 2) 显式 YYYY-MM 或 YYYY年MM月
  const ymMatch = /\b(20\d{2})-(0[1-9]|1[0-2])\b/.exec(q) ?? /(20\d{2})\s*年\s*(\d{1,2})\s*月/.exec(q);
  if (ymMatch) {
    const ym = `${ymMatch[1]}-${String(Number(ymMatch[2])).padStart(2, "0")}`;
    return {
      since: normalizeIsoBound(ym, "start"),
      until: normalizeIsoBound(ym, "end"),
      matchedText: ymMatch[0],
    };
  }

  // 3) 最近 N 天 / 过去 N 天 / last N days / past N days
  const lastDays =
    /(?:最近|过去|近)\s*(\d{1,3})\s*(?:天|日)/.exec(q) ?? /\b(?:last|past)\s+(\d{1,3})\s+days?\b/i.exec(q);
  if (lastDays) {
    const n = Math.max(1, Math.min(365, Number(lastDays[1])));
    const since = new Date(now.getTime() - n * 86_400_000).toISOString();
    return { since, until: now.toISOString(), matchedText: lastDays[0] };
  }

  // 4) 今天 / today
  if (/今天|今日|\btoday\b/i.test(q)) {
    return {
      since: startOfUtcDay(now).toISOString(),
      until: endOfUtcDay(now).toISOString(),
      matchedText: "today",
    };
  }

  // 5) 昨天 / yesterday
  if (/昨天|昨日|\byesterday\b/i.test(q)) {
    const y = new Date(now.getTime() - 86_400_000);
    return {
      since: startOfUtcDay(y).toISOString(),
      until: endOfUtcDay(y).toISOString(),
      matchedText: "yesterday",
    };
  }

  // 6) 上周 / last week
  if (/上周|上星期|\blast\s+week\b/i.test(q)) {
    const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
    return { since, until: now.toISOString(), matchedText: "last week" };
  }

  // 7) 本周 / 这周 / this week
  if (/本周|这周|\bthis\s+week\b/i.test(q)) {
    const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    return { since, until: now.toISOString(), matchedText: "this week" };
  }

  // 8) 本月 / 这个月 / this month
  if (/本月|这个月|\bthis\s+month\b/i.test(q)) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
    return { since: start.toISOString(), until: now.toISOString(), matchedText: "this month" };
  }

  // 9) 上个月 / 上月 / last month
  if (/上个月|上月|\blast\s+month\b/i.test(q)) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 0, 0, 0, 0));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999));
    return { since: start.toISOString(), until: end.toISOString(), matchedText: "last month" };
  }

  return null;
}
