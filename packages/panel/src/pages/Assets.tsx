import { useState } from "react";
import { Button, Input, Select, Table, Textarea, MessagePlugin, Popconfirm, Tag } from "tdesign-react";
import { AddIcon, ChevronRightIcon, DownloadIcon, EditIcon, LockOnIcon, RefreshIcon, RobotIcon, SearchIcon } from "tdesign-icons-react";
import type {
  Asset,
  AssetStatus,
  AssetType,
  AssetVersion,
  MemoryLayer,
  Review,
  TeamMember,
  Visibility,
} from "@cinlan/knowledge-sdk";
import { buildPath, useApp, useListRoute, useNavigate } from "../app/context.js";
import {
  AssetMark,
  AssetStatusTag,
  AssetTypeTag,
  CopyButton,
  CreateActions,
  EmptyState,
  ErrorBlock,
  LoadingState,
  PageHeader,
  ReadonlyContent,
  RecordEntry,
  useAsync,
  VisibilityTag,
  KV,
  ListPages,
  ReviewStatusTag,
  useMemberNames,
  WorkDrawer,
  toApiError,
} from "../app/ui.js";
import { assetTypeLabel, formatTime, visibilityLabel } from "../lib/format.js";
import { findMembership } from "../lib/roles.js";
import { scopes, selected, shareLabel, type Filters } from "../workflow.js";
import { ApiError } from "../lib/api.js";
import { lineDiff } from "../lib/diff.js";

const TYPE_OPTIONS: { label: string; value: AssetType }[] = [
  { label: "记忆", value: "memory" },
  { label: "技能", value: "skill" },
  { label: "Wiki", value: "wiki" },
  { label: "代码图", value: "codegraph" },
];

const STATUS_OPTIONS: { label: string; value: AssetStatus }[] = [
  { label: "草稿", value: "draft" },
  { label: "生效", value: "active" },
  { label: "已弃用", value: "deprecated" },
  { label: "已归档", value: "archived" },
];

const VISIBILITY_OPTIONS: { label: string; value: Visibility }[] = [
  { label: "私有", value: "private" },
  { label: "团队", value: "team" },
  { label: "受限", value: "restricted" },
  { label: "仅 Agent", value: "agent" },
];

