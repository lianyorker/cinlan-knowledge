import { useState } from "react";
import { Button, Input, Table, Tag, MessagePlugin } from "tdesign-react";
import { AddIcon, ChevronRightIcon, UsergroupIcon } from "tdesign-icons-react";
import { useApp, useNavigate } from "../app/context.js";
import { CreateActions, EmptyState, PageHeader, RecordEntry, WorkDrawer } from "../app/ui.js";
import { formatTime, isValidSlug } from "../lib/format.js";
import { roleLabel } from "../lib/roles.js";
import { buildPath } from "../lib/router.js";
import { localizedRecord, tr } from "../lib/i18n.js";

const REVIEW_MODE_LABEL = localizedRecord(
  { off: "免审", share: "共享需审批", all: "全部需审批" },
  { off: "Off (Direct)", share: "Share Only", all: "All Changes" },
);

/** 团队列表（panel-design.md §4.4）：SA 看全部团队并可新建；其他人看自己所在的团队。 */
export function TeamsPage() {
  const app = useApp();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const v = app.verification!;

  const rows = app.teams;
  const myTeams = new Map(v.teams.map((t) => [t.team_id, t.role]));
  const open = (id: string) => navigate(buildPath({ name: "team", id }));

  return (
    <>
      <PageHeader
        title={tr("团队", "Teams")}
        description={tr("查看团队成员和权限。管理员可以调整审批策略，设置和同步 Agent 模板。", "View team members and roles. Admins can configure review gates and default Agent templates.")}
        actions={
          v.is_system_admin ? (
            <Button theme="primary" icon={<AddIcon />} onClick={() => setCreating(true)}>
              {tr("新建团队", "New Team")}
            </Button>
          ) : undefined
        }
      />

      {rows.length === 0 && !app.teamsError ? (
        <EmptyState title={tr("还没有团队", "No teams yet")} hint={v.is_system_admin ? tr("新建团队后即可添加成员。", "Create a team first to invite members.") : tr("请联系管理员把你加入团队。", "Ask a System Admin to add you to a team.")} />
      ) : null}

      {rows.length > 0 ? (
        <section className="ck-panel ck-library ck-teams">
        <Table
          rowKey="id"
          data={rows}
          hover
          columns={[
            {
              colKey: "title",
              title: tr("团队名称", "Team"),
              cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon"><UsergroupIcon /></span>} onOpen={() => open(row.id)}
                  title={<>{row.title || row.name} {row.name === app.currentTeam && <Tag theme="primary" variant="light">{tr("当前团队", "Active")}</Tag>}</>}
                  meta={<>{row.name}{row.description && ` · ${row.description}`}</>} />
              ),
            },
            {
              colKey: "my_role",
              title: tr("我的角色", "My Role"),
              width: "16%",
              cell: ({ row }) => <><span className="ck-muted ck-mobile-label">{tr("角色：", "Role: ")}</span>{roleLabel(myTeams.get(row.id))}</>,
            },
            {
              colKey: "review_mode",
              title: tr("审批策略", "Review Policy"),
              width: "17%",
              cell: ({ row }) => <Tag variant="light">{REVIEW_MODE_LABEL[row.review_mode]}</Tag>,
            },
            { colKey: "created_at", title: tr("创建时间", "Created"), width: "20%", cell: ({ row }) => <span className="ck-time">
              <span className="ck-mobile-label">{tr("创建于 ", "Created ")}</span>{formatTime(row.created_at)}
            </span> },
            {
              colKey: "ops", title: tr("操作", "Action"), width: 120,
              cell: ({ row }) => <button type="button" className="ck-open" onClick={(event) => {
                event.stopPropagation();
                open(row.id);
              }}>{v.is_system_admin || myTeams.get(row.id) === "admin" ? tr("管理团队", "Manage") : tr("查看团队", "View")}<ChevronRightIcon /></button>,
            },
          ]}
          onRowClick={({ row }) => open(row.id)}
        />
        </section>
      ) : null}

      {creating && <CreateTeamDrawer
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          app.reloadTeams();
          navigate(buildPath({ name: "team", id }));
        }}
      />}
    </>
  );
}

function CreateTeamDrawer(props: { onClose(): void; onCreated(id: string): void }) {
  const app = useApp();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOk = isValidSlug(name.trim());

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await app.call("team/create", {
        name: name.trim(),
        title: title.trim(),
        description: description.trim() || undefined,
      });
      MessagePlugin.success(tr("团队已创建", "Team created"));
      props.onCreated(res.team.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <WorkDrawer title={tr("新建团队", "New Team")} context={tr("团队", "Teams")} onClose={props.onClose}
      footer={<CreateActions busy={busy} disabled={!nameOk || !title.trim()} onCreate={submit} onCancel={props.onClose} />}>
      <div className="ck-drawer-body">
        {error ? <p className="ck-login-error">{error}</p> : null}
        <label className="ck-field">
          <span className="ck-field-label">{tr("团队标识", "Team Slug")}</span>
          <Input value={name} onChange={setName} placeholder={tr("例如 core-team", "e.g. core-team")} maxlength={64} />
          <span className={name.trim() && !nameOk ? "ck-error-strong" : "ck-field-hint"}>{tr("用于客户端配置，可用小写字母、数字和连字符，不能以连字符开头。", "Used in CLI configs: lowercase letters, digits, and hyphens (cannot start with hyphen).")}</span>
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("显示名", "Display Name")}</span>
          <Input value={title} onChange={(value) => setTitle(value)} placeholder={tr("如 核心团队", "e.g. Core Engineering")} />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">{tr("描述", "Description")}</span>
          <Input value={description} onChange={(value) => setDescription(value)} placeholder={tr("可选", "Optional")} />
        </label>
      </div>
    </WorkDrawer>
  );
}
