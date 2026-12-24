import { useState } from "react";
import { ArrowRight, ChevronRight, FileClock, Inbox, Link2, Plus, TriangleAlert, X } from "lucide-react";
import type { Agent, Asset, AssetLink, LinkRelation } from "@cinlan/knowledge-sdk";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import { ErrorBlock, LoadingState, useAsync } from "../app/ui.js";
import { BUDGET_PRESETS, type BudgetPreset } from "../lib/loadout.js";
import { assetTypeLabel, formatNumber, formatTime, memoryLayerLabel, visibilityLabel } from "../lib/format.js";
import { isTeamAdmin } from "../lib/roles.js";
import { deliveryStatus } from "../lib/space.js";
import { defaultBudget, mayDecide } from "../workflow.js";
import { DraftDrawer } from "./Inbox.js";
import { useDrafts } from "../app/drafts.js";
import { localizedRecord, tr } from "../lib/i18n.js";

export function InboxCard({ teamId, reload }: { teamId: string; reload(): void }) {
  const { call, verification, currentTeam, teams } = useApp();
  const navigate = useNavigate();
  const [id, setId] = useState<string>();
  const admin = isTeamAdmin(verification!, currentTeam);
  const team = teams.find((t) => t.id === teamId);
  const drafts = useDrafts();
  const reviews = useAsync((signal) => admin
    ? call("review/list", { team_id: teamId, status: "pending", limit: 100 }, { signal })
    : Promise.resolve(null), [teamId, admin]);
  const items = drafts.items.map((a) => ({ id: a.id, title: a.title, conflict: !!a.conflict,
    label: a.conflict ? tr("记忆冲突", "Conflict") : tr("待采纳", "Draft"), time: a.updated_at, review: false }));
  for (const r of reviews.data?.items ?? []) {
    if (mayDecide(verification!, teamId, r.requester_user_id, team?.allow_self_approve)) {
      items.push({ id: r.id, title: r.asset_title, label: tr("待审核", "Pending"), time: r.created_at, conflict: false, review: true });
    }
  }
  items.sort((a, b) => Number(b.conflict) - Number(a.conflict) || b.time.localeCompare(a.time));
  const more = drafts.more || !!reviews.data?.next_cursor;
  const error = drafts.error ?? reviews.error;
  const refresh = () => { drafts.reload(); reviews.reload(); };
  return <section className="sp-card sp-side-card">
    <header><h2>{tr("待我处理", "Action Required")}</h2><span className="sp-count">{items.length}{more && "+"}</span>
      <button className="sp-link" onClick={() => navigate("/panel/inbox")}>{tr("收件箱", "Inbox")} <ArrowRight /></button>
    </header>
    {error ? <ErrorBlock error={error} onRetry={refresh} /> : drafts.loading || reviews.loading ? <LoadingState /> : <>
      {items.slice(0, 3).map((t) => <button key={t.id} className="sp-task" data-conflict={t.conflict}
        onClick={() => t.review ? navigate(buildPath({ name: "reviews", query: { id: t.id } })) : setId(t.id)}>
        <span className="sp-symbol">{t.conflict ? <TriangleAlert /> : t.review ? <FileClock /> : <Inbox />}</span>
        <span className="sp-summary"><b>{t.title}</b><small>{formatTime(t.time)}</small></span>
        <span className="sp-badge">{t.label}</span><ChevronRight />
      </button>)}
      {!items.length && <p className="sp-quiet">{more ? tr("请到审批页查看其余申请。", "Check the Reviews page for more items.") : tr("暂时没有需要处理的事项。", "All caught up — nothing pending.")}</p>}
      {admin && <button className="sp-link sp-review" onClick={() => navigate("/panel/reviews")}>{tr("团队审批", "Team Reviews")} <ChevronRight /></button>}
    </>}
    {id && <DraftDrawer assetId={id} onClose={() => setId(undefined)} onDone={() => {
      setId(undefined); refresh(); reload();
    }} />}
  </section>;
}

