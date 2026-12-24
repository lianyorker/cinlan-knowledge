import { createContext, useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Drawer, Dropdown, Menu, Select, Tooltip } from "tdesign-react";
import {
  BookOpenIcon, ChartBarIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, FolderOpenIcon,
  HistoryIcon, KeyIcon, MailIcon, MenuFoldIcon, MenuIcon, MenuUnfoldIcon, MoonIcon,
  RelationIcon, RobotIcon, SearchIcon, SunnyIcon,
  TaskCheckedIcon, UsergroupIcon, ViewOrganizationIcon,
} from "tdesign-icons-react";
import { Brain, Sparkles } from "lucide-react";
import { useApp, useNavigate } from "./context.js";
import { menuFor, menuGroupLabel, findMembership, roleLabel, type MenuItem } from "../lib/roles.js";
import { ErrorBlock, UserMark, useOverlayFocus } from "./ui.js";
import { DraftContext, useDraftQueue } from "./drafts.js";
import { BrandMark } from "./BrandMark.js";
import { useI18n } from "../lib/i18n.js";

const ICONS: Record<MenuItem["path"], ReactElement> = {
  "/space": <RelationIcon />,
  "/brain": <Brain size={17} strokeWidth={1.9} />,
  "/search": <SearchIcon />,
  "/assets": <FolderOpenIcon />,
  "/inbox": <MailIcon />,
  "/reviews": <TaskCheckedIcon />,
  "/usage": <ChartBarIcon />,
  "/audit": <HistoryIcon />,
  "/evolution": <Sparkles size={17} strokeWidth={1.9} />,
  "/agents": <RobotIcon />,
  "/teams": <UsergroupIcon />,
  "/access": <KeyIcon />,
};

const COMPACT = "(max-width: 900px)";
const GITHUB_REPO_URL = "https://github.com/lianyorker/cinlan-knowledge";

/** 复用记忆空间当次请求的可见主题，切团队或离开页面时由 React 一并卸载。 */
export const TopicSlot = createContext<HTMLDivElement | null>(null);

