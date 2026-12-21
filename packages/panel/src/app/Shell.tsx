import { createContext, useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Drawer, Dropdown, Menu, Select, Tooltip } from "tdesign-react";
import {
  BookOpenIcon, ChartBarIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, FolderOpenIcon,
  HistoryIcon, KeyIcon, MailIcon, MenuFoldIcon, MenuIcon, MenuUnfoldIcon, MoonIcon,
  RelationIcon, RobotIcon, SearchIcon, SunnyIcon,
  TaskCheckedIcon, UsergroupIcon, ViewOrganizationIcon,
} from "tdesign-icons-react";
import { Sparkles } from "lucide-react";
import { useApp, useNavigate } from "./context.js";
import { menuFor, findMembership, roleLabel, type MenuItem } from "../lib/roles.js";
import { ErrorBlock, UserMark, useOverlayFocus } from "./ui.js";
import { DraftContext, useDraftQueue } from "./drafts.js";
import { BrandMark } from "./BrandMark.js";

const ICONS: Record<MenuItem["path"], ReactElement> = {
  "/space": <RelationIcon />,
  "/search": <SearchIcon />,
  "/assets": <FolderOpenIcon />,
  "/inbox": <MailIcon />,
  "/reviews": <TaskCheckedIcon />,
  "/usage": <ChartBarIcon />,
  "/audit": <HistoryIcon />,
  "/evolution": <Sparkles size={16} strokeWidth={1.9} />,
  "/agents": <RobotIcon />,
  "/teams": <UsergroupIcon />,
  "/access": <KeyIcon />,
};

const COMPACT = "(max-width: 900px)";

/** 复用记忆空间当次请求的可见主题，切团队或离开页面时由 React 一并卸载。 */
export const TopicSlot = createContext<HTMLDivElement | null>(null);

export function Shell({ children, dark, toggleTheme }: { children: ReactNode; dark: boolean; toggleTheme(): void }) {
  const app = useApp();
  const navigate = useNavigate();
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
  const role = verification.is_system_admin ? "系统管理员" : roleLabel(findMembership(verification, app.currentTeam)?.role);
  const user = verification.user.display_name || verification.user.name;
  const guide = app.route.name === "guide";
  const detail = app.route.name === "agent" || app.route.name === "team";
  const page = guide ? "使用指南" : current?.label ?? "控制台";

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
    document.title = `${page} · 星澜记忆`;
    main.current?.scrollTo(0, 0);
    setOpen(false);
  }, [page, app.route.name, app.currentTeam]);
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
      <button type="button" className="ck-guide-link" aria-label="使用指南" aria-current={guide ? "page" : undefined}
        onClick={() => navigate("/panel/guide")}><BookOpenIcon /><span>使用指南</span></button>
      <Dropdown trigger="click" options={[{ content: "我的 key", value: "access" }, { content: "退出登录", value: "logout" }]}
        onClick={(data) => data.value === "access" ? navigate("/panel/access") : app.logout()}>
        <button type="button" className="ck-user" aria-label={`${user}，${role}，账户菜单`}>
          <UserMark name={user} />
          <span className="ck-account"><strong>{user}</strong><span>{role}</span></span>
          <ChevronDownIcon />
        </button>
      </Dropdown>
    </div>
  );

  return (
    <div className="ck-shell">
      <a className="ck-skip" href="#workspace">跳到主内容</a>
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
            aria-label={collapsed ? "展开导航" : "收起导航"} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <MenuUnfoldIcon /> : <MenuFoldIcon />}
          </button>}
          {narrow && <button className="ck-icon-btn" type="button" aria-label="打开导航" aria-expanded={open}
            onClick={() => setOpen(true)}><MenuIcon /></button>}
          <div className="ck-team-switcher">
            <span className="ck-team-badge"><ViewOrganizationIcon /></span>
            {app.teams.length > 1 || (!team && app.teams.length > 0) ? (
              <Select value={app.currentTeam ?? ""} placeholder="选择团队" aria-label="切换团队"
                options={app.teams.map((entry) => ({ label: `${entry.title || entry.name} · ${entry.name}`, value: entry.name }))}
                onChange={(value) => { if (typeof value === "string") app.setCurrentTeam(value); }} />
            ) : <strong title={team?.name}>{team?.title || app.currentTeam || "团队工作区"}</strong>}
          </div>
          <nav className="ck-crumb" aria-label="当前位置">
            <ChevronRightIcon />
            {detail ? <><button type="button" className="ck-entry" onClick={() => navigate(`/panel${active}`)}>{page}</button><ChevronRightIcon />详情</> : <span>{page}</span>}
          </nav>
          <div className="ck-topbar-right">
            <button type="button" className="ck-shortcut" aria-label="搜索知识" aria-keyshortcuts="Control+k Meta+k" onClick={search}>
              <SearchIcon /><span>搜索知识</span><kbd>Ctrl K</kbd>
            </button>
            <button type="button" className="ck-icon-btn" aria-label={dark ? "切换浅色主题" : "切换深色主题"} onClick={toggleTheme}>
              {dark ? <SunnyIcon /> : <MoonIcon />}
            </button>
            {!narrow && <button type="button" className="ck-icon-btn ck-quick-inbox" aria-label="打开收件箱"
              data-pending={inbox.items.length > 0} onClick={() => navigate("/panel/inbox")}><MailIcon /></button>}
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
  return <div className="ck-brand"><BrandMark size={32} /><span>星澜 <small>Memory</small></span></div>;
}

function MobileNavigation(props: { close(): void; children: ReactNode }) {
  const closeButton = useOverlayFocus("主导航");
  return (
    <Drawer visible placement="left" size="min(288px, 90vw)" closeBtn={false} closeOnEscKeydown
      className="ck-nav-drawer" header={null} footer={null} onClose={props.close}>
      <div className="ck-sider">
        <div className="ck-nav-head">
          <Brand />
          <button ref={closeButton} type="button" className="ck-icon-btn" aria-label="关闭导航" onClick={props.close}><CloseIcon /></button>
        </div>
        {props.children}
      </div>
    </Drawer>
  );
}

function Navigation(props: { items: MenuItem[]; active: string; folded: boolean; count: string;
  topicRef(element: HTMLDivElement | null): void; go(path: string): void }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [focused, setFocused] = useState("");
  const groups = [...new Set(props.items.map((item) => item.group))];
  const currentGroup = props.items.find((item) => item.path === props.active)?.group;
  useEffect(() => {
    setHidden((sections) => sections.filter((group) => group !== currentGroup));
  }, [currentGroup, props.active, props.folded]);
  return (
    <nav className="ck-nav" aria-label="主导航">
      {groups.map((group) => {
        const expanded = props.folded || !hidden.includes(group);
        return (
          <div key={group} className="ck-nav-group">
            {!props.folded && group === "管理" && <button type="button" className="ck-group-name" aria-expanded={expanded}
              onClick={() => setHidden(expanded ? [...hidden, group] : hidden.filter((name) => name !== group))}>
              {group}{expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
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
                      {item.path === "/inbox" && props.count !== "0" && <span className="ck-inbox-badge" aria-label={`草稿 ${props.count}`}>{props.count}</span>}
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
