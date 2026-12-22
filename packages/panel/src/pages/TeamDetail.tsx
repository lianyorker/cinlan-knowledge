import { useState } from "react";
import { Button, Input, Select, Table, Tag, MessagePlugin, Popconfirm } from "tdesign-react";
import { ArrowLeftIcon, ChevronRightIcon, RobotIcon, TaskCheckedIcon, UserAddIcon, UsergroupIcon } from "tdesign-icons-react";
import type { Team, TeamMember, TeamRole } from "@cinlan/knowledge-sdk";
import { useApp, useNavigate } from "../app/context.js";
import {
  EmptyState,
  ErrorBlock,
  KV,
  LoadingState,
  PageHeader,
  UserMark,
  useAsync,
  toApiError,
} from "../app/ui.js";
import { formatTime, hostLabel } from "../lib/format.js";
import { BASE, buildPath } from "../lib/router.js";
import { canManageTeam } from "../lib/roles.js";
import { ApiError } from "../lib/api.js";
import { tr } from "../lib/i18n.js";

function getReviewModeOptions() {
  return [
    { label: tr("免审", "Off (Direct)"), value: "off" },
    { label: tr("共享需审批", "Share Only"), value: "share" },
    { label: tr("全部需审批", "All Changes"), value: "all" },
  ];
}