export function Shell({ children, dark, toggleTheme }: { children: ReactNode; dark: boolean; toggleTheme(): void }) {
  const app = useApp();
  const navigate = useNavigate();
  const { lang, toggleLang, tr } = useI18n();
  const main = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia(COMPACT).matches);
  const [open, setOpen] = useState(false);
  const [topicSlot, setTopicSlot] = useState<HTMLDivElement | null>(null);
  const inbox = useDraftQueue();
  const active = app.route.name === "agent" ? "/agents" : app.route.name === "team" ? "/teams" : `/${app.route.name}`;
  const verification = app.verification!;
  const items = menuFor(verification, app.currentTeam);
  const current = items.find((item) => item.path === active);
  const team = app.teams.find((entry) => entry.name === app.currentTeam);
  const role = verification.is_system_admin ? tr("系统管理员", "System Admin") : roleLabel(findMembership(verification, app.currentTeam)?.role);
  const user = verification.user.display_name || verification.user.name;
  const guide = app.route.name === "guide";
  const detail = app.route.name === "agent" || app.route.name === "team";
  const page = guide ? tr("使用指南", "User Guide") : current?.label ?? tr("控制台", "Console");

  useEffect(() => {
    const media = window.matchMedia(COMPACT);
    const onChange = () => {
      setNarrow(media.matches);
      setOpen(false);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    document.title = `${page} · ${tr("星澜记忆", "Cinlan Memory")}`;
    main.current?.scrollTo(0, 0);
    setOpen(false);
  }, [page, app.route.name, app.currentTeam, tr]);
  useEffect(() => { setOpen(false); }, [app.route.query.get("topic")]);

  const search = useCallback(() => {
    setOpen(false);
    if (app.route.name !== "search") navigate("/panel/search");
    else main.current?.querySelector<HTMLInputElement>('input[type="search"], input:not([type]), input[type="text"]')?.focus();
  }, [app.route.name, navigate]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (!event.repeat) search();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [search]);

  const navigation = (
    <Navigation items={items} active={active} folded={!narrow && collapsed}
      topicRef={setTopicSlot}
      count={`${inbox.items.length}${inbox.more ? "+" : ""}`}
      go={(path) => {
        setOpen(false);
        navigate(`/panel${path}`);
      }} />
  );

  const account = (
    <div className="ck-profile">
      <button type="button" className="ck-guide-link" aria-label={tr("使用指南", "User Guide")} aria-current={guide ? "page" : undefined}
        onClick={() => navigate("/panel/guide")}><BookOpenIcon /><span>{tr("使用指南", "User Guide")}</span></button>
      <Dropdown trigger="click" options={[{ content: tr("我的 key", "My Keys"), value: "access" }, { content: tr("退出登录", "Sign Out"), value: "logout" }]}
        onClick={(data) => data.value === "access" ? navigate("/panel/access") : app.logout()}>
        <button type="button" className="ck-user" aria-label={`${user}, ${role}, ${tr("账户菜单", "Account menu")}`}>
          <UserMark name={user} />
          <span className="ck-account"><strong>{user}</strong><span>{role}</span></span>
          <ChevronDownIcon />
        </button>
      </Dropdown>
    </div>
  );

  return (
    <div className="ck-shell">
      <a className="ck-skip" href="#workspace">{tr("跳到主内容", "Skip to main content")}</a>
      {narrow ? open && <MobileNavigation close={() => setOpen(false)}>{navigation}</MobileNavigation> : (
        <aside className={collapsed ? "ck-sider ck-sider-collapsed" : "ck-sider"}>
          <Brand />
          {navigation}
          {account}
        </aside>
      )}
      <div className="ck-body">
        <header className="ck-topbar">
          {!narrow && <button type="button" className="ck-icon-btn" aria-expanded={!collapsed}
            aria-label={collapsed ? tr("展开导航", "Expand sidebar") : tr("收起导航", "Collapse sidebar")} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <MenuUnfoldIcon /> : <MenuFoldIcon />}
          </button>}
          {narrow && <button className="ck-icon-btn" type="button" aria-label={tr("打开导航", "Open navigation")} aria-expanded={open}
            onClick={() => setOpen(true)}><MenuIcon /></button>}
          <div className="ck-team-switcher">
            <span className="ck-team-badge"><ViewOrganizationIcon /></span>
            {app.teams.length > 1 || (!team && app.teams.length > 0) ? (
              <Select value={app.currentTeam ?? ""} placeholder={tr("选择团队", "Select team")} aria-label={tr("切换团队", "Switch team")}
                options={app.teams.map((entry) => ({ label: `${entry.title || entry.name} · ${entry.name}`, value: entry.name }))}
                onChange={(value) => { if (typeof value === "string") app.setCurrentTeam(value); }} />
            ) : <strong title={team?.name}>{team?.title || app.currentTeam || tr("团队工作区", "Team Workspace")}</strong>}
          </div>
          <nav className="ck-crumb" aria-label={tr("当前位置", "Breadcrumb")}>
            <ChevronRightIcon />
            {detail ? <><button type="button" className="ck-entry" onClick={() => navigate(`/panel${active}`)}>{page}</button><ChevronRightIcon />{tr("详情", "Detail")}</> : <span>{page}</span>}
          </nav>
          <div className="ck-topbar-right">
            <button type="button" className="ck-shortcut" aria-label={tr("搜索知识", "Search knowledge")} aria-keyshortcuts="Control+k Meta+k" onClick={search}>
              <SearchIcon /><span>{tr("搜索知识", "Search")}</span><kbd>Ctrl K</kbd>
            </button>
            <button
              type="button"
              className="ck-icon-btn ck-lang-btn"
              aria-label={lang === "zh" ? "Switch to English" : "切换为简体中文"}
              title={lang === "zh" ? "Switch to English" : "切换为简体中文"}
              onClick={toggleLang}
            >
              {lang === "zh" ? "EN" : "中"}
            </button>
            <button type="button" className="ck-icon-btn" aria-label={dark ? tr("切换浅色主题", "Switch to light theme") : tr("切换深色主题", "Switch to dark theme")} onClick={toggleTheme}>
              {dark ? <SunnyIcon /> : <MoonIcon />}
            </button>
            {!narrow && <button type="button" className="ck-icon-btn ck-quick-inbox" aria-label={tr("打开收件箱", "Open Inbox")}
              data-pending={inbox.items.length > 0} onClick={() => navigate("/panel/inbox")}><MailIcon /></button>}
            <a className="ck-icon-btn" href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer"
              aria-label={tr("GitHub 仓库", "GitHub Repository")} title="GitHub">
              <GitHubIcon />
            </a>
            {narrow && account}
          </div>
        </header>
        <main ref={main} id="workspace" tabIndex={-1} className="ck-main">
          <div className="ck-main-inner">
            {app.teamsError && <ErrorBlock error={app.teamsError} onRetry={app.reloadTeams} />}
            <DraftContext.Provider value={inbox}>
              <TopicSlot.Provider value={topicSlot}>{children}</TopicSlot.Provider>
            </DraftContext.Provider>
          </div>
        </main>
      </div>
    </div>
  );
}

