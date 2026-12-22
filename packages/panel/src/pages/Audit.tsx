import { useState } from "react";
import { Button, Input, MessagePlugin, Select, Table } from "tdesign-react";
import { ChevronRightIcon, DownloadIcon, FilterIcon, RefreshIcon, SearchIcon } from "tdesign-icons-react";
import type { AuditRecord } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import {
  CopyButton, EmptyState, ErrorBlock, KV, ListPages, LoadingState, PageHeader, RecordEntry,
  UserMark, WorkDrawer, toApiError, useAsync, useMemberNames,
} from "../app/ui.js";
import { auditActions, auditTargets, auditWindow, shortId } from "../lib/audit.js";
import { formatTime } from "../lib/format.js";
import { canSeeAudit } from "../lib/roles.js";

const PAGE = 50;
const EMPTY = { action: "", actor: "", targetType: "", targetId: "", since: "", until: "" };
const ACTIONS = Object.entries(auditActions).map(([value, label]) => ({ label, value }));
const TARGETS = Object.entries(auditTargets).map(([value, label]) => ({ label, value }));

function targetName(record: AuditRecord) {
  return record.target_type ? auditTargets[record.target_type] ?? record.target_type : "未指定";
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function AuditFilter(props: {
  label: string; value: string; placeholder: string; options: { label: string; value: string }[]; onChange(value: string): void;
}) {
  return (
    <label className="ck-field">
      <span className="ck-field-label">{props.label}</span>
      <Select clearable filterable creatable value={props.value || undefined} placeholder={props.placeholder} options={props.options}
        filter={(words, option) => "value" in option && `${option.label} ${option.value}`.toLowerCase().includes(words.toLowerCase())}
        onChange={(value) => props.onChange(String(value ?? ""))} />
    </label>
  );
}

export function AuditPage() {
  const app = useApp();
  const canSee = canSeeAudit(app.verification!, app.currentTeam);
  const team = app.teams.find((item) => item.name === app.currentTeam);
  const people = useMemberNames(canSee ? team?.id : undefined);
  const [fields, setFields] = useState(EMPTY);
  const [query, setQuery] = useState(EMPTY);
  const [more, setMore] = useState(false);
  const [cursor, setCursor] = useState("");
  const [record, setRecord] = useState<AuditRecord | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const valid = auditWindow(fields.since, fields.until) !== null;
  const advanced = [fields.targetId, fields.since, fields.until].filter(Boolean).length;
  const apply = (next: typeof EMPTY) => {
    setQuery({ ...next });
    setCursor("");
  };
  const reset = () => {
    setFields(EMPTY);
    apply(EMPTY);
  };
  const actorName = (id: string) => people.name(id) === id ? shortId(id) : people.name(id);
  const exportAudit = async (format: "csv" | "json") => {
    setExporting(format);
    try {
      const collected: AuditRecord[] = [];
      let next = "";
      for (let page = 0; page < 5; page++) {
        const res = await app.call("audit/list", {
          team: app.currentTeam ?? undefined,
          limit: 100,
          cursor: next,
          action: query.action.trim() || undefined,
          actor_user_id: query.actor.trim() || undefined,
          target_type: query.targetType.trim() || undefined,
          target_id: query.targetId.trim() || undefined,
          ...auditWindow(query.since, query.until),
        });
        collected.push(...res.items);
        if (!res.next_cursor || collected.length >= 500) break;
        next = res.next_cursor;
      }
      if (!collected.length) {
        MessagePlugin.warning("当前筛选条件下没有可导出的审计记录");
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      const scope = app.currentTeam ?? "all";
      if (format === "json") {
        triggerDownload(
          `cinlan-audit-${scope}-${stamp}.json`,
          `${JSON.stringify({ exported_at: new Date().toISOString(), team: app.currentTeam ?? null, count: collected.length, items: collected }, null, 2)}\n`,
          "application/json;charset=utf-8",
        );
      } else {
        const header = ["id", "at", "action", "action_label", "actor_user_id", "actor_name", "actor_agent_id", "target_type", "target_id", "request_id", "detail"];
        const rows = collected.map((r) => [
          r.id,
          r.at,
          r.action,
          auditActions[r.action] ?? r.action,
          r.actor_user_id ?? "",
          r.actor_user_id ? actorName(r.actor_user_id) : "",
          r.actor_agent_id ?? "",
          r.target_type ?? "",
          r.target_id ?? "",
          r.request_id ?? "",
          JSON.stringify(r.detail),
        ].map(csvCell).join(","));
        // 带 UTF-8 BOM，确保 Excel 打开中文不乱码
        triggerDownload(
          `cinlan-audit-${scope}-${stamp}.csv`,
          `\uFEFF${[header.join(","), ...rows].join("\n")}\n`,
          "text/csv;charset=utf-8",
        );
      }
      MessagePlugin.success(`已导出 ${collected.length} 条审计记录（${format.toUpperCase()}）`);
    } catch (err) {
      MessagePlugin.error(toApiError(err).message);
    } finally {
      setExporting(null);
    }
  };
  const state = useAsync((signal) => canSee ? app.call("audit/list", {
    team: app.currentTeam ?? undefined, limit: PAGE, cursor,
    action: query.action.trim() || undefined,
    actor_user_id: query.actor.trim() || undefined,
    target_type: query.targetType.trim() || undefined,
    target_id: query.targetId.trim() || undefined,
    ...auditWindow(query.since, query.until),
  }, { signal }) : Promise.resolve(null), [query, cursor, canSee, app.currentTeam]);

  if (!canSee) return <>
    <PageHeader title="审计" />
    <EmptyState title="当前身份看不到审计" hint="仅系统管理员和团队管理员可查看操作记录。" />
  </>;

  return (
    <>
      <PageHeader title="审计" description="按时间倒序查看操作记录。审计仅保存操作信息，不含资产正文和密钥。"
        actions={<div className="ck-actions">
          <Button variant="outline" icon={<DownloadIcon />} loading={exporting === "csv"} disabled={exporting !== null} onClick={() => void exportAudit("csv")}>导出 CSV</Button>
          <Button variant="outline" icon={<DownloadIcon />} loading={exporting === "json"} disabled={exporting !== null} onClick={() => void exportAudit("json")}>导出 JSON</Button>
          <Button variant="outline" icon={<RefreshIcon />} onClick={() => apply(query)}>刷新</Button>
        </div>} />
      <section className="ck-panel ck-library ck-audit">
        <form className="ck-audit-form" role="search" aria-label="筛选操作记录" onSubmit={(event) => {
          event.preventDefault();
          if (valid) apply(fields);
        }}>
          <div className="ck-audit-fields">
            <AuditFilter label="操作" placeholder="全部操作" value={fields.action} options={ACTIONS}
              onChange={(action) => setFields({ ...fields, action })} />
            <AuditFilter label="执行人" placeholder="成员或用户 ID" value={fields.actor}
              options={people.members.map((person) => ({ label: `${person.display_name} · ${person.user_name}`, value: person.user_id }))}
              onChange={(actor) => setFields({ ...fields, actor })} />
            <AuditFilter label="对象类型" placeholder="全部对象" value={fields.targetType} options={TARGETS}
              onChange={(targetType) => setFields({ ...fields, targetType })} />
            <div className="ck-audit-actions">
              <Button variant="outline" icon={<FilterIcon />} aria-expanded={more} onClick={() => setMore(!more)}>
                {more ? "收起筛选" : `更多筛选${advanced ? ` (${advanced})` : ""}`}
              </Button>
              <Button theme="primary" type="submit" icon={<SearchIcon />} disabled={!valid}>查询</Button>
              <Button variant="text" onClick={reset}>重置</Button>
            </div>
          </div>
          {more && <div className="ck-audit-fields ck-audit-more">
            <label className="ck-field">
              <span className="ck-field-label">对象 ID</span>
              <Input clearable placeholder="输入完整 ID" value={fields.targetId} onChange={(targetId) => setFields({ ...fields, targetId })} />
            </label>
            <label className="ck-field">
              <span className="ck-field-label">起始时间（本地）</span>
              <input type="datetime-local" className="ck-input" value={fields.since} onChange={(event) => setFields({ ...fields, since: event.target.value })} />
            </label>
            <label className="ck-field">
              <span className="ck-field-label">截止时间（本地）</span>
              <input type="datetime-local" className="ck-input" value={fields.until} onChange={(event) => setFields({ ...fields, until: event.target.value })} />
            </label>
          </div>}
          {!valid && <p className="ck-error-strong" role="alert">截止时间不能早于起始时间，请调整时间范围。</p>}
        </form>
        {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.data && <>
          {!state.data.items.length ? <EmptyState title="没有匹配的审计记录" hint="试试其他操作类型或更长的时间范围。"
            action={<Button variant="outline" onClick={reset}>清除筛选</Button>} /> : (
            <Table rowKey="id" data={state.data.items} hover onRowClick={({ row }) => setRecord(row)} columns={[
              { colKey: "action", title: "操作", cell: ({ row }) => (
                <RecordEntry title={auditActions[row.action] ?? row.action}
                  meta={<code>#{row.id} · {row.action}</code>} onOpen={() => setRecord(row)} />
              ) },
              { colKey: "actor", title: "执行人", width: "20%", cell: ({ row }) => (
                <span className="ck-record">
                  {row.actor_user_id && people.name(row.actor_user_id) !== row.actor_user_id && <UserMark name={people.name(row.actor_user_id)} />}
                  <span>{row.actor_user_id ? actorName(row.actor_user_id) : "未记录用户"}
                    {row.actor_agent_id && <span className="ck-meta ck-muted">Agent · {shortId(row.actor_agent_id)}</span>}
                  </span>
                </span>
              ) },
              { colKey: "target", title: "操作对象", width: "23%", cell: ({ row }) => <span className="ck-audit-target">
                {targetName(row)} {row.target_id && <code className="ck-muted">{row.target_id === team?.id ? team.title : shortId(row.target_id)}</code>}
              </span> },
              { colKey: "at", title: "操作时间", width: "20%", cell: ({ row }) => <span className="ck-time">{formatTime(row.at)}</span> },
              { colKey: "detail", title: "详情", width: 92, cell: ({ row }) => (
                <button type="button" className="ck-open" aria-label={`查看记录 ${row.id}`} onClick={(event) => {
                  event.stopPropagation();
                  setRecord(row);
                }}>查看<ChevronRightIcon /></button>
              ) },
            ]} />
          )}
          <ListPages cursor={cursor} pageSize={PAGE} next={state.data.next_cursor} onPage={setCursor} />
        </>}
      </section>
      {record && <WorkDrawer context={`审计详情 · #${record.id}`} title={auditActions[record.action] ?? record.action} onClose={() => setRecord(null)}>
        <div className="ck-drawer-body">
          <KV label="操作时间">{new Date(record.at).toLocaleString("zh-CN", { hour12: false })}</KV>
          <KV label="操作代码"><code>{record.action}</code></KV>
          <KV label="执行人">{record.actor_user_id ? actorName(record.actor_user_id) : "未记录用户"}</KV>
          <KV label="操作对象">{targetName(record)}</KV>
          <section className="ck-section">
            <h3 className="ck-section-title">关联标识</h3>
            <AuditId label="对象 ID" value={record.target_id} />
            <AuditId label="用户 ID" value={record.actor_user_id} />
            <AuditId label="Agent ID" value={record.actor_agent_id} />
            <AuditId label="请求 ID" value={record.request_id} />
          </section>
          <section className="ck-section">
            <h3 className="ck-section-title">操作内容</h3>
            {Object.keys(record.detail).length ? <pre className="ck-code ck-audit-data">{JSON.stringify(record.detail, null, 2)}</pre>
              : <p className="ck-muted">本次操作没有额外信息。</p>}
          </section>
        </div>
      </WorkDrawer>}
    </>
  );
}

function AuditId(props: { label: string; value: string | null }) {
  return props.value && <KV label={props.label}><code>{props.value}</code> <CopyButton text={props.value} /></KV>;
}
