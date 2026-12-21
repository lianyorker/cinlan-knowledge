import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TopicSlot } from "../app/Shell.js";
import { ArrowRight, BookOpen, CalendarDays, Clock3, CodeXml, FileText, List, Orbit, Plus, RotateCw, Search, Workflow } from "lucide-react";
import type { Asset } from "@cinlan/knowledge-sdk";
import { useApp, useNavigate } from "../app/context.js";
import { EmptyState, ErrorBlock, ListPages, LoadingState, useAsync } from "../app/ui.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.js";
import { assetTypeLabel, formatTime, visibilityLabel } from "../lib/format.js";
import { findMembership } from "../lib/roles.js";
import { deliveryStatus, groupDays, MAX_STARS, PAGE_SIZE, preferredView, primaryTopic, spaceQuery,
  topicName, total, TYPES, VISIBILITIES, type Receipt, type SpaceView } from "../lib/space.js";
import { AssetDrawer, CreateAssetDrawer } from "./Assets.js";
import { InboxCard, PreviewCard, StarDetail, useAgentPreview } from "./SpaceCards.js";
import { hue, TopicMap } from "./TopicMap.js";
import "./space.css";

const icons = { memory: FileText, skill: Workflow, wiki: BookOpen, codegraph: CodeXml };
const views = [ ["map", "星图", Orbit], ["list", "列表", List], ["timeline", "时间线", CalendarDays] ] as const;

interface RowsProps {
  items: Asset[];
  receipt: Receipt | null;
  open(id: string): void;
  topics: string[];
}

function KnowledgeRows({ items, receipt, open, topics }: RowsProps) {
  return <div className="sp-rows">
    <div className="sp-line sp-line-head" aria-hidden="true"><span>名称</span><span>可见范围</span><span>主题</span><span>当前投递</span><span>更新时间</span></div>
    {items.map((asset) => {
      const Icon = icons[asset.type];
      const topic = primaryTopic(asset);
      const delivery = deliveryStatus(receipt, asset);
      const expired = asset.expires_at && Date.parse(asset.expires_at) <= Date.now();
      return <button key={asset.id} className="sp-line" onClick={() => open(asset.id)}>
        <span className="sp-name"><span className="sp-symbol"><Icon /></span>
          <span className="sp-summary"><b>{asset.title}</b><small>{assetTypeLabel(asset.type)} · v{asset.current_version}{expired && " · 已过期"}</small></span>
        </span>
        <span>{visibilityLabel(asset.visibility)}</span>
        <span className="sp-topic-label" style={hue(topics.indexOf(topic))}>{topicName(topic)}</span>
        <span><span className="sp-badge" data-tone={delivery.tone} title={delivery.detail}>{delivery.label}</span></span>
        <time dateTime={asset.updated_at}>{formatTime(asset.updated_at)}</time>
      </button>;
    })}
  </div>;
}

function Timeline({ items, receipt, open }: RowsProps) {
  return <section className="sp-card sp-timeline">{groupDays(items).map(([date, entries]) =>
    <div key={date}><h2><Clock3 />{date}</h2>
      {entries.map((asset) => {
        const delivery = deliveryStatus(receipt, asset);
        return <button key={asset.id} onClick={() => open(asset.id)}>
          <time dateTime={asset.updated_at}>{formatTime(asset.updated_at).slice(11)}</time>
          <span className="sp-summary"><b>{asset.title}</b><small>{assetTypeLabel(asset.type)} · v{asset.current_version} · {visibilityLabel(asset.visibility)} · {topicName(primaryTopic(asset))}</small></span>
          <span className="sp-badge" data-tone={delivery.tone} title={delivery.detail}>{delivery.label}</span>
        </button>;
      })}
    </div>)}
  </section>;
}

function savedView(teamId: string) {
  try { return localStorage.getItem(`ck.space.view.${teamId}`); } catch { return null; }
}

export function SpacePage() {
  const { currentTeam, verification } = useApp();
  const membership = findMembership(verification!, currentTeam);
  const navigate = useNavigate();
  if (!membership) return <EmptyState title="选择一个已加入的团队" hint="记忆空间只展示当前团队内你有权读取的内容。"
    action={<button className="sp-primary" onClick={() => navigate("/panel/teams")}>查看团队</button>} />;
  return <Workspace key={membership.team_id} teamId={membership.team_id} />;
}

