import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Team, Verification } from "@cinlan/knowledge-sdk";
import { ApiError, createClient, type Client } from "../lib/api.js";
import { createSession, type KeyValueStore, type Session } from "../lib/session.js";
import { buildPath, parseRoute, type Route } from "../lib/router.js";
import { tr } from "../lib/i18n.js";
import { listPath, type Filters, type ListName } from "../workflow.js";

/** 全站状态：会话、当前团队、路由。SSR 不做，直接读 window。 */
interface AppValue {
  session: Session;
  verification: Verification | null;
  /** 已有 session key 但正在等待 auth/verify 返回（刷新/直达深链时避免闪现登录页）。 */
  verifying: boolean;
  currentTeam: string | null;
  /** SA 看全部团队；其他人只看自己所在的团队。 */
  teams: Team[];
  teamsError: ApiError | null;
  key: string | null;
  login(key: string): Promise<void>;
  logout(): void;
  setCurrentTeam(team: string): void;
  /** 401 后回登录页时的提示。 */
  authNotice: string | null;
  call: Client["call"];
  route: Route;
  navigate(to: string): void;
  reloadTeams(): void;
}

const Context = createContext<AppValue | null>(null);

export function useApp(): AppValue {
  const value = useContext(Context);
  if (!value) throw new Error(tr("useApp 必须在 AppProvider 内使用", "useApp must be used inside AppProvider"));
  return value;
}

