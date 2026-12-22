import { useRef, useState } from "react";
import { ChevronRightIcon, SearchIcon, ViewOrganizationIcon } from "tdesign-icons-react";
import { Sparkles } from "lucide-react";
import type { ActionRes, AssetHit, AssetOrigin, AssetType } from "@cinlan/knowledge-sdk";
import { buildPath, useApp } from "../app/context.js";
import {
  AssetMark, AssetStatusTag, EmptyState, ErrorBlock, LoadingState, UserMark, VisibilityTag, useAsync,
} from "../app/ui.js";
import { ASSET_TYPES, assetTypeLabel, formatTime, hostLabel } from "../lib/format.js";
import { findMembership, roleLabel, type Membership } from "../lib/roles.js";
import { prepareSearch, QUERY_LENGTH, SEARCH_LIMIT, teamHits, type SearchFields, type TeamSearch } from "../lib/search.js";
import "./search.css";

export function SearchPage() {
  const { currentTeam, verification, teams } = useApp();
  if (!verification) return null;
  const { user } = verification;
  const member = findMembership(verification, currentTeam);
  const team = teams.find((entry) => entry.name === currentTeam);
  return (
    <section className="ck-lookup" aria-labelledby="lookup-title">
      <header>
        <h1 id="lookup-title" className="ck-page-title">知识检索</h1>
        <div className="ck-lookup-identity">
          <span><UserMark name={user.display_name || user.name} />检索身份 <strong>{user.display_name || user.name}</strong></span>
          <span><ViewOrganizationIcon />{team?.title || currentTeam || "未选择团队"} · {roleLabel(member?.role)}</span>
        </div>
      </header>
      {member ? (
        <SearchWorkspace key={`${user.id}:${member.team_id}`} member={member} />
      ) : (
        <EmptyState title="请先选择已加入的团队" hint="使用顶部团队菜单切换，或联系管理员加入团队。"
          action={<a href={buildPath({ name: "teams" })}>查看团队</a>} />
      )}
    </section>
  );
}

const initial: SearchFields = { query: "", type: "", tags: "" };

