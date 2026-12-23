/** 构建产物挂在 hub 的 /panel/ 下（architecture.md §6），路由都带这个前缀。 */
export const BASE = "/panel";

const PAGES = ["home", "space", "brain", "search", "assets", "inbox", "reviews", "agents", "teams", "access", "usage", "audit", "evolution", "guide", "login"] as const;
export type PageName = (typeof PAGES)[number];

/** 两个可深链的详情页（panel-design.md §6.3）；其余详情用抽屉 + 查询串。 */
const DETAILS = { agents: "agent", teams: "team" } as const;
export type DetailName = (typeof DETAILS)[keyof typeof DETAILS];

export type Route =
  | { name: PageName | "notFound"; query: URLSearchParams }
  | { name: DetailName; id: string; query: URLSearchParams };

export type RouteTarget =
  | { name: PageName; query?: Record<string, string | undefined> }
  | { name: DetailName; id: string; query?: Record<string, string | undefined> };

function isPage(value: string): value is PageName {
  return (PAGES as readonly string[]).includes(value);
}

/** 入参是 `location.pathname + location.search`。 */
export function parseRoute(pathAndQuery: string): Route {
  const cut = pathAndQuery.indexOf("?");
  const path = cut === -1 ? pathAndQuery : pathAndQuery.slice(0, cut);
  const query = new URLSearchParams(cut === -1 ? "" : pathAndQuery.slice(cut + 1));

  const segments = path.split("/").filter((s) => s !== "");
  if (segments[0] !== BASE.slice(1)) return { name: "notFound", query };
  const [, page, id, ...rest] = segments;

  if (page === undefined) return { name: "space", query };
  if (!isPage(page) || rest.length > 0) return { name: "notFound", query };
  if (id === undefined) return { name: page, query };
  if (page === "agents" || page === "teams") {
    return { name: DETAILS[page], id: decodeURIComponent(id), query };
  }
  return { name: "notFound", query };
}

export function buildPath(target: RouteTarget): string {
  let path: string;
  if (target.name === "agent") path = `${BASE}/agents/${encodeURIComponent(target.id)}`;
  else if (target.name === "team") path = `${BASE}/teams/${encodeURIComponent(target.id)}`;
  else path = `${BASE}/${target.name}`;

  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(target.query ?? {})) {
    if (v !== undefined && v !== "") query.set(k, v);
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}
