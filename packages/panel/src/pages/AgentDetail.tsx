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
import "./loadout.css";

type Row = LoadoutBinding & { asset: Asset | null; available: boolean };

interface SaveReceipt {
  preset: BudgetPreset;
  before: LoadoutSnapshot | null;
}

function pinError(error: ApiError) {
  const issues = error.data.issues;
  return Array.isArray(issues) && issues.some((issue) => typeof issue === "string" && issue.includes("pin_version"))
    ? "固定版本不可用。请选择已提交的版本号，或清空以跟随最新版本。" : undefined;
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

  // useAsync 在依赖切换时会短暂保留上次数据；旧草稿、旧预算和刷新前的回包都不可复用。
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
  } }))}>返回列表</Button>;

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
      MessagePlugin.success("配装已保存");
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
      MessagePlugin.success(`模板已同步：新增 ${res.applied} 条，移除 ${res.removed} 条`);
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
      const autoHint = res.auto_loadout ? `，自动重排 ${res.auto_loadout.bound} 条` : "";
      const pinnedHint = res.kept_pinned > 0 ? `（保留 ${res.kept_pinned} 条锁版本项）` : "";
      MessagePlugin.success(`已释放 ${res.released} 条手工绑定交由自动托管${pinnedHint}${autoHint}`);
      refresh();
    } catch (cause) {
      setSaveError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  };

  if (state.error) return <>
    <PageHeader title="Agent 配装" actions={back} />
    {receipt && <p role="status" className="ck-feedback">已保存，待刷新。请勿重复提交。</p>}
    {state.error.code === "FORBIDDEN" || state.error.code === "NOT_FOUND" ?
      <EmptyState title="无法查看此 Agent" hint="请核对链接和团队。只有 Agent 所有者或该团队管理员可查看配装和解析预览。" />
      : <ErrorBlock error={state.error} onRetry={state.reload} />}
  </>;
  if (!agent || !rows) return <LoadingState text={receipt ? "配装已保存，正在刷新…" : undefined} />;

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
        title={`${agent.name}${agent.is_template ? " · 模板" : ""}`}
        description={
          <>
            {team?.title ?? membership?.team ?? agent.team_id} · {hostLabel(agent.host)} · 所有者 {people.name(agent.owner_user_id)}
            {agent.status === "archived" ? (
              <Tag variant="light" theme="default" style={{ marginLeft: 8 }}>
                已归档
              </Tag>
            ) : null}
          </>
        }
        actions={
          <>
            <Button variant="outline" disabled={dirty || saving} icon={<RefreshIcon />} onClick={() => refresh()}>
              刷新
            </Button>
            {back}
          </>
        }
      />

      {!active ? <EmptyState title="此 Agent 已归档" hint="此处不提供在用配装的编辑和解析预览。" /> :
      <div className="ck-detail-grid ck-agent-grid">
        <section className="ck-panel ck-bindings">
          <div className="ck-panel-head">
            <h2 className="ck-panel-title">配装表</h2>
            <div className="ck-row-actions">
              {dirty ? (
                <>
                  <Button variant="outline" disabled={saving} onClick={() => conflict ? refresh() : editDraft(null)}>
                    {conflict ? "放弃并刷新" : "放弃改动"}
                  </Button>
                  <Button theme="primary" loading={saving} disabled={conflict} onClick={() => void save()}>
                    保存配装
                  </Button>
                </>
              ) : (
                <span className="ck-muted">无未保存改动</span>
              )}
            </div>
          </div>
          <p className="ck-muted ck-small">已保存 {saved.length} 条固定绑定{dirty && ` · 草稿 ${draft.length} 条`}。解除绑定只影响此 Agent，不会归档原条目。</p>
          {!dirty && !agent.is_template && manualUnpinnedCount > 0 && (owner || canManage) && (
            <div className="ck-row-actions" style={{ marginBottom: 8 }}>
              <Popconfirm
                content={`将释放 ${manualUnpinnedCount} 条未锁版本的手工绑定，并立刻由自动工作记忆引擎按显著性动态编排（模板绑定与锁版本项不受影响）。继续？`}
                onConfirm={() => void releaseManualToAuto()}
              >
                <Button size="small" variant="outline" loading={saving}>
                  释放 {manualUnpinnedCount} 条手工槽位交由自动托管
                </Button>
              </Popconfirm>
            </div>
          )}
          {conflict && <p className="ck-feedback" role="alert">已保存的配装已被修改，未覆盖对方的更改。草稿仍在，请记录改动后放弃并刷新。</p>}
          {saveError && <>
            {dirty && <p className="ck-feedback" role="status">未确认保存成功，草稿已保留。</p>}
            <ErrorBlock error={saveError} hint={pinError(saveError)} />
          </>}

          {draft.length === 0 ? (
            <EmptyState
              title={dirty ? "保存后将移除所有绑定" : "还没有绑定资产"}
              hint="通过共享不会自动绑定。选择资产后点击「加入」，再保存配装。"
            />
          ) : (
            <table className="ck-loadout" aria-label="配装表">
              <thead>
                <tr>
                  <th scope="col" style={{ width: 52 }}>
                    顺序
                  </th>
                  <th scope="col">资产</th>
                  <th scope="col" style={{ width: 90 }}>
                    送法
                  </th>
                  <th scope="col" style={{ width: 104 }}>
                    固定版本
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
                            aria-label="上移"
                            icon={<ChevronUpIcon />}
                            onClick={() => editDraft(move(draft, b.asset_id, "up"))}
                          />
                          <Button
                            variant="text"
                            size="small"
                            disabled={saving || index === draft.length - 1}
                            aria-label="下移"
                            icon={<ChevronDownIcon />}
                            onClick={() => editDraft(move(draft, b.asset_id, "down"))}
                          />
                        </div>
                      </td>
                      <td>
                        <div className="ck-loadout-title">
                          {asset?.title ?? "不可读条目"}
                          {row && !row.available ? (
                            <Tag variant="light" theme="warning">
                              不可用
                            </Tag>
                          ) : null}
                          {row?.source === "template" ? <Tag variant="outline">模板</Tag> : null}
                          {row?.source === "auto" ? <Tag variant="light" theme="primary">自动</Tag> : null}
                        </div>
                        <span className="ck-muted ck-small">{row ? "已绑定" : "待保存 · 尚未绑定"}
                          {asset && ` · ${asset.visibility === "team" ? "团队可读" : visibilityLabel(asset.visibility)} · 最新 v${asset.current_version}`}
                        </span>
                        {asset && pin !== null && pin !== asset.current_version && (
                          <div className="ck-pin-change">
                            <span>固定 v{pin} ≠ 最新 v{asset.current_version}</span>
                            {pin < asset.current_version && <Button variant="text" size="small" disabled={saving}
                              onClick={() => setComparing({ id: asset.id, pin })}>比较版本</Button>}
                            <Button variant="text" size="small" disabled={saving} onClick={() => followLatest(asset.id)}>跟随最新</Button>
                          </div>
                        )}
                      </td>
                      <td>
                        <Select
                          size="small"
                          disabled={saving}
                          value={b.injection_mode}
                          options={[
                            { label: "注入", value: "inject" },
                            { label: "工具", value: "tool" },
                          ]}
                          onChange={(value) => editDraft(updateBinding(draft, b.asset_id, { injection_mode: value as InjectionMode }))}
                        />
                      </td>
                      <td>
                        <Input
                          size="small"
                          disabled={saving || !asset}
                          value={pin === null ? "" : String(pin)}
                          placeholder="跟随最新"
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
                          aria-label="移除"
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
          <p className="ck-muted ck-small">注入：优先提供正文或技能摘要。工具：主动选择仅目录，按需打开。未绑定的可读资产仍可按需检索。</p>
          {comparing && <VersionComparison {...comparing} onClose={() => setComparing(null)} onFollow={() => followLatest(comparing.id)} />}
        </section>

        <ResolvePreview preset={budget} onPreset={(value) => { setTrial(null); setPreset(value); }}
          compact={compact} onCompact={setCompact}
          dirty={dirty} owner={owner} disabled={saving || conflict} titles={titles} receipt={receipt}
          draft={draft} saved={saved} state={resolution} onTrial={() => setTrial([...draft])} />

        <section className="ck-agent-info">
          <details className="ck-options">
            <summary>Agent 信息</summary>
            <KV label="宿主">{hostLabel(agent.host)}</KV>
            {agent.client_version && <KV label="客户端版本">v{agent.client_version}</KV>}
            {agent.last_digest && <KV label="最近配装摘要"><code>{agent.last_digest}</code></KV>}
            <KV label="拥有者">{people.name(agent.owner_user_id)}</KV>
            <KV label="最近出现">{formatTime(agent.last_seen_at)}</KV>
            <KV label="创建时间">{formatTime(agent.created_at)}</KV>
            <KV label="状态"><AgentStatusTag status={agent.status} /></KV>
            <KV label="深链">{buildPath({ name: "agent", id: agent.id })}</KV>
          </details>
          {!dirty && canManage && membership && <TemplatePanel agent={agent} team={membership.team} onChanged={() => { app.reloadTeams(); refresh(); }} />}
          {canManage && team?.template_agent_id && team.template_agent_id !== agent.id && !dirty ? (
            <div className="ck-section">
              <h3 className="ck-section-title">模板下发</h3>
              <p className="ck-muted">把团队的默认模板配装同步到这个 Agent；手工添加的绑定不会被 replace 删掉。</p>
              <div className="ck-row-actions">
                <Popconfirm
                  content="只补这个 Agent 没有的绑定（add-missing），不影响现有行。继续？"
                  onConfirm={() => void syncTemplate("add-missing")}
                >
                  <Button variant="outline" loading={saving}>
                    同步模板（补齐）
                  </Button>
                </Popconfirm>
                <Popconfirm
                  content="先删掉这个 Agent 上来源为模板的绑定，再整份拷贝（replace）。手工绑定保留。继续？"
                  onConfirm={() => void syncTemplate("replace")}
                >
                  <Button variant="outline" loading={saving}>
                    同步模板（整份替换）
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ) : null}
          {!dirty && (owner || canManage) ? (
            <div className="ck-section">
              <h3 className="ck-section-title">归档</h3>
              <Popconfirm content="归档后不再出现在默认清单中。继续？" onConfirm={() => void archive()}>
                <Button variant="outline" theme="danger" loading={saving}>
                  归档这个 Agent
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
      MessagePlugin.success("已归档");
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
  const options = candidates.map((asset) => ({ label: `${asset.title}（${asset.type}）`, value: asset.id }));
  const selected = candidates.find((asset) => asset.id === picked);
  const unavailable = !state.loading && !query && picked && !selected && !bound.has(picked);

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">添加资产</h3>
      {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
      {!state.data && state.loading && <LoadingState />}
      {!state.error && unavailable && <p className="ck-feedback">目标条目不可添加。请核对团队、状态和 Agent 的读取范围。</p>}
      {state.data && (options.length || query || state.data.next_cursor || state.loading ? <>
        <div className="ck-row-actions">
          <Select
            disabled={props.disabled}
            value={selected?.id ?? ""}
            options={options}
            placeholder="选一条资产"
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
            加入
          </Button>
        </div>
        <p className="ck-muted">只列本团队中当前可绑定的生效资产。{state.data.next_cursor && "匹配项较多，请输入标题或 ID 缩小范围。"}</p>
      </> : !state.error && <p className="ck-muted">没有其他可添加的生效资产。</p>)}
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
      MessagePlugin.success("已设为团队默认模板");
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
      <h3 className="ck-section-title">模板</h3>
      {error ? <ErrorBlock error={error} /> : null}
      <p className="ck-muted">设为团队默认后，首次通过宿主接入的新 Agent 才会复制这份配装。</p>
      <div className="ck-row-actions">
        <Button variant="outline" loading={busy} onClick={() => void toggleTemplate(!props.agent.is_template)}>
          {props.agent.is_template ? "取消模板标记" : "标记为模板"}
        </Button>
        {props.agent.is_template ? (
          <Button theme="primary" variant="outline" loading={busy} onClick={() => void setDefault()}>
            设为团队默认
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
      throw new Error("只能比较已提交的版本");
    }
    return { fixed: fixed.version, latest: latest.version };
  }, [props.id, props.pin]);
  const data = state.data;
  return (
    <Dialog visible width="min(760px, calc(100vw - 24px))" header="比较版本" onClose={props.onClose}
      footer={<div className="ck-row-actions">
        <Button variant="outline" onClick={props.onClose}>保留固定版</Button>
        <Button theme="primary" disabled={!data || state.loading || !!state.error} onClick={props.onFollow}>跟随最新</Button>
      </div>}>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : data && (
        <div className="ck-version-compare">
          <div className="ck-version-pair">
            {[data.fixed, data.latest].map((version, index) => (
              <section key={index}>
                <strong>{index === 0 ? "固定" : "最新"} v{version.version} · {version.title}</strong>
                <p>{version.summary || "无摘要"}</p>
                <span className="ck-muted ck-small">{formatTime(version.created_at)} · {version.change_note || "无变更说明"}</span>
              </section>
            ))}
          </div>
          {data.fixed.content === data.latest.content ? <p>两个版本的正文相同。</p>
            : diffMode(data.fixed.content, data.latest.content) === "side-by-side" ? (
              <div className="ck-version-pair">
                <ReadonlyContent text={data.fixed.content} />
                <ReadonlyContent text={data.latest.content} />
              </div>
            ) : (
              <div className="ck-diff" aria-label="正文差异">
                {lineDiff(data.fixed.content, data.latest.content).map((row, i) => (
                  <div key={i} className={`ck-diff-row ck-diff-${row.kind}`}>
                    <span className="ck-diff-no">{row.oldNo}</span><span className="ck-diff-no">{row.newNo}</span>
                    <span className="ck-diff-text">{row.kind === "add" ? "+ " : row.kind === "del" ? "− " : "  "}{row.text}</span>
                  </div>
                ))}
              </div>
            )}
          <p className="ck-muted">跟随最新只改动草稿。保存配装后，新会话才会按新的版本规则解析。</p>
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
  const before = props.saved ? "保存前" : "已保存";
  const after = props.saved ? "保存后" : "草稿";
  return (
    <section className="ck-loadout-changes">
      <div role="status">
        <strong>{props.saved ? "保存后差异" : "草稿试算 · 未保存"}</strong>
        <p>{changes.length} 条变化 · {newlySkipped} 条新增跳过</p>
        <span className="ck-small">{formatNumber(props.before.result.chars)} → {formatNumber(props.after.result.chars)} 字符
          （{signed(chars)}） · {signed(bytes)} 字节</span>
      </div>
      {changes.length > 0 && <ul aria-label={`${before}与${after}逐项差异`}>
        {changes.map((change) => (
          <li key={change.asset_id}>
            <strong>{change.title ?? props.titles.get(change.asset_id) ?? change.asset_id}</strong>
            <div className="ck-muted">{before}：{change.before}</div>
            <div>{after}：{change.after}</div>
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
  const labels = { full: "完整指令", hook: "会话钩子", tool: "工具读档", brief: "小预算模拟" };
  const { state, receipt, titles } = props;
  const { result, preview } = state;
  const common = { owner: props.owner, titles, budget };

  return (
    <section className="ck-panel ck-preview">
      <h2 className="ck-panel-title">预算预览 · 服务端解析</h2>
      <p className="ck-muted">{props.owner ? "按目标 Agent 的读取权限和预算解析。" : "管理员仅能预览双方均可读的条目，实际配装可能不同。"}
        解析不代表宿主已读取或模型已回复。</p>
      <Select
        disabled={props.disabled}
        value={props.preset}
        options={(Object.keys(BUDGET_PRESETS) as BudgetPreset[]).map((key) => ({
          label: `${labels[key]} · ${formatNumber(BUDGET_PRESETS[key].budget_chars)} 字符`,
          value: key,
        }))}
        onChange={(value) => {
          if (typeof value === "string") props.onPreset(value as BudgetPreset);
        }}
        style={{ width: "100%" }}
      />
      <label className="ck-check" style={{ marginTop: 8, fontSize: 12, color: "var(--ck-muted)" }}>
        <input type="checkbox" disabled={props.disabled} checked={props.compact} onChange={(e) => props.onCompact(e.target.checked)} />
        <span>分层摘要压缩（与真实 MCP/Hook 投递一致，超预算优先压缩注入）</span>
      </label>
      {props.dirty && <div className="ck-loadout-trial">
        <p className="ck-small" role="status">有未保存改动。下方基准仍是上次保存的绑定。试算不会保存或写入用量。</p>
        <Button variant="outline" disabled={props.disabled || state.loading} onClick={props.onTrial}>
          {preview?.result ? "重新试算" : "试算草稿"}
        </Button>
      </div>}
      {receipt && <p role="status" className={state.error ? "ck-feedback" : "ck-muted"}>
        {state.error ? "已保存，待刷新。请重试解析，无需再次保存。"
          : state.loading ? "配装已保存，正在刷新…" : "配装已保存。下次新会话或重新连接时生效。"}
      </p>}
      {state.loading && <LoadingState text="计算中…" />}
      {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
      {preview?.error && <>
        <p className="ck-feedback">试算失败，草稿已保留。下方只显示已保存的解析。</p>
        <ErrorBlock error={preview.error} hint={pinError(preview.error)} onRetry={state.reload} />
      </>}
      {result && <>
        {preview?.result && <>
          <Changes before={{ bindings: props.saved, result }} after={{ bindings: props.draft, result: preview.result }} titles={titles} />
          <details className="ck-options">
            <summary>查看草稿试算明细</summary>
            <ResolvedList {...common} result={preview.result} />
          </details>
        </>}
        {receipt?.before && receipt.preset === props.preset && (
          <Changes before={receipt.before} after={{ bindings: props.saved, result }} titles={titles} saved />
        )}
        <h3 className="ck-subtitle">已保存 · 本次解析</h3>
        <ResolvedList {...common} result={result} />
      </>}
      <h3 className="ck-subtitle">如何在宿主实测</h3>
      <p className="ck-muted">请所有者开启新会话，用 <code>knowledge_status</code> 核对来源 ID、版本与投递方式，再询问约定。目录项需按需打开，未绑定项需按需检索。</p>
    </section>
  );
}

function ResolvedList(props: { result: ResolveResult; budget: Budget; titles: Map<string, string>; owner: boolean }) {
  const { result, budget } = props;
  return (
    <>
      <div className="ck-loadout-meter">
        <span>{formatNumber(result.chars)} / {formatNumber(budget.budget_chars)} 字符</span>
        <span>{formatBytes(result.bytes)}{budget.max_bytes && ` / ${formatBytes(budget.max_bytes)}`}</span>
        <progress value={result.chars} max={budget.budget_chars} aria-label="字符预算占用" />
        <span>
          纳入 {result.items.length} 条
          {result.compacted ? ` · 其中 ${result.compacted} 条分层压缩` : ""}
          {" · "}其中 {result.downgraded} 条受限降级 · 跳过 {result.skipped.length} 条
        </span>
      </div>
      {result.items.length === 0 ? <p>本次解析未包含可用条目。</p> : (
        <ul className="ck-resolved">
          {result.items.map((item) => (
            <li key={item.asset_id}>
              <Tag theme={item.downgraded ? "warning" : item.compacted ? "primary" : item.mode === "tool" ? "primary" : "success"} variant="light">
                {item.compacted ? "压缩注入" : deliveryLabel(item)}
              </Tag>
              <span className="ck-muted ck-small">v{item.version} · {formatNumber(item.chars)} 字符</span>
              <div>{item.title}</div>
            </li>
          ))}
        </ul>
      )}
      {result.skipped.length > 0 ? (
        <>
          <h4 className="ck-subtitle">被跳过</h4>
          <ul className="ck-skipped">
            {result.skipped.map((item) => (
              <li key={item.asset_id}>
                <span className="ck-muted">{item.reason === "no_access" ? "不可读条目" : props.titles.get(item.asset_id) ?? item.asset_id}</span> <SkipReasonTag reason={item.reason} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {result.skills.length > 0 ? (
        <>
          <h4 className="ck-subtitle">待物化技能（不代表已安装）</h4>
          <p className="ck-small">{result.skills.map((s) => `${s.name} v${s.version}`).join("、")}</p>
        </>
      ) : null}
      <p className="ck-muted ck-small">
        {formatTime(result.generated_at)} · {result.digest.slice(0, 12)}…
      </p>
      {props.owner && result.text && result.items.length > 0 && <details className="ck-options">
        <summary>查看服务端解析原文</summary><ReadonlyContent text={result.text} />
      </details>}
    </>
  );
}
