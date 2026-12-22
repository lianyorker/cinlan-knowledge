import { useState } from "react";
import { Button, Input, Select, Table, Tag, MessagePlugin, Popconfirm, Tabs } from "tdesign-react";
import type { AclEntry, AclPermission, AclSubjectType, Asset, KeyScope, User, UserKeyInfo } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import {
  EmptyState,
  ErrorBlock,
  KeyReveal,
  LoadingState,
  PageHeader,
  PermissionTag,
  useAsync,
  toApiError,
} from "../app/ui.js";
import { formatTime } from "../lib/format.js";
import { ApiError } from "../lib/api.js";
import { localizedRecord, tr } from "../lib/i18n.js";

/** 访问控制（panel-design.md §4.5）：ACL、我的 key、SA 用户管理。 */
export function AccessPage() {
  const app = useApp();
  const [tab, setTab] = useState<string | number>("keys");
  const isSA = app.verification?.is_system_admin ?? false;

  return (
    <>
      <PageHeader
        title={tr("访问控制", "Access Control")}
        description={tr("谁能读、谁能管；key 只在创建时显示一次。", "Manage personal keys, restricted ACLs, and users. Plaintext keys are shown only once upon creation.")}
      />
      <Tabs value={tab} onChange={(value) => setTab(value)}>
        <Tabs.TabPanel value="keys" label={tr("我的 key", "My Keys")}>
          <MyKeys />
        </Tabs.TabPanel>
        <Tabs.TabPanel value="acl" label={tr("资产 ACL", "Asset ACL")}>
          <AclPanel />
        </Tabs.TabPanel>
        {isSA ? (
          <Tabs.TabPanel value="users" label={tr("用户", "Users")}>
            <UsersPanel />
          </Tabs.TabPanel>
        ) : null}
      </Tabs>
    </>
  );
}

/* ---------- 我的 key ---------- */

function getScopePresets(): { label: string; value: string; scopes: KeyScope[] | null }[] {
  return [
    { label: tr("全部权限（默认）", "Full Access (Default)"), value: "all", scopes: null },
    { label: tr("仅 MCP + 读写", "MCP + Read/Write"), value: "rw_mcp", scopes: ["read", "write", "mcp"] },
    { label: tr("仅 MCP + 只读", "MCP + Read-Only"), value: "ro_mcp", scopes: ["read", "mcp"] },
    { label: tr("仅只读（检索/导出）", "Read-Only (Search / Export)"), value: "ro", scopes: ["read"] },
  ];
}

const SCOPE_LABELS: Record<KeyScope, string> = localizedRecord(
  { read: "只读", write: "写入", mcp: "MCP", admin: "管理" },
  { read: "Read", write: "Write", mcp: "MCP", admin: "Admin" },
);