function Brand() {
  const { tr } = useI18n();
  const navigate = useNavigate();
  return (
    <a
      href="/panel/space"
      className="ck-brand"
      title={tr("返回记忆空间", "Back to Memory Space")}
      style={{ textDecoration: "none", color: "inherit" }}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        navigate("/panel/space");
      }}
    >
      <BrandMark size={32} />
      <span>{tr("星澜", "Cinlan")} <small>Memory</small></span>
    </a>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function MobileNavigation(props: { close(): void; children: ReactNode }) {
  const { tr } = useI18n();
  const closeButton = useOverlayFocus(tr("主导航", "Main navigation"));
  return (
    <Drawer visible placement="left" size="min(288px, 90vw)" closeBtn={false} closeOnEscKeydown
      className="ck-nav-drawer" header={null} footer={null} onClose={props.close}>
      <div className="ck-sider">
        <div className="ck-nav-head">
          <Brand />
          <button ref={closeButton} type="button" className="ck-icon-btn" aria-label={tr("关闭导航", "Close navigation")} onClick={props.close}><CloseIcon /></button>
        </div>
        {props.children}
      </div>
    </Drawer>
  );
}

function Navigation(props: { items: MenuItem[]; active: string; folded: boolean; count: string;
  topicRef(element: HTMLDivElement | null): void; go(path: string): void }) {
  const { tr } = useI18n();
  const [hidden, setHidden] = useState<string[]>([]);
  const [focused, setFocused] = useState("");
  const groups = [...new Set(props.items.map((item) => item.group))];
  const currentGroup = props.items.find((item) => item.path === props.active)?.group;
  useEffect(() => {
    setHidden((sections) => sections.filter((group) => group !== currentGroup));
  }, [currentGroup, props.active, props.folded]);
  return (
    <nav className="ck-nav" aria-label={tr("主导航", "Main navigation")}>
      {groups.map((group) => {
        const expanded = props.folded || !hidden.includes(group);
        return (
          <div key={group} className="ck-nav-group">
            {!props.folded && (group === "协作与资产" || group === "系统与观测") && <button type="button" className="ck-group-name" aria-expanded={expanded}
              onClick={() => setHidden(expanded ? [...hidden, group] : hidden.filter((name) => name !== group))}>
              {menuGroupLabel(group)}{expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
            </button>}
            {expanded && <Menu theme="light" value={props.active} width="100%">
              {props.items.filter((item) => item.group === group).map((item) => (
                <Menu.MenuItem key={item.path} value={item.path}>
                  <Tooltip placement="right" content={item.label} disabled={!props.folded}
                    visible={props.folded && focused === item.path ? true : undefined}>
                    <a className="ck-nav-link" href={`/panel${item.path}`} aria-current={item.path === props.active ? "page" : undefined}
                      onFocus={() => setFocused(item.path)} onBlur={() => setFocused("")}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        props.go(item.path);
                      }}>
                      {ICONS[item.path]}<span className="ck-nav-label">{item.label}</span>
                      {item.path === "/inbox" && props.count !== "0" && <span className="ck-inbox-badge" aria-label={tr(`草稿 ${props.count}`, `Drafts ${props.count}`)}>{props.count}</span>}
                    </a>
                  </Tooltip>
                </Menu.MenuItem>
              ))}
            </Menu>}
            {!props.folded && group === "工作区" && props.active === "/space" && <div ref={props.topicRef} />}
          </div>
        );
      })}
    </nav>
  );
}
