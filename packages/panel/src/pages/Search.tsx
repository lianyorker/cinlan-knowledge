import { useRef, useState } from "react";
import { ChevronRightIcon, SearchIcon, ViewOrganizationIcon } from "tdesign-icons-react";
import { Sparkles } from "lucide-react";
import type { ActionRes, AssetHit, AssetOrigin, AssetType, MemoryKind, ReflectBudget } from "@cinlan/knowledge-sdk";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import {
  AssetMark, AssetStatusTag, EmptyState, ErrorBlock, LoadingState, UserMark, VisibilityTag, useAsync,
} from "../app/ui.js";
import { ASSET_TYPES, assetTypeLabel, formatTime, hostLabel } from "../lib/format.js";
import { findMembership, roleLabel, type Membership } from "../lib/roles.js";
import { prepareSearch, QUERY_LENGTH, SEARCH_LIMIT, teamHits, type SearchFields, type TeamSearch } from "../lib/search.js";
import { localizedRecord, tr } from "../lib/i18n.js";
import "./search.css";

export function SearchPage() {
  const { currentTeam, verification, teams } = useApp();
  const navigate = useNavigate();
  if (!verification) return null;
  const { user } = verification;
  const member = findMembership(verification, currentTeam);
  const team = teams.find((entry) => entry.name === currentTeam);
  const teamsHref = buildPath({ name: "teams" });
  return (
    <section className="ck-lookup" aria-labelledby="lookup-title">
      <header>
        <h1 id="lookup-title" className="ck-page-title">{tr("知识检索", "Search & Ask")}</h1>
        <div className="ck-lookup-identity">
          <span><UserMark name={user.display_name || user.name} />{tr("检索身份", "Identity")} <strong>{user.display_name || user.name}</strong></span>
          <span><ViewOrganizationIcon />{team?.title || currentTeam || tr("未选择团队", "No team selected")} · {roleLabel(member?.role)}</span>
        </div>
      </header>
      {member ? (
        <SearchWorkspace key={`${user.id}:${member.team_id}`} member={member} />
      ) : (
        <EmptyState title={tr("请先选择已加入的团队", "Select a joined team first")} hint={tr("使用顶部团队菜单切换，或联系管理员加入团队。", "Switch teams from the top bar or ask an admin to invite you.")}
          action={<a href={teamsHref} onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            navigate(teamsHref);
          }}>{tr("查看团队", "View Teams")}</a>} />
      )}
    </section>
  );
}

const initial: SearchFields = { query: "", type: "", tags: "", scope: "", memoryKind: "", sinceDays: "" };