function SearchWorkspace({ member }: { member: Membership }) {
  const { call } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [fields, setFields] = useState(initial);
  const [request, setRequest] = useState<TeamSearch | null>(null);
  const [error, setError] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askRes, setAskRes] = useState<ActionRes<"asset/ask"> | null>(null);
  const [citeFb, setCiteFb] = useState<Record<string, "helpful" | "outdated" | "busy">>({});

  async function sendCiteFeedback(assetId: string, outcome: "helpful" | "outdated") {
    setCiteFb((prev) => ({ ...prev, [assetId]: "busy" }));
    try {
      await call("asset/feedback", { asset_id: assetId, outcome, note: "from-search-ask" });
      setCiteFb((prev) => ({ ...prev, [assetId]: outcome }));
    } catch {
      setCiteFb((prev) => {
        const next = { ...prev };
        delete next[assetId];
        return next;
      });
    }
  }

  function change(patch: Partial<SearchFields>) {
    setFields({ ...fields, ...patch });
    setError("");
    setRequest(null);
    setAskRes(null);
    setAskError(null);
  }

  async function runAsk() {
    const q = fields.query.trim();
    if (!q) {
      setError("请先输入要向记忆库提问的问题或关键词。");
      return;
    }
    const prepared = prepareSearch(member.team_id, fields);
    if (!("error" in prepared)) setRequest(prepared.request);
    setAskBusy(true);
    setAskError(null);
    setAskRes(null);
    try {
      const tagList = fields.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await call("asset/ask", {
        team_id: member.team_id,
        question: q,
        ...(fields.type ? { types: [fields.type] } : {}),
        ...(tagList.length > 0 ? { tags: tagList } : {}),
        limit: 6,
      });
      setAskRes(res);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "AI 问答失败");
    } finally {
      setAskBusy(false);
    }
  }

  return (
    <>
      <form role="search" aria-label="知识检索" className="ck-lookup-panel ck-lookup-form" autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const result = prepareSearch(member.team_id, fields);
          if ("error" in result) setError(result.error);
          else setRequest(result.request);
        }}>
        <div className="ck-lookup-fields">
          <label className="ck-lookup-input">
            <SearchIcon aria-hidden="true" />
            <input type="search" aria-label="检索关键词" placeholder="搜索标题、摘要、标签或正文"
              ref={input} autoFocus value={fields.query} maxLength={QUERY_LENGTH} enterKeyHint="search"
              onChange={(event) => change({ query: event.target.value })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key !== "ArrowDown") return;
                const first = results.current?.querySelector<HTMLAnchorElement>(".ck-lookup-link");
                if (first) { event.preventDefault(); first.focus(); }
              }} />
          </label>
          <select aria-label="知识类型" value={fields.type}
            onChange={(event) => change({ type: event.target.value as AssetType | "" })}>
            <option value="">全部类型</option>
            {ASSET_TYPES.map((type) => <option key={type} value={type}>{assetTypeLabel(type)}</option>)}
          </select>
          <input aria-label="标签" placeholder="标签，用逗号分隔" value={fields.tags}
            onChange={(event) => change({ tags: event.target.value })} />
          <button type="submit" className="ck-lookup-submit">检索</button>
          <button type="button" className="ck-lookup-ask" disabled={askBusy} onClick={() => void runAsk()}>
            <Sparkles size={14} aria-hidden="true" />
            {askBusy ? "思考中…" : "AI 问答"}
          </button>
          <button type="button" className="ck-lookup-reset" onClick={() => { change(initial); input.current?.focus(); }}>重置</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <p>只检索当前账号在此团队可读的知识。「AI 问答」会结合混合语义检索与 1-hop 知识图谱关联生成带出处的综合回答。</p>
      </form>
      {(askBusy || askError || askRes) && (
        <section className="ck-lookup-panel ck-ask-card" aria-label="AI 记忆综合回答">
          <header className="ck-ask-head">
            <h2><Sparkles size={15} aria-hidden="true" />AI 记忆综合回答</h2>
            {askRes && (
              <span className="ck-lookup-score">
                {askRes.mode === "llm" ? `LLM · ${askRes.model}` : "抽取式溯源汇总"} · 引用 {askRes.citations.length} 条
                {askRes.related_links.length > 0 ? ` · 扩展 ${askRes.related_links.length} 条图谱关联` : ""}
              </span>
            )}
          </header>
          {askBusy && <LoadingState text="正在检索记忆库与知识图谱并综合回答…" />}
          {askError && <p role="alert" style={{ color: "var(--ck-danger)", margin: 0 }}>{askError}</p>}
          {askRes && (
            <>
              <div className="ck-ask-answer">{askRes.answer}</div>
              {askRes.citations.length > 0 && (
                <div className="ck-ask-cites">
                  {askRes.citations.map((c) => {
                    const fb = citeFb[c.asset_id];
                    return (
                      <div key={c.asset_id} className="ck-ask-cite-wrap">
                        <a
                          className="ck-ask-cite"
                          href={buildPath({ name: "assets", query: { team: member.team, id: c.asset_id } })}
                        >
                          <b>[{c.index}]</b> {c.title}
                        </a>
                        {c.superseded_by && (
                          <span className="ck-cite-warn" title={`已被《${c.superseded_by.title}》替代`}>已有新版</span>
                        )}
                        {c.contradicts_count ? (
                          <span className="ck-cite-warn" title={`存在 ${c.contradicts_count} 条冲突关联`}>存在冲突</span>
                        ) : null}
                        <button
                          type="button"
                          className="ck-cite-fb"
                          data-active={fb === "helpful"}
                          disabled={fb === "busy"}
                          title="标记此记忆有用（提升自进化权重）"
                          onClick={() => void sendCiteFeedback(c.asset_id, "helpful")}
                        >
                          {fb === "helpful" ? "已赞" : "有用"}
                        </button>
                        <button
                          type="button"
                          className="ck-cite-fb"
                          data-active={fb === "outdated"}
                          disabled={fb === "busy"}
                          title="标记此记忆已过时（降低权重）"
                          onClick={() => void sendCiteFeedback(c.asset_id, "outdated")}
                        >
                          {fb === "outdated" ? "已标过时" : "过时"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      )}
      <div className="ck-lookup-panel" ref={results} onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") input.current?.focus();
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>(".ck-lookup-link"));
        const index = links.findIndex((link) => link === event.target);
        if (index < 0) return;
        event.preventDefault();
        if (event.key === "ArrowDown") links[index + 1]?.focus();
        else (links[index - 1] ?? input.current)?.focus();
      }}>
        {request ? <Results request={request} team={member.team} /> : (
          <EmptyState title="输入关键词，按回车检索" hint="多个关键词用空格分隔，最多 8 个。所有关键词和标签都需要匹配。" />
        )}
      </div>
    </>
  );
}

function Results({ request, team }: { request: TeamSearch; team: string }) {
  const { call } = useApp();
  const state = useAsync(async (signal) => {
    const { hits } = await call("asset/search", request, { signal });
    return teamHits(request.team_id, hits);
  }, [request]);
  if (state.loading) return <LoadingState text="检索中…" />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  const hits = state.data ?? [];
  if (!hits.length) {
    return <div role="status"><EmptyState title="未找到匹配的知识" hint="试试更短的关键词，或减少类型和标签限制。已过期和已归档的知识不参与检索。" /></div>;
  }
  return (
    <>
      <div className="ck-lookup-heading">
        <h2 role="status">返回 {hits.length} 条结果</h2>
        <span>按检索评分排序 · 最多 {SEARCH_LIMIT} 条</span>
      </div>
      <ol className="ck-lookup-list">
        {hits.map((hit) => <ResultRow key={hit.asset_id} hit={hit} team={team} />)}
      </ol>
    </>
  );
}

function ResultRow({ hit, team }: { hit: AssetHit; team: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li>
      <AssetMark type={hit.type} />
      <div>
        <div className="ck-lookup-heading">
          <a className="ck-lookup-link" href={buildPath({ name: "assets", query: { team, id: hit.asset_id } })}>
            {hit.title}<ChevronRightIcon aria-hidden="true" />
          </a>
          <span className="ck-lookup-score">评分 {hit.score}</span>
        </div>
        <p className="ck-lookup-snippet">{hit.snippet || hit.summary || "暂无片段"}</p>
        <div className="ck-lookup-meta">
          <span>{assetTypeLabel(hit.type)} · v{hit.version}</span>
          <VisibilityTag visibility={hit.visibility} />
          {hit.deprecated && <AssetStatusTag status="deprecated" />}
          {hit.superseded_by && (
            <span className="ck-cite-warn" title={`已被更新记忆《${hit.superseded_by.title}》替代`}>
              已被《{hit.superseded_by.title}》替代
            </span>
          )}
          {hit.contradicts_count ? (
            <span className="ck-cite-warn" title="知识图谱中存在冲突边，请核对内容">
              存在 {hit.contradicts_count} 条冲突关联
            </span>
          ) : null}
          <span>所有者 {hit.owner.name}</span>
          <span>更新于 {formatTime(hit.updated_at)}</span>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起来源" : "查看来源"}
          </button>
        </div>
        {expanded && <Provenance hit={hit} />}
      </div>
    </li>
  );
}

const origins: Record<AssetOrigin, string> = { tool: "工具写入", panel: "面板创建", import: "导入", capture: "会话采集" };

// 搜索响应不含来源。展开时才读取命中版本，来源属于资产，署名属于版本。
function Provenance({ hit }: { hit: AssetHit }) {
  const { call } = useApp();
  const state = useAsync(async (signal) => {
    const { asset, version } = await call("asset/get", { asset_id: hit.asset_id, version: hit.version }, { signal });
    if (asset.team_id !== hit.team_id || asset.id !== hit.asset_id || version.version !== hit.version) return null;
    return { source: asset.source, author: version.author_user_id, current: asset.current_version };
  }, [hit]);
  if (state.loading) return <LoadingState text="读取来源…" />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  if (!state.data) return <p role="alert">无法核对来源，请重新检索。</p>;
  const { source, author, current } = state.data;
  return (
    <div className="ck-lookup-source">
      <span>资产来源 {origins[source.origin] || source.origin}</span>
      {source.host && <span>宿主 {hostLabel(source.host)}</span>}
      {source.agent_id && <span>Agent {source.agent_id}</span>}
      <span>v{hit.version} 作者 {author === hit.owner.id ? hit.owner.name : author}</span>
      {current !== hit.version && <strong>当前版本已变更为 v{current}，请重新检索。</strong>}
    </div>
  );
}
