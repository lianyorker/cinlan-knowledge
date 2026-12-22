import { useState } from "react";
import { Button, Input, Switch, Table, Tag, MessagePlugin } from "tdesign-react";
import { AddIcon, ChevronRightIcon, RobotIcon } from "tdesign-icons-react";
import type { Agent } from "@cinlan/knowledge-sdk";
import { useApp, useListRoute, useNavigate } from "../app/context.js";
import {
  AgentStatusTag,
  CreateActions,
  EmptyState,
  ErrorBlock,
  LoadingState,
  PageHeader,
  RecordEntry,
  ListPages,
  useAsync,
  useMemberNames,
  WorkDrawer,
} from "../app/ui.js";
import { buildPath } from "../lib/router.js";
import { formatTime, hostLabel, isValidSlug } from "../lib/format.js";
import { HostPicker } from "../components/HostPicker.js";
import { findMembership } from "../lib/roles.js";

/** Agent 列表（panel-design.md §4.3）：按团队列出，点行进详情页（可深链）。 */
export function AgentsPage() {
  const app = useApp();
  const navigate = useNavigate();
  const { query, change } = useListRoute("agents");
  const includeArchived = query.get("archived") === "1";
  const cursor = query.get("cursor") ?? "";
  const asset = query.get("asset") || undefined;
  const member = findMembership(app.verification!, app.currentTeam);
  const people = useMemberNames(member?.team_id);
  const admin = member?.role === "admin";
  const open = (agent: Agent) => navigate(buildPath({ name: "agent", id: agent.id, query: {
    team: member?.team, asset, archived: includeArchived ? "1" : undefined, cursor,
  } }));
  const target = useAsync((signal) => asset ? app.call("asset/get", { asset_id: asset }, { signal }) : Promise.resolve(null), [asset]);
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState(0);

  const state = useAsync(
    (signal) =>
      member ? app.call(
        "agent/list",
        {
          limit: 20, cursor,
          team_id: member.team_id,
          include_archived: includeArchived || undefined,
        },
        { signal },
      ) : Promise.resolve(null),
    [app.currentTeam, includeArchived, cursor, version],
  );

  const rows = state.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Agent 配装"
        description={admin ? "可为团队在用的 Agent 管理绑定。解析时按 Agent 所有者的权限读取。" : "这里只列出你的 Agent。其他成员的配装由本人或团队管理员管理。"}
        actions={member &&
          <>
            <label className="ck-check">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(event) => change({ archived: event.target.checked ? "1" : undefined, cursor: undefined })}
              />
              <span>含已归档</span>
            </label>
            <Button theme="primary" icon={<AddIcon />} onClick={() => setCreating(true)}>
              新建 Agent
            </Button>
          </>
        }
      />
      {!member && <EmptyState title="请先加入团队，再管理 Agent" />}
      {asset && <div className="ck-row-actions ck-target">
        {target.error ? <ErrorBlock error={target.error} onRetry={target.reload} /> : target.data && target.data.asset.team_id === member?.team_id
          ? <span>选择要配置的 Agent · {target.data.asset.title}</span> : null}
        <Button variant="text" onClick={() => change({ asset: undefined })}>取消选择</Button>
      </div>}

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {member && !state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title="当前范围暂无 Agent"
          hint="用「新建 Agent」创建，或请目标 Agent 的所有者在自己的配装里添加。"
        />
      ) : null}

      {!state.loading && !state.error && rows.length > 0 ? (
        <section className="ck-panel ck-library">
        <Table
          rowKey="id"
          data={rows}
          hover
          columns={[
            {
              colKey: "name",
              title: "Agent 名称",
              cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon" data-kind="agent"><RobotIcon /></span>}
                  title={<>{row.name} {row.is_template && <Tag variant="light" theme="primary">模板</Tag>}</>}
                  meta={`所有者 · ${people.name(row.owner_user_id)}`} onOpen={() => open(row)} />
              ),
            },
            {
              colKey: "host",
              title: "宿主与版本",
              width: "26%",
              cell: ({ row }) => (
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>
                    {hostLabel(row.host)}
                    {row.client_version ? <Tag size="small" variant="outline" style={{ marginLeft: 6 }}>v{row.client_version}</Tag> : null}
                  </span>
                  {row.last_digest ? (
                    <span className="ck-muted ck-small">摘要 <code>{row.last_digest.slice(0, 10)}</code></span>
                  ) : null}
                </div>
              ),
            },
            {
              colKey: "status",
              title: "状态",
              width: "15%",
              cell: ({ row }) => <AgentStatusTag status={row.status} />,
            },
            {
              colKey: "last_seen_at",
              title: "最近连接",
              width: "20%",
              cell: ({ row }) => <span className="ck-time">{row.last_seen_at ? formatTime(row.last_seen_at) : "尚未连接"}</span>,
            },
            { colKey: "detail", title: "", width: 44, cell: () => <ChevronRightIcon className="ck-row-arrow" /> },
          ]}
          onRowClick={({ row }) => open(row)}
        />
        </section>
      ) : null}

      <ListPages cursor={cursor} next={state.data?.next_cursor ?? ""} onPage={(value) => change({ cursor: value })} />
      {creating && <CreateAgentDrawer
        admin={admin}
        onClose={() => setCreating(false)}
        onCreated={(agent) => {
          setCreating(false);
          setVersion((v) => v + 1);
          open(agent);
        }}
      />}
    </>
  );
}

function CreateAgentDrawer(props: { admin: boolean; onClose(): void; onCreated(agent: Agent): void }) {
  const app = useApp();
  const [name, setName] = useState("");
  const [host, setHost] = useState("claude-code");
  const [description, setDescription] = useState("");
  const [isTemplate, setIsTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await app.call("agent/create", {
        team: app.currentTeam ?? undefined,
        name: name.trim(),
        host,
        description: description.trim() || undefined,
        is_template: isTemplate || undefined,
      });
      MessagePlugin.success("已创建");
      setName("");
      setDescription("");
      props.onCreated(res.agent);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const nameOk = isValidSlug(name.trim());

  return (
    <WorkDrawer title="新建 Agent" context="Agent 配装" onClose={props.onClose}
      footer={<CreateActions busy={busy} disabled={!nameOk} onCreate={submit} onCancel={props.onClose} />}>
      <div className="ck-drawer-body">
        {error ? <p className="ck-login-error">{error}</p> : null}
        <label className="ck-field">
          <span className="ck-field-label">名称</span>
          <Input value={name} onChange={(value) => setName(value)} placeholder="kebab-case，如 cc-ly" maxlength={64} />
          <span className={name.trim() && !nameOk ? "ck-error-strong" : "ck-field-hint"}>
            小写字母、数字、连字符；同一团队下自己的 Agent 不能重名。
          </span>
        </label>
        <label className="ck-field">
          <span className="ck-field-label">宿主</span>
          <HostPicker value={host} onChange={setHost} />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">描述</span>
          <Input value={description} onChange={(value) => setDescription(value)} placeholder="可选" />
        </label>
        {props.admin && <label className="ck-check">
          <Switch value={isTemplate} onChange={(value) => setIsTemplate(value)} />
          <span>作为团队默认模板的候选（创建后另行设为默认）</span>
        </label>}
        <p className="ck-muted">也可等宿主首次连接时自动创建。仅预览 ck setup 配置不会创建 Agent。</p>
      </div>
    </WorkDrawer>
  );
}
