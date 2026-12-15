import { useState } from "react";
import { Button, Input, Table, Tag, MessagePlugin } from "tdesign-react";
import { AddIcon, ChevronRightIcon, UsergroupIcon } from "tdesign-icons-react";
import { useApp, useNavigate } from "../app/context.js";
import { CreateActions, EmptyState, PageHeader, RecordEntry, WorkDrawer } from "../app/ui.js";
import { formatTime, isValidSlug } from "../lib/format.js";
import { roleLabel } from "../lib/roles.js";
import { buildPath } from "../lib/router.js";

const REVIEW_MODE_LABEL = { off: "免审", share: "共享需审批", all: "全部需审批" } as const;

/** 团队列表（panel-design.md §4.4）：SA 看全部团队并可新建；其他人看自己所在的团队。 */
export function TeamsPage() {
  const app = useApp();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const v = app.verification!;

  // 两种身份都用 app.teams：context 已按身份分页拉全（core 的 listTeams 对非 SA 按成员收窄），
  // 页面不再重复请求。「新建团队」仍只对 SA 显示。
  const rows = app.teams;
  const myTeams = new Map(v.teams.map((t) => [t.team_id, t.role]));
  const open = (id: string) => navigate(buildPath({ name: "team", id }));

  return (
    <>
      <PageHeader
        title="团队"
        description="查看团队成员和权限。管理员可以调整审批策略，设置和同步 Agent 模板。"
        actions={
          v.is_system_admin ? (
            <Button theme="primary" icon={<AddIcon />} onClick={() => setCreating(true)}>
              新建团队
            </Button>
          ) : undefined
        }
      />

      {rows.length === 0 && !app.teamsError ? (
        <EmptyState title="还没有团队" hint={v.is_system_admin ? "新建团队后即可添加成员。" : "请联系管理员把你加入团队。"} />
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
              title: "团队名称",
              cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon"><UsergroupIcon /></span>} onOpen={() => open(row.id)}
                  title={<>{row.title || row.name} {row.name === app.currentTeam && <Tag theme="primary" variant="light">当前团队</Tag>}</>}
                  meta={<>{row.name}{row.description && ` · ${row.description}`}</>} />
              ),
            },
            {
              colKey: "my_role",
              title: "我的角色",
              width: "16%",
              cell: ({ row }) => <><span className="ck-muted ck-mobile-label">角色：</span>{roleLabel(myTeams.get(row.id))}</>,
            },
            {
              colKey: "review_mode",
              title: "审批策略",
              width: "17%",
              cell: ({ row }) => <Tag variant="light">{REVIEW_MODE_LABEL[row.review_mode]}</Tag>,
            },
            { colKey: "created_at", title: "创建时间", width: "20%", cell: ({ row }) => <span className="ck-time">
              <span className="ck-mobile-label">创建于 </span>{formatTime(row.created_at)}
            </span> },
            {
              colKey: "ops", title: "操作", width: 120,
              cell: ({ row }) => <button type="button" className="ck-open" onClick={(event) => {
                event.stopPropagation();
                open(row.id);
              }}>{v.is_system_admin || myTeams.get(row.id) === "admin" ? "管理团队" : "查看团队"}<ChevronRightIcon /></button>,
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
      MessagePlugin.success("团队已创建");
      props.onCreated(res.team.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <WorkDrawer title="新建团队" context="团队" onClose={props.onClose}
      footer={<CreateActions busy={busy} disabled={!nameOk || !title.trim()} onCreate={submit} onCancel={props.onClose} />}>
      <div className="ck-drawer-body">
        {error ? <p className="ck-login-error">{error}</p> : null}
        <label className="ck-field">
          <span className="ck-field-label">团队标识</span>
          <Input value={name} onChange={setName} placeholder="例如 core-team" maxlength={64} />
          <span className={name.trim() && !nameOk ? "ck-error-strong" : "ck-field-hint"}>用于客户端配置，可用小写字母、数字和连字符，不能以连字符开头。</span>
        </label>
        <label className="ck-field">
          <span className="ck-field-label">显示名</span>
          <Input value={title} onChange={(value) => setTitle(value)} placeholder="如 核心团队" />
        </label>
        <label className="ck-field">
          <span className="ck-field-label">描述</span>
          <Input value={description} onChange={(value) => setDescription(value)} placeholder="可选" />
        </label>
      </div>
    </WorkDrawer>
  );
}
