import { useMemo, useState } from "react";
import { Button, Dialog, Input, Select, Tag, MessagePlugin, Popconfirm } from "tdesign-react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  DeleteIcon,
  RefreshIcon,
  SwapIcon,
} from "tdesign-icons-react";
import type { Agent, Asset, InjectionMode, LoadoutBinding, ResolveResult } from "@cinlan/knowledge-sdk";
import { useApp, useNavigate } from "../app/context.js";
import {
  AgentStatusTag,
  EmptyState,
  ErrorBlock,
  ReadonlyContent,
  useMemberNames,
  KV,
  LoadingState,
  PageHeader,
  SkipReasonTag,
  useAsync,
  toApiError,
} from "../app/ui.js";
import { formatBytes, formatNumber, formatTime, hostLabel, visibilityLabel } from "../lib/format.js";
import { diffMode, lineDiff } from "../lib/diff.js";
import { buildPath } from "../lib/router.js";
import { defaultBudget } from "../workflow.js";
import {
  addBinding,
  BUDGET_PRESETS,
  compareLoadouts,
  deliveryLabel,
  isDirty,
  move,
  removeBinding,
  sortByPriority,
  toSetRequest,
  updateBinding,
  type Budget,
  type BudgetPreset,
  type DraftBinding,
  type LoadoutSnapshot,
} from "../lib/loadout.js";
import type { ApiError } from "../lib/api.js";
import { tr } from "../lib/i18n.js";
import "./loadout.css";

type Row = LoadoutBinding & { asset: Asset | null; available: boolean };

interface SaveReceipt {
  preset: BudgetPreset;
  before: LoadoutSnapshot | null;
}

function pinError(error: ApiError) {
  const issues = error.data.issues;
  return Array.isArray(issues) && issues.some((issue) => typeof issue === "string" && issue.includes("pin_version"))
    ? tr("固定版本不可用。请选择已提交的版本号，或清空以跟随最新版本。", "Pinned version is unavailable. Enter a committed version number or leave blank to follow latest.") : undefined;
}

/** 已保存解析始终来自 resolve；主动试算时用同一预算重新取得对照组。 */
function useResolution(agentId: string | null, rows: Row[] | null, preset: BudgetPreset, trial: DraftBinding[] | null, compact: boolean) {
  const app = useApp();
  const state = useAsync(async (signal) => {
    if (!agentId || !rows) return null;
    const budget = BUDGET_PRESETS[preset];
    const extra = compact ? { compact: true } : {};
    const [saved, preview] = await Promise.all([
      app.call("loadout/resolve", { agent_id: agentId, ...budget, ...extra }, { signal }),
      trial ? app.call("loadout/preview", { ...toSetRequest(agentId, trial), ...budget, ...extra }, { signal })
        .then((result) => ({ result, error: null }), (cause: unknown) => ({ result: null, error: toApiError(cause) }))
        : null,
    ]);
    return { rows, preset, trial, compact, saved, preview };
  }, [agentId, rows, preset, trial, compact]);

  const current = state.data && state.data.rows === rows && state.data.preset === preset &&
    state.data.trial === trial && state.data.compact === compact && !state.loading && !state.error ? state.data : null;
  return {
    result: current?.saved ?? null, preview: current?.preview ?? null,
    error: state.error, loading: !state.error && !current, reload: state.reload,
  };
}

/** Agent 详情：配装表 + 预算预览；团队或身份切换时不复用草稿和试算。 */
export function AgentDetailPage({ agentId }: { agentId: string }) {
  const app = useApp();
  return <AgentDetail key={`${app.verification?.user.id}:${app.currentTeam}:${agentId}`} agentId={agentId} />;
}