export function useAgentPreview(teamId: string, revision: number) {
  const app = useApp();
  const navigate = useNavigate();
  const { query } = app.route;
  const agents = useAsync(async (signal) => {
    const list: Agent[] = [];
    let cursor = "";
    do {
      const page = await app.call("agent/list", { team_id: teamId, limit: 100, cursor }, { signal });
      list.push(...page.items); cursor = page.next_cursor;
    } while (cursor && !signal.aborted);
    return list;
  }, [teamId]);
  const all = agents.data ?? [];
  const agent = all.find((a) => a.id === query.get("agent")) ?? all.find((a) => a.owner_user_id === app.verification?.user.id) ?? all[0];
  const preferred = query.get("budget");
  const preset = preferred && Object.hasOwn(BUDGET_PRESETS, preferred) ? preferred as BudgetPreset : defaultBudget(agent?.host ?? "");
  const compact = query.get("compact") === "1";
  const budget = BUDGET_PRESETS[preset];
  const state = useAsync(async (signal) => {
    if (!agent) return null;
    const { items, skipped, chars, compacted } = await app.call(
      "loadout/resolve",
      { agent_id: agent.id, ...budget, ...(compact ? { compact: true } : {}) },
      { signal },
    );
    return { id: agent.id, preset, compact, revision, items, skipped, chars, compacted: compacted ?? 0 };
  }, [agent?.id, preset, compact, revision]);
  const receipt = !state.loading && !state.error && state.data && state.data.id === agent?.id &&
    state.data.preset === preset && state.data.compact === compact && state.data.revision === revision ? state.data : null;
  const open = (asset?: string) => navigate(agent ? buildPath({ name: "agent", id: agent.id,
    query: { team: app.currentTeam ?? undefined, asset, preset } }) : "/panel/agents");
  return { agents, agent, preset, compact, budget, receipt, state, open };
}

export function PreviewCard({ preview, change }: { preview: ReturnType<typeof useAgentPreview>; change(v: Record<string, string | undefined>): void }) {
  const { agents, agent, budget, preset, compact, state, receipt, open } = preview;
  const direct = receipt?.items.filter((item) => item.mode === "inject" && !item.downgraded).length ?? 0;
  return <section className="sp-card sp-side-card">
    <header><h2>{tr("投递预览", "Loadout Preview")}</h2><button className="sp-link" onClick={() => open()}>{tr("调整配装", "Configure")} <ArrowRight /></button></header>
    {agents.error ? <ErrorBlock error={agents.error} onRetry={agents.reload} /> : agents.loading ? <LoadingState /> : !agent ?
      <p className="sp-quiet">{tr("暂无可用的 Agent。", "No active Agent yet.")} <button className="sp-link" onClick={() => open()}>{tr("创建 Agent", "Create Agent")}</button></p> : <>
      <div className="sp-selects">
        <select aria-label={tr("预览 Agent", "Preview Agent")} value={agent.id} onChange={(e) => change({ agent: e.target.value, budget: undefined })}>
          {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.host}</option>)}
        </select>
        <select aria-label={tr("字符预算", "Character budget")} value={preset} onChange={(e) => change({ budget: e.target.value })}>
          <option value="hook">{tr("8,000 字符", "8,000 chars")}</option><option value="brief">{tr("1,500 字符", "1,500 chars")}</option>
          <option value="full">12,000 · 24 KB</option><option value="tool">{tr("12,000 字符", "12,000 chars")}</option>
        </select>
      </div>
      <label className="ck-check" style={{ fontSize: 12, color: "var(--ck-muted)" }}>
        <input type="checkbox" checked={compact} onChange={(e) => change({ compact: e.target.checked ? "1" : undefined })} />
        <span>{tr("分层摘要压缩（超预算优先压缩注入，而非降为目录）", "Tiered compaction (summarize overflow instead of dropping to catalog)")}</span>
      </label>
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : !receipt ? <LoadingState /> : <>
        <div className="sp-stats">
          <span>{tr("注入", "Injected")} <b>{direct}</b>{receipt.compacted > 0 ? <small>{tr(`（含压缩 ${receipt.compacted}）`, ` (${receipt.compacted} compacted)`)}</small> : null}</span>
          <span>{tr("目录", "Catalog")} <b>{receipt.items.length - direct}</b></span>
          <span>{tr("跳过", "Skipped")} <b>{receipt.skipped.length}</b></span>
        </div>
        <div className="sp-split"><small>{tr("字符占用", "Budget Used")}</small><small>{formatNumber(receipt.chars)} / {formatNumber(budget.budget_chars)}</small></div>
        <progress aria-label={tr("字符占用", "Budget used")} value={receipt.chars} max={budget.budget_chars} />
        <small>{tr("按已保存配装解析，宿主实读需另行核对。", "Resolved from saved loadout; verify live host delivery separately.")}</small>
      </>}
    </>}
  </section>;
}

const RELATION_LABELS: Record<LinkRelation, string> = localizedRecord(
  {
    relates_to: "关联",
    derived_from: "提炼自",
    supersedes: "替代",
    depends_on: "依赖",
    contradicts: "冲突",
  },
  {
    relates_to: "Relates to",
    derived_from: "Derived from",
    supersedes: "Supersedes",
    depends_on: "Depends on",
    contradicts: "Contradicts",
  },
);