function browserStore(): KeyValueStore {
  return sessionStorage;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const sessionRef = useRef<Session | null>(null);
  if (sessionRef.current === null) sessionRef.current = createSession(browserStore());
  const session = sessionRef.current;

  const [verification, setVerification] = useState<Verification | null>(null);
  const [sessionTeam, setTeamState] = useState<string | null>(session.currentTeam);
  const [key, setKey] = useState<string | null>(session.key);
  const [verifying, setVerifying] = useState<boolean>(() => session.key !== null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamsError, setTeamsError] = useState<ApiError | null>(null);
  const [teamsTick, setTeamsTick] = useState(0);
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname + location.search));
  const linkedTeam = route.query.get("team");
  const currentTeam = verification?.teams.some((entry) => entry.team === linkedTeam) ? linkedTeam : sessionTeam;

  useEffect(() => {
    if (currentTeam && currentTeam !== sessionTeam) {
      session.setCurrentTeam(currentTeam);
      setTeamState(currentTeam);
    }
  }, [currentTeam, session, sessionTeam]);

  const client = useMemo(
    () =>
      createClient({
        baseUrl: "",
        getKey: () => session.key,
        onUnauthorized: () => {
          session.clear();
          setVerification(null);
          setVerifying(false);
          setKey(null);
          setTeams([]);
          setAuthNotice(tr("登录已失效，请重新输入 key。", "Session expired. Please enter your user key again."));
        },
      }),
    [session],
  );

  // 地址栏前进后退 + 站内 /panel/* 链接统一走 SPA History 跳转，避免整页刷新触发重验闪烁。
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname + location.search));
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, location.href);
      } catch {
        return;
      }
      if (url.origin !== location.origin || !url.pathname.startsWith("/panel")) return;
      event.preventDefault();
      const dest = url.pathname + url.search + url.hash;
      history.pushState(null, "", dest);
      setRoute(parseRoute(url.pathname + url.search));
    };
    window.addEventListener("popstate", onPop);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("click", onClick);
    };
  }, []);

  const navigate = useCallback((to: string) => {
    if (to.startsWith("/panel/") || to === "/panel") {
      history.pushState(null, "", to);
      setRoute(parseRoute(to));
      return;
    }
    location.assign(to);
  }, []);

  // 有 key 没验证明细（刷新页）时重取一次；期间保持 verifying=true，避免闪现登录表单。
  useEffect(() => {
    if (verification !== null || key === null) {
      setVerifying(false);
      return;
    }
    let alive = true;
    setVerifying(true);
    client
      .call("auth/verify", {})
      .then((v) => {
        if (!alive) return;
        session.setVerification(v);
        setVerification(v);
        setVerifying(false);
        setTeamState(session.currentTeam);
      })
      .catch((cause) => {
        if (!alive) return;
        setVerifying(false);
        if (cause instanceof ApiError && cause.code === "UNAUTHORIZED") return;
        setAuthNotice(cause instanceof ApiError ? cause.detail || cause.code : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [client, key, verification, session]);

  // 团队列表：统一走 team/list 分页拉全——core 的 listTeams 对非 SA 已按成员关系收窄（JOIN team_member），
  // 且返回 title / description / review_mode 等真实字段。不再从 auth/verify 的成员关系合成：
  // 那会让非 SA 的列表页显示 slug 顶替的名称与恒为「免审」的假策略（2026-11-17 e2e-gate E.6 实跑发现）。
  useEffect(() => {
    if (verification === null) {
      setTeams([]);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    (async () => {
      const all: Team[] = [];
      let cursor = "";
      for (;;) {
        const page = await client.call("team/list", cursor === "" ? { limit: 100 } : { limit: 100, cursor }, {
          signal: controller.signal,
        });
        all.push(...page.items);
        if (page.next_cursor === "") break;
        cursor = page.next_cursor;
      }
      if (!alive) return;
      setTeams(all);
      setTeamsError(null);
    })().catch((cause) => {
      if (!alive || (cause instanceof Error && cause.name === "AbortError")) return;
      setTeamsError(cause instanceof ApiError ? cause : new ApiError({
        code: "BAD_RESPONSE",
        status: 0,
        requestId: "",
        detail: String(cause),
        data: {},
        retryAfter: null,
      }));
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [client, verification, teamsTick]);

  const login = useCallback(
    async (nextKey: string) => {
      const probe = createClient({ baseUrl: "", getKey: () => nextKey });
      const v = await probe.call("auth/verify", {});
      session.saveKey(nextKey);
      session.setVerification(v);
      setKey(nextKey);
      setVerification(v);
      setVerifying(false);
      setTeamState(session.currentTeam);
      setAuthNotice(null);
    },
    [session],
  );

  const logout = useCallback(() => {
    session.clear();
    history.replaceState(null, "", "/panel/login");
    setRoute(parseRoute("/panel/login"));
    setTeamState(null);
    setVerification(null);
    setVerifying(false);
    setKey(null);
    setTeams([]);
    setAuthNotice(null);
  }, [session]);

  const setCurrentTeam = useCallback(
    (team: string) => {
      session.setCurrentTeam(team);
      setTeamState(team);
      const page = route.name === "agent" ? "agents" : route.name;
      if (page === "space" || page === "search" || page === "inbox" || page === "assets" || page === "reviews" || page === "agents") {
        const path = buildPath({ name: page, query: { team } });
        history.pushState(null, "", path);
        setRoute(parseRoute(path));
      }
    },
    [session, route.name],
  );

  const reloadTeams = useCallback(() => setTeamsTick((n) => n + 1), []);

  const value = useMemo<AppValue>(
    () => ({
      session,
      verification,
      verifying,
      currentTeam,
      teams,
      teamsError,
      key,
      login,
      logout,
      setCurrentTeam,
      authNotice,
      call: client.call,
      route,
      navigate,
      reloadTeams,
    }),
    [
      session,
      verification,
      verifying,
      currentTeam,
      teams,
      teamsError,
      key,
      login,
      logout,
      setCurrentTeam,
      authNotice,
      client,
      route,
      navigate,
      reloadTeams,
    ],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** 页面内跳转：用 History API，不整页刷新。 */
export function useNavigate(): (to: string) => void {
  return useCallback((to: string) => {
    history.pushState(null, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, []);
}

export { buildPath };

export function useListRoute(name: ListName) {
  const { route, currentTeam } = useApp();
  const query = route.query;
  const change = (filters: Filters, push = false) => {
    const path = listPath(name, query, { team: currentTeam ?? undefined, ...filters });
    if (push) history.pushState({ list: name }, "", path);
    else history.replaceState(history.state, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  };
  const close = () => {
    if (history.state?.list === name) history.back();
    else change({ id: undefined, new: undefined });
  };
  return { query, change, close };
}