function AgentDetail({ agentId }: { agentId: string }) {
  const app = useApp();
  const navigate = useNavigate();
  const [edits, setEdits] = useState<DraftBinding[] | null>(null);
  const [trial, setTrial] = useState<DraftBinding[] | null>(null);
  const [receipt, setReceipt] = useState<SaveReceipt | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [conflict, setConflict] = useState(false);
  const [preset, setPreset] = useState<BudgetPreset | undefined>(() => {
    const initial = app.route.query.get("preset");
    return initial && Object.hasOwn(BUDGET_PRESETS, initial) ? initial as BudgetPreset : undefined;
  });
  const [added, setAdded] = useState<Asset[]>([]);
  const [comparing, setComparing] = useState<{ id: string; pin: number } | null>(null);
  const [compact, setCompact] = useState(false);
  const [version, setVersion] = useState(0);

  const state = useAsync(async (signal) => {
    const [{ agent }, { bindings, revision }] = await Promise.all([
      app.call("agent/get", { agent_id: agentId }, { signal }),
      app.call("loadout/get", { agent_id: agentId }, { signal }),
    ]);
    return { agent, bindings, revision, version };
  }, [agentId, version]);

  const loaded = state.data?.version === version && !state.loading && !state.error ? state.data : null;
  const agent = loaded?.agent;
  const rows = loaded?.bindings;
  const saved = useMemo(() => sortByPriority((rows ?? []).map(({ asset_id, priority, injection_mode, pin_version }) =>
    ({ asset_id, priority, injection_mode, pin_version }))), [rows]);
  const draft = edits ?? saved;
  const dirty = isDirty(draft, saved);
  const budget = preset ?? defaultBudget(agent?.host ?? "");
  const resolution = useResolution(agent?.status === "active" ? agent.id : null, rows ?? null, budget, trial, compact);
  const membership = app.verification!.teams.find((entry) => entry.team_id === agent?.team_id);
  const canManage = membership?.role === "admin";
  const team = app.teams.find((entry) => entry.id === agent?.team_id);
  const people = useMemberNames(agent?.team_id);
  const active = agent?.status === "active";
  const owner = app.verification?.user.id === agent?.owner_user_id;
  const selectedAsset = app.route.query.get("asset");
  const back = <Button variant="text" onClick={() => navigate(buildPath({ name: "agents", query: {
    ...Object.fromEntries(app.route.query), team: membership?.team ?? app.currentTeam ?? undefined,
  } }))}>{tr("返回列表", "Back to Agents")}</Button>;

  const editDraft = (next: DraftBinding[] | null) => {
    setEdits(next);
    setTrial(null);
    setSaveError(null);
    setReceipt(null);
  };

  const refresh = (afterSave: SaveReceipt | null = null) => {
    editDraft(null);
    setConflict(false);
    setAdded([]);
    setReceipt(afterSave);
    setVersion((v) => v + 1);
  };

  const save = async () => {
    if (!dirty || saving || !loaded) return;
    setSaving(true);
    setSaveError(null);
    try {
      await app.call("loadout/set", { ...toSetRequest(agentId, draft), expected_revision: loaded.revision });
      MessagePlugin.success(tr("配装已保存", "Loadout saved"));
      refresh({ preset: budget, before: resolution.result && { bindings: saved, result: resolution.result } });
    } catch (cause) {
      const error = toApiError(cause);
      if (error.code === "VERSION_CONFLICT") setConflict(true);
      else setSaveError(error);
      setTrial(null);
    } finally {
      setSaving(false);
    }
  };

  const syncTemplate = async (mode: "add-missing" | "replace") => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await app.call("loadout/sync-template", { agent_id: agentId, mode });
      MessagePlugin.success(tr(`模板已同步：新增 ${res.applied} 条，移除 ${res.removed} 条`, `Template synced: +${res.applied} added, -${res.removed} removed`));
      refresh();
    } catch (cause) {
      setSaveError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  };

  const releaseManualToAuto = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await app.call("loadout/release-manual", { agent_id: agentId, include_pinned: false });
      const autoHint = res.auto_loadout ? tr(`，自动重排 ${res.auto_loadout.bound} 条`, `, auto-scheduled ${res.auto_loadout.bound} item(s)`) : "";
      const pinnedHint = res.kept_pinned > 0 ? tr(`（保留 ${res.kept_pinned} 条锁版本项）`, ` (kept ${res.kept_pinned} version-pinned)`) : "";
      MessagePlugin.success(tr(`已释放 ${res.released} 条手工绑定交由自动托管${pinnedHint}${autoHint}`, `Released ${res.released} manual slot(s) to Auto-Loadout${pinnedHint}${autoHint}`));
      refresh();
    } catch (cause) {
      setSaveError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  };

  if (state.error) return <>
    <PageHeader title={tr("Agent 配装", "Agent Loadout")} actions={back} />
    {receipt && <p role="status" className="ck-feedback">{tr("已保存，待刷新。请勿重复提交。", "Saved; awaiting refresh. Do not resubmit.")}</p>}
    {state.error.code === "FORBIDDEN" || state.error.code === "NOT_FOUND" ?
      <EmptyState title={tr("无法查看此 Agent", "Cannot access this Agent")} hint={tr("请核对链接和团队。只有 Agent 所有者或该团队管理员可查看配装和解析预览。", "Only the Agent owner or a Team Admin can inspect and edit this loadout.")} />
      : <ErrorBlock error={state.error} onRetry={state.reload} />}
  </>;
  if (!agent || !rows) return <LoadingState text={receipt ? tr("配装已保存，正在刷新…", "Loadout saved; refreshing…") : undefined} />;

  const assets = new Map(added.map((item) => [item.id, item]));
  for (const row of rows) if (row.asset) assets.set(row.asset_id, row.asset);
  const titles = new Map([...assets].map(([id, asset]) => [id, asset.title]));
  const manualUnpinnedCount = rows.filter((r) => r.source === "manual" && r.pin_version === null).length;
  const followLatest = (id: string) => {
    editDraft(updateBinding(draft, id, { pin_version: null }));
    setComparing(null);
  };

  return (
    <>
      <PageHeader
        title={`${agent.name}${agent.is_template ? tr(" · 模板", " · Template") : ""}`}
        description={
          <>
            {team?.title ?? membership?.team ?? agent.team_id} · {hostLabel(agent.host)} · {tr("所有者", "Owner")} {people.name(agent.owner_user_id)}
            {agent.status === "archived" ? (
              <Tag variant="light" theme="default" style={{ marginLeft: 8 }}>
                {tr("已归档", "Archived")}
              </Tag>
            ) : null}
          </>
        }
        actions={
          <>
            <Button variant="outline" disabled={dirty || saving} icon={<RefreshIcon />} onClick={() => refresh()}>
              {tr("刷新", "Refresh")}
            </Button>
            {back}
          </>
        }
      />

      {!active ? <EmptyState title={tr("此 Agent 已归档", "This Agent is archived")} hint={tr("此处不提供在用配装的编辑和解析预览。", "Loadout editing and live resolution previews are disabled for archived Agents.")} /> :
      <div className="ck-detail-grid ck-agent-grid">
        <section className="ck-panel ck-bindings">
          <div className="ck-panel-head">
            <h2 className="ck-panel-title">{tr("配装表", "Bindings")}</h2>
            <div className="ck-row-actions">
              {dirty ? (
                <>
                  <Button variant="outline" disabled={saving} onClick={() => conflict ? refresh() : editDraft(null)}>
                    {conflict ? tr("放弃并刷新", "Discard & Reload") : tr("放弃改动", "Discard")}
                  </Button>
                  <Button theme="primary" loading={saving} disabled={conflict} onClick={() => void save()}>
                    {tr("保存配装", "Save Loadout")}
                  </Button>
                </>
              ) : (
                <span className="ck-muted">{tr("无未保存改动", "All changes saved")}</span>
              )}
            </div>
          </div>
          <p className="ck-muted ck-small">{tr(`已保存 ${saved.length} 条固定绑定${dirty ? ` · 草稿 ${draft.length} 条` : ""}。解除绑定只影响此 Agent，不会归档原条目。`, `${saved.length} saved binding(s)${dirty ? ` · ${draft.length} in draft` : ""}. Unbinding affects only this Agent without archiving the asset.`)}</p>
          {!dirty && !agent.is_template && manualUnpinnedCount > 0 && (owner || canManage) && (
            <div className="ck-row-actions" style={{ marginBottom: 8 }}>
              <Popconfirm
                content={tr(`将释放 ${manualUnpinnedCount} 条未锁版本的手工绑定，并立刻由自动工作记忆引擎按显著性动态编排（模板绑定与锁版本项不受影响）。继续？`, `Release ${manualUnpinnedCount} unpinned manual binding(s) and let Auto-Loadout schedule slots dynamically by salience (template and version-pinned items stay untouched)?`)}
                onConfirm={() => void releaseManualToAuto()}
              >
                <Button size="small" variant="outline" loading={saving}>
                  {tr(`释放 ${manualUnpinnedCount} 条手工槽位交由自动托管`, `Release ${manualUnpinnedCount} manual slot(s) to Auto-Loadout`)}
                </Button>
              </Popconfirm>
            </div>
          )}
          {conflict && <p className="ck-feedback" role="alert">{tr("已保存的配装已被修改，未覆盖对方的更改。草稿仍在，请记录改动后放弃并刷新。", "This loadout was modified elsewhere; your changes were not overwritten. Note your edits, then discard and reload.")}</p>}
          {saveError && <>
            {dirty && <p className="ck-feedback" role="status">{tr("未确认保存成功，草稿已保留。", "Save did not complete; your draft is preserved.")}</p>}
            <ErrorBlock error={saveError} hint={pinError(saveError)} />
          </>}

          {draft.length === 0 ? (
            <EmptyState
              title={dirty ? tr("保存后将移除所有绑定", "Saving will clear all bindings") : tr("还没有绑定资产", "No bound assets yet")}
              hint={tr("通过共享不会自动绑定。选择资产后点击「加入」，再保存配装。", "Pick an asset below, click 'Add', and save the loadout.")}
            />
          ) : (
            <table className="ck-loadout" aria-label={tr("配装表", "Loadout bindings")}>
              <thead>
                <tr>
                  <th scope="col" style={{ width: 52 }}>
                    {tr("顺序", "Order")}
                  </th>
                  <th scope="col">{tr("资产", "Asset")}</th>
                  <th scope="col" style={{ width: 100 }}>
                    {tr("送法", "Mode")}
                  </th>
                  <th scope="col" style={{ width: 110 }}>
                    {tr("固定版本", "Pin Version")}
                  </th>
                  <th scope="col" style={{ width: 46 }}>
                  </th>
                </tr>
              </thead>
              <tbody>
                {draft.map((b, index) => {
                  const row = rows.find((r) => r.asset_id === b.asset_id);
                  const asset = assets.get(b.asset_id);
                  const pin = b.pin_version;
                  return (
                    <tr key={b.asset_id}>
                      <td>
                        <div className="ck-order">
                          <Button
                            variant="text"
                            size="small"
                            disabled={saving || index === 0}
                            aria-label={tr("上移", "Move up")}
                            icon={<ChevronUpIcon />}
                            onClick={() => editDraft(move(draft, b.asset_id, "up"))}
                          />
                          <Button
                            variant="text"
                            size="small"
                            disabled={saving || index === draft.length - 1}
                            aria-label={tr("下移", "Move down")}
                            icon={<ChevronDownIcon />}
                            onClick={() => editDraft(move(draft, b.asset_id, "down"))}
                          />
                        </div>
                      </td>
                      <td>
                        <div className="ck-loadout-title">
                          {asset?.title ?? tr("不可读条目", "Unreadable item")}
                          {row && !row.available ? (
                            <Tag variant="light" theme="warning">
                              {tr("不可用", "Unavailable")}
                            </Tag>
                          ) : null}
                          {row?.source === "template" ? <Tag variant="outline">{tr("模板", "Template")}</Tag> : null}
                          {row?.source === "auto" ? <Tag variant="light" theme="primary">{tr("自动", "Auto")}</Tag> : null}
                        </div>
                        <span className="ck-muted ck-small">{row ? tr("已绑定", "Saved") : tr("待保存 · 尚未绑定", "Unsaved")}
                          {asset && ` · ${asset.visibility === "team" ? tr("团队可读", "Team") : visibilityLabel(asset.visibility)} · ${tr("最新", "Latest")} v${asset.current_version}`}
                        </span>
                        {asset && pin !== null && pin !== asset.current_version && (
                          <div className="ck-pin-change">
                            <span>{tr(`固定 v${pin} ≠ 最新 v${asset.current_version}`, `Pinned v${pin} ≠ Latest v${asset.current_version}`)}</span>
                            {pin < asset.current_version && <Button variant="text" size="small" disabled={saving}
                              onClick={() => setComparing({ id: asset.id, pin })}>{tr("比较版本", "Diff")}</Button>}
                            <Button variant="text" size="small" disabled={saving} onClick={() => followLatest(asset.id)}>{tr("跟随最新", "Follow Latest")}</Button>
                          </div>
                        )}
                      </td>
                      <td>
                        <Select
                          size="small"
                          disabled={saving}
                          value={b.injection_mode}
                          options={[
                            { label: tr("注入", "Inject"), value: "inject" },
                            { label: tr("工具", "Catalog"), value: "tool" },
                          ]}
                          onChange={(value) => editDraft(updateBinding(draft, b.asset_id, { injection_mode: value as InjectionMode }))}
                        />
                      </td>
                      <td>
                        <Input
                          size="small"
                          disabled={saving || !asset}
                          value={pin === null ? "" : String(pin)}
                          placeholder={tr("跟随最新", "Latest")}
                          onChange={(value) => {
                            const trimmed = value.trim();
                            const next = trimmed === "" ? null : Number(trimmed);
                            if (next !== null && (!Number.isSafeInteger(next) || next <= 0)) return;
                            editDraft(updateBinding(draft, b.asset_id, { pin_version: next }));
                          }}
                        />
                      </td>
                      <td>
                        <Button
                          variant="text"
                          size="small"
                          disabled={saving}
                          aria-label={tr("移除", "Remove")}
                          icon={<DeleteIcon />}
                          onClick={() => editDraft(removeBinding(draft, b.asset_id))}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {membership && <AddAsset key={selectedAsset ?? "all"} draft={draft} agent={agent} disabled={saving}
            selected={selectedAsset} onAdd={(asset) => {
              setAdded((items) => [...items.filter((item) => item.id !== asset.id), asset]);
              editDraft(addBinding(draft, { asset_id: asset.id, injection_mode: "inject", pin_version: null }));
            }} />}
          <p className="ck-muted ck-small">{tr("注入：优先提供正文或技能摘要。工具：主动选择仅目录，按需打开。未绑定的可读资产仍可按需检索。", "Inject: delivers full body or skill summary upfront. Catalog: delivers title+summary only for on-demand open. Unbound readable assets remain searchable.")}</p>
          {comparing && <VersionComparison {...comparing} onClose={() => setComparing(null)} onFollow={() => followLatest(comparing.id)} />}
        </section>

        <ResolvePreview preset={budget} onPreset={(value) => { setTrial(null); setPreset(value); }}
          compact={compact} onCompact={setCompact}
          dirty={dirty} owner={owner} disabled={saving || conflict} titles={titles} receipt={receipt}
          draft={draft} saved={saved} state={resolution} onTrial={() => setTrial([...draft])} />

        <section className="ck-agent-info">
          <details className="ck-options">
            <summary>{tr("Agent 信息", "Agent Metadata")}</summary>
            <KV label={tr("宿主", "Host")}>{hostLabel(agent.host)}</KV>
            {agent.client_version && <KV label={tr("客户端版本", "Client Version")}>v{agent.client_version}</KV>}
            {agent.last_digest && <KV label={tr("最近配装摘要", "Last Digest")}><code>{agent.last_digest}</code></KV>}
            <KV label={tr("拥有者", "Owner")}>{people.name(agent.owner_user_id)}</KV>
            <KV label={tr("最近出现", "Last Seen")}>{formatTime(agent.last_seen_at)}</KV>
            <KV label={tr("创建时间", "Created")}>{formatTime(agent.created_at)}</KV>
            <KV label={tr("状态", "Status")}><AgentStatusTag status={agent.status} /></KV>
            <KV label={tr("深链", "Permalink")}>{buildPath({ name: "agent", id: agent.id })}</KV>
          </details>
          {!dirty && canManage && membership && <TemplatePanel agent={agent} team={membership.team} onChanged={() => { app.reloadTeams(); refresh(); }} />}
          {canManage && team?.template_agent_id && team.template_agent_id !== agent.id && !dirty ? (
            <div className="ck-section">
              <h3 className="ck-section-title">{tr("模板下发", "Template Sync")}</h3>
              <p className="ck-muted">{tr("把团队的默认模板配装同步到这个 Agent；手工添加的绑定不会被 replace 删掉。", "Apply the team's default template bindings to this Agent; manual bindings are preserved.")}</p>
              <div className="ck-row-actions">
                <Popconfirm
                  content={tr("只补这个 Agent 没有的绑定（add-missing），不影响现有行。继续？", "Add only missing template bindings without altering existing rows?")}
                  onConfirm={() => void syncTemplate("add-missing")}
                >
                  <Button variant="outline" loading={saving}>
                    {tr("同步模板（补齐）", "Sync Template (Add Missing)")}
                  </Button>
                </Popconfirm>
                <Popconfirm
                  content={tr("先删掉这个 Agent 上来源为模板的绑定，再整份拷贝（replace）。手工绑定保留。继续？", "Replace template-sourced bindings with the team default while preserving manual items?")}
                  onConfirm={() => void syncTemplate("replace")}
                >
                  <Button variant="outline" loading={saving}>
                    {tr("同步模板（整份替换）", "Sync Template (Replace)")}
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ) : null}
          {!dirty && (owner || canManage) ? (
            <div className="ck-section">
              <h3 className="ck-section-title">{tr("归档", "Archive")}</h3>
              <Popconfirm content={tr("归档后不再出现在默认清单中。继续？", "Archived Agents are hidden from the active list. Continue?")} onConfirm={() => void archive()}>
                <Button variant="outline" theme="danger" loading={saving}>
                  {tr("归档这个 Agent", "Archive Agent")}
                </Button>
              </Popconfirm>
            </div>
          ) : null}

        </section>
      </div>}
    </>
  );

  async function archive() {
    setSaving(true);
    setSaveError(null);
    try {
      await app.call("agent/archive", { agent_id: agentId });
      MessagePlugin.success(tr("已归档", "Agent archived"));
      refresh();
    } catch (cause) {
      setSaveError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  }
}

function AddAsset(props: {
  draft: DraftBinding[];
  agent: Agent;
  disabled: boolean;
  selected: string | null;
  onAdd(asset: Asset): void;
}) {
  const app = useApp();
  const [picked, setPicked] = useState(props.selected);
  const [query, setQuery] = useState("");
  const state = useAsync(
    async (signal) => {
      const filters = { team_id: props.agent.team_id, check_binding_for: props.agent.id, limit: 100, status: "active" } as const;
      const page = await app.call("asset/list", { ...filters, query: query || undefined }, { signal });
      if (!query && page.next_cursor && props.selected && !page.items.some((asset) => asset.id === props.selected)) {
        const target = await app.call("asset/list", { ...filters, query: props.selected }, { signal });
        const match = target.items.find((asset) => asset.id === props.selected);
        if (match) page.items.unshift(match);
      }
      return page;
    },
    [props.agent.team_id, props.agent.id, props.selected, query],
  );

  const bound = new Set(props.draft.map((entry) => entry.asset_id));
  const candidates = (state.data?.items ?? []).filter((asset) => asset.bindable && !bound.has(asset.id));
  const options = candidates.map((asset) => ({ label: `${asset.title} (${asset.type})`, value: asset.id }));
  const selected = candidates.find((asset) => asset.id === picked);
  const unavailable = !state.loading && !query && picked && !selected && !bound.has(picked);

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">{tr("添加资产", "Add Asset")}</h3>
      {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
      {!state.data && state.loading && <LoadingState />}
      {!state.error && unavailable && <p className="ck-feedback">{tr("目标条目不可添加。请核对团队、状态和 Agent 的读取范围。", "Target asset cannot be bound; verify team, active status, and Agent read permissions.")}</p>}
      {state.data && (options.length || query || state.data.next_cursor || state.loading ? <>
        <div className="ck-row-actions">
          <Select
            disabled={props.disabled}
            value={selected?.id ?? ""}
            options={options}
            placeholder={tr("选一条资产", "Select an asset to bind")}
            filterable
            clearable
            loading={state.loading}
            onSearch={(value) => setQuery(value.trim().slice(0, 200))}
            onChange={(value) => setPicked(typeof value === "string" ? value : null)}
            style={{ flex: "1 1 180px", minWidth: 0 }}
          />
          <Button
            variant="outline"
            icon={<SwapIcon />}
            disabled={props.disabled || !selected || state.loading || !!state.error}
            onClick={() => {
              if (!selected) return;
              props.onAdd(selected);
              setPicked(null);
              setQuery("");
            }}
          >
            {tr("加入", "Add")}
          </Button>
        </div>
        <p className="ck-muted">{tr("只列本团队中当前可绑定的生效资产。", "Lists active bindable assets in this team.")} {state.data.next_cursor && tr("匹配项较多，请输入标题或 ID 缩小范围。", "Type a title or ID to narrow down results.")}</p>
      </> : !state.error && <p className="ck-muted">{tr("没有其他可添加的生效资产。", "No additional bindable active assets.")}</p>)}
    </div>
  );
}

function TemplatePanel(props: { agent: Agent; team: string; onChanged(): void }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const setDefault = async () => {
    setBusy(true);
    setError(null);
    try {
      await app.call("agent/set-default-template", { team: props.team, agent_id: props.agent.id });
      MessagePlugin.success(tr("已设为团队默认模板", "Set as default team template"));
      props.onChanged();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const toggleTemplate = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await app.call("agent/update", { agent_id: props.agent.id, is_template: value });
      props.onChanged();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">{tr("模板", "Template")}</h3>
      {error ? <ErrorBlock error={error} /> : null}
      <p className="ck-muted">{tr("设为团队默认后，首次通过宿主接入的新 Agent 才会复制这份配装。", "When set as team default, newly connected Agents automatically inherit this loadout.")}</p>
      <div className="ck-row-actions">
        <Button variant="outline" loading={busy} onClick={() => void toggleTemplate(!props.agent.is_template)}>
          {props.agent.is_template ? tr("取消模板标记", "Unmark Template") : tr("标记为模板", "Mark as Template")}
        </Button>
        {props.agent.is_template ? (
          <Button theme="primary" variant="outline" loading={busy} onClick={() => void setDefault()}>
            {tr("设为团队默认", "Set as Team Default")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function VersionComparison(props: { id: string; pin: number; onClose(): void; onFollow(): void }) {
  const app = useApp();
  const state = useAsync(async (signal) => {
    const [fixed, latest] = await Promise.all([
      app.call("asset/get", { asset_id: props.id, version: props.pin }, { signal }),
      app.call("asset/get", { asset_id: props.id }, { signal }),
    ]);
    if (fixed.version.state !== "committed" || latest.version.state !== "committed") {
      throw new Error(tr("只能比较已提交的版本", "Only committed versions can be compared"));
    }
    return { fixed: fixed.version, latest: latest.version };
  }, [props.id, props.pin]);
  const data = state.data;
  return (
    <Dialog visible width="min(760px, calc(100vw - 24px))" header={tr("比较版本", "Compare Versions")} onClose={props.onClose}
      footer={<div className="ck-row-actions">
        <Button variant="outline" onClick={props.onClose}>{tr("保留固定版", "Keep Pinned")}</Button>
        <Button theme="primary" disabled={!data || state.loading || !!state.error} onClick={props.onFollow}>{tr("跟随最新", "Follow Latest")}</Button>
      </div>}>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : data && (
        <div className="ck-version-compare">
          <div className="ck-version-pair">
            {[data.fixed, data.latest].map((version, index) => (
              <section key={index}>
                <strong>{index === 0 ? tr("固定", "Pinned") : tr("最新", "Latest")} v{version.version} · {version.title}</strong>
                <p>{version.summary || tr("无摘要", "No summary")}</p>
                <span className="ck-muted ck-small">{formatTime(version.created_at)} · {version.change_note || tr("无变更说明", "No change note")}</span>
              </section>
            ))}
          </div>
          {data.fixed.content === data.latest.content ? <p>{tr("两个版本的正文相同。", "Both versions have identical content.")}</p>
            : diffMode(data.fixed.content, data.latest.content) === "side-by-side" ? (
              <div className="ck-version-pair">
                <ReadonlyContent text={data.fixed.content} />
                <ReadonlyContent text={data.latest.content} />
              </div>
            ) : (
              <div className="ck-diff" aria-label={tr("正文差异", "Content diff")}>
                {lineDiff(data.fixed.content, data.latest.content).map((row, i) => (
                  <div key={i} className={`ck-diff-row ck-diff-${row.kind}`}>
                    <span className="ck-diff-no">{row.oldNo}</span><span className="ck-diff-no">{row.newNo}</span>
                    <span className="ck-diff-text">{row.kind === "add" ? "+ " : row.kind === "del" ? "− " : "  "}{row.text}</span>
                  </div>
                ))}
              </div>
            )}
          <p className="ck-muted">{tr("跟随最新只改动草稿。保存配装后，新会话才会按新的版本规则解析。", "Following latest updates your draft; save the loadout to apply to new sessions.")}</p>
        </div>
      )}
    </Dialog>
  );
}

function Changes(props: {
  before: LoadoutSnapshot;
  after: LoadoutSnapshot;
  titles: Map<string, string>;
  saved?: boolean;
}) {
  const { changes, newlySkipped, chars, bytes } = compareLoadouts(props.before, props.after);
  const signed = (n: number) => `${n > 0 ? "+" : ""}${formatNumber(n)}`;
  const before = props.saved ? tr("保存前", "Before") : tr("已保存", "Saved");
  const after = props.saved ? tr("保存后", "After") : tr("草稿", "Draft");
  return (
    <section className="ck-loadout-changes">
      <div role="status">
        <strong>{props.saved ? tr("保存后差异", "Post-Save Diff") : tr("草稿试算 · 未保存", "Draft Simulation · Unsaved")}</strong>
        <p>{tr(`${changes.length} 条变化 · ${newlySkipped} 条新增跳过`, `${changes.length} change(s) · ${newlySkipped} newly skipped`)}</p>
        <span className="ck-small">{formatNumber(props.before.result.chars)} → {formatNumber(props.after.result.chars)} {tr("字符", "chars")}
          {" "}({signed(chars)}) · {signed(bytes)} {tr("字节", "bytes")}</span>
      </div>
      {changes.length > 0 && <ul aria-label={tr(`${before}与${after}逐项差异`, `${before} vs ${after} diff`)}>
        {changes.map((change) => (
          <li key={change.asset_id}>
            <strong>{change.title ?? props.titles.get(change.asset_id) ?? change.asset_id}</strong>
            <div className="ck-muted">{before}: {change.before}</div>
            <div>{after}: {change.after}</div>
          </li>
        ))}
      </ul>}
    </section>
  );
}

function ResolvePreview(props: {
  state: ReturnType<typeof useResolution>;
  saved: DraftBinding[];
  draft: DraftBinding[];
  disabled: boolean;
  receipt: SaveReceipt | null;
  onTrial(): void;
  preset: BudgetPreset;
  onPreset(preset: BudgetPreset): void;
  compact: boolean;
  onCompact(value: boolean): void;
  dirty: boolean;
  titles: Map<string, string>;
  owner: boolean;
}) {
  const budget: Budget = BUDGET_PRESETS[props.preset];
  const labels = {
    full: tr("完整指令", "Full Instructions"),
    hook: tr("会话钩子", "SessionStart Hook"),
    tool: tr("工具读档", "Tool Read"),
    brief: tr("小预算模拟", "Brief Budget"),
  };
  const { state, receipt, titles } = props;
  const { result, preview } = state;
  const common = { owner: props.owner, titles, budget };

  return (
    <section className="ck-panel ck-preview">
      <h2 className="ck-panel-title">{tr("预算预览 · 服务端解析", "Budget Preview · Server Resolution")}</h2>
      <p className="ck-muted">{props.owner ? tr("按目标 Agent 的读取权限和预算解析。", "Resolved using this Agent's read permissions and budget.") : tr("管理员仅能预览双方均可读的条目，实际配装可能不同。", "Admins preview mutually readable items only; owner's live resolution may include private items.")}
        {" "}{tr("解析不代表宿主已读取或模型已回复。", "Verify actual host delivery via knowledge_status.")}</p>
      <Select
        disabled={props.disabled}
        value={props.preset}
        options={(Object.keys(BUDGET_PRESETS) as BudgetPreset[]).map((key) => ({
          label: `${labels[key]} · ${formatNumber(BUDGET_PRESETS[key].budget_chars)} ${tr("字符", "chars")}`,
          value: key,
        }))}
        onChange={(value) => {
          if (typeof value === "string") props.onPreset(value as BudgetPreset);
        }}
        style={{ width: "100%" }}
      />
      <label className="ck-check" style={{ marginTop: 8, fontSize: 12, color: "var(--ck-muted)" }}>
        <input type="checkbox" disabled={props.disabled} checked={props.compact} onChange={(e) => props.onCompact(e.target.checked)} />
        <span>{tr("分层摘要压缩（与真实 MCP/Hook 投递一致，超预算优先压缩注入）", "Tiered compaction (matches live MCP/Hook delivery; summarizes overflow instead of dropping)")}</span>
      </label>
      {props.dirty && <div className="ck-loadout-trial">
        <p className="ck-small" role="status">{tr("有未保存改动。下方基准仍是上次保存的绑定。试算不会保存或写入用量。", "Unsaved edits exist. Simulate draft below without saving or recording usage.")}</p>
        <Button variant="outline" disabled={props.disabled || state.loading} onClick={props.onTrial}>
          {preview?.result ? tr("重新试算", "Re-simulate") : tr("试算草稿", "Simulate Draft")}
        </Button>
      </div>}
      {receipt && <p role="status" className={state.error ? "ck-feedback" : "ck-muted"}>
        {state.error ? tr("已保存，待刷新。请重试解析，无需再次保存。", "Saved; retry preview resolution.")
          : state.loading ? tr("配装已保存，正在刷新…", "Loadout saved; refreshing…") : tr("配装已保存。下次新会话或重新连接时生效。", "Loadout saved. Takes effect on next session start.")}
      </p>}
      {state.loading && <LoadingState text={tr("计算中…", "Resolving…")} />}
      {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
      {preview?.error && <>
        <p className="ck-feedback">{tr("试算失败，草稿已保留。下方只显示已保存的解析。", "Simulation failed; draft preserved. Showing saved resolution below.")}</p>
        <ErrorBlock error={preview.error} hint={pinError(preview.error)} onRetry={state.reload} />
      </>}
      {result && <>
        {preview?.result && <>
          <Changes before={{ bindings: props.saved, result }} after={{ bindings: props.draft, result: preview.result }} titles={titles} />
          <details className="ck-options">
            <summary>{tr("查看草稿试算明细", "View Draft Simulation Details")}</summary>
            <ResolvedList {...common} result={preview.result} />
          </details>
        </>}
        {receipt?.before && receipt.preset === props.preset && (
          <Changes before={receipt.before} after={{ bindings: props.saved, result }} titles={titles} saved />
        )}
        <h3 className="ck-subtitle">{tr("已保存 · 本次解析", "Saved · Active Resolution")}</h3>
        <ResolvedList {...common} result={result} />
      </>}
      <h3 className="ck-subtitle">{tr("如何在宿主实测", "Live Host Verification")}</h3>
      <p className="ck-muted">{tr("请所有者开启新会话，用 ", "Start a fresh session and call ")}<code>knowledge_status</code>{tr(" 核对来源 ID、版本与投递方式，再询问约定。目录项需按需打开，未绑定项需按需检索。", " to inspect delivered asset IDs, versions, and modes. Catalog items open via knowledge_open.")}</p>
    </section>
  );
}

function ResolvedList(props: { result: ResolveResult; budget: Budget; titles: Map<string, string>; owner: boolean }) {
  const { result, budget } = props;
  return (
    <>
      <div className="ck-loadout-meter">
        <span>{formatNumber(result.chars)} / {formatNumber(budget.budget_chars)} {tr("字符", "chars")}</span>
        <span>{formatBytes(result.bytes)}{budget.max_bytes && ` / ${formatBytes(budget.max_bytes)}`}</span>
        <progress value={result.chars} max={budget.budget_chars} aria-label={tr("字符预算占用", "Character budget usage")} />
        <span>
          {tr(
            `纳入 ${result.items.length} 条${result.compacted ? ` · 其中 ${result.compacted} 条分层压缩` : ""} · 其中 ${result.downgraded} 条受限降级 · 跳过 ${result.skipped.length} 条`,
            `Included ${result.items.length}${result.compacted ? ` · ${result.compacted} compacted` : ""} · ${result.downgraded} downgraded · ${result.skipped.length} skipped`,
          )}
        </span>
      </div>
      {result.items.length === 0 ? <p>{tr("本次解析未包含可用条目。", "No items included in this resolution.")}</p> : (
        <ul className="ck-resolved">
          {result.items.map((item) => (
            <li key={item.asset_id}>
              <Tag theme={item.downgraded ? "warning" : item.compacted ? "primary" : item.mode === "tool" ? "primary" : "success"} variant="light">
                {item.compacted ? tr("压缩注入", "Compacted Inject") : deliveryLabel(item)}
              </Tag>
              <span className="ck-muted ck-small">v{item.version} · {formatNumber(item.chars)} {tr("字符", "chars")}</span>
              <div>{item.title}</div>
            </li>
          ))}
        </ul>
      )}
      {result.skipped.length > 0 ? (
        <>
          <h4 className="ck-subtitle">{tr("被跳过", "Skipped")}</h4>
          <ul className="ck-skipped">
            {result.skipped.map((item) => (
              <li key={item.asset_id}>
                <span className="ck-muted">{item.reason === "no_access" ? tr("不可读条目", "Unreadable item") : props.titles.get(item.asset_id) ?? item.asset_id}</span> <SkipReasonTag reason={item.reason} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {result.skills.length > 0 ? (
        <>
          <h4 className="ck-subtitle">{tr("待物化技能（不代表已安装）", "Materialized Skills Manifest")}</h4>
          <p className="ck-small">{result.skills.map((s) => `${s.name} v${s.version}`).join(tr("、", ", "))}</p>
        </>
      ) : null}
      <p className="ck-muted ck-small">
        {formatTime(result.generated_at)} · {result.digest.slice(0, 12)}…
      </p>
      {props.owner && result.text && result.items.length > 0 && <details className="ck-options">
        <summary>{tr("查看服务端解析原文", "View Raw Rendered Instructions")}</summary><ReadonlyContent text={result.text} />
      </details>}
    </>
  );
}