/** 团队详情（panel-design.md §4.4）：成员与角色、审批策略、默认模板；深链 /panel/teams/:id。 */
export function TeamDetailPage({ teamId }: { teamId: string }) {
  const app = useApp();
  const navigate = useNavigate();
  const [version, setVersion] = useState(0);

  const state = useAsync(
    (signal) =>
      Promise.all([
        app.call("team/get", { team_id: teamId }, { signal }),
        app.call("team-member/list", { team_id: teamId }, { signal }),
        app.call("agent/get-default-template", { team_id: teamId }, { signal }),
      ]),
    [teamId, version],
  );

  const team: Team | null = state.data?.[0]?.team ?? null;
  const members: TeamMember[] = state.data?.[1]?.members ?? [];
  const template = state.data?.[2]?.agent ?? null;
  const canManage = canManageTeam(app.verification!, team?.name ?? null);
  const reload = () => setVersion((v) => v + 1);

  if (state.loading) return <LoadingState />;
  if (state.error) return <ErrorBlock error={state.error} onRetry={state.reload} />;
  if (!team) return <EmptyState title={tr("团队不存在或无权查看", "Team does not exist or access denied")} />;

  return (
    <>
      <PageHeader
        title={team.title}
        description={tr(`团队标识 ${team.name} · 创建于 ${formatTime(team.created_at)}`, `Slug ${team.name} · Created ${formatTime(team.created_at)}`)}
        actions={
          <Button variant="outline" icon={<ArrowLeftIcon />} onClick={() => navigate(`${BASE}/teams`)}>
            {tr("返回团队列表", "Back to Teams")}
          </Button>
        }
      />

      <div className="ck-detail-grid ck-team-grid">
        <section className="ck-panel ck-members">
          <h2 className="ck-panel-title"><UsergroupIcon />{tr("团队成员", "Team Members")} <span className="ck-count">{members.length}</span></h2>
          {canManage ? <AddMember teamId={team.id} onDone={reload} /> : null}
          {members.length === 0 ? (
            <EmptyState title={tr("还没有成员", "No members yet")} hint={canManage ? tr("输入用户名，将已有账号加入团队。", "Enter an existing username to add them to this team.") : tr("请团队管理员添加成员。", "Ask a Team Admin to add members.")} />
          ) : (
            <Table
              rowKey="user_id"
              data={members}
              columns={[
                {
                  colKey: "display_name",
                  title: tr("成员", "Member"),
                  cell: ({ row }) => (
                    <span className="ck-record">
                      <UserMark name={row.display_name || row.user_name} />
                      <span className="ck-record-text">
                        <span className="ck-record-title">{row.display_name}{row.user_id === app.verification?.user.id && tr("（我）", " (me)")}</span>
                        <span className="ck-muted ck-meta">@{row.user_name}</span>
                      </span>
                    </span>
                  ),
                },
                {
                  colKey: "role",
                  title: tr("角色", "Role"),
                  width: 128,
                  cell: ({ row }) =>
                    canManage ? (
                      <Select
                        aria-label={tr(`${row.display_name} 的角色`, `${row.display_name}'s role`)}
                        value={row.role}
                        options={[
                          { label: tr("成员", "Member"), value: "member" },
                          { label: tr("管理员", "Admin"), value: "admin" },
                        ]}
                        onChange={(value) => {
                          if (typeof value !== "string") return;
                          void setRole(team.id, row, value as TeamRole);
                        }}
                      />
                    ) : (
                      <Tag variant="light">{row.role === "admin" ? tr("管理员", "Admin") : tr("成员", "Member")}</Tag>
                    ),
                },
                { colKey: "joined_at", title: tr("加入时间", "Joined"), width: 156, cell: ({ row }) => <span className="ck-time">
                  <span className="ck-mobile-label">{tr("加入于 ", "Joined ")}</span>{formatTime(row.joined_at)}
                </span> },
                {
                  colKey: "ops",
                  title: canManage ? tr("操作", "Action") : "",
                  width: canManage ? 82 : 1,
                  cell: ({ row }) =>
                    canManage ? (
                      <Popconfirm
                        content={tr(`把 ${row.user_name} 移出 ${team.name}？`, `Remove ${row.user_name} from ${team.name}?`)}
                        onConfirm={() => void removeMember(team.id, row)}
                      >
                        <Button variant="text" size="small" theme="danger">
                          {tr("移除", "Remove")}
                        </Button>
                      </Popconfirm>
                    ) : null,
                },
              ]}
            />
          )}
        </section>

        <aside className="ck-team-settings">
          <section className="ck-panel">
          <h2 className="ck-panel-title"><TaskCheckedIcon />{tr("审核设置", "Review Policy")}</h2>
          {canManage ? (
            <PolicyForm team={team} onDone={() => { app.reloadTeams(); reload(); }} />
          ) : (
            <>
              <KV label={tr("审批策略", "Policy")}>{team.review_mode === "off" ? tr("免审", "Off (Direct)") : team.review_mode === "share" ? tr("共享需审批", "Share Only") : tr("全部需审批", "All Changes")}</KV>
              <KV label={tr("自审", "Self-Approval")}>{tr("团队管理员可审自己的申请：", "Admins may approve their own requests: ")}{team.allow_self_approve ? tr("是", "Yes") : tr("否", "No")}</KV>
            </>
          )}

          </section>
          <section className="ck-panel">
            <h2 className="ck-panel-title"><RobotIcon />{tr("默认 Agent 模板", "Default Agent Template")}</h2>
            {template ? (
              <>
                <button type="button" className="ck-entry ck-template-link" onClick={() => navigate(buildPath({ name: "agent", id: template.id, query: { team: team.name } }))}>
                  <span>{template.name}<span className="ck-meta ck-muted">{hostLabel(template.host)}</span></span>
                  <ChevronRightIcon />
                </button>
                {canManage ? <SyncTemplateButton teamId={team.id} onDone={reload} /> : null}
              </>
            ) : (
              <p className="ck-muted">{tr("尚未设置默认模板。", "No default template set.")} {canManage && tr("请在模板 Agent 的详情页选择「设为团队默认」。", "Open a template Agent's detail page and click 'Set as Team Default'.")}</p>
            )}
          </section>

          {app.verification?.is_system_admin ? (
            <section className="ck-panel ck-danger-zone">
              <h3 className="ck-section-title">{tr("危险操作", "Danger Zone")}</h3>
              <Popconfirm content={tr("删除团队会连同成员关系一起移除；资产与 Agent 需先自行清理。确认？", "Deleting this team removes all memberships; assets and Agents must be cleaned up first. Confirm?")} onConfirm={() => void deleteTeam()}>
                <Button variant="outline" theme="danger">
                  {tr("删除团队", "Delete Team")}
                </Button>
              </Popconfirm>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );

  async function setRole(id: string, row: TeamMember, role: TeamRole) {
    try {
      await app.call("team-member/set-role", { team_id: id, user_id: row.user_id, role });
      MessagePlugin.success(tr(`${row.user_name} 的角色已改为 ${role === "admin" ? "管理员" : "成员"}`, `${row.user_name}'s role updated to ${role === "admin" ? "Admin" : "Member"}`));
      reload();
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).detail || describe(toApiError(cause)));
    }
  }

  async function removeMember(id: string, row: TeamMember) {
    try {
      await app.call("team-member/remove", { team_id: id, user_id: row.user_id });
      MessagePlugin.success(tr("已移除", "Member removed"));
      reload();
    } catch (cause) {
      MessagePlugin.error(describe(toApiError(cause)));
    }
  }

  async function deleteTeam() {
    try {
      await app.call("team/delete", { team_id: team!.id });
      MessagePlugin.success(tr("团队已删除", "Team deleted"));
      app.reloadTeams();
      navigate(`${BASE}/teams`);
    } catch (cause) {
      MessagePlugin.error(describe(toApiError(cause)));
    }
  }
}

