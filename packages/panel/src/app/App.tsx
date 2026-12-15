import { useEffect, useLayoutEffect, useState } from "react";
import { useApp } from "./context.js";
import { Shell } from "./Shell.js";
import { LoginPage } from "../pages/Login.js";
import { SpacePage } from "../pages/Space.js";
import { SearchPage } from "../pages/Search.js";
import { AssetsPage } from "../pages/Assets.js";
import { InboxPage } from "../pages/Inbox.js";
import { ReviewsPage } from "../pages/Reviews.js";
import { AgentsPage } from "../pages/Agents.js";
import { AgentDetailPage } from "../pages/AgentDetail.js";
import { TeamsPage } from "../pages/Teams.js";
import { TeamDetailPage } from "../pages/TeamDetail.js";
import { AccessPage } from "../pages/Access.js";
import { UsagePage } from "../pages/Usage.js";
import { AuditPage } from "../pages/Audit.js";
import { GuidePage } from "../pages/Guide.js";
import { EmptyState } from "./ui.js";

/** 顶层路由（lib/router.ts）：没有会话一律进登录页；详情页可深链。 */
export function App() {
  const app = useApp();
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

  // 不把登录页留在历史栈里；原有深链仍在验证后原地打开。
  useEffect(() => {
    if (app.key === null || app.verification === null) {
      document.title = "登录 · 星澜记忆";
      return;
    }
    if (app.route.name === "login") {
      history.replaceState(null, "", "/panel/space");
      dispatchEvent(new PopStateEvent("popstate"));
    } else if (location.pathname === "/panel" || location.pathname === "/panel/") {
      history.replaceState(history.state, "", `/panel/space${location.search}${location.hash}`);
    }
  }, [app.key, app.verification, app.route]);

  if (app.key === null || app.verification === null) {
    return <LoginPage />;
  }

  const route = app.route;

  return (
    <Shell dark={dark} toggleTheme={toggleTheme}>
      {route.name === "space" && <SpacePage key={app.currentTeam} />}
      {route.name === "search" && <SearchPage key={app.currentTeam} />}
      {route.name === "assets" && <AssetsPage key={app.currentTeam} />}
      {route.name === "inbox" && <InboxPage key={app.currentTeam} />}
      {route.name === "reviews" && <ReviewsPage key={app.currentTeam} />}
      {route.name === "agents" && <AgentsPage key={app.currentTeam} />}
      {route.name === "agent" && <AgentDetailPage key={route.id} agentId={route.id} />}
      {route.name === "teams" && <TeamsPage />}
      {route.name === "team" && <TeamDetailPage key={route.id} teamId={route.id} />}
      {route.name === "access" && <AccessPage />}
      {route.name === "usage" && <UsagePage />}
      {route.name === "audit" && <AuditPage key={app.currentTeam} />}
      {route.name === "guide" && <GuidePage />}
      {route.name === "notFound" && (
        <EmptyState title="页面不存在" hint="检查地址，或从左侧菜单进入。" />
      )}
    </Shell>
  );
}