function MyKeys() {
  const app = useApp();
  const me = app.verification!.user;
  const [version, setVersion] = useState(0);
  const [name, setName] = useState("");
  const [scopePreset, setScopePreset] = useState<string>("all");
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const scopePresets = getScopePresets();

  const state = useAsync((signal) => app.call("user-key/list", { user_id: me.id }, { signal }), [me.id, version]);
  const keys: UserKeyInfo[] = state.data?.keys ?? [];
  const active = keys.filter((k) => k.revoked_at === null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const picked = scopePresets.find((p) => p.value === scopePreset)?.scopes ?? null;
      const res = await app.call("user-key/create", {
        user_id: me.id,
        name: name.trim(),
        ...(picked ? { scopes: picked } : {}),
      });
      setRevealed(res.key.key);
      setName("");
      setScopePreset("all");
      setVersion((v) => v + 1);
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async (key: UserKeyInfo) => {
    setError(null);
    try {
      const res = await app.call("user-key/rotate", { key_id: key.id, user_id: me.id, grace_hours: 24 });
      setRevealed(res.key.key);
      MessagePlugin.success(tr(`已签发新 key，旧 key ${key.prefix}… 将在 24 小时后自动失效`, `New key issued; previous key ${key.prefix}… expires automatically in 24 hours`));
      setVersion((v) => v + 1);
    } catch (cause) {
      setError(toApiError(cause));
    }
  };

  const revoke = async (key: UserKeyInfo) => {
    setError(null);
    try {
      await app.call("user-key/revoke", { key_id: key.id, user_id: me.id });
      MessagePlugin.success(tr(`已吊销 ${key.name}`, `Revoked ${key.name}`));
      setVersion((v) => v + 1);
    } catch (cause) {
      setError(toApiError(cause));
    }
  };

  return (
    <div className="ck-panel">
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        <Input value={name} onChange={(value) => setName(value)} placeholder={tr("key 名称，如 laptop", "Key name, e.g. laptop")} style={{ width: 220 }} />
        <Select
          aria-label={tr("权限范围", "Key scopes")}
          value={scopePreset}
          options={scopePresets.map((p) => ({ label: p.label, value: p.value }))}
          onChange={(v) => setScopePreset(String(v))}
          style={{ width: 210 }}
        />
        <Button theme="primary" loading={busy} disabled={name.trim() === ""} onClick={() => void create()}>
          {tr("新建 key", "New Key")}
        </Button>
      </div>
      <p className="ck-muted">{tr("同一用户可持有多把 key，可按用途收窄权限范围，或点击「轮换」无缝签发新 key（旧 key 保留 24 小时过渡期）。明文仅显示一次。", "Issue multiple keys per user with least-privilege scopes, or click 'Rotate' for zero-downtime replacement (24h grace period). Plaintext is shown once.")}</p>

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {!state.loading && !state.error && keys.length === 0 ? (
        <EmptyState title={tr("还没有 key", "No keys yet")} hint={tr("上面的表单建一把。", "Create one using the form above.")} />
      ) : null}
      {keys.length > 0 ? (
        <Table
          rowKey="id"
          data={keys}
          columns={[
            { colKey: "name", title: tr("名称", "Name") },
            { colKey: "prefix", title: tr("前缀", "Prefix"), width: 120, cell: ({ row }) => <code>{row.prefix}…</code> },
            {
              colKey: "scopes",
              title: tr("权限范围", "Scopes"),
              width: 150,
              cell: ({ row }) =>
                row.scopes && row.scopes.length > 0 ? (
                  <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
                    {row.scopes.map((s) => (
                      <Tag key={s} size="small" variant="outline">
                        {SCOPE_LABELS[s] ?? s}
                      </Tag>
                    ))}
                  </span>
                ) : (
                  <Tag size="small" variant="light">{tr("全部", "Full")}</Tag>
                ),
            },
            { colKey: "created_at", title: tr("创建", "Created"), width: 145, cell: ({ row }) => formatTime(row.created_at) },
            { colKey: "last_used_at", title: tr("最近使用", "Last Used"), width: 145, cell: ({ row }) => formatTime(row.last_used_at) },
            { colKey: "expires_at", title: tr("过期", "Expires"), width: 145, cell: ({ row }) => (row.expires_at ? formatTime(row.expires_at) : <span className="ck-muted">{tr("不过期", "Never")}</span>) },
            {
              colKey: "state",
              title: tr("状态", "Status"),
              width: 96,
              cell: ({ row }) =>
                row.revoked_at ? <Tag variant="light" theme="default">{tr("已吊销", "Revoked")}</Tag> : <Tag variant="light" theme="success">{tr("有效", "Active")}</Tag>,
            },
            {
              colKey: "ops",
              title: "",
              width: 140,
              cell: ({ row }) =>
                row.revoked_at ? null : (
                  <span style={{ display: "inline-flex", gap: 4 }}>
                    <Popconfirm content={tr(`轮换 ${row.name}？将立即签发继承同权限的新 key，旧 key 保留 24 小时后自动失效。`, `Rotate ${row.name}? Issues a new key with identical scopes immediately; old key expires in 24h.`)} onConfirm={() => void rotate(row)}>
                      <Button variant="text" size="small">
                        {tr("轮换", "Rotate")}
                      </Button>
                    </Popconfirm>
                    <Popconfirm content={tr(`吊销 ${row.name}？使用它的宿主会立即失效。`, `Revoke ${row.name}? Any client using it will lose access immediately.`)} onConfirm={() => void revoke(row)}>
                      <Button variant="text" size="small" theme="danger">
                        {tr("吊销", "Revoke")}
                      </Button>
                    </Popconfirm>
                  </span>
                ),
            },
          ]}
        />
      ) : null}
      {active.length === 0 && keys.length > 0 ? <p className="ck-muted">{tr("当前没有有效 key，宿主会连不上 hub。", "No active keys remain; external hosts cannot connect.")}</p> : null}

      <KeyReveal open={revealed !== null} text={revealed ?? ""} onClose={() => setRevealed(null)} />
      <p className="ck-muted ck-small">{tr("当前登录用的 key 若在这里吊销，本页会在下一次请求时退回登录页。", "Revoking the key used for your current browser session will sign you out on the next request.")}</p>
    </div>
  );
}

/* ---------- 资产 ACL ---------- */

function AclPanel() {
  const app = useApp();
  const [assetId, setAssetId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const assets = useAsync(
    (signal) =>
      app.currentTeam
        ? app.call("asset/list", { team: app.currentTeam, limit: 100 }, { signal })
        : Promise.resolve({ items: [] as Asset[], next_cursor: "" }),
    [app.currentTeam],
  );

  const selectedAsset = (assets.data?.items ?? []).find((a) => a.id === assetId) ?? null;
  const aclApplies = selectedAsset?.visibility === "restricted";

  const acl = useAsync(
    (signal) =>
      assetId !== null && aclApplies ? app.call("acl/list", { asset_id: assetId }, { signal }) : Promise.resolve(null),
    [assetId, aclApplies, version],
  );

  const check = useAsync(
    (signal) =>
      assetId !== null && aclApplies ? app.call("acl/check", { asset_id: assetId }, { signal }) : Promise.resolve(null),
    [assetId, aclApplies, version],
  );

  const convertToRestricted = async () => {
    if (assetId === null) return;
    try {
      const res = await app.call("asset/set-visibility", { asset_id: assetId, visibility: "restricted" });
      MessagePlugin.success(res.status === "pending_review" ? tr("已提交审批", "Submitted for review") : tr("已转为 restricted，现在可以按人授权了", "Switched to restricted visibility; you can now grant ACL entries"));
      assets.reload();
      setVersion((v) => v + 1);
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).detail || toApiError(cause).code);
    }
  };

  const entries: AclEntry[] = acl.data?.acl ?? [];

  return (
    <div className="ck-panel">
      <div className="ck-row-actions">
        <Select
          value={assetId ?? undefined}
          options={(assets.data?.items ?? []).map((a) => ({ label: a.title, value: a.id }))}
          placeholder={tr("选一条资产看它的 ACL", "Select an asset to inspect ACL")}
          filterable
          clearable
          loading={assets.loading}
          onChange={(value) => setAssetId(typeof value === "string" ? value : null)}
          style={{ width: 360 }}
        />
      </div>

      {assets.error ? <ErrorBlock error={assets.error} onRetry={assets.reload} /> : null}
      {assetId === null ? (
        <EmptyState title={tr("先选一条资产", "Select an asset first")} hint={tr("ACL 是按资产授权的；asset 所有者与团队角色另有隐式权限。", "ACLs grant per-asset permissions on restricted assets.")} />
      ) : selectedAsset !== null && !aclApplies ? (
        <div style={{ margin: "24px 0", maxWidth: 560 }}>
          <p className="ck-muted">
            {tr(`这条资产是 `, `This asset currently uses `)}<strong>{selectedAsset.visibility}</strong>{tr(" 可见性——ACL 只适用于 restricted 资产。", " visibility — explicit ACLs apply only to restricted assets. ")}
            {selectedAsset.visibility === "team"
              ? tr("team 可见资产全队本就能读，逐人授权没有意义；要按人控制，先转成 restricted。", "Team-visible assets are already readable by all members; switch to restricted to grant per-user access.")
              : tr("私有资产只有所有者能读；要按人授权，先转成 restricted。", "Private assets are readable only by their owner; switch to restricted to grant specific access.")}
          </p>
          <Button theme="primary" onClick={() => void convertToRestricted()}>
            {tr("转为 restricted", "Convert to Restricted")}
          </Button>
        </div>
      ) : (
        <>
          {acl.loading ? <LoadingState /> : null}
          {acl.error ? <ErrorBlock error={acl.error} onRetry={acl.reload} /> : null}
          {check.data ? (
            <p className="ck-muted">
              {tr(`我的权限：读 ${check.data.read ? "有" : "无"} · 管 ${check.data.manage ? "有" : "无"}`, `My effective access: Read ${check.data.read ? "Yes" : "No"} · Manage ${check.data.manage ? "Yes" : "No"}`)}
              {check.data.via ? tr(`（来源：${check.data.via}）`, ` (via: ${check.data.via})`) : ""}
            </p>
          ) : null}

          <GrantForm assetId={assetId} onDone={() => setVersion((v) => v + 1)} />

          {entries.length === 0 && !acl.loading ? (
            <EmptyState title={tr("没有显式 ACL", "No explicit ACL entries")} hint={tr("共享给团队（visibility=team）走的是可见性，不是 ACL。", "Team-wide sharing uses visibility=team rather than individual ACL rows.")} />
          ) : null}
          {entries.length > 0 ? (
            <Table
              rowKey="row_key"
              data={entries.map((entry) => ({
                ...entry,
                row_key: `${entry.asset_id}:${entry.subject_type}:${entry.subject_id}:${entry.permission}`,
              }))}
              columns={[
                { colKey: "subject_type", title: tr("主体", "Subject Type"), width: 120, cell: ({ row }) => subjectLabel(row.subject_type) },
                { colKey: "subject_id", title: tr("对象", "Subject"), cell: ({ row }) => <code>{row.subject_id}</code> },
                { colKey: "permission", title: tr("权限", "Permission"), width: 110, cell: ({ row }) => <PermissionTag permission={row.permission} /> },
                { colKey: "granted_by", title: tr("授予人", "Granted By"), width: 180, cell: ({ row }) => row.granted_by },
                { colKey: "created_at", title: tr("时间", "Granted At"), width: 150, cell: ({ row }) => formatTime(row.created_at) },
                {
                  colKey: "ops",
                  title: "",
                  width: 90,
                  cell: ({ row }) => (
                    <Popconfirm
                      content={tr("撤销这条授权？", "Revoke this ACL entry?")}
                      onConfirm={() => void revokeAcl(app, assetId, row, () => setVersion((v) => v + 1))}
                    >
                      <Button variant="text" size="small" theme="danger">
                        {tr("撤销", "Revoke")}
                      </Button>
                    </Popconfirm>
                  ),
                },
              ]}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function subjectLabel(type: AclSubjectType): string {
  return type === "user" ? tr("用户", "User") : type === "role" ? tr("角色", "Role") : "Agent";
}

async function revokeAcl(
  app: ReturnType<typeof useApp>,
  assetId: string,
  entry: AclEntry,
  done: () => void,
) {
  try {
    await app.call("acl/revoke", {
      asset_id: assetId,
      subject_type: entry.subject_type,
      subject_id: String(entry.subject_id),
      permission: entry.permission,
    });
    MessagePlugin.success(tr("已撤销", "ACL revoked"));
    done();
  } catch (cause) {
    MessagePlugin.error(toApiError(cause).detail || toApiError(cause).code);
  }
}

function GrantForm(props: { assetId: string; onDone(): void }) {
  const app = useApp();
  const [subjectType, setSubjectType] = useState<AclSubjectType>("user");
  const [subjectId, setSubjectId] = useState("");
  const [permission, setPermission] = useState<AclPermission>("read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await app.call("acl/grant", {
        asset_id: props.assetId,
        subject_type: subjectType,
        subject_id: subjectId.trim(),
        permission,
      });
      MessagePlugin.success(tr("已授权", "ACL granted"));
      setSubjectId("");
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-section">
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        <Select
          value={subjectType}
          options={[
            { label: tr("用户", "User"), value: "user" },
            { label: tr("角色", "Role"), value: "role" },
            { label: "Agent", value: "agent" },
          ]}
          onChange={(value) => setSubjectType(value as AclSubjectType)}
          style={{ width: 110 }}
        />
        <Input
          value={subjectId}
          onChange={(value) => setSubjectId(value)}
          placeholder={subjectType === "role" ? tr("member 或 admin", "member or admin") : subjectType === "user" ? tr("user slug 或 id", "user slug or id") : "agent id"}
          style={{ flex: 1 }}
        />
        <Select
          value={permission}
          options={[
            { label: tr("读取", "Read"), value: "read" },
            { label: tr("管理", "Manage"), value: "manage" },
          ]}
          onChange={(value) => setPermission(value as AclPermission)}
          style={{ width: 110 }}
        />
        <Button variant="outline" loading={busy} disabled={subjectId.trim() === ""} onClick={() => void submit()}>
          {tr("授权", "Grant")}
        </Button>
      </div>
    </div>
  );
}

/* ---------- SA 用户管理 ---------- */

function UsersPanel() {
  const app = useApp();
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [newUser, setNewUser] = useState({ name: "", display_name: "", key_name: "default", is_system_admin: false });
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const state = useAsync(
    (signal) =>
      app.call("user/list", { limit: 100, ...(query.trim() ? { query: query.trim() } : {}) }, { signal }),
    [query, version],
  );

  const users: User[] = state.data?.items ?? [];

  const createUser = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await app.call("user/create-with-key", {
        name: newUser.name.trim(),
        display_name: newUser.display_name.trim(),
        key_name: newUser.key_name.trim() || "default",
        is_system_admin: newUser.is_system_admin || undefined,
      });
      setRevealed(res.key.key);
      setCreating(false);
      setNewUser({ name: "", display_name: "", key_name: "default", is_system_admin: false });
      setVersion((v) => v + 1);
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const toggleDisabled = async (user: User) => {
    setError(null);
    try {
      await app.call("user/disable", { user_id: user.id, disabled: user.status !== "disabled" });
      MessagePlugin.success(user.status === "disabled" ? tr("已启用", "User enabled") : tr("已禁用", "User disabled"));
      setVersion((v) => v + 1);
    } catch (cause) {
      setError(toApiError(cause));
    }
  };

  const issueKey = async (user: User) => {
    setError(null);
    try {
      const res = await app.call("user-key/create", { user_id: user.id, name: `for-${user.name}` });
      setRevealed(res.key.key);
    } catch (cause) {
      setError(toApiError(cause));
    }
  };

  return (
    <div className="ck-panel">
      {error ? <ErrorBlock error={error} /> : null}
      <div className="ck-row-actions">
        <Input value={query} onChange={(value) => setQuery(value)} placeholder={tr("搜名字", "Search users")} style={{ width: 240 }} clearable />
        <Button theme="primary" variant="outline" onClick={() => setCreating((c) => !c)}>
          {creating ? tr("收起", "Cancel") : tr("新建用户", "New User")}
        </Button>
      </div>

      {creating ? (
        <div className="ck-section ck-form-grid">
          <label className="ck-field">
            <span className="ck-field-label">slug</span>
            <Input value={newUser.name} onChange={(value) => setNewUser((u) => ({ ...u, name: value }))} placeholder="kebab-case" />
          </label>
          <label className="ck-field">
            <span className="ck-field-label">{tr("显示名", "Display Name")}</span>
            <Input value={newUser.display_name} onChange={(value) => setNewUser((u) => ({ ...u, display_name: value }))} />
          </label>
          <label className="ck-field">
            <span className="ck-field-label">{tr("首个 key 名称", "Initial Key Name")}</span>
            <Input value={newUser.key_name} onChange={(value) => setNewUser((u) => ({ ...u, key_name: value }))} />
          </label>
          <label className="ck-check">
            <input
              type="checkbox"
              checked={newUser.is_system_admin}
              onChange={(e) => setNewUser((u) => ({ ...u, is_system_admin: e.target.checked }))}
            />
            <span>System Admin</span>
          </label>
          <div className="ck-row-actions">
            <Button
              theme="primary"
              loading={busy}
              disabled={!/^[a-z0-9][a-z0-9-]*$/.test(newUser.name.trim()) || newUser.display_name.trim() === ""}
              onClick={() => void createUser()}
            >
              {tr("创建并签发 key", "Create User & Issue Key")}
            </Button>
          </div>
          <p className="ck-muted">{tr("新用户的 key 明文只在这里出现一次。", "The new user's plaintext key will be shown only once.")}</p>
        </div>
      ) : null}

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {!state.loading && !state.error && users.length === 0 ? <EmptyState title={tr("没有用户", "No users found")} hint={tr("换个搜索词，或新建。", "Try another search query or create a new user.")} /> : null}
      {users.length > 0 ? (
        <Table
          rowKey="id"
          data={users}
          columns={[
            { colKey: "name", title: "slug" },
            { colKey: "display_name", title: tr("显示名", "Display Name") },
            {
              colKey: "is_system_admin",
              title: "SA",
              width: 70,
              cell: ({ row }) => (row.is_system_admin ? <Tag variant="light" theme="primary">SA</Tag> : <span className="ck-muted">—</span>),
            },
            {
              colKey: "status",
              title: tr("状态", "Status"),
              width: 100,
              cell: ({ row }) => (row.status === "active" ? <Tag variant="light" theme="success">{tr("有效", "Active")}</Tag> : <Tag variant="light" theme="default">{tr("已禁用", "Disabled")}</Tag>),
            },
            { colKey: "created_at", title: tr("创建", "Created"), width: 150, cell: ({ row }) => formatTime(row.created_at) },
            {
              colKey: "ops",
              title: "",
              width: 200,
              cell: ({ row }) => (
                <div className="ck-row-actions">
                  <Button variant="text" size="small" onClick={() => void issueKey(row)}>
                    {tr("签发 key", "Issue Key")}
                  </Button>
                  <Popconfirm
                    content={row.status === "disabled" ? tr("重新启用这个用户？", "Re-enable this user?") : tr("禁用后该用户所有 key 立即失效。继续？", "Disabling immediately invalidates all keys owned by this user. Continue?")}
                    onConfirm={() => void toggleDisabled(row)}
                  >
                    <Button variant="text" size="small" theme="danger">
                      {row.status === "disabled" ? tr("启用", "Enable") : tr("禁用", "Disable")}
                    </Button>
                  </Popconfirm>
                </div>
              ),
            },
          ]}
        />
      ) : null}

      <KeyReveal open={revealed !== null} text={revealed ?? ""} onClose={() => setRevealed(null)} />
    </div>
  );
}