function Workspace({ teamId }: { teamId: string }) {
  const { call, route, currentTeam } = useApp();
  const topicSlot = useContext(TopicSlot);
  const navigate = useNavigate();
  const query = route.query;
  const keyword = query.get("q") ?? "";
  const type = TYPES.find((t) => t === query.get("type"));
  const visibility = VISIBILITIES.find((v) => v === query.get("scope"));
  const topic = query.get("topic") ?? undefined;
  const choice = query.get("view") ?? savedView(teamId);
  const cursor = query.get("cursor") ?? "";
  const assetId = query.get("id");
  const [input, setInput] = useState(keyword);
  const [revision, setRevision] = useState(0);
  const [picked, setPicked] = useState<string>();
  const [creating, setCreating] = useState(false);
  const side = useRef<HTMLElement>(null);
  const preview = useAgentPreview(teamId, revision);
  const change = (fields: Record<string, string | undefined>) => {
    history.replaceState(history.state, "", spaceQuery(query, { team: currentTeam!, ...fields }));
    dispatchEvent(new PopStateEvent("popstate"));
  };
  const filter = (fields: Record<string, string | undefined>) => {
    setPicked(undefined); change({ cursor: undefined, ...fields });
  };
  const reload = () => { setRevision((r) => r + 1); setPicked(undefined); };
  const reset = () => { setInput(""); filter({ topic: undefined, type: undefined, scope: undefined, q: undefined }); };
  const selectView = (view: SpaceView) => {
    try { localStorage.setItem(`ck.space.view.${teamId}`, view); } catch { /* URL 仍保留选择 */ }
    filter({ view });
  };
  const open = (id: string) => {
    history.pushState({ space: true }, "", spaceQuery(query, { team: currentTeam!, id }));
    dispatchEvent(new PopStateEvent("popstate"));
  };
  useEffect(() => { setInput(keyword); }, [keyword]);
  useEffect(() => {
    if (input === keyword) return;
    const timer = setTimeout(() => filter({ q: input || undefined }), 250);
    return () => clearTimeout(timer);
  }, [input, keyword, query]);
  useEffect(() => {
    if (picked && window.innerWidth <= 900) side.current?.scrollIntoView({ block: "nearest" });
  }, [picked]);

  const requestKey = JSON.stringify([teamId, type, visibility, topic, keyword, cursor, choice, revision]);
  const limit = topic === undefined && (!choice || choice === "map") ? MAX_STARS : PAGE_SIZE;
  const state = useAsync(async (signal) => {
    const [list, linkRes] = await Promise.all([
      call("asset/list", { team_id: teamId, type, visibility, topic, status: "active",
        query: keyword || undefined, include_topics: true, cursor, limit }, { signal }),
      call("link/list", { team_id: teamId, limit: 200 }, { signal }).catch(() => ({ links: [] })),
    ]);
    const topics = list.topics ?? [];
    const view = preferredView(topics, choice);
    return { requestKey, topics, view, list, links: linkRes.links };
  }, [requestKey]);
  const data = state.data?.requestKey === requestKey && !state.error ? state.data : null;
  const rows = data?.list.items ?? [];
  const links = data?.links ?? [];
  const topics = data?.topics ?? [];
  const count = topic === undefined ? total(topics) : topics.find((t) => t.topic === topic)?.count ?? 0;
  const view = data?.view ?? preferredView(topics, choice);
  const visible = picked ? rows.find((row) => row.id === picked) : undefined;
  const filtered = !!keyword || !!type || !!visibility || topic !== undefined;
  const rowProps = { items: rows, receipt: preview.receipt, open, topics: topics.map((t) => t.topic) };
  const chooseTopic = (tag?: string) => filter({ topic: tag, view });
  const controls = <ListPages cursor={cursor} next={data?.list.next_cursor ?? ""} pageSize={limit}
    onPage={(value) => { setPicked(undefined); change({ cursor: value || undefined }); }} />;
  const empty = <EmptyState title={filtered ? "没有匹配的知识" : "还没有生效的知识"}
    hint={filtered ? "换一个关键词或清除当前筛选。" : "先创建个人记忆，或从收件箱采纳会话草稿。"}
    action={filtered ? <button className="sp-link" onClick={reset}>清除筛选</button> :
      <button className="sp-link" onClick={() => navigate("/panel/inbox")}>查看收件箱 <ArrowRight /></button>} />;

  return <div className="ck-space">
    {topicSlot && topics.some((t) => t.topic) && createPortal(
      <section className="ck-topic-shortcuts" aria-label="知识主题">
        <div className="ck-group-name">知识主题</div>
        {topics.slice(0, 5).map((t, index) => (
          <button key={t.topic} className="ck-nav-link" style={hue(index)} aria-pressed={t.topic === topic}
            onClick={() => chooseTopic(t.topic === topic ? undefined : t.topic)}>
            <span>{topicName(t.topic)}</span><small>{t.count}</small>
          </button>
        ))}
      </section>, topicSlot)}
    <div className="sp-heading"><h1>记忆空间</h1>{data && <span className="sp-count">{count}</span>}
      <button className="sp-icon" title="刷新" aria-label="刷新记忆空间" onClick={reload}><RotateCw /></button>
      <button className="sp-primary" onClick={() => setCreating(true)}><Plus />新建记忆</button>
    </div>
    <Tabs value={view} onValueChange={(v) => selectView(v as SpaceView)}>
      <div className="sp-filters">
        <TabsList aria-label="记忆视图">{views.map(([key, text, Icon]) =>
          <TabsTrigger value={key} key={key}><Icon />{text}</TabsTrigger>)}
        </TabsList>
        <div className="sp-controls">
          <label><Search /><input type="search" value={input} maxLength={200} placeholder="筛选知识" aria-label="筛选知识" onChange={(e) => setInput(e.target.value)} /></label>
          <select aria-label="知识主题" value={topic === undefined ? "" : `t:${topic}`} onChange={(e) => chooseTopic(e.target.value ? e.target.value.slice(2) : undefined)}>
            <option value="">全部主题</option>
            {topic !== undefined && !topics.some((t) => t.topic === topic) && <option value={`t:${topic}`}>{topicName(topic)}</option>}
            {topics.map((t) => <option key={t.topic} value={`t:${t.topic}`}>{topicName(t.topic)} · {t.count}</option>)}
          </select>
          <select aria-label="知识类型" value={type ?? ""} onChange={(e) => filter({ type: e.target.value || undefined })}>
            <option value="">全部类型</option>{TYPES.map((t) => <option key={t} value={t}>{assetTypeLabel(t)}</option>)}
          </select>
          <select aria-label="可见范围" value={visibility ?? ""} onChange={(e) => filter({ scope: e.target.value || undefined })}>
            <option value="">全部范围</option>{VISIBILITIES.map((v) => <option key={v} value={v}>{visibilityLabel(v)}</option>)}
          </select>
          {filtered && <button className="sp-link" onClick={reset}>清除</button>}
        </div>
      </div>
      <TabsContent value={view}>
        <div className="sp-grid">
          <div className="sp-main">
            {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : !data ? <LoadingState /> :
              !rows.length ? empty : view === "map" ?
              <TopicMap key={requestKey} topics={topics} rows={rows} links={links} receipt={preview.receipt} topic={topic} selected={visible?.id}
                select={setPicked} filter={chooseTopic} toList={() => selectView("list")} /> :
              view === "timeline" ? <Timeline {...rowProps} /> : <section className="sp-card"><KnowledgeRows {...rowProps} /></section>}
            {(view !== "map" || topic !== undefined || !rows.length) && data && controls}
          </div>
          <aside ref={side} className="sp-side">
            {visible && view === "map" ? <StarDetail key={visible.id} asset={visible} allAssets={rows} links={links} onJump={setPicked} preview={preview} onChanged={reload} close={() => setPicked(undefined)} open={() => open(visible.id)} /> : <>
              <InboxCard teamId={teamId} reload={reload} />
              <PreviewCard preview={preview} change={change} />
            </>}
          </aside>
        </div>
        {view === "map" && data && rows.length > 0 && <section className="sp-card sp-recent">
          <header><h2>最近更新</h2><button className="sp-link" onClick={() => selectView("list")}>查看列表 <ArrowRight /></button></header>
          <KnowledgeRows {...rowProps} items={rows.slice(0, 5)} />
        </section>}
      </TabsContent>
    </Tabs>
    {assetId && <AssetDrawer key={assetId} assetId={assetId} onChanged={reload}
      onClose={() => history.state?.space ? history.back() : change({ id: undefined })} />}
    {creating && <CreateAssetDrawer onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); reload(); open(id); }} />}
  </div>;
}
