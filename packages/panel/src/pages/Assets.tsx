import { useState } from "react";
import { Button, Input, Select, Table, Textarea, MessagePlugin, Popconfirm, Tag } from "tdesign-react";
import { AddIcon, ChevronRightIcon, DownloadIcon, EditIcon, LockOnIcon, RefreshIcon, RobotIcon, SearchIcon } from "tdesign-icons-react";
import { FolderOpen, GitMerge } from "lucide-react";
import type {
  Asset,
  AssetLink,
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
import { assetStatusLabel, assetTypeLabel, formatBytes, formatTime, memoryLayerLabel, visibilityLabel } from "../lib/format.js";
import { findMembership } from "../lib/roles.js";
import { scopes, selected, shareLabel, type Filters } from "../workflow.js";
import { ApiError } from "../lib/api.js";
import { lineDiff } from "../lib/diff.js";
import { shortId } from "../lib/audit.js";
import { tr } from "../lib/i18n.js";

function getTypeOptions(): { label: string; value: AssetType }[] {
  return [
    { label: assetTypeLabel("memory"), value: "memory" },
    { label: assetTypeLabel("skill"), value: "skill" },
    { label: assetTypeLabel("wiki"), value: "wiki" },
    { label: assetTypeLabel("codegraph"), value: "codegraph" },
  ];
}

function getStatusOptions(): { label: string; value: AssetStatus }[] {
  return [
    { label: assetStatusLabel("draft"), value: "draft" },
    { label: assetStatusLabel("active"), value: "active" },
    { label: assetStatusLabel("deprecated"), value: "deprecated" },
    { label: assetStatusLabel("archived"), value: "archived" },
  ];
}

function getVisibilityOptions(): { label: string; value: Visibility }[] {
  return [
    { label: visibilityLabel("private"), value: "private" },
    { label: visibilityLabel("team"), value: "team" },
    { label: visibilityLabel("restricted"), value: "restricted" },
    { label: visibilityLabel("agent"), value: "agent" },
  ];
}

export function AssetsPage() {
  const app = useApp();
  const team = app.currentTeam;

  const { query, change, close } = useListRoute("assets");
  const membership = findMembership(app.verification!, team);
  const people = useMemberNames(membership?.team_id);
  const typeOptions = getTypeOptions();
  const statusOptions = getStatusOptions();
  const visibilityOptions = getVisibilityOptions();
  const type = selected(query.get("type"), typeOptions);
  const status = selected(query.get("status"), statusOptions);
  const visibility = selected(query.get("visibility"), visibilityOptions);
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
  const [assetView, setAssetView] = useState<"all" | "conflicts">(() =>
    query.get("view") === "conflicts" ? "conflicts" : "all",
  );
  const [govBusy, setGovBusy] = useState<string | null>(null);
  const [govKey, setGovKey] = useState(0);

  const linksState = useAsync(
    (signal) =>
      membership && assetView === "conflicts"
        ? app.call("link/list", { team_id: membership.team_id, limit: 100 }, { signal })
        : Promise.resolve(null),
    [membership?.team_id, assetView, govKey],
  );
  const govLinks: AssetLink[] = (linksState.data?.links ?? []).filter(
    (l) => l.relation === "supersedes" || l.relation === "contradicts",
  );

  const switchAssetView = (next: "all" | "conflicts") => {
    setAssetView(next);
    change({ view: next === "conflicts" ? "conflicts" : undefined });
  };

  const runGov = async (key: string, fn: () => Promise<void>) => {
    setGovBusy(key);
    try {
      await fn();
      setGovKey((n) => n + 1);
      state.reload();
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).message);
    } finally {
      setGovBusy(null);
    }
  };

  const mergeSuperseded = (link: AssetLink) =>
    runGov(`mrg-${link.id}`, async () => {
      const res = await app.call("asset/merge", {
        source_asset_id: link.to_asset_id,
        target_asset_id: link.from_asset_id,
        append_content: true,
        note: "Graph conflict governance merge",
      });
      MessagePlugin.success(
        tr(
          `已合并到新版 v${res.version} 并归档旧条（迁移 ${res.links_migrated} 条图谱边）`,
          `Merged into v${res.version} and archived older asset (${res.links_migrated} edges migrated)`,
        ),
      );
    });

  const archiveSuperseded = (link: AssetLink) =>
    runGov(`arc-${link.id}`, async () => {
      const res = await app.call("asset/set-status", {
        asset_id: link.to_asset_id,
        action: "archive",
        note: `Superseded by ${link.from_title ?? link.from_asset_id}`,
      });
      MessagePlugin.success(
        "status" in res
          ? tr("已提交归档审批", "Submitted archive review")
          : tr(`已归档旧记忆《${link.to_title ?? link.to_asset_id}》`, `Archived superseded asset "${link.to_title ?? link.to_asset_id}"`),
      );
    });

  const dismissGovLink = (link: AssetLink) =>
    runGov(`del-${link.id}`, async () => {
      await app.call("link/delete", { link_id: link.id });
      MessagePlugin.success(tr("已解除该关联边", "Graph link dismissed"));
    });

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
        MessagePlugin.info(tr("当前筛选下没有可导出的资产", "No exportable assets match active filters"));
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
      MessagePlugin.success(tr(`已导出 ${res.count} 条资产为 Markdown`, `Exported ${res.count} asset(s) as Markdown`));
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).detail || toApiError(cause).code);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader
        title={tr("资产库", "Assets")}
        description={tr("管理记忆、技能和文档。新建资产默认私有，可按需共享或绑定 Agent。", "Manage Memories, Skills, Wikis, and Code Graphs. New assets start private and can be shared or bound to Agents.")}
        actions={membership &&
          <>
            <Button variant="outline" icon={<DownloadIcon />} loading={exporting} onClick={() => void exportMarkdown()}>
              {tr("导出 Markdown", "Export Markdown")}
            </Button>
            <Button variant="outline" icon={<RefreshIcon />} onClick={state.reload}>
              {tr("刷新", "Refresh")}
            </Button>
            <Button theme="primary" icon={<AddIcon />} onClick={() => change({ new: "1" }, true)}>
              {tr("新建资产", "New Asset")}
            </Button>
          </>
        }
      />

      {!membership ? <EmptyState title={tr("请选择已加入的团队", "Select a joined team")} hint={tr("新建私有约定需要团队成员身份。请联系管理员添加成员。", "Team membership is required to create assets. Ask an admin to invite you.")} /> : (
      <>
      <div className="ck-page-tabs" role="tablist" aria-label={tr("资产视图切换", "Asset views")}>
        <button type="button" role="tab" className="ck-page-tab-btn" data-active={assetView === "all"} onClick={() => switchAssetView("all")}>
          <FolderOpen size={15} />{tr("全部资产", "All Assets")}
        </button>
        <button type="button" role="tab" className="ck-page-tab-btn" data-active={assetView === "conflicts"} onClick={() => switchAssetView("conflicts")}>
          <GitMerge size={15} />{tr("图谱冲突与替代", "Conflicts & Supersedes")}
        </button>
      </div>

      {assetView === "conflicts" ? (
        <section className="ck-panel ck-library">
          <div className="ck-tools ck-library-bar">
            <p className="ck-muted ck-library-bar-note">
              {tr(
                "图谱识别出的新版替代旧版（supersedes）或内容冲突（contradicts）资产对。旧条已自动降权，私有被替代旧条超期后将由自进化自动归档（默认 7 天，可在「模型与自进化 → 调度与通知」调整或关闭），也可在此手动合并、归档或忽略误报。",
                "Supersedes and contradicts pairs discovered in the graph. Older entries are auto-downranked, and private superseded entries auto-archive after the configured threshold (default 7d under Models & Evolution → Schedule & Alerts). You can also merge, archive, or dismiss manually.",
              )}
            </p>
            <Button variant="outline" size="small" icon={<RefreshIcon />} onClick={() => setGovKey((n) => n + 1)}>
              {tr("刷新关联", "Refresh Links")}
            </Button>
          </div>
          {linksState.loading ? <LoadingState /> : linksState.error ? <ErrorBlock error={linksState.error} onRetry={linksState.reload} /> : govLinks.length === 0 ? (
            <EmptyState
              title={tr("当前团队无待处理的冲突或替代资产", "No pending graph conflicts or supersedes")}
              hint={tr("当知识图谱发现新版替代或内容冲突时，关联记录会自动出现在这里。", "Discovered supersedes and contradicts pairs appear here automatically.")}
            />
          ) : (
            <Table
              rowKey="id"
              data={govLinks}
              size="small"
              tableLayout="fixed"
              columns={[
                {
                  colKey: "relation",
                  title: tr("关系", "Relation"),
                  width: 96,
                  cell: ({ row }) => (
                    <Tag size="small" variant="light" theme={row.relation === "contradicts" ? "danger" : "warning"}>
                      {row.relation === "contradicts" ? tr("内容冲突", "Contradicts") : tr("已被替代", "Superseded")}
                    </Tag>
                  ),
                },
                {
                  colKey: "from",
                  title: tr("新版 / 起点资产", "Newer / Source Asset"),
                  cell: ({ row }) => (
                    <div style={{ minWidth: 0, overflow: "hidden" }}>
                      <button
                        type="button"
                        className="ck-open"
                        style={{ padding: 0, whiteSpace: "normal", textAlign: "left", wordBreak: "break-word", lineHeight: 1.45, display: "inline" }}
                        onClick={() => open(row.from_asset_id)}
                      >
                        <strong>{row.from_title || row.from_asset_id}</strong>
                      </button>
                      <div className="ck-muted ck-small" style={{ overflowWrap: "anywhere", marginTop: 2 }}>{row.note || shortId(row.from_asset_id)}</div>
                    </div>
                  ),
                },
                {
                  colKey: "to",
                  title: tr("旧版 / 对端资产", "Older / Target Asset"),
                  cell: ({ row }) => (
                    <div style={{ minWidth: 0, overflow: "hidden" }}>
                      <button
                        type="button"
                        className="ck-open"
                        style={{ padding: 0, whiteSpace: "normal", textAlign: "left", wordBreak: "break-word", lineHeight: 1.45, display: "inline" }}
                        onClick={() => open(row.to_asset_id)}
                      >
                        {row.to_title || row.to_asset_id}
                      </button>
                      <div className="ck-muted ck-small" style={{ overflowWrap: "anywhere", marginTop: 2 }}>{shortId(row.to_asset_id)}</div>
                    </div>
                  ),
                },
                {
                  colKey: "ops",
                  title: tr("治理操作", "Actions"),
                  width: 248,
                  cell: ({ row }) => (
                    <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                      {row.relation === "supersedes" && (
                        <>
                          <Button size="small" variant="outline" loading={govBusy === `mrg-${row.id}`} disabled={govBusy !== null} onClick={() => void mergeSuperseded(row)}>
                            {tr("合并到新版", "Merge into Newer")}
                          </Button>
                          <Button size="small" variant="outline" theme="warning" loading={govBusy === `arc-${row.id}`} disabled={govBusy !== null} onClick={() => void archiveSuperseded(row)}>
                            {tr("归档旧条", "Archive Older")}
                          </Button>
                        </>
                      )}
                      <Button size="small" variant="text" loading={govBusy === `del-${row.id}`} disabled={govBusy !== null} onClick={() => void dismissGovLink(row)}>
                        {tr("忽略关联", "Dismiss")}
                      </Button>
                    </span>
                  ),
                },
              ]}
            />
          )}
        </section>
      ) : (
      <section className="ck-panel ck-library">
      <div className="ck-filters ck-tools ck-asset-tools" role="search" aria-label={tr("筛选资产", "Filter assets")}>
        <Input
          prefixIcon={<SearchIcon />}
          value={keyword}
          onChange={(value) => filter({ q: value })}
          placeholder={tr("搜索标题、正文、标签或 ID", "Search title, body, tags, or ID")}
          clearable
          maxlength={200}
          aria-label={tr("搜索资产", "Search assets")}
        />
        <Select
          value={type}
          options={typeOptions}
          placeholder={tr("类型", "Type")}
          clearable
          onChange={(value) => filter({ type: value as string | undefined })}
          aria-label={tr("资产类型", "Asset type")}
        />
        <Select
          value={status}
          options={statusOptions}
          placeholder={tr("状态", "Status")}
          clearable
          onChange={(value) => filter({ status: value as string | undefined })}
          aria-label={tr("资产状态", "Asset status")}
        />
        <Select
          value={visibility}
          options={visibilityOptions}
          placeholder={tr("可见性", "Visibility")}
          clearable
          onChange={(value) => filter({ visibility: value as string | undefined })}
          aria-label={tr("可见性", "Visibility")}
        />
        {filtered && <Button variant="text" onClick={clear}>{tr("清除筛选", "Clear filters")}</Button>}
      </div>

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={filtered ? tr("没有匹配的资产", "No matching assets") : tr("还没有资产", "No assets yet")}
          hint={filtered ? tr("换个关键词，或清除筛选。", "Try another keyword or clear active filters.") : tr("点「新建资产」，写下第一条私有约定，例如“发版前先核对变更记录”。", "Click 'New Asset' to create your first memory, skill, or wiki.")}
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
                title: tr("资产名称", "Asset"),
                cell: ({ row }) => (
                  <RecordEntry icon={<AssetMark type={row.type} />} title={row.title} onOpen={() => open(row.id)}
                    meta={<>{assetTypeLabel(row.type)} · v{row.current_version}{row.name && ` · ${row.name}`}
                      {people.name(row.owner_user_id) !== row.owner_user_id && ` · ${people.name(row.owner_user_id)}`}</>} />
                ),
              },
              {
                colKey: "visibility",
                title: tr("可见范围", "Visibility"),
                width: "14%",
                cell: ({ row }) => <VisibilityTag visibility={row.visibility} />,
              },
              {
                colKey: "status",
                title: tr("资产状态", "Status"),
                width: "13%",
                cell: ({ row }) => <AssetStatusTag status={row.status} />,
              },
              {
                colKey: "share_status", title: tr("最近共享审批", "Last Share Review"), width: "16%",
                cell: ({ row }) => <>
                  <span className="ck-mobile-label ck-muted">{tr("最近共享审批：", "Share Review: ")}</span>
                  {row.share_status ? <ReviewStatusTag status={row.share_status} />
                    : <span className="ck-muted">{shareLabel(row, row.share_status, app.verification!.user.id)}</span>}
                </>,
              },
              { colKey: "updated_at", title: tr("更新时间", "Updated"), width: "19%", cell: ({ row }) => (
                <span className="ck-time"><span className="ck-mobile-label">{tr("更新于 ", "Updated ")}</span>{formatTime(row.updated_at)}</span>
              ) },
              { colKey: "detail", title: "", width: 44, cell: () => <ChevronRightIcon className="ck-row-arrow" /> },
            ]}
            onRowClick={({ row }) => open(row.id)}
          />
      ) : null}
      <ListPages cursor={cursor} next={state.data?.next_cursor ?? ""} onPage={(value) => change({ cursor: value })} />
      </section>
      )}
      </>
      )}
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
        MessagePlugin.success(tr("已提交回滚审批。", "Rollback proposal submitted for review."));
      } else {
        MessagePlugin.success(tr(`已回滚到 v${version}。`, `Rolled back to v${version}.`));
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
    <WorkDrawer context={editing ? tr("编辑资产", "Edit Asset") : tr("资产详情", "Asset Detail")} title={detail?.asset.title ?? tr("资产详情", "Asset Detail")} onClose={props.onClose}>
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
              <CopyButton text={detail.asset.id} label={tr("复制 ID", "Copy ID")} />
              <CopyButton text={`${location.origin}${buildPath({ name: "assets", query: { team: membership?.team, id } })}`} label={tr("复制链接", "Copy Link")} />
              <Button variant="text" size="small" icon={<RefreshIcon />} onClick={refresh} disabled={editing}>{tr("刷新详情", "Refresh")}</Button>
            </div>
          </div>
          <KV label={tr("作者", "Author")}>{people.name(detail.version.author_user_id)} · {formatTime(detail.version.created_at)}</KV>
          {detail.asset.owner_user_id !== detail.version.author_user_id && <KV label={tr("所有者", "Owner")}>{people.name(detail.asset.owner_user_id)}</KV>}
          <KV label={tr("当前范围", "Scope")}>{scopes[detail.asset.visibility]}</KV>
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
                <h3 className="ck-section-title">{detail.asset.type === "skill" ? "SKILL.md" : tr("正文", "Content")} <span className="ck-version">v{detail.version.version}</span></h3>
                {(manager || mayPropose) && <Button theme="primary" variant="text" icon={<EditIcon />} onClick={() => setEditing(true)}>
                  {manager ? tr("编辑正文", "Edit") : tr("提议修改", "Propose Edit")}
                </Button>}
              </div>
              <ReadonlyContent text={detail.version.content} />
              {detail.files && detail.files.length > 0 && (
                <details className="ck-options" style={{ marginTop: 10 }}>
                  <summary>
                    {tr(`附属技能文件（${detail.files.length} 个）`, `Attached Skill Package Files (${detail.files.length})`)}
                  </summary>
                  <ul className="ck-skipped" style={{ marginTop: 8, maxHeight: 220, overflow: "auto" }}>
                    {detail.files.map((f) => (
                      <li key={f.path} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <code>{f.path}</code>
                        <span className="ck-muted ck-small">{formatBytes(f.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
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
            <h3 className="ck-section-title">{tr("版本历史", "Version History")}</h3>
            <span className="ck-muted ck-small">{tr("更新时间", "Updated")} {formatTime(detail.asset.updated_at)} · {tr("内容哈希", "Hash")} {detail.version.content_hash.slice(0, 16)}…</span>
            {history.length <= 1 ? (
              <p className="ck-muted">{tr("只有一个版本。", "Only one version exists.")}</p>
            ) : (
              <>
                <Select
                  value={compareVersion ?? undefined}
                  placeholder={tr("选一个旧版本与现行版本对比", "Select a previous version to diff")}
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
                      content={tr(`把现行版本回滚到 v${compareVersion}？按团队策略可能进入审批。`, `Roll back active version to v${compareVersion}? Subject to team review policy.`)}
                      onConfirm={() => void rollbackTo(compareVersion)}
                    >
                      <Button variant="outline" theme="warning" size="small" loading={rollbackBusy} style={{ marginTop: 8, marginBottom: 8 }}>
                        {tr(`回滚到 v${compareVersion}`, `Rollback to v${compareVersion}`)}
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
        <h3 className="ck-section-title">{tr("Agent 绑定", "Agent Bindings")} <span className="ck-version">{admin ? tr("团队在用", "Active in Team") : tr("我的在用 Agent", "My Active Agents")}</span></h3>
        {available && <Button theme="primary" variant="outline" icon={<AddIcon />} onClick={props.onChoose}>{tr("选择 Agent", "Bind to Agent")}</Button>}
      </div>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.data && <>
        {state.data.items.length ? <div className="ck-bound-list">{state.data.items.map((agent) => (
          <button type="button" key={agent.id} className="ck-entry ck-bound" onClick={() => navigate(buildPath({ name: "agent", id: agent.id, query: { team, asset: asset.id } }))}>
            <RobotIcon /><span>{agent.name} <span className="ck-muted">· {props.name(agent.owner_user_id)}</span></span>
            <span className="ck-bound-link">{tr("已绑定，查看预览", "Bound · Preview")} <ChevronRightIcon /></span>
          </button>
        ))}</div> : <p>{tr("此范围内尚未绑定。", "Not pinned to any Agent in this scope.")}</p>}
        {state.data.next_cursor && <p className="ck-muted">{tr("仅列前 100 个绑定。", "Showing first 100 bindings.")}</p>}
        <p className="ck-muted">{!admin && tr("其他成员的绑定请由本人或团队管理员核对。", "Other members' bindings are managed by their owners or Team Admins. ")}
          {available ? tr("有读取权限的 Agent 即使未绑定，也可按需检索。", "Agents with read access can still search and open this asset on demand.") : tr("条目未生效或已过期，无法进入当前解析。", "Asset is inactive or expired and excluded from active loadouts.")}</p>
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
        <h3 className="ck-section-title">{tr("共享", "Sharing")}</h3>
        {state.data && (latest ? <ReviewStatusTag status={latest.status} /> : <Tag>{shareLabel(asset, null, app.verification!.user.id)}</Tag>)}
        {latest && <Button variant="text" size="small" onClick={() => navigate(buildPath({ name: "reviews", query: {
          team: member?.team, id: latest.id, status: latest.status, kind: "share", mine: mine ? "1" : undefined,
        } }))}>{tr("查看申请", "View Review")}</Button>}
      </div>
      {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : <>
        <KV label={tr("所属团队", "Team")}>{team?.title ?? member?.team ?? asset.team_id}{team && ` · ${team.name}`}</KV>
        {pending && <p>{tr("等待团队管理员审核，当前可见范围不变。可在申请详情撤回。", "Pending Team Admin approval; visibility remains unchanged until approved.")}</p>}
        {latest?.status === "rejected" && <p className="ck-feedback">{tr("退回理由：", "Rejection reason: ")}{latest.reason || tr("未提供", "None")}<br />{tr("可编辑正文后重新申请。", "Edit the content and resubmit when ready.")}</p>}
        {latest?.status === "approved" && <p>{tr("最近一次共享已通过。当前可见范围以资产为准，绑定请单独核对。", "Latest share approved. Check Agent bindings separately if startup injection is needed.")}</p>}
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
  if (state.loading) return <LoadingState text={tr("取旧版本…", "Loading historical version…")} />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  if (!state.data) return null;
  const rows = lineDiff(state.data.version.content, props.current.content);
  return (
    <div className="ck-diff" role="table" aria-label={tr("版本差异", "Version diff")}>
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
        change_note: "panel edit",
      });
      if ("status" in res) {
        MessagePlugin.info(tr("改动已进入审批队列，等待团队管理员处理。", "Proposed revision submitted to review queue."));
      } else {
        MessagePlugin.success(tr("已保存新版本。", "Saved new version."));
      }
      props.onSaved();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const byteCount = new TextEncoder().encode(content).length;
  const tooBig = byteCount > 256 * 1024;

  return (
    <div className="ck-section">
      {error ? <ErrorBlock error={error} /> : null}
      <label className="ck-field">
        <span className="ck-field-label">{tr("标题", "Title")}</span>
        <Input value={title} onChange={setTitle} placeholder={tr("标题", "Title")} />
      </label>
      <label className="ck-field">
        <span className="ck-field-label">{tr("正文", "Content")}</span>
        <Textarea value={content} onChange={setContent} autosize={{ minRows: 8, maxRows: 30 }} placeholder={tr("正文", "Content")} />
      </label>
      <p className={tooBig ? "ck-error-strong" : "ck-muted"}>
        {tooBig ? tr("超过 256 KiB，hub 会拒绝（PAYLOAD_TOO_LARGE）。", "Exceeds 256 KiB limit (PAYLOAD_TOO_LARGE).") : tr(`当前 ${byteCount} 字节`, `${byteCount} bytes`)}
      </p>
      <div className="ck-row-actions">
        <Button theme="primary" loading={busy} disabled={tooBig || !title.trim() || !content.trim()} onClick={() => void save()}>
          {tr("保存", "Save")}
        </Button>
        <Button variant="outline" onClick={props.onCancel}>
          {tr("取消", "Cancel")}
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
  const visibilityOptions = getVisibilityOptions();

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
        res.status === "pending_review" ? tr("已提交审批，等待团队管理员", "Submitted for Team Admin approval") : tr("可见性已更新", "Visibility updated"),
      );
      if (res.warnings?.similar?.length) {
        const top = res.warnings.similar[0]!;
        const tag = top.reason === "near_duplicate" ? tr("高度相似", "near-duplicate") : tr("疑似口径冲突", "potentially conflicting");
        MessagePlugin.warning(
          tr(
            `共享提醒：发现${tag}的既有资产「${top.title}」（相似度 ${Math.round(top.similarity * 100)}%），建议核对合并。`,
            `Share notice: found ${tag} existing asset "${top.title}" (${Math.round(top.similarity * 100)}% similarity).`,
          ),
        );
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
  const label = needsReview && changed
    ? (props.latest?.status === "rejected"
        ? tr("重新提交申请", "Resubmit Request")
        : visibility === "team"
          ? tr("申请共享到团队", "Request Team Share")
          : tr("提交共享申请", "Submit Share Request"))
    : visibility === "team" && changed
      ? tr("共享到团队", "Share with Team")
      : tr("更新可见性", "Update Visibility");

  return (
    <div className="ck-share">
      {error ? <ErrorBlock error={error} /> : null}
      {changed && <p className="ck-muted">{visibilityLabel(props.asset.visibility)} → {visibilityLabel(visibility)} · {needsReview ? tr("通过后生效，审核人可核对正文。", "Takes effect once approved.") : team ? tr("提交后立即生效。", "Applies immediately.") : tr("按团队策略处理。", "Follows team review policy.")}</p>}
      <div className="ck-row-actions ck-share-actions">
        <label className="ck-field">
          <span className="ck-field-label">{tr("可见范围", "Target Scope")}</span>
          <Select value={visibility} options={visibilityOptions.map((option) => ({ label: `${option.label} (${option.value})`, value: option.value }))}
            onChange={(value) => setVisibility(value as Visibility)} />
        </label>
        {recordsReview && changed && <label className="ck-field">
          <span className="ck-field-label">{tr("申请说明（选填）", "Note (optional)")}</span>
          <Input value={note} onChange={setNote} placeholder={tr("给审批人的说明", "Note for reviewer")} />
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
            placeholder={tr("授予对象（user slug，如 alice）", "Recipient user slug, e.g. alice")}
            style={{ flex: 1 }}
          />
          <p className="ck-muted">{recipient ? tr(`授权给 ${recipient.display_name}`, `Grant to ${recipient.display_name}`) : tr("请填写本团队成员的用户名", "Enter a team member's username")}</p>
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
          MessagePlugin.info(tr("已提交下线审批，状态暂未改变", "Retirement request submitted for review"));
          props.onDone();
          return;
        }
      }
      MessagePlugin.success(tr("已更新", "Status updated"));
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">{tr("资产状态", "Lifecycle Status")}</h3>
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        {props.asset.status === "draft" || props.asset.status === "deprecated" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("activate")}>
            {tr("生效", "Activate")}
          </Button>
        ) : null}
        {props.asset.status === "active" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("deprecate")}>
            {tr("弃用", "Deprecate")}
          </Button>
        ) : null}
        {props.asset.status !== "archived" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("archive")}>
            {tr("归档", "Archive")}
          </Button>
        ) : null}
        {props.asset.status === "archived" ? (
          <Button variant="outline" loading={busy} onClick={() => void run("restore")}>
            {tr("恢复", "Restore")}
          </Button>
        ) : null}
        {props.asset.status === "archived" && (app.verification?.is_system_admin || props.asset.owner_user_id === app.verification?.user.id) ? (
          <Popconfirm content={tr("彻底删除不可恢复，确认？", "Permanently purge all versions and history? This cannot be undone.")} onConfirm={() => void run("purge")}>
            <Button theme="danger" variant="outline" loading={busy}>
              {tr("永久删除", "Purge Permanently")}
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
  const typeOptions = getTypeOptions();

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
      if (created.reused) MessagePlugin.info(tr("这条私有记忆已经存在，已打开原记录。", "Identical private memory already exists; opened existing record."));
      else if (created.warnings?.similar?.length) {
        const top = created.warnings.similar[0]!;
        const tag = top.reason === "near_duplicate" ? tr("高度相似", "near-duplicate") : tr("疑似冲突", "potentially conflicting");
        MessagePlugin.warning(tr(`查重提醒：发现${tag}的既有资产「${top.title}」（相似度 ${Math.round(top.similarity * 100)}%）。`, `Dedup notice: found ${tag} existing asset "${top.title}" (${Math.round(top.similarity * 100)}% similarity).`));
      }
      props.onCreated(created.asset.id);
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const bytes = new TextEncoder().encode(content).length;
  const teamLabel = app.teams.find((entry) => entry.name === app.currentTeam)?.title || app.currentTeam;

  return (
    <WorkDrawer title={tr("新建资产", "New Asset")} context={tr("资产库", "Assets")} onClose={props.onClose}
      footer={<CreateActions busy={busy} onCreate={submit} onCancel={props.onClose}
        disabled={!title.trim() || !content.trim() || bytes > 256 * 1024 || (type === "skill" && !name.trim())} />}>
      <div className="ck-drawer-body">
        <div className="ck-notice"><LockOnIcon /><span>{tr(`保存到 ${teamLabel}，仅自己可见。创建后可在详情里主动共享。`, `Saved privately in ${teamLabel}. You can share it with the team from the detail drawer.`)}</span></div>
        {error ? <ErrorBlock error={error} /> : null}
        <label className="ck-field">
          <span className="ck-field-label">{tr("类型", "Type")}</span>
          <Select
            value={type}
            options={typeOptions.map((o) => ({ label: `${o.label} (${o.value})`, value: o.value }))}
            onChange={(value) => setType(value as AssetType)}
          />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("标题", "Title")}</span>
          <Input value={title} onChange={(value) => setTitle(value)} placeholder={tr("例如：发版前先核对变更记录", "e.g. Verify changelog before release")} maxlength={120} />
        </label>
        {type === "skill" ? (
          <label className="ck-field">
            <span className="ck-field-label">{tr("技能标识", "Skill Slug")}</span>
            <Input value={name} onChange={(value) => setName(value)} placeholder={tr("kebab-case，如 code-review", "kebab-case, e.g. code-review")} />
          </label>
        ) : null}
        <label className="ck-field">
          <span className="ck-field-label">{tr("正文", "Content")}</span>
          <Textarea value={content} onChange={(value) => setContent(value)} autosize={{ minRows: 6, maxRows: 16 }} placeholder={tr("正文（纯文本或 Markdown 源码）", "Body (plain text or Markdown; SKILL.md requires YAML frontmatter)")} />
          <span className={bytes > 256 * 1024 ? "ck-error-strong" : "ck-field-hint"}>{tr(`${bytes} 字节 / 上限 256 KiB`, `${bytes} bytes / 256 KiB max`)}</span>
        </label>
        <details className="ck-options">
        <summary>{tr(`更多选项 · 摘要、标签${type === "memory" ? "、记忆层" : ""}`, `More Options · Summary, Tags${type === "memory" ? ", Layer" : ""}`)}</summary>
        {type === "memory" ? (
          <label className="ck-field">
            <span className="ck-field-label">{tr("记忆层", "Layer")}</span>
            <Select
              value={layer}
              options={[
                { label: memoryLayerLabel("core"), value: "core" },
                { label: memoryLayerLabel("profile"), value: "profile" },
                { label: memoryLayerLabel("atom"), value: "atom" },
              ]}
              onChange={(value) => setLayer(value as MemoryLayer)}
            />
          </label>
        ) : null}
        <label className="ck-field">
          <span className="ck-field-label">{tr("摘要", "Summary")}</span>
          <Input value={summary} onChange={(value) => setSummary(value)} placeholder={tr("可选；进检索与列表", "Optional; indexed for search & catalog")} />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("标签", "Tags")}</span>
          <Input value={tags} onChange={(value) => setTags(value)} placeholder={tr("逗号或空格分隔", "Comma- or space-separated")} />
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
    .map((a) => ({ label: `${a.title} (${assetTypeLabel(a.type)} · v${a.current_version})`, value: a.id }));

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
      MessagePlugin.success(tr(`已合并到目标资产 v${res.version}，本条已归档并建立 supersedes 关联`, `Merged into target v${res.version}; archived this asset with a supersedes link`));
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
        <h3 className="ck-section-title">{tr("合并重复资产", "Merge Duplicate Asset")}</h3>
        <Button variant="text" size="small" onClick={() => setOpen((v) => !v)}>
          {open ? tr("收起", "Hide") : tr("合并到另一条", "Merge Into…")}
        </Button>
      </div>
      {open && (
        <div style={{ display: "grid", gap: 10 }}>
          {error ? <ErrorBlock error={error} /> : null}
          <p className="ck-muted ck-small">
            {tr("将本条记忆的正文/标签/使用量/图谱边合并进目标资产，并归档本条（建立 supersedes 关联保留溯源历史）。", "Merges body, tags, usage counts, and graph links into the selected target asset and archives this record with a supersedes trail.")}
          </p>
          <Select
            value={targetId || undefined}
            options={options}
            placeholder={tr("选择要保留的目标资产", "Select target asset to keep")}
            filterable
            clearable
            loading={peers.loading}
            onChange={(v) => setTargetId(typeof v === "string" ? v : "")}
          />
          <label className="ck-check" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={appendContent} onChange={(e) => setAppendContent(e.target.checked)} />
            <span>{tr("将本条正文追加到目标资产新版本", "Append this asset's body to a new target revision")}</span>
          </label>
          <Input value={note} onChange={setNote} placeholder={tr("合并说明（可选）", "Merge note (optional)")} maxlength={200} />
          <div>
            <Popconfirm
              content={tr("确认把当前资产合并进所选目标资产？当前资产将被归档。", "Merge this asset into the selected target and archive this record?")}
              onConfirm={() => void runMerge()}
            >
              <Button theme="warning" variant="outline" size="small" loading={busy} disabled={!targetId}>
                {tr("确认合并并归档本条", "Confirm Merge & Archive")}
              </Button>
            </Popconfirm>
          </div>
        </div>
      )}
    </section>
  );
}
