import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { ConfigProvider } from "tdesign-react";
import enUS from "tdesign-react/es/locale/en_US";
import zhCN from "tdesign-react/es/locale/zh_CN";
import { useApp } from "./context.js";
import { Shell } from "./Shell.js";
import { LoginPage } from "../pages/Login.js";
import { SpacePage } from "../pages/Space.js";
import { AssetsPage } from "../pages/Assets.js";
import { InboxPage } from "../pages/Inbox.js";
import { ReviewsPage } from "../pages/Reviews.js";
import { EmptyState, LoadingState } from "./ui.js";
import { useI18n } from "../lib/i18n.js";

const HomePage = lazy(() => import("../pages/Home.js").then((m) => ({ default: m.HomePage })));
const BrainPage = lazy(() => import("../pages/Brain.js").then((m) => ({ default: m.BrainPage })));
const SearchPage = lazy(() => import("../pages/Search.js").then((m) => ({ default: m.SearchPage })));
const AgentsPage = lazy(() => import("../pages/Agents.js").then((m) => ({ default: m.AgentsPage })));
const AgentDetailPage = lazy(() => import("../pages/AgentDetail.js").then((m) => ({ default: m.AgentDetailPage })));
const TeamsPage = lazy(() => import("../pages/Teams.js").then((m) => ({ default: m.TeamsPage })));
const TeamDetailPage = lazy(() => import("../pages/TeamDetail.js").then((m) => ({ default: m.TeamDetailPage })));
const AccessPage = lazy(() => import("../pages/Access.js").then((m) => ({ default: m.AccessPage })));
const UsagePage = lazy(() => import("../pages/Usage.js").then((m) => ({ default: m.UsagePage })));
const AuditPage = lazy(() => import("../pages/Audit.js").then((m) => ({ default: m.AuditPage })));
const EvolutionPage = lazy(() => import("../pages/Evolution.js").then((m) => ({ default: m.EvolutionPage })));
const GuidePage = lazy(() => import("../pages/Guide.js").then((m) => ({ default: m.GuidePage })));

/** 顶层路由（lib/router.ts）：没有会话一律进登录页；详情页可深链。 */
export function App() {
  const app = useApp();
  const { lang, tr } = useI18n();
  const [dark, setDark] = useState(() => {
    try { return localStorage.getItem("ck.panel.theme") === "dark"; }
    catch { return false; }
  });

  useLayoutEffect(() => {
    const theme = dark ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.setAttribute("theme-mode", theme);
  }, [dark]);

  const toggleTheme = () => {
    setDark(!dark);
    try { localStorage.setItem("ck.panel.theme", dark ? "light" : "dark"); }
    catch { /* 浏览器禁用本地存储时仍可在当前页面切换。 */ }
  };

  // 不把登录页留在历史栈里；原有深链仍在验证后原地打开；官方首页 /panel/home 无需登录即可直接访问。
  useEffect(() => {
    if (app.route.name === "home") {
      document.title = tr("星澜记忆中枢 · 自主思考的云端认知大脑", "Cinlan Memory · Autonomous Cognitive Cloud Brain");
      return;
    }
    if (app.key !== null && app.verification === null && app.verifying) {
      document.title = tr("星澜记忆", "Cinlan Memory");
      return;
    }
    if (app.key === null || app.verification === null) {
      document.title = tr("登录 · 星澜记忆", "Sign In · Cinlan Memory");
      return;
    }
    if (app.route.name === "login") {
      history.replaceState(null, "", "/panel/space");
      dispatchEvent(new PopStateEvent("popstate"));
    } else if (location.pathname === "/panel" || location.pathname === "/panel/") {
      history.replaceState(history.state, "", `/panel/space${location.search}${location.hash}`);
    }
  }, [app.key, app.verification, app.verifying, app.route, lang, tr]);

  const globalConfig = lang === "en" ? enUS : zhCN;

  if (app.route.name === "home") {
    return (
      <ConfigProvider globalConfig={globalConfig}>
        <Suspense fallback={<LoadingState />}>
          <HomePage key={lang} dark={dark} toggleTheme={toggleTheme} isSignedIn={app.key !== null && app.verification !== null} />
        </Suspense>
      </ConfigProvider>
    );
  }

  if (app.key !== null && app.verification === null && app.verifying) {
    return (
      <ConfigProvider globalConfig={globalConfig}>
        <main className="ck-boot-screen">
          <LoadingState text={tr("正在恢复会话…", "Restoring session…")} />
        </main>
      </ConfigProvider>
    );
  }

  if (app.key === null || app.verification === null) {
    return (
      <ConfigProvider globalConfig={globalConfig}>
        <LoginPage key={lang} dark={dark} toggleTheme={toggleTheme} />
      </ConfigProvider>
    );
  }

  const route = app.route;

  return (
    <ConfigProvider globalConfig={globalConfig}>
      <Shell key={lang} dark={dark} toggleTheme={toggleTheme}>
        <Suspense fallback={<LoadingState />}>
          {route.name === "space" && <SpacePage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "brain" && <BrainPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "search" && <SearchPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "assets" && <AssetsPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "inbox" && <InboxPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "reviews" && <ReviewsPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "agents" && <AgentsPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "agent" && <AgentDetailPage key={`${lang}:${route.id}`} agentId={route.id} />}
          {route.name === "teams" && <TeamsPage key={lang} />}
          {route.name === "team" && <TeamDetailPage key={`${lang}:${route.id}`} teamId={route.id} />}
          {route.name === "access" && <AccessPage key={lang} />}
          {route.name === "usage" && <UsagePage key={lang} />}
          {route.name === "audit" && <AuditPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "evolution" && <EvolutionPage key={`${lang}:${app.currentTeam}`} />}
          {route.name === "guide" && <GuidePage key={lang} />}
          {route.name === "notFound" && (
            <EmptyState title={tr("页面不存在", "Page Not Found")} hint={tr("检查地址，或从左侧菜单进入。", "Check the URL or navigate from the sidebar menu.")} />
          )}
        </Suspense>
      </Shell>
    </ConfigProvider>
  );
}
