import { useState } from "react";
import { Select, Table, Tabs, Tag } from "tdesign-react";
import type { UsageSummary } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import { EmptyState, ErrorBlock, LoadingState, PageHeader, useAsync, AssetStatusTag, AssetTypeTag } from "../app/ui.js";
import { formatNumber, formatTime, hostLabel } from "../lib/format.js";
import { canSeeUsage } from "../lib/roles.js";
import { tr } from "../lib/i18n.js";

const WINDOWS = [7, 30, 90, 180];

/** 用量（panel-design.md §4.6）：窗口 KPI + by_asset / by_agent / cold 三张表。 */
export function UsagePage() {
  const app = useApp();
  const [days, setDays] = useState(90);
  const [tab, setTab] = useState<string | number>("asset");
  const canSee = !!app.currentTeam && canSeeUsage(app.verification!, app.currentTeam);

  const state = useAsync(
    (signal) =>
      canSee
        ? app.call(
            "usage/summary",
            { days, ...(app.currentTeam ? { team: app.currentTeam } : {}) },
            { signal },
          )
        : Promise.resolve(null),
    [days, app.currentTeam, canSee],
  );

  if (!app.currentTeam) {
    return (
      <>
        <PageHeader title={tr("用量统计", "Usage")} />
        <EmptyState title={tr("请先选择团队", "Select a team first")} hint={tr("用量按团队统计。在顶栏切换到某个团队后，这里会显示该团队的注入和打开记录。", "Usage is aggregated per team. Switch to a team in the top bar to inspect injection and open metrics.")} />
      </>
    );
  }

  if (!canSee) {
    return (
      <>
        <PageHeader title={tr("用量统计", "Usage")} />
        <EmptyState title={tr("当前身份看不到用量", "Usage requires Admin privileges")} hint={tr("用量只对 System Admin 和团队管理员开放。", "Usage analytics are available to System Admins and Team Admins only.")} />
      </>
    );
  }

  const data: UsageSummary | null = state.data;
  const injected = data?.by_asset.reduce((n, a) => n + a.injected, 0) ?? 0;
  const opened = data?.by_asset.reduce((n, a) => n + a.opened, 0) ?? 0;
  const activeAssets = data?.by_asset.length ?? 0;

  return (
    <>
      <PageHeader
        title={tr("用量统计", "Usage")}
        description={data ? tr(`窗口 ${data.from} ~ ${data.to}（UTC，${data.days} 天）`, `Window ${data.from} ~ ${data.to} (UTC, ${data.days} days)`) : tr("按 UTC 天聚合", "Aggregated by UTC day")}
        actions={
          <Select
            value={String(days)}
            options={WINDOWS.map((d) => ({ label: tr(`最近 ${d} 天`, `Last ${d} days`), value: String(d) }))}
            onChange={(value) => {
              if (typeof value === "string") setDays(Number(value));
            }}
            style={{ width: 150 }}
          />
        }
      />

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {data ? (
        <>
          <div className="ck-kpis">
            <div className="ck-kpi">
              <span className="ck-kpi-label">{tr("注入次数", "Injections")}</span>
              <strong>{formatNumber(injected)}</strong>
            </div>
            <div className="ck-kpi">
              <span className="ck-kpi-label">{tr("打开次数", "Opens")}</span>
              <strong>{formatNumber(opened)}</strong>
            </div>
            <div className="ck-kpi">
              <span className="ck-kpi-label">{tr("有用量的资产", "Used Assets")}</span>
              <strong>{formatNumber(activeAssets)}</strong>
            </div>
            <div className="ck-kpi">
              <span className="ck-kpi-label">{tr("零用量资产", "Cold Assets")}</span>
              <strong>{formatNumber(data.cold.length)}</strong>
            </div>
          </div>

          <Tabs value={tab} onChange={(value) => setTab(value)}>
            <Tabs.TabPanel value="asset" label={tr(`按资产（${data.by_asset.length}）`, `By Asset (${data.by_asset.length})`)}>
              {data.by_asset.length === 0 ? (
                <EmptyState title={tr("窗口内没有注入记录", "No injection records in this window")} hint={tr("宿主侧要上报 usage/report 才会计数。", "Metrics are recorded when hosts resolve loadouts or open assets.")} />
              ) : (
                <section className="ck-panel">
                <Table
                  rowKey="asset_id"
                  data={[...data.by_asset].sort((a, b) => b.injected - a.injected)}
                  columns={[
                    { colKey: "title", title: tr("资产", "Asset"), ellipsis: true },
                    { colKey: "type", title: tr("类型", "Type"), width: 100, cell: ({ row }) => <AssetTypeTag type={row.type} /> },
                    { colKey: "status", title: tr("状态", "Status"), width: 110, cell: ({ row }) => <AssetStatusTag status={row.status} /> },
                    { colKey: "injected", title: tr("注入", "Injected"), width: 100, cell: ({ row }) => formatNumber(row.injected) },
                    { colKey: "opened", title: tr("打开", "Opened"), width: 100, cell: ({ row }) => formatNumber(row.opened) },
                    { colKey: "owner_user_id", title: tr("拥有者", "Owner"), width: 180, cell: ({ row }) => row.owner_user_id },
                  ]}
                />
                </section>
              )}
            </Tabs.TabPanel>
            <Tabs.TabPanel value="agent" label={tr(`按 Agent（${data.by_agent.length}）`, `By Agent (${data.by_agent.length})`)}>
              {data.by_agent.length === 0 ? (
                <EmptyState title={tr("窗口内没有 Agent 上报", "No Agent usage reported in this window")} />
              ) : (
                <section className="ck-panel">
                <Table
                  rowKey="agent_id"
                  data={[...data.by_agent].sort((a, b) => b.injected - a.injected)}
                  columns={[
                    { colKey: "name", title: "Agent" },
                    { colKey: "host", title: tr("宿主", "Host"), width: 160, cell: ({ row }) => hostLabel(row.host) },
                    { colKey: "injected", title: tr("注入", "Injected"), width: 100, cell: ({ row }) => formatNumber(row.injected) },
                    { colKey: "opened", title: tr("打开", "Opened"), width: 100, cell: ({ row }) => formatNumber(row.opened) },
                    { colKey: "owner_user_id", title: tr("拥有者", "Owner"), width: 180, cell: ({ row }) => row.owner_user_id },
                  ]}
                />
                </section>
              )}
            </Tabs.TabPanel>
            <Tabs.TabPanel value="cold" label={tr(`零用量（${data.cold.length}）`, `Cold Assets (${data.cold.length})`)}>
              <p className="ck-muted">{tr("窗口内零注入的团队资产；治理入口（SOP B.6）。", "Shared team assets with zero injections during this window (governance candidates).")}</p>
              {data.cold.length === 0 ? (
                <EmptyState title={tr("没有零用量资产", "No cold assets")} />
              ) : (
                <section className="ck-panel">
                <Table
                  rowKey="asset_id"
                  data={data.cold}
                  columns={[
                    { colKey: "title", title: tr("资产", "Asset"), ellipsis: true },
                    { colKey: "type", title: tr("类型", "Type"), width: 100, cell: ({ row }) => <AssetTypeTag type={row.type} /> },
                    { colKey: "status", title: tr("状态", "Status"), width: 110, cell: ({ row }) => <AssetStatusTag status={row.status} /> },
                    {
                      colKey: "visibility",
                      title: tr("可见性", "Visibility"),
                      width: 100,
                      cell: ({ row }) => <Tag variant="light">{row.visibility}</Tag>,
                    },
                    { colKey: "updated_at", title: tr("更新时间", "Updated"), width: 150, cell: ({ row }) => formatTime(row.updated_at) },
                  ]}
                />
                </section>
              )}
            </Tabs.TabPanel>
          </Tabs>
        </>
      ) : null}
    </>
  );
}