function SearchWorkspace({ member }: { member: Membership }) {
  const { call } = useApp();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [fields, setFields] = useState(initial);
  const [budget, setBudget] = useState<ReflectBudget>("medium");
  const [request, setRequest] = useState<TeamSearch | null>(null);
  const [error, setError] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askRes, setAskRes] = useState<ActionRes<"asset/ask"> | null>(null);
  const [citeFb, setCiteFb] = useState<Record<string, "helpful" | "outdated" | "busy">>({});
  const [showTrace, setShowTrace] = useState(false);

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
      setError(tr("请先输入要向记忆库提问的问题或关键词。", "Please enter a question or keywords first."));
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
        budget,
        ...(fields.type ? { types: [fields.type] } : {}),
        ...(tagList.length > 0 ? { tags: tagList } : {}),
        ...(fields.scope?.trim() ? { scope: fields.scope.trim() } : {}),
        ...(fields.memoryKind ? { memory_kinds: [fields.memoryKind] } : {}),
        limit: budget === "high" ? 10 : budget === "medium" ? 8 : 6,
      });
      setAskRes(res);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : tr("AI 问答失败", "AI synthesis failed"));
    } finally {
      setAskBusy(false);
    }
  }

  return (
    <>
      <form role="search" aria-label={tr("知识检索", "Knowledge search")} className="ck-lookup-panel ck-lookup-form" autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const result = prepareSearch(member.team_id, fields);
          if ("error" in result) setError(result.error);
          else setRequest(result.request);
        }}>
        <div className="ck-lookup-fields">
          <label className="ck-lookup-input">
            <SearchIcon aria-hidden="true" />
            <input type="search" aria-label={tr("检索关键词", "Search keywords")} placeholder={tr("搜索标题、摘要、标签或正文", "Search title, summary, tags, or body")}
              ref={input} autoFocus value={fields.query} maxLength={QUERY_LENGTH} enterKeyHint="search"
              onChange={(event) => change({ query: event.target.value })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key !== "ArrowDown") return;
                const first = results.current?.querySelector<HTMLAnchorElement>(".ck-lookup-link");
                if (first) { event.preventDefault(); first.focus(); }
              }} />
          </label>
          <select aria-label={tr("知识类型", "Asset type")} value={fields.type}
            onChange={(event) => change({ type: event.target.value as AssetType | "" })}>
            <option value="">{tr("全部类型", "All Types")}</option>
            {ASSET_TYPES.map((type) => <option key={type} value={type}>{assetTypeLabel(type)}</option>)}
          </select>
          <input aria-label={tr("标签", "Tags")} placeholder={tr("标签，用逗号分隔", "Tags, comma-separated")} value={fields.tags}
            onChange={(event) => change({ tags: event.target.value })} />
          <button type="submit" className="ck-lookup-submit">{tr("检索", "Search")}</button>
          <button type="button" className="ck-lookup-ask" disabled={askBusy} onClick={() => void runAsk()}>
            <Sparkles size={14} aria-hidden="true" />
            {askBusy ? tr("思考中…", "Thinking…") : tr("AI 问答", "Ask AI")}
          </button>
          <button type="button" className="ck-lookup-reset" onClick={() => { change(initial); input.current?.focus(); }}>{tr("重置", "Reset")}</button>
        </div>
        <div className="ck-lookup-subfilters">
          <input
            aria-label={tr("项目作用域", "Project scope")}
            placeholder={tr("作用域（如 project:my-repo）", "Scope (e.g. project:my-repo)")}
            value={fields.scope ?? ""}
            onChange={(event) => change({ scope: event.target.value })}
          />
          <select
            aria-label={tr("记忆分型", "Memory kind")}
            value={fields.memoryKind ?? ""}
            onChange={(event) => change({ memoryKind: event.target.value as MemoryKind | "" })}
          >
            <option value="">{tr("全部认识论分型", "All Epistemic Kinds")}</option>
            <option value="directive">{tr("铁律 (Directive)", "Directive")}</option>
            <option value="world">{tr("世界事实 (World)", "World Fact")}</option>
            <option value="experience">{tr("实战经历 (Experience)", "Experience")}</option>
            <option value="observation">{tr("综合观察 (Observation)", "Observation")}</option>
          </select>
          <select
            aria-label={tr("时间范围", "Time range")}
            value={fields.sinceDays ?? ""}
            onChange={(event) => change({ sinceDays: event.target.value as "" | "7" | "30" })}
          >
            <option value="">{tr("全部时间", "Any time")}</option>
            <option value="7">{tr("最近 7 天", "Last 7 days")}</option>
            <option value="30">{tr("最近 30 天", "Last 30 days")}</option>
          </select>
          <div className="ck-reflect-budget" role="group" aria-label={tr("反思预算", "Reflect budget")}>
            <span>{tr("反思深度", "Reflect")}:</span>
            {(["low", "medium", "high"] as const).map((b) => (
              <button
                key={b}
                type="button"
                className="ck-budget-pill"
                data-active={budget === b}
                onClick={() => setBudget(b)}
              >
                {b === "low" ? tr("低", "Low") : b === "medium" ? tr("中", "Med") : tr("高", "High")}
              </button>
            ))}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        <p>{tr("四路混合检索（词面 FTS5 + 向量语义 + 2-hop 实体图谱 + 自然语言时间过滤）。「AI 问答」按低/中/高三档预算执行多步 Agentic Reflect 溯源反思。", "4-way hybrid search (FTS5 + vector + 2-hop entity graph + temporal parsing). 'Ask AI' runs multi-step Agentic Reflect at Low/Med/High budget.")}</p>
      </form>
      {(askBusy || askError || askRes) && (
        <section className="ck-lookup-panel ck-ask-card" aria-label={tr("AI 记忆综合回答", "AI Grounded Answer")}>
          <header className="ck-ask-head">
            <h2><Sparkles size={15} aria-hidden="true" />{tr("AI 记忆综合回答", "AI Grounded Answer")}</h2>
            {askRes && (
              <span className="ck-lookup-score">
                {askRes.mode === "agentic"
                  ? `Agentic Reflect · ${askRes.model}`
                  : askRes.mode === "llm"
                    ? `LLM · ${askRes.model}`
                    : tr("抽取式溯源汇总", "Extractive Summary")} · {tr(`引用 ${askRes.citations.length} 条`, `${askRes.citations.length} citation(s)`)}
                {askRes.related_links.length > 0 ? tr(` · 扩展 ${askRes.related_links.length} 条图谱关联`, ` · ${askRes.related_links.length} graph edge(s)`) : ""}
              </span>
            )}
          </header>
          {askBusy && <LoadingState text={tr("正在检索记忆库与知识图谱并综合回答…", "Retrieving memories & graph context to synthesize answer…")} />}
          {askError && <p role="alert" style={{ color: "var(--ck-danger)", margin: 0 }}>{askError}</p>}
          {askRes && (
            <>
              <div className="ck-ask-answer">{askRes.answer}</div>
              {((askRes.entities_consulted?.length ?? 0) > 0 || (askRes.reasoning_steps?.length ?? 0) > 0) && (
                <div className="ck-reflect-meta">
                  {(askRes.entities_consulted?.length ?? 0) > 0 && (
                    <div className="ck-reflect-entities">
                      <span>{tr("追查实体", "Entities consulted")}:</span>
                      {askRes.entities_consulted!.map((ent) => (
                        <code key={ent} className="ck-entity-pill">{ent}</code>
                      ))}
                    </div>
                  )}
                  {(askRes.reasoning_steps?.length ?? 0) > 0 && (
                    <div>
                      <button type="button" className="ck-cite-fb" onClick={() => setShowTrace((v) => !v)}>
                        {showTrace
                          ? tr(`收起推理轨迹（${askRes.reasoning_steps!.length} 步）`, `Hide Reasoning Trace (${askRes.reasoning_steps!.length} steps)`)
                          : tr(`查看推理轨迹（${askRes.reasoning_steps!.length} 步）`, `Show Reasoning Trace (${askRes.reasoning_steps!.length} steps)`)}
                      </button>
                      {showTrace && (
                        <ol className="ck-trace-list">
                          {askRes.reasoning_steps!.map((s) => (
                            <li key={s.step}>
                              <strong>#{s.step}</strong> <code>{s.query}</code> — {s.hits} {tr("命中", "hits")} · <span>{s.note}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              )}
              {askRes.citations.length > 0 && (
                <div className="ck-ask-cites">
                  {askRes.citations.map((c) => {
                    const fb = citeFb[c.asset_id];
                    return (
                      <div key={c.asset_id} className="ck-ask-cite-wrap">
                        <a
                          className="ck-ask-cite"
                          href={buildPath({ name: "assets", query: { team: member.team, id: c.asset_id } })}
                          onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            navigate(buildPath({ name: "assets", query: { team: member.team, id: c.asset_id } }));
                          }}
                        >
                          <b>[{c.index}]</b> {c.title}
                        </a>
                        {c.superseded_by && (
                          <span className="ck-cite-warn" title={tr(`已被《${c.superseded_by.title}》替代`, `Superseded by "${c.superseded_by.title}"`)}>{tr("已有新版", "Superseded")}</span>
                        )}
                        {c.contradicts_count ? (
                          <span className="ck-cite-warn" title={tr(`存在 ${c.contradicts_count} 条冲突关联`, `${c.contradicts_count} contradiction edge(s)`)}>{tr("存在冲突", "Conflict")}</span>
                        ) : null}
                        <button
                          type="button"
                          className="ck-cite-fb"
                          data-active={fb === "helpful"}
                          disabled={fb === "busy"}
                          title={tr("标记此记忆有用（提升自进化权重）", "Mark helpful (boost salience)")}
                          onClick={() => void sendCiteFeedback(c.asset_id, "helpful")}
                        >
                          {fb === "helpful" ? tr("已赞", "Upvoted") : tr("有用", "Helpful")}
                        </button>
                        <button
                          type="button"
                          className="ck-cite-fb"
                          data-active={fb === "outdated"}
                          disabled={fb === "busy"}
                          title={tr("标记此记忆已过时（降低权重）", "Mark outdated (lower salience)")}
                          onClick={() => void sendCiteFeedback(c.asset_id, "outdated")}
                        >
                          {fb === "outdated" ? tr("已标过时", "Flagged") : tr("过时", "Outdated")}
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
          <EmptyState title={tr("输入关键词，按回车检索", "Enter keywords and press Enter")} hint={tr("多个关键词用空格分隔，最多 8 个。所有关键词和标签都需要匹配。", "Separate up to 8 keywords with spaces, or click 'Ask AI' for natural-language RAG answers.")} />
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
  if (state.loading) return <LoadingState text={tr("检索中…", "Searching…")} />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  const hits = state.data ?? [];
  if (!hits.length) {
    return <div role="status"><EmptyState title={tr("未找到匹配的知识", "No matching assets found")} hint={tr("试试更短的关键词，或减少类型和标签限制。已过期和已归档的知识不参与检索。", "Try shorter keywords or fewer tag filters. Expired and archived assets are excluded.")} /></div>;
  }
  return (
    <>
      <div className="ck-lookup-heading">
        <h2 role="status">{tr(`返回 ${hits.length} 条结果`, `${hits.length} result(s)`)}</h2>
        <span>{tr(`按检索评分排序 · 最多 ${SEARCH_LIMIT} 条`, `Ranked by hybrid score · up to ${SEARCH_LIMIT}`)}</span>
      </div>
      <ol className="ck-lookup-list">
        {hits.map((hit) => <ResultRow key={hit.asset_id} hit={hit} team={team} />)}
      </ol>
    </>
  );
}

function ResultRow({ hit, team }: { hit: AssetHit; team: string }) {
  const [expanded, setExpanded] = useState(false);
  const navigate = useNavigate();
  const assetHref = buildPath({ name: "assets", query: { team, id: hit.asset_id } });
  return (
    <li>
      <AssetMark type={hit.type} />
      <div>
        <div className="ck-lookup-heading">
          <a
            className="ck-lookup-link"
            href={assetHref}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              navigate(assetHref);
            }}
          >
            {hit.title}<ChevronRightIcon aria-hidden="true" />
          </a>
          <span className="ck-lookup-score">{tr("评分", "Score")} {hit.score}</span>
        </div>
        <p className="ck-lookup-snippet">{hit.snippet || hit.summary || tr("暂无片段", "No snippet")}</p>
        <div className="ck-lookup-meta">
          <span>{assetTypeLabel(hit.type)} · v{hit.version}</span>
          <VisibilityTag visibility={hit.visibility} />
          {hit.scope && hit.scope !== "global" && <code className="ck-entity-pill">{hit.scope}</code>}
          {hit.memory_kind && <span className="ck-entity-pill">{hit.memory_kind}</span>}
          {hit.matched_entities?.slice(0, 3).map((e) => (
            <span key={e} className="ck-entity-pill">#{e}</span>
          ))}
          {hit.deprecated && <AssetStatusTag status="deprecated" />}
          {hit.superseded_by && (
            <span className="ck-cite-warn" title={tr(`已被更新记忆《${hit.superseded_by.title}》替代`, `Superseded by "${hit.superseded_by.title}"`)}>
              {tr(`已被《${hit.superseded_by.title}》替代`, `Superseded by "${hit.superseded_by.title}"`)}
            </span>
          )}
          {hit.contradicts_count ? (
            <span className="ck-cite-warn" title={tr("知识图谱中存在冲突边，请核对内容", "Contradicting graph edge detected; please verify")}>
              {tr(`存在 ${hit.contradicts_count} 条冲突关联`, `${hit.contradicts_count} conflict edge(s)`)}
            </span>
          ) : null}
          <span>{tr("所有者", "Owner")} {hit.owner.name}</span>
          <span>{tr("更新于", "Updated")} {formatTime(hit.updated_at)}</span>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? tr("收起来源", "Hide provenance") : tr("查看来源", "Provenance")}
          </button>
        </div>
        {expanded && <Provenance hit={hit} />}
      </div>
    </li>
  );
}

const origins: Record<AssetOrigin, string> = localizedRecord(
  { tool: "工具写入", panel: "面板创建", import: "导入", capture: "会话采集" },
  { tool: "MCP Tool", panel: "Web Console", import: "CLI Import", capture: "Session Capture" },
);

// 搜索响应不含来源。展开时才读取命中版本，来源属于资产，署名属于版本。
function Provenance({ hit }: { hit: AssetHit }) {
  const { call } = useApp();
  const state = useAsync(async (signal) => {
    const { asset, version } = await call("asset/get", { asset_id: hit.asset_id, version: hit.version }, { signal });
    if (asset.team_id !== hit.team_id || asset.id !== hit.asset_id || version.version !== hit.version) return null;
    return { source: asset.source, author: version.author_user_id, current: asset.current_version };
  }, [hit]);
  if (state.loading) return <LoadingState text={tr("读取来源…", "Loading provenance…")} />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  if (!state.data) return <p role="alert">{tr("无法核对来源，请重新检索。", "Unable to verify provenance; please search again.")}</p>;
  const { source, author, current } = state.data;
  return (
    <div className="ck-lookup-source">
      <span>{tr("资产来源", "Origin")}: {origins[source.origin] || source.origin}</span>
      {source.host && <span>{tr("宿主", "Host")}: {hostLabel(source.host)}</span>}
      {source.agent_id && <span>Agent {source.agent_id}</span>}
      <span>v{hit.version} {tr("作者", "Author")}: {author === hit.owner.id ? hit.owner.name : author}</span>
      {current !== hit.version && <strong>{tr(`当前版本已变更为 v${current}，请重新检索。`, `Current version is now v${current}; please search again.`)}</strong>}
    </div>
  );
}