function describe(error: ApiError): string {
  return error.detail || error.code;
}

function AddMember(props: { teamId: string; onDone(): void }) {
  const app = useApp();
  const [user, setUser] = useState("");
  const [role, setRole] = useState<TeamRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await app.call("team-member/add", { team_id: props.teamId, user: user.trim(), role });
      MessagePlugin.success(tr("已加入", "Member added"));
      setUser("");
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-invite">
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        <label className="ck-field">
          <span className="ck-field-label">{tr("用户名", "Username")}</span>
          <Input value={user} onChange={setUser} placeholder={tr("输入已有账号的用户名", "Existing user slug")} />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("团队角色", "Team Role")}</span>
        <Select
          value={role}
          options={[
            { label: tr("成员", "Member"), value: "member" },
            { label: tr("管理员", "Admin"), value: "admin" },
          ]}
          onChange={(value) => {
            if (typeof value === "string") setRole(value as TeamRole);
          }}
        />
        </label>
        <Button theme="primary" icon={<UserAddIcon />} loading={busy} disabled={user.trim() === ""} onClick={() => void submit()}>
          {tr("添加", "Add")}
        </Button>
      </div>
      <p className="ck-muted">{tr("还没有账号？请系统管理员先在「访问控制」中创建用户。", "User doesn't exist yet? Ask a System Admin to create one under Access Control.")}</p>
    </div>
  );
}

function PolicyForm(props: { team: Team; onDone(): void }) {
  const app = useApp();
  const [reviewMode, setReviewMode] = useState(props.team.review_mode);
  const [selfApprove, setSelfApprove] = useState(props.team.allow_self_approve);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const dirty = reviewMode !== props.team.review_mode || selfApprove !== props.team.allow_self_approve;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await app.call("team/update", {
        team_id: props.team.id,
        review_mode: reviewMode,
        allow_self_approve: selfApprove,
      });
      MessagePlugin.success(tr("策略已更新", "Policy updated"));
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-section ck-policy">
      {error ? <ErrorBlock error={error} /> : null}
      <label className="ck-field">
        <span className="ck-field-label">{tr("审批策略", "Review Gate")}</span>
        <Select value={reviewMode} options={getReviewModeOptions()} onChange={(value) => setReviewMode(value as Team["review_mode"])} />
      </label>
      <label className="ck-check">
        <input type="checkbox" checked={selfApprove} onChange={(e) => setSelfApprove(e.target.checked)} />
        <span>{tr("允许管理员审批自己的申请", "Allow Team Admins to approve their own requests")}</span>
      </label>
      <div className="ck-row-actions">
        <Button theme="primary" loading={busy} disabled={!dirty} onClick={() => void save()}>
          {tr("保存策略", "Save Policy")}
        </Button>
        {dirty && <span className="ck-muted ck-small">{tr("有未保存的修改", "Unsaved changes")}</span>}
      </div>
    </div>
  );
}

function SyncTemplateButton(props: { teamId: string; onDone(): void }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const sync = async () => {
    setBusy(true);
    setError(null);
    try {
      const list = await app.call("agent/list", { team_id: props.teamId, limit: 100 });
      let applied = 0;
      let removed = 0;
      for (const agent of list.items) {
        if (agent.is_template || agent.status !== "active") continue;
        const res = await app.call("loadout/sync-template", { agent_id: agent.id, mode: "add-missing" });
        applied += res.applied;
        removed += res.removed;
      }
      void removed;
      MessagePlugin.success(tr(`模板已同步到团队 Agent：新增 ${applied} 条绑定`, `Template synced to team Agents: +${applied} binding(s)`));
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-sync">
      {error ? <ErrorBlock error={error} /> : null}
      <p className="ck-muted">{tr("只补充缺少的绑定，保留每个 Agent 的手动配置。", "Adds missing template bindings while preserving each Agent's manual items.")}</p>
      <Popconfirm content={tr("确认向团队在用 Agent 补充默认模板的绑定？", "Sync missing default template bindings to all active team Agents?")} onConfirm={() => void sync()}>
        <Button variant="outline" loading={busy}>
          {tr("同步到团队 Agent", "Sync to Team Agents")}
        </Button>
      </Popconfirm>
    </div>
  );
}
