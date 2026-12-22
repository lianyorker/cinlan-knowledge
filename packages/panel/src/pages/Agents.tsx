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
import { tr } from "../lib/i18n.js";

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
        title={tr("Agent 配装", "Agent Loadouts")}
        description={admin ? tr("可为团队在用的 Agent 管理绑定。解析时按 Agent 所有者的权限读取。", "Manage bindings for active team Agents. Loadouts resolve using each Agent owner's read permissions.") : tr("这里只列出你的 Agent。其他成员的配装由本人或团队管理员管理。", "Lists your personal Agents. Other members' loadouts are managed by their owners or Team Admins.")}
        actions={member &&
          <>
            <label className="ck-check">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(event) => change({ archived: event.target.checked ? "1" : undefined, cursor: undefined })}
              />
              <span>{tr("含已归档", "Include archived")}</span>
            </label>
            <Button theme="primary" icon={<AddIcon />} onClick={() => setCreating(true)}>
              {tr("新建 Agent", "New Agent")}
            </Button>
          </>
        }
      />
      {!member && <EmptyState title={tr("请先加入团队，再管理 Agent", "Join a team first to manage Agents")} />}
      {asset && <div className="ck-row-actions ck-target">
        {target.error ? <ErrorBlock error={target.error} onRetry={target.reload} /> : target.data && target.data.asset.team_id === member?.team_id
          ? <span>{tr("选择要配置的 Agent", "Pick an Agent to bind")} · {target.data.asset.title}</span> : null}
        <Button variant="text" onClick={() => change({ asset: undefined })}>{tr("取消选择", "Cancel")}</Button>
      </div>}

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {member && !state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={tr("当前范围暂无 Agent", "No Agents in current scope")}
          hint={tr("用「新建 Agent」创建，或请目标 Agent 的所有者在自己的配装里添加。", "Click 'New Agent' to create one, or connect from a client via ck setup.")}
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
              title: tr("Agent 名称", "Agent Name"),
              cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon" data-kind="agent"><RobotIcon /></span>}
                  title={<>{row.name} {row.is_template && <Tag variant="light" theme="primary">{tr("模板", "Template")}</Tag>}</>}
                  meta={`${tr("所有者", "Owner")} · ${people.name(row.owner_user_id)}`} onOpen={() => open(row)} />
              ),
            },
            {
              colKey: "host",
              title: tr("宿主与版本", "Host & Version"),
              width: "26%",
              cell: ({ row }) => (
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>
                    {hostLabel(row.host)}
                    {row.client_version ? <Tag size="small" variant="outline" style={{ marginLeft: 6 }}>v{row.client_version}</Tag> : null}
                  </span>
                  {row.last_digest ? (
                    <span className="ck-muted ck-small">{tr("摘要", "Digest")} <code>{row.last_digest.slice(0, 10)}</code></span>
                  ) : null}
                </div>
              ),
            },
            {
              colKey: "status",
              title: tr("状态", "Status"),
              width: "15%",
              cell: ({ row }) => <AgentStatusTag status={row.status} />,
            },
            {
              colKey: "last_seen_at",
              title: tr("最近连接", "Last Seen"),
              width: "20%",
              cell: ({ row }) => <span className="ck-time">{row.last_seen_at ? formatTime(row.last_seen_at) : tr("尚未连接", "Never connected")}</span>,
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
      MessagePlugin.success(tr("已创建", "Agent created"));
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
    <WorkDrawer title={tr("新建 Agent", "New Agent")} context={tr("Agent 配装", "Agent Loadouts")} onClose={props.onClose}
      footer={<CreateActions busy={busy} disabled={!nameOk} onCreate={submit} onCancel={props.onClose} />}>
      <div className="ck-drawer-body">
        {error ? <p className="ck-login-error">{error}</p> : null}
        <label className="ck-field">
          <span className="ck-field-label">{tr("名称", "Name")}</span>
          <Input value={name} onChange={(value) => setName(value)} placeholder={tr("kebab-case，如 cc-ly", "kebab-case, e.g. cc-ly")} maxlength={64} />
          <span className={name.trim() && !nameOk ? "ck-error-strong" : "ck-field-hint"}>
            {tr("小写字母、数字、连字符；同一团队下自己的 Agent 不能重名。", "Lowercase letters, digits, and hyphens; unique per owner in the team.")}
          </span>
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("宿主", "Host")}</span>
          <HostPicker value={host} onChange={setHost} />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("描述", "Description")}</span>
          <Input value={description} onChange={(value) => setDescription(value)} placeholder={tr("可选", "Optional")} />
        </label>
        {props.admin && <label className="ck-check">
          <Switch value={isTemplate} onChange={(value) => setIsTemplate(value)} />
          <span>{tr("作为团队默认模板的候选（创建后另行设为默认）", "Mark as a team template candidate (set as default separately)")}</span>
        </label>}
        <p className="ck-muted">{tr("也可等宿主首次连接时自动创建。仅预览 ck setup 配置不会创建 Agent。", "Agents are also auto-registered on first client connection. Previewing ck setup does not create an Agent.")}</p>
      </div>
    </WorkDrawer>
  );
}