export function AssetsPage() {
  const app = useApp();
  const team = app.currentTeam;

  const { query, change, close } = useListRoute("assets");
  const membership = findMembership(app.verification!, team);
  const people = useMemberNames(membership?.team_id);
  const type = selected(query.get("type"), TYPE_OPTIONS);
  const status = selected(query.get("status"), STATUS_OPTIONS);
  const visibility = selected(query.get("visibility"), VISIBILITY_OPTIONS);
  const keyword = query.get("q") ?? "";
  const cursor = query.get("cursor") ?? "";
  const openAsset = query.get("id");
  const creating = !!membership && !openAsset && query.get("new") === "1";
  const filtered = !!(keyword || type || status || visibility || cursor);
  const filter = (fields: Filters) => change({ ...fields, cursor: undefined });
  const clear = () => filter({ type: undefined, status: undefined, visibility: undefined, q: undefined });
  const open = (id: string) => change({ id }, true);

  const state = useAsync(
    (signal) => membership ? app.call("asset/list", {
      team_id: membership.team_id, limit: 20, cursor, type, status, visibility,
      query: keyword.trim() || undefined, include_share_status: true,
    }, { signal }) : Promise.resolve(null),
    [team, type, status, visibility, keyword, cursor],
  );
  const rows = state.data?.items ?? [];
  const [exporting, setExporting] = useState(false);

  const exportMarkdown = async () => {
    if (!membership) return;
    setExporting(true);
    try {
      const res = await app.call("asset/export", {
        team_id: membership.team_id,
        ...(status ? { status } : {}),
        limit: 500,
      });
      if (res.count === 0) {
        MessagePlugin.info("当前筛选下没有可导出的资产");
        return;
      }
      const bundle = res.items.map((item) => `<!-- file: ${item.filename} -->\n${item.markdown}`).join("\n\n---\n\n");
      const blob = new Blob([bundle], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cinlan-${res.team}-knowledge-${res.exported_at.slice(0, 10)}.md`;
      a.click();
      URL.revokeObjectURL(url);
      MessagePlugin.success(`已导出 ${res.count} 条资产为 Markdown`);
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).detail || toApiError(cause).code);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="资产库"
        description="管理记忆、技能和文档。新建资产默认私有，可按需共享或绑定 Agent。"
        actions={membership &&
          <>
            <Button variant="outline" icon={<DownloadIcon />} loading={exporting} onClick={() => void exportMarkdown()}>
              导出 Markdown
            </Button>
            <Button variant="outline" icon={<RefreshIcon />} onClick={state.reload}>
              刷新
            </Button>
            <Button theme="primary" icon={<AddIcon />} onClick={() => change({ new: "1" }, true)}>
              新建资产
            </Button>
          </>
        }
      />

      {!membership ? <EmptyState title="请选择已加入的团队" hint="新建私有约定需要团队成员身份。请联系管理员添加成员。" /> : <section className="ck-panel ck-library">
      <div className="ck-filters ck-tools ck-asset-tools" role="search" aria-label="筛选资产">
        <Input
          prefixIcon={<SearchIcon />}
          value={keyword}
          onChange={(value) => filter({ q: value })}
          placeholder="搜索标题、正文、标签或 ID"
          clearable
          maxlength={200}
          aria-label="搜索资产"
        />
        <Select
          value={type}
          options={TYPE_OPTIONS}
          placeholder="类型"
          clearable
          onChange={(value) => filter({ type: value as string | undefined })}
          aria-label="资产类型"
        />
        <Select
          value={status}
          options={STATUS_OPTIONS}
          placeholder="状态"
          clearable
          onChange={(value) => filter({ status: value as string | undefined })}
          aria-label="资产状态"
        />
        <Select
          value={visibility}
          options={VISIBILITY_OPTIONS}
          placeholder="可见性"
          clearable
          onChange={(value) => filter({ visibility: value as string | undefined })}
          aria-label="可见性"
        />
        {filtered && <Button variant="text" onClick={clear}>清除筛选</Button>}
      </div>

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={filtered ? "没有匹配的资产" : "还没有资产"}
          hint={filtered ? "换个关键词，或清除筛选。" : "点「新建资产」，写下第一条私有约定，例如“发版前先核对变更记录”。"}
        />
      ) : null}

      {!state.loading && !state.error && rows.length > 0 ? (
          <Table
            rowKey="id"
            data={rows}
            hover
            columns={[
              {
                colKey: "title",
                title: "资产名称",
                cell: ({ row }) => (
                  <RecordEntry icon={<AssetMark type={row.type} />} title={row.title} onOpen={() => open(row.id)}
                    meta={<>{assetTypeLabel(row.type)} · v{row.current_version}{row.name && ` · ${row.name}`}
                      {people.name(row.owner_user_id) !== row.owner_user_id && ` · ${people.name(row.owner_user_id)}`}</>} />
                ),
              },
              {
                colKey: "visibility",
                title: "可见范围",
                width: "14%",
                cell: ({ row }) => <VisibilityTag visibility={row.visibility} />,
              },
              {
                colKey: "status",
                title: "资产状态",
                width: "13%",
                cell: ({ row }) => <AssetStatusTag status={row.status} />,
              },
              {
                colKey: "share_status", title: "最近共享审批", width: "16%",
                cell: ({ row }) => <>
                  <span className="ck-mobile-label ck-muted">最近共享审批：</span>
                  {row.share_status ? <ReviewStatusTag status={row.share_status} />
                    : <span className="ck-muted">{shareLabel(row, row.share_status, app.verification!.user.id)}</span>}
                </>,
              },
              { colKey: "updated_at", title: "更新时间", width: "19%", cell: ({ row }) => (
                <span className="ck-time"><span className="ck-mobile-label">更新于 </span>{formatTime(row.updated_at)}</span>
              ) },
              { colKey: "detail", title: "", width: 44, cell: () => <ChevronRightIcon className="ck-row-arrow" /> },
            ]}
            onRowClick={({ row }) => open(row.id)}
          />
      ) : null}
      <ListPages cursor={cursor} next={state.data?.next_cursor ?? ""} onPage={(value) => change({ cursor: value })} />
      </section>}
      {openAsset && <AssetDrawer key={openAsset} assetId={openAsset} onClose={close} onChanged={state.reload} />}
      {creating && <CreateAssetDrawer
        onClose={close}
        onCreated={(id) => {
          change({ new: undefined, id });
          state.reload();
        }}
      />}
    </>
  );
}

/* ---------- 详情抽屉 ---------- */

export function AssetDrawer(props: { assetId: string; onClose(): void; onChanged(): void }) {
  const app = useApp();
  const navigate = useNavigate();
  const id = props.assetId;
  const [compareVersion, setCompareVersion] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackError, setRollbackError] = useState<ApiError | null>(null);

  const state = useAsync(
    (signal) => {
      return Promise.all([
        app.call("asset/get", { asset_id: id }, { signal }),
        app.call("asset/history", { asset_id: id }, { signal }),
        app.call("acl/check", { asset_id: id }, { signal }),
      ]);
    },
    [id],
  );

  const detail = state.loading || state.error ? null : state.data?.[0];
  const history = state.data?.[1].versions.filter((entry) => entry.state === "committed") ?? [];
  const manager = state.data?.[2].manage === true;
  const team = app.teams.find((entry) => entry.id === detail?.asset.team_id);
  const membership = app.verification!.teams.find((entry) => entry.team_id === detail?.asset.team_id);
  const people = useMemberNames(state.data?.[0].asset.team_id);
  const refresh = () => { state.reload(); props.onChanged(); };
  const mayPropose = !manager && team && team.review_mode !== "off" && detail?.asset.visibility !== "private";

  const rollbackTo = async (version: number): Promise<void> => {
    if (!detail) return;
    setRollbackBusy(true);
    setRollbackError(null);
    try {
      const out = await app.call("asset/rollback", { asset_id: detail.asset.id, version });
      if (out.status === "pending_review") {
        MessagePlugin.success("已提交回滚审批。");
      } else {
        MessagePlugin.success(`已回滚到 v${version}。`);
      }
      setCompareVersion(null);
      state.reload();
      props.onChanged();
    } catch (cause) {
      setRollbackError(toApiError(cause));
    } finally {
      setRollbackBusy(false);
    }
  };

  return (
    <WorkDrawer context={editing ? "编辑资产" : "资产详情"} title={detail?.asset.title ?? "资产详情"} onClose={props.onClose}>
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {detail ? (
        <div className="ck-drawer-body">
          <div className="ck-object-head">
            <div className="ck-row-actions">
              <AssetTypeTag type={detail.asset.type} />
              <VisibilityTag visibility={detail.asset.visibility} />
              <AssetStatusTag status={detail.asset.status} />
            </div>
            <div className="ck-row-actions">
              <CopyButton text={detail.asset.id} label="复制 ID" />
              <CopyButton text={`${location.origin}${buildPath({ name: "assets", query: { team: membership?.team, id } })}`} label="复制链接" />
              <Button variant="text" size="small" icon={<RefreshIcon />} onClick={refresh} disabled={editing}>刷新详情</Button>
            </div>
          </div>
          <KV label="作者">{people.name(detail.version.author_user_id)} · {formatTime(detail.version.created_at)}</KV>
          {detail.asset.owner_user_id !== detail.version.author_user_id && <KV label="所有者">{people.name(detail.asset.owner_user_id)}</KV>}
          <KV label="当前范围">{scopes[detail.asset.visibility]}</KV>
          {people.error && <ErrorBlock error={people.error} onRetry={people.reload} />}

          {editing ? (
            <EditForm
              version={detail.version}
              onCancel={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                state.reload();
                props.onChanged();
              }}
            />
          ) : (
            <section className="ck-section">
              <div className="ck-panel-head">
                <h3 className="ck-section-title">正文 <span className="ck-version">v{detail.version.version}</span></h3>
                {(manager || mayPropose) && <Button theme="primary" variant="text" icon={<EditIcon />} onClick={() => setEditing(true)}>
                  {manager ? "编辑正文" : "提议修改"}
                </Button>}
              </div>
              <ReadonlyContent text={detail.version.content} />
            </section>
          )}

          {!editing && (manager || membership?.role === "admin") && (
            <ShareSection asset={detail.asset} members={people.members} manager={manager} onDone={refresh} />
          )}
          {!editing && membership && detail.asset.status !== "draft" && (
            <BoundAgents asset={detail.asset} team={membership.team} admin={membership.role === "admin"} name={people.name}
              onChoose={() => navigate(buildPath({ name: "agents", query: { team: membership.team, asset: id } }))} />
          )}
          {!editing && manager && <StatusActions asset={detail.asset} onDone={refresh} />}
          {!editing && manager && detail.asset.status !== "archived" && (
            <MergeSection
              asset={detail.asset}
              onMerged={(targetId) => {
                props.onChanged();
                navigate(buildPath({ name: "assets", query: { team: membership?.team, id: targetId } }));
              }}
            />
          )}

          <div className="ck-section">
            <h3 className="ck-section-title">版本历史</h3>
            <span className="ck-muted ck-small">更新时间 {formatTime(detail.asset.updated_at)} · 内容哈希 {detail.version.content_hash.slice(0, 16)}…</span>
            {history.length <= 1 ? (
              <p className="ck-muted">只有一个版本。</p>
            ) : (
              <>
                <Select
                  value={compareVersion ?? undefined}
                  placeholder="选一个旧版本与现行版本对比"
                  options={history
                    .filter((v) => v.version !== detail.version.version)
                    .map((v) => ({ label: `v${v.version} · ${formatTime(v.created_at)}`, value: v.version }))}
                  onChange={(value) => setCompareVersion(typeof value === "number" ? value : null)}
                  style={{ maxWidth: 320 }}
                />
                {compareVersion !== null ? (
                  <>
                    {rollbackError ? <ErrorBlock error={rollbackError} /> : null}
                    {manager && <Popconfirm
                      content={`把现行版本回滚到 v${compareVersion}？按团队策略可能进入审批。`}
                      onConfirm={() => void rollbackTo(compareVersion)}
                    >
                      <Button variant="outline" theme="warning" size="small" loading={rollbackBusy} style={{ marginTop: 8, marginBottom: 8 }}>
                        回滚到 v{compareVersion}
                      </Button>
                    </Popconfirm>}
                    <VersionDiff assetId={detail.asset.id} version={compareVersion} current={detail.version} />
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </WorkDrawer>
  );
}

function BoundAgents(props: { asset: Asset; team: string; admin: boolean; name(id: string): string; onChoose(): void }) {
  const app = useApp();
  const { asset, team, admin } = props;
  const navigate = useNavigate();
  const state = useAsync((signal) => app.call("agent/list", { team, asset_id: asset.id, limit: 100 }, { signal }), [team, asset.id]);
  const available = asset.status === "active" && (!asset.expires_at || Date.parse(asset.expires_at) > Date.now());
  return (
    <section className="ck-section">
      <div className="ck-panel-head">
        <h3 className="ck-section-title">Agent 绑定 <span className="ck-version">{admin ? "团队在用" : "我的在用 Agent"}</span></h3>
        {available && <Button theme="primary" variant="outline" icon={<AddIcon />} onClick={props.onChoose}>选择 Agent</Button>}
      </div>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.data && <>
        {state.data.items.length ? <div className="ck-bound-list">{state.data.items.map((agent) => (
          <button type="button" key={agent.id} className="ck-entry ck-bound" onClick={() => navigate(buildPath({ name: "agent", id: agent.id, query: { team, asset: asset.id } }))}>
            <RobotIcon /><span>{agent.name} <span className="ck-muted">· {props.name(agent.owner_user_id)}</span></span>
            <span className="ck-bound-link">已绑定，查看预览 <ChevronRightIcon /></span>
          </button>
        ))}</div> : <p>此范围内尚未绑定。</p>}
        {state.data.next_cursor && <p className="ck-muted">仅列前 100 个绑定。</p>}
        <p className="ck-muted">{!admin && "其他成员的绑定请由本人或团队管理员核对。"}
          {available ? "有读取权限的 Agent 即使未绑定，也可按需检索。" : "条目未生效或已过期，无法进入当前解析。"}</p>
      </>}
    </section>
  );
}

function ShareSection(props: { asset: Asset; manager: boolean; members: TeamMember[]; onDone(): void }) {
  const app = useApp();
  const navigate = useNavigate();
  const { asset } = props;
  const member = app.verification!.teams.find((entry) => entry.team_id === asset.team_id);
  const mine = member?.role !== "admin";
  const state = useAsync((signal) => app.call("review/list", {
    asset_id: asset.id, team_id: asset.team_id, mine, kind: "share", limit: 1,
  }, { signal }), [asset.id, mine]);
  const latest = state.data?.items[0];
  const team = app.teams.find((entry) => entry.id === asset.team_id);
  const pending = latest?.status === "pending";
  return (
    <section className="ck-section">
      <div className="ck-row-actions ck-share-head">
        <h3 className="ck-section-title">共享</h3>
        {state.data && (latest ? <ReviewStatusTag status={latest.status} /> : <Tag>{shareLabel(asset, null, app.verification!.user.id)}</Tag>)}
        {latest && <Button variant="text" size="small" onClick={() => navigate(buildPath({ name: "reviews", query: {
          team: member?.team, id: latest.id, status: latest.status, kind: "share", mine: mine ? "1" : undefined,
        } }))}>查看申请</Button>}
      </div>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : <>
        <KV label="所属团队">{team?.title ?? member?.team ?? asset.team_id}{team && ` · ${team.name}`}</KV>
        {pending && <p>等待团队管理员审核，当前可见范围不变。可在申请详情撤回。</p>}
        {latest?.status === "rejected" && <p className="ck-feedback">退回理由：{latest.reason || "未提供"}<br />可编辑正文后重新申请。</p>}
        {latest?.status === "approved" && <p>最近一次共享已通过。当前可见范围以资产为准，绑定请单独核对。</p>}
        {props.manager && !pending && asset.status === "active" && <ShareForm {...props} latest={latest} />}
      </>}
    </section>
  );
}

function VersionDiff(props: { assetId: string; version: number; current: AssetVersion }) {
  const app = useApp();
  const state = useAsync(
    (signal) => app.call("asset/get", { asset_id: props.assetId, version: props.version }, { signal }),
    [props.assetId, props.version],
  );
  if (state.loading) return <LoadingState text="取旧版本…" />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  if (!state.data) return null;
  const rows = lineDiff(state.data.version.content, props.current.content);
  return (
    <div className="ck-diff" role="table" aria-label="版本差异">
      {rows.map((row, index) => (
        <div key={index} className={`ck-diff-row ck-diff-${row.kind}`} role="row">
          <span className="ck-diff-no">{row.oldNo ?? ""}</span>
          <span className="ck-diff-no">{row.newNo ?? ""}</span>
          <span className="ck-diff-text">
            {row.kind === "add" ? "+ " : row.kind === "del" ? "- " : "  "}
            {row.text}
          </span>
        </div>
      ))}
    </div>
  );
}

function EditForm(props: { version: AssetVersion; onCancel(): void; onSaved(): void }) {
  const app = useApp();
  const [title, setTitle] = useState(props.version.title);
  const [content, setContent] = useState(props.version.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await app.call("asset/update", {
        asset_id: props.version.asset_id,
        base_version: props.version.version,
        title,
        content,
        change_note: "panel 编辑",
      });
      if ("status" in res) {
        MessagePlugin.info("改动已进入审批队列，等待团队管理员处理。");
      } else {
        MessagePlugin.success("已保存新版本。");
      }
      props.onSaved();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const tooBig = new TextEncoder().encode(content).length > 256 * 1024;

  return (
    <div className="ck-section">
      {error ? <ErrorBlock error={error} /> : null}
      <label className="ck-field">
        <span className="ck-field-label">标题</span>
        <Input value={title} onChange={setTitle} placeholder="标题" />
      </label>
      <label className="ck-field">
        <span className="ck-field-label">正文</span>
        <Textarea value={content} onChange={setContent} autosize={{ minRows: 8, maxRows: 30 }} placeholder="正文" />
      </label>
      <p className={tooBig ? "ck-error-strong" : "ck-muted"}>
        {tooBig ? "超过 256 KiB，hub 会拒绝（PAYLOAD_TOO_LARGE）。" : `当前 ${new TextEncoder().encode(content).length} 字节`}
      </p>
      <div className="ck-row-actions">
        <Button theme="primary" loading={busy} disabled={tooBig || !title.trim() || !content.trim()} onClick={() => void save()}>
          保存
        </Button>
        <Button variant="outline" onClick={props.onCancel}>
          取消
        </Button>
      </div>
    </div>
  );
}

function ShareForm(props: { asset: Asset; latest?: Review; members: TeamMember[]; onDone(): void }) {
  const app = useApp();
  const [visibility, setVisibility] = useState<Visibility>(props.asset.visibility === "private" ? "team" : props.asset.visibility);
  const [note, setNote] = useState("");
  const [aclSubject, setAclSubject] = useState("");
  const recipient = props.members.find((member) => member.user_name === aclSubject.trim());
  const team = app.teams.find((entry) => entry.id === props.asset.team_id);
  const admin = app.verification!.teams.some((entry) => entry.team_id === props.asset.team_id && entry.role === "admin");
  const recordsReview = team && team.review_mode !== "off" && props.asset.visibility === "private";
  const needsReview = recordsReview && !(admin && team.allow_self_approve);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const acl = visibility === "restricted" && recipient
        ? [{ subject_type: "user" as const, subject_id: recipient.user_id, permission: "read" as const }]
        : undefined;
      const res = await app.call("asset/set-visibility", {
        asset_id: props.asset.id,
        visibility,
        note: note.trim() || undefined,
        ...(acl !== undefined ? { acl } : {}),
      });
      MessagePlugin.success(
        res.status === "pending_review" ? "已提交审批，等待团队管理员" : "可见性已更新",
      );
      if (res.warnings?.similar?.length) {
        const top = res.warnings.similar[0]!;
        const tag = top.reason === "near_duplicate" ? "高度相似" : "疑似口径冲突";
        MessagePlugin.warning(`共享提醒：发现${tag}的既有资产「${top.title}」（相似度 ${Math.round(top.similarity * 100)}%），建议核对合并。`);
      }
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const needsAcl = visibility === "restricted" && !recipient;
  const changed = visibility !== props.asset.visibility;
  const label = needsReview && changed ? (props.latest?.status === "rejected" ? "重新提交申请" : visibility === "team" ? "申请共享到团队" : "提交共享申请")
    : visibility === "team" && changed ? "共享到团队" : "更新可见性";

  return (
    <div className="ck-share">
      {error ? <ErrorBlock error={error} /> : null}
      {changed && <p className="ck-muted">{visibilityLabel(props.asset.visibility)} → {visibilityLabel(visibility)} · {needsReview ? "通过后生效，审核人可核对正文。" : team ? "提交后立即生效。" : "按团队策略处理。"}</p>}
      <div className="ck-row-actions ck-share-actions">
        <label className="ck-field">
          <span className="ck-field-label">可见范围</span>
          <Select value={visibility} options={VISIBILITY_OPTIONS.map((option) => ({ label: `${option.label}（${option.value}）`, value: option.value }))}
            onChange={(value) => setVisibility(value as Visibility)} />
        </label>
        {recordsReview && changed && <label className="ck-field">
          <span className="ck-field-label">申请说明（选填）</span>
          <Input value={note} onChange={setNote} placeholder="给审批人的说明" />
        </label>}
        <Button
          theme={changed ? "primary" : "default"}
          variant={changed ? "base" : "outline"}
          loading={busy}
          disabled={!changed || needsAcl || !team}
          onClick={() => void submit()}
        >
          {label}
        </Button>
      </div>
      {visibility === "restricted" ? (
        <div className="ck-row-actions" style={{ marginTop: 8 }}>
          <Input
            value={aclSubject}
            onChange={(value) => setAclSubject(value)}
            placeholder="授予对象（user slug，如 alice）"
            style={{ flex: 1 }}
          />
          <p className="ck-muted">{recipient ? `授权给 ${recipient.display_name}` : "请填写本团队成员的用户名"}</p>
        </div>
      ) : null}
    </div>
  );
}

function StatusActions(props: { asset: Asset; onDone(): void }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const run = async (action: "activate" | "deprecate" | "archive" | "restore" | "purge") => {
    setBusy(true);
    setError(null);
    try {
      if (action === "purge") await app.call("asset/purge", { asset_id: props.asset.id });
      else {
        const result = await app.call("asset/set-status", { asset_id: props.asset.id, action });
        if ("status" in result) {
          MessagePlugin.info("已提交下线审批，状态暂未改变");
          props.onDone();
          return;
        }
      }
      MessagePlugin.success("已更新");
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">资产状态</h3>
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        {props.asset.status === "draft" || props.asset.status === "deprecated" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("activate")}>
            生效
          </Button>
        ) : null}
        {props.asset.status === "active" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("deprecate")}>
            弃用
          </Button>
        ) : null}
        {props.asset.status !== "archived" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("archive")}>
            归档
          </Button>
        ) : null}
        {props.asset.status === "archived" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("restore")}>
            恢复
          </Button>
        ) : null}
        {props.asset.status === "archived" && (app.verification?.is_system_admin || props.asset.owner_user_id === app.verification?.user.id) ? (
          <Popconfirm content="彻底删除不可恢复，确认？" onConfirm={() => void run("purge")}>
            <Button theme="danger" variant="outline" loading={busy}>
              永久删除
            </Button>
          </Popconfirm>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- 新建抽屉 ---------- */

export function CreateAssetDrawer(props: { onClose(): void; onCreated(id: string): void }) {
  const app = useApp();
  const [type, setType] = useState<AssetType>("memory");
  const [title, setTitle] = useState("");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [layer, setLayer] = useState<MemoryLayer | undefined>("core");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await app.call("asset/create", {
        team: app.currentTeam ?? undefined,
        deduplicate: type === "memory",
        type,
        title: title.trim(),
        content,
        name: type === "skill" ? name.trim() || undefined : undefined,
        summary: summary.trim() || undefined,
        tags: tags.trim() === "" ? undefined : tags.split(/[,，\s]+/).filter(Boolean),
        layer: type === "memory" ? layer : undefined,
      });
      if (created.reused) MessagePlugin.info("这条私有记忆已经存在，已打开原记录。");
      else if (created.warnings?.similar?.length) {
        const top = created.warnings.similar[0]!;
        const tag = top.reason === "near_duplicate" ? "高度相似" : "疑似冲突";
        MessagePlugin.warning(`查重提醒：发现${tag}的既有资产「${top.title}」（相似度 ${Math.round(top.similarity * 100)}%）。`);
      }
      props.onCreated(created.asset.id);
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const bytes = new TextEncoder().encode(content).length;

  return (
    <WorkDrawer title="新建资产" context="资产库" onClose={props.onClose}
      footer={<CreateActions busy={busy} onCreate={submit} onCancel={props.onClose}
        disabled={!title.trim() || !content.trim() || bytes > 256 * 1024 || (type === "skill" && !name.trim())} />}>
      <div className="ck-drawer-body">
        <div className="ck-notice"><LockOnIcon /><span>保存到 {app.teams.find((entry) => entry.name === app.currentTeam)?.title || app.currentTeam}，仅自己可见。创建后可在详情里主动共享。</span></div>
        {error ? <ErrorBlock error={error} /> : null}
        <label className="ck-field">
          <span className="ck-field-label">类型</span>
          <Select
            value={type}
            options={TYPE_OPTIONS.map((o) => ({ label: `${o.label}（${o.value}）`, value: o.value }))}
            onChange={(value) => setType(value as AssetType)}
          />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">标题</span>
          <Input value={title} onChange={(value) => setTitle(value)} placeholder="例如：发版前先核对变更记录" maxlength={120} />
        </label>
        {type === "skill" ? (
          <label className="ck-field">
            <span className="ck-field-label">技能标识</span>
            <Input value={name} onChange={(value) => setName(value)} placeholder="kebab-case，如 code-review" />
          </label>
        ) : null}
        <label className="ck-field">
          <span className="ck-field-label">正文</span>
          <Textarea value={content} onChange={(value) => setContent(value)} autosize={{ minRows: 6, maxRows: 16 }} placeholder="正文（纯文本或 Markdown 源码）" />
          <span className={bytes > 256 * 1024 ? "ck-error-strong" : "ck-field-hint"}>{bytes} 字节 / 上限 256 KiB</span>
        </label>
        <details className="ck-options">
        <summary>更多选项 · 摘要、标签{type === "memory" ? "、记忆层" : ""}</summary>
        {type === "memory" ? (
          <label className="ck-field">
            <span className="ck-field-label">层</span>
            <Select
              value={layer}
              options={[
                { label: "core", value: "core" },
                { label: "profile", value: "profile" },
                { label: "atom", value: "atom" },
              ]}
              onChange={(value) => setLayer(value as MemoryLayer)}
            />
          </label>
        ) : null}
        <label className="ck-field">
          <span className="ck-field-label">摘要</span>
          <Input value={summary} onChange={(value) => setSummary(value)} placeholder="可选；进检索与列表" />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">标签</span>
          <Input value={tags} onChange={(value) => setTags(value)} placeholder="逗号或空格分隔" />
        </label>
        </details>
      </div>
    </WorkDrawer>
  );
}

function MergeSection(props: { asset: Asset; onMerged(targetId: string): void }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState<string>("");
  const [appendContent, setAppendContent] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const peers = useAsync(
    (signal) =>
      open
        ? app.call("asset/list", { team_id: props.asset.team_id, status: "active", limit: 100 }, { signal })
        : Promise.resolve(null),
    [open, props.asset.team_id],
  );
  const options = (peers.data?.items ?? [])
    .filter((a) => a.id !== props.asset.id)
    .map((a) => ({ label: `${a.title}（${assetTypeLabel(a.type)} · v${a.current_version}）`, value: a.id }));

  const runMerge = async () => {
    if (!targetId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await app.call("asset/merge", {
        source_asset_id: props.asset.id,
        target_asset_id: targetId,
        append_content: appendContent,
        note: note.trim() || undefined,
      });
      MessagePlugin.success(`已合并到目标资产 v${res.version}，本条已归档并建立 supersedes 关联`);
      props.onMerged(res.target.id);
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ck-section">
      <div className="ck-panel-head">
        <h3 className="ck-section-title">合并重复资产</h3>
        <Button variant="text" size="small" onClick={() => setOpen((v) => !v)}>
          {open ? "收起" : "合并到另一条"}
        </Button>
      </div>
      {open && (
        <div style={{ display: "grid", gap: 10 }}>
          {error ? <ErrorBlock error={error} /> : null}
          <p className="ck-muted ck-small">
            将本条记忆的正文/标签/使用量/图谱边合并进目标资产，并归档本条（建立 supersedes 关联保留溯源历史）。
          </p>
          <Select
            value={targetId || undefined}
            options={options}
            placeholder="选择要保留的目标资产"
            filterable
            clearable
            loading={peers.loading}
            onChange={(v) => setTargetId(typeof v === "string" ? v : "")}
          />
          <label className="ck-check" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={appendContent} onChange={(e) => setAppendContent(e.target.checked)} />
            <span>将本条正文追加到目标资产新版本</span>
          </label>
          <Input value={note} onChange={setNote} placeholder="合并说明（可选）" maxlength={200} />
          <div>
            <Popconfirm
              content="确认把当前资产合并进所选目标资产？当前资产将被归档。"
              onConfirm={() => void runMerge()}
            >
              <Button theme="warning" variant="outline" size="small" loading={busy} disabled={!targetId}>
                确认合并并归档本条
              </Button>
            </Popconfirm>
          </div>
        </div>
      )}
    </section>
  );
}