export function StarDetail({
  asset,
  allAssets = [],
  links = [],
  onJump,
  preview,
  onChanged,
  open,
  close,
}: {
  asset: Asset;
  allAssets?: Asset[];
  links?: AssetLink[];
  onJump?(id: string): void;
  preview: ReturnType<typeof useAgentPreview>;
  onChanged?(): void;
  open(): void;
  close(): void;
}) {
  const { call } = useApp();
  const body = useAsync((signal) => call("asset/get", { asset_id: asset.id }, { signal }), [asset.id, asset.current_version]);
  const delivery = deliveryStatus(preview.receipt, asset);
  const [fbState, setFbState] = useState<{ busy: boolean; sent?: "helpful" | "outdated" | "wrong"; error?: string }>({ busy: false });
  const [bindState, setBindState] = useState<{ busy: boolean; note?: string; error?: string }>({ busy: false });
  const [addingLink, setAddingLink] = useState(false);
  const [linkRel, setLinkRel] = useState<LinkRelation>("relates_to");
  const [linkTarget, setLinkTarget] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const proofCount = asset.source.proof_count ?? asset.source.session_ids?.length ?? (asset.source.session_id ? 1 : 0);
  const assetLinks = links.filter((l) => l.from_asset_id === asset.id || l.to_asset_id === asset.id);
  const linkCandidates = allAssets.filter((a) => a.id !== asset.id);

  const addLink = async () => {
    if (!linkTarget) return;
    setLinkBusy(true);
    try {
      await call("link/create", { from_asset_id: asset.id, to_asset_id: linkTarget, relation: linkRel });
      setLinkTarget("");
      setAddingLink(false);
      onChanged?.();
    } catch {
      // ignore error quietly
    } finally {
      setLinkBusy(false);
    }
  };

  const removeLink = async (linkId: string) => {
    setLinkBusy(true);
    try {
      await call("link/delete", { link_id: linkId });
      onChanged?.();
    } finally {
      setLinkBusy(false);
    }
  };

  const sendFeedback = async (outcome: "helpful" | "outdated" | "wrong") => {
    setFbState({ busy: true });
    try {
      await call("asset/feedback", { asset_id: asset.id, outcome });
      setFbState({ busy: false, sent: outcome });
      onChanged?.();
    } catch (err) {
      setFbState({ busy: false, error: err instanceof Error ? err.message : tr("反馈失败", "Feedback failed") });
    }
  };

  const quickBind = async (action: "inject" | "tool" | "unbind") => {
    if (!preview.agent) return;
    setBindState({ busy: true });
    try {
      if (action === "unbind") {
        await call("loadout/unbind", { agent_id: preview.agent.id, asset_id: asset.id });
        setBindState({ busy: false, note: tr("已移除固定绑定", "Unbound from loadout") });
      } else {
        await call("loadout/bind", {
          agent_id: preview.agent.id,
          asset_id: asset.id,
          injection_mode: action,
          priority: action === "inject" ? 10 : 50,
        });
        setBindState({ busy: false, note: action === "inject" ? tr("已置顶进核心注入", "Pinned to core inject") : tr("已切换为目录按需", "Switched to catalog mode") });
      }
      onChanged?.();
    } catch (err) {
      setBindState({ busy: false, error: err instanceof Error ? err.message : tr("配装更新失败", "Loadout update failed") });
    }
  };

  const isDirect = delivery.tone === "direct";
  const isCatalog = delivery.tone === "catalog";

  return <section className="sp-card sp-star-detail">
    <header><small>{assetTypeLabel(asset.type)}{asset.layer ? ` · ${memoryLayerLabel(asset.layer)}` : ""} · {visibilityLabel(asset.visibility)} · v{asset.current_version}</small>
      <button className="sp-icon" aria-label={tr("关闭知识摘要", "Close summary")} onClick={close}><X /></button></header>
    <h2>{asset.title}</h2>
    {body.error ? <ErrorBlock error={body.error} onRetry={body.reload} /> : body.loading ? <LoadingState /> :
      <p className="sp-excerpt">{body.data?.version.content}</p>}
    <div className="sp-vital-row">
      <span>{tr("引用", "Uses")} <b>{formatNumber(asset.usage_count)}</b></span>
      {proofCount > 0 && <span>{tr(`实证 ${proofCount} 会话`, `Verified in ${proofCount} sessions`)}</span>}
      <span>{({ capture: tr("会话采集", "Captured"), tool: tr("主动写入", "Tool Write"), import: tr("导入", "Imported"), panel: tr("面板录入", "Console") })[asset.source.origin]}{asset.source.host ? ` · ${asset.source.host}` : ""}</span>
    </div>
    <small>{tr(`更新于 ${formatTime(asset.updated_at)}`, `Updated ${formatTime(asset.updated_at)}`)}</small>
    {preview.agent && (
      <div className="sp-receipt">
        <div><b>{preview.agent.name}</b> · {delivery.detail}</div>
        <div className="sp-quick-bind" role="group" aria-label={tr("快捷工作记忆调度", "Quick loadout controls")}>
          {!isDirect && (
            <button className="sp-fb-btn" disabled={bindState.busy} onClick={() => void quickBind("inject")}>{tr("置顶进核心", "Pin to Core")}</button>
          )}
          {isDirect && (
            <button className="sp-fb-btn" disabled={bindState.busy} onClick={() => void quickBind("tool")}>{tr("降为目录", "Demote to Catalog")}</button>
          )}
          {(isDirect || isCatalog) && (
            <button className="sp-fb-btn" disabled={bindState.busy} onClick={() => void quickBind("unbind")}>{tr("移除绑定", "Unbind")}</button>
          )}
          {bindState.note && <small className="sp-fb-ok">{bindState.note}</small>}
          {bindState.error && <small className="sp-fb-err">{bindState.error}</small>}
        </div>
      </div>
    )}
    <div className="sp-links-box">
      <div className="sp-links-head">
        <span><Link2 size={13} />{tr(`知识图谱关联 (${assetLinks.length})`, `Knowledge Graph Links (${assetLinks.length})`)}</span>
        {linkCandidates.length > 0 && (
          <button type="button" className="sp-fb-btn" onClick={() => setAddingLink((v) => !v)}>
            <Plus size={12} />{addingLink ? tr("收起", "Hide") : tr("关联", "Link")}
          </button>
        )}
      </div>
      {addingLink && (
        <div className="sp-link-add">
          <select aria-label={tr("关联类型", "Relation type")} value={linkRel} onChange={(e) => setLinkRel(e.target.value as LinkRelation)}>
            {(Object.keys(RELATION_LABELS) as LinkRelation[]).map((r) => (
              <option key={r} value={r}>{RELATION_LABELS[r]}</option>
            ))}
          </select>
          <select aria-label={tr("目标知识", "Target asset")} value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)}>
            <option value="">{tr("选择目标记忆…", "Select target asset…")}</option>
            {linkCandidates.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
          </select>
          <button type="button" className="sp-fb-btn" disabled={!linkTarget || linkBusy} onClick={() => void addLink()}>{tr("保存", "Save")}</button>
        </div>
      )}
      {assetLinks.length > 0 ? (
        <div className="sp-links-list">
          {assetLinks.map((l) => {
            const outgoing = l.from_asset_id === asset.id;
            const peerId = outgoing ? l.to_asset_id : l.from_asset_id;
            const peerTitle = (outgoing ? l.to_title : l.from_title) || allAssets.find((a) => a.id === peerId)?.title || peerId;
            return (
              <div key={l.id} className="sp-link-chip" data-rel={l.relation}>
                <button type="button" className="sp-link-jump" onClick={() => onJump?.(peerId)}>
                  <small>{outgoing ? RELATION_LABELS[l.relation] : tr(`被${RELATION_LABELS[l.relation]}`, `← ${RELATION_LABELS[l.relation]}`)}</small>
                  <span>{peerTitle}</span>
                </button>
                <button type="button" className="sp-link-del" aria-label={tr("删除关联", "Remove link")} disabled={linkBusy} onClick={() => void removeLink(l.id)}>
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
      ) : !addingLink ? (
        <small className="sp-quiet">{tr("暂无显式关联边；点击右上角可手动串联知识，或通过睡眠整理自动发现。", "No graph edges yet. Link assets manually above or discover edges via Sleep Consolidation.")}</small>
      ) : null}
    </div>
    <div className="sp-fb-row" role="group" aria-label={tr("效用反馈", "Utility feedback")}>
      <span>{tr("效用反馈", "Feedback")}</span>
      <button className="sp-fb-btn" data-active={fbState.sent === "helpful"} disabled={fbState.busy} onClick={() => void sendFeedback("helpful")}>{tr("有用", "Helpful")}</button>
      <button className="sp-fb-btn" data-active={fbState.sent === "outdated"} disabled={fbState.busy} onClick={() => void sendFeedback("outdated")}>{tr("过时", "Outdated")}</button>
      <button className="sp-fb-btn" data-active={fbState.sent === "wrong"} disabled={fbState.busy} onClick={() => void sendFeedback("wrong")}>{tr("有误", "Wrong")}</button>
      {fbState.sent && <small className="sp-fb-ok">{tr("已记入自进化权重", "Recorded in evolution salience")}</small>}
      {fbState.error && <small className="sp-fb-err">{fbState.error}</small>}
    </div>
    <footer><button className="sp-link" onClick={() => preview.open(asset.id)}>{tr("检查配装", "Inspect Loadout")}</button>
      <button className="sp-primary" onClick={open}>{tr("查看与编辑", "Open & Edit")} <ArrowRight /></button></footer>
  </section>;
}
