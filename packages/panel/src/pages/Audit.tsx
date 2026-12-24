import { useState } from "react";
import { Button, Input, MessagePlugin, Select, Switch, Table, Tag } from "tdesign-react";
import { ChevronRightIcon, DownloadIcon, FilterIcon, RefreshIcon, SearchIcon } from "tdesign-icons-react";
import { Activity, History } from "lucide-react";
import type { AuditRecord } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import {
  CopyButton, EmptyState, ErrorBlock, KV, ListPages, LoadingState, PageHeader, RecordEntry,
  UserMark, WorkDrawer, toApiError, useAsync, useMemberNames,
} from "../app/ui.js";
import { auditActions, auditTargets, auditWindow, shortId } from "../lib/audit.js";
import { formatNumber, formatTime } from "../lib/format.js";
import { canSeeAudit } from "../lib/roles.js";
import { isEn, tr } from "../lib/i18n.js";

const PAGE = 50;
const EMPTY = { action: "", actor: "", targetType: "", targetId: "", since: "", until: "" };
type AuditTab = "audit" | "llm";
type QuickCategory = "all" | "evolution" | "access" | "asset";

const CATEGORY_MATCHERS: Record<Exclude<QuickCategory, "all">, (action: string) => boolean> = {
  evolution: (a) =>
    a.startsWith("evolution/") ||
    a.startsWith("cognitive/") ||
    a.startsWith("brain/") ||
    a.startsWith("trajectory/") ||
    a.startsWith("decision/") ||
    a.startsWith("hypothesis/") ||
    a.startsWith("page/") ||
    a.startsWith("entity/"),
  access: (a) =>
    a.startsWith("review/") ||
    a.startsWith("acl/") ||
    a.startsWith("user") ||
    a.startsWith("team"),
  asset: (a) => a.startsWith("asset/") || a.startsWith("inbox/") || a.startsWith("session/") || a.startsWith("link/"),
};

function targetName(record: AuditRecord) {
  return record.target_type ? auditTargets[record.target_type] ?? record.target_type : tr("未指定", "Unspecified");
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
  const isSA = app.verification?.is_system_admin ?? false;
  const team = app.teams.find((item) => item.name === app.currentTeam);
  const people = useMemberNames(canSee ? team?.id : undefined);
  const [tab, setTab] = useState<AuditTab>(() => (isSA && app.route.query.get("tab") === "llm" ? "llm" : "audit"));
  const [category, setCategory] = useState<QuickCategory>("all");
  const [fields, setFields] = useState(EMPTY);
  const [query, setQuery] = useState(EMPTY);
  const [more, setMore] = useState(false);
  const [cursor, setCursor] = useState("");
  const [record, setRecord] = useState<AuditRecord | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const [llmOnlyErr, setLlmOnlyErr] = useState(false);
  const [llmKey, setLlmKey] = useState(0);

  const switchTab = (next: AuditTab) => {
    setTab(next);
    const params = new URLSearchParams(location.search);
    if (next === "audit") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    history.replaceState(history.state, "", qs ? `${location.pathname}?${qs}` : location.pathname);
  };

  const valid = auditWindow(fields.since, fields.until) !== null;
  const advanced = [fields.targetId, fields.since, fields.until].filter(Boolean).length;
  const actionOptions = Object.keys(auditActions).map((value) => ({ label: auditActions[value] ?? value, value }));
  const targetOptions = Object.keys(auditTargets).map((value) => ({ label: auditTargets[value] ?? value, value }));
  const apply = (next: typeof EMPTY) => {
    setQuery({ ...next });
    setCursor("");
  };
  const reset = () => {
    setFields(EMPTY);
    setCategory("all");
    apply(EMPTY);
  };
  const actorName = (id: string) => people.name(id) === id ? shortId(id) : people.name(id);
  const fetchLimit = category === "all" ? PAGE : 100;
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
        MessagePlugin.warning(tr("当前筛选条件下没有可导出的审计记录", "No audit records match the active filters"));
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
        triggerDownload(
          `cinlan-audit-${scope}-${stamp}.csv`,
          `\uFEFF${[header.join(","), ...rows].join("\n")}\n`,
          "text/csv;charset=utf-8",
        );
      }
      MessagePlugin.success(tr(`已导出 ${collected.length} 条审计记录（${format.toUpperCase()}）`, `Exported ${collected.length} audit record(s) (${format.toUpperCase()})`));
    } catch (err) {
      MessagePlugin.error(toApiError(err).message);
    } finally {
      setExporting(null);
    }
  };
  const state = useAsync((signal) => canSee && tab === "audit" ? app.call("audit/list", {
    team: app.currentTeam ?? undefined, limit: fetchLimit, cursor,
    action: query.action.trim() || undefined,
    actor_user_id: query.actor.trim() || undefined,
    target_type: query.targetType.trim() || undefined,
    target_id: query.targetId.trim() || undefined,
    ...auditWindow(query.since, query.until),
  }, { signal }) : Promise.resolve(null), [query, cursor, canSee, tab, fetchLimit, app.currentTeam]);

  const llmLogsState = useAsync(
    (signal) => isSA && tab === "llm"
      ? app.call("cognitive/llm-logs", { limit: 60, only_errors: llmOnlyErr }, { signal })
      : Promise.resolve(null),
    [isSA, tab, llmOnlyErr, llmKey],
  );

  const visibleItems = state.data
    ? category === "all"
      ? state.data.items
      : state.data.items.filter((row) => CATEGORY_MATCHERS[category](row.action))
    : [];

  if (!canSee) return <>
    <PageHeader title={tr("审计与日志", "Audit & Logs")} />
    <EmptyState title={tr("当前身份看不到审计与日志", "Audit & Logs requires Admin privileges")} hint={tr("仅系统管理员和团队管理员可查看操作记录。", "Only System Admins and Team Admins can inspect operation logs.")} />
  </>;

  return (
    <>
      <PageHeader
        title={tr("审计与日志", "Audit & Logs")}
        description={tr("集中查看操作审计流水与大模型调用日志。只记录脱敏元数据，绝不含资产正文与明文密钥。", "Centralized view of append-only audit events and redacted LLM request logs. Never stores asset bodies or secrets.")}
        actions={<div className="ck-actions">
          {tab === "audit" && (
            <>
              <Button variant="outline" icon={<DownloadIcon />} loading={exporting === "csv"} disabled={exporting !== null} onClick={() => void exportAudit("csv")}>{tr("导出 CSV", "Export CSV")}</Button>
              <Button variant="outline" icon={<DownloadIcon />} loading={exporting === "json"} disabled={exporting !== null} onClick={() => void exportAudit("json")}>{tr("导出 JSON", "Export JSON")}</Button>
            </>
          )}
          <Button variant="outline" icon={<RefreshIcon />} onClick={() => tab === "audit" ? apply(query) : setLlmKey((n) => n + 1)}>{tr("刷新", "Refresh")}</Button>
        </div>}
      />

      {isSA && (
        <div className="ck-page-tabs" role="tablist" aria-label={tr("审计与日志切换", "Audit and log tabs")}>
          <button type="button" role="tab" className="ck-page-tab-btn" data-active={tab === "audit"} onClick={() => switchTab("audit")}>
            <History size={15} />{tr("操作审计流水", "Operation Audit Trail")}
          </button>
          <button type="button" role="tab" className="ck-page-tab-btn" data-active={tab === "llm"} onClick={() => switchTab("llm")}>
            <Activity size={15} />{tr("LLM 调用日志", "LLM Request Logs")}
          </button>
        </div>
      )}

      {tab === "llm" && isSA ? (
        <section className="ck-panel ck-library" aria-label={tr("LLM 调用日志", "LLM Request Logs")}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {llmLogsState.data && (
                <>
                  <Tag variant="light">{tr("总计", "Total")}: {llmLogsState.data.summary.total}</Tag>
                  <Tag variant="light" theme="success">{tr("成功", "OK")}: {llmLogsState.data.summary.ok}</Tag>
                  <Tag variant="light" theme={llmLogsState.data.summary.failed > 0 ? "danger" : "default"}>
                    {tr("失败", "Failed")}: {llmLogsState.data.summary.failed}
                  </Tag>
                  <Tag variant="light" theme="primary">
                    {tr("平均耗时", "Avg Latency")}: {llmLogsState.data.summary.avg_latency_ms} ms
                  </Tag>
                  <Tag variant="light">{tr("累计 Token", "Total Tokens")}: {formatNumber(llmLogsState.data.summary.total_tokens)}</Tag>
                </>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12.5, color: "var(--ck-muted)" }}>{tr("仅看失败", "Errors only")}</span>
              <Switch value={llmOnlyErr} onChange={(v) => setLlmOnlyErr(Boolean(v))} />
            </div>
          </div>
          {llmLogsState.loading ? (
            <LoadingState text={tr("正在读取 LLM 调用日志…", "Loading LLM request logs…")} />
          ) : llmLogsState.error ? (
            <ErrorBlock error={llmLogsState.error} onRetry={llmLogsState.reload} />
          ) : (llmLogsState.data?.logs.length ?? 0) === 0 ? (
            <EmptyState
              title={tr("暂无 LLM 调用记录", "No LLM request logs yet")}
              hint={tr("执行 AI 深度问答、自主推演、活页面刷新或沙盒提取后，调用遥测将自动记录在此。", "Run Agentic Reflect, Dreaming, Living Page refresh, or Sandbox extraction to populate telemetry.")}
            />
          ) : (
            <Table
              rowKey="id"
              size="small"
              data={llmLogsState.data!.logs}
              columns={[
                { colKey: "operation", title: tr("操作", "Operation"), width: 210, cell: ({ row }) => <code style={{ whiteSpace: "nowrap" }}>{row.operation}</code> },
                { colKey: "model", title: tr("模型", "Model"), width: 170 },
                {
                  colKey: "ok",
                  title: tr("状态", "Status"),
                  width: 80,
                  cell: ({ row }) => <Tag size="small" variant="light" theme={row.ok ? "success" : "danger"}>{row.ok ? "OK" : "ERR"}</Tag>,
                },
                { colKey: "latency_ms", title: tr("耗时", "Latency"), width: 92, cell: ({ row }) => `${row.latency_ms} ms` },
                {
                  colKey: "tokens",
                  title: "Tokens",
                  width: 112,
                  cell: ({ row }) =>
                    row.prompt_tokens !== null || row.completion_tokens !== null
                      ? `${row.prompt_tokens ?? 0} / ${row.completion_tokens ?? 0}`
                      : `${row.prompt_chars}c`,
                },
                {
                  colKey: "error",
                  title: tr("脱敏详情", "Redacted Detail"),
                  cell: ({ row }) => <span className="ck-muted ck-small">{row.error ?? "—"}</span>,
                },
                { colKey: "created_at", title: tr("时间", "Time"), width: 160, cell: ({ row }) => formatTime(row.created_at) },
              ]}
            />
          )}
        </section>
      ) : (
      <section className="ck-panel ck-library ck-audit">
        <div className="ck-filter-pills" role="group" aria-label={tr("审计分类快捷筛选", "Audit category filter")}>
          {(
            [
              ["all", tr("全部", "All")],
              ["evolution", tr("自进化与模型", "Evolution & Models")],
              ["access", tr("权限与审批", "Access & Reviews")],
              ["asset", tr("资产变更", "Asset Changes")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="ck-filter-pill"
              data-active={category === id}
              onClick={() => { setCategory(id); setCursor(""); }}
            >
              {label}
            </button>
          ))}
        </div>
        <form className="ck-audit-form" role="search" aria-label={tr("筛选操作记录", "Filter audit records")} onSubmit={(event) => {
          event.preventDefault();
          if (valid) apply(fields);
        }}>
          <div className="ck-audit-fields">
            <AuditFilter label={tr("操作", "Action")} placeholder={tr("全部操作", "All actions")} value={fields.action} options={actionOptions}
              onChange={(action) => setFields({ ...fields, action })} />
            <AuditFilter label={tr("执行人", "Actor")} placeholder={tr("成员或用户 ID", "Member or user ID")} value={fields.actor}
              options={people.members.map((person) => ({ label: `${person.display_name} · ${person.user_name}`, value: person.user_id }))}
              onChange={(actor) => setFields({ ...fields, actor })} />
            <AuditFilter label={tr("对象类型", "Target Type")} placeholder={tr("全部对象", "All targets")} value={fields.targetType} options={targetOptions}
              onChange={(targetType) => setFields({ ...fields, targetType })} />
            <div className="ck-audit-actions">
              <Button variant="outline" icon={<FilterIcon />} aria-expanded={more} onClick={() => setMore(!more)}>
                {more ? tr("收起筛选", "Less") : `${tr("更多筛选", "More Filters")}${advanced ? ` (${advanced})` : ""}`}
              </Button>
              <Button theme="primary" type="submit" icon={<SearchIcon />} disabled={!valid}>{tr("查询", "Filter")}</Button>
              <Button variant="text" onClick={reset}>{tr("重置", "Reset")}</Button>
            </div>
          </div>
          {more && <div className="ck-audit-fields ck-audit-more">
            <label className="ck-field">
              <span className="ck-field-label">{tr("对象 ID", "Target ID")}</span>
              <Input clearable placeholder={tr("输入完整 ID", "Full target ID")} value={fields.targetId} onChange={(targetId) => setFields({ ...fields, targetId })} />
            </label>
            <label className="ck-field">
              <span className="ck-field-label">{tr("起始时间（本地）", "From (local)")}</span>
              <input type="datetime-local" className="ck-input" value={fields.since} onChange={(event) => setFields({ ...fields, since: event.target.value })} />
            </label>
            <label className="ck-field">
              <span className="ck-field-label">{tr("截止时间（本地）", "Until (local)")}</span>
              <input type="datetime-local" className="ck-input" value={fields.until} onChange={(event) => setFields({ ...fields, until: event.target.value })} />
            </label>
          </div>}
          {!valid && <p className="ck-error-strong" role="alert">{tr("截止时间不能早于起始时间，请调整时间范围。", "End time cannot be earlier than start time.")}</p>}
        </form>
        {state.loading ? <LoadingState /> : state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.data && <>
          {!visibleItems.length ? <EmptyState title={tr("没有匹配的审计记录", "No matching audit records")} hint={tr("试试切换上方分类药丸、其他操作类型或更长的时间范围。", "Try another category pill, action filter, or wider date range.")}
            action={<Button variant="outline" onClick={reset}>{tr("清除筛选", "Clear filters")}</Button>} /> : (
            <Table rowKey="id" data={visibleItems} hover onRowClick={({ row }) => setRecord(row)} columns={[
              { colKey: "action", title: tr("操作", "Action"), cell: ({ row }) => (
                <RecordEntry title={auditActions[row.action] ?? row.action}
                  meta={<code>#{row.id} · {row.action}</code>} onOpen={() => setRecord(row)} />
              ) },
              { colKey: "actor", title: tr("执行人", "Actor"), width: "20%", cell: ({ row }) => (
                <span className="ck-record">
                  {row.actor_user_id && people.name(row.actor_user_id) !== row.actor_user_id && <UserMark name={people.name(row.actor_user_id)} />}
                  <span>{row.actor_user_id ? actorName(row.actor_user_id) : tr("未记录用户", "System")}
                    {row.actor_agent_id && <span className="ck-meta ck-muted">Agent · {shortId(row.actor_agent_id)}</span>}
                  </span>
                </span>
              ) },
              { colKey: "target", title: tr("操作对象", "Target"), width: "23%", cell: ({ row }) => <span className="ck-audit-target">
                {targetName(row)} {row.target_id && <code className="ck-muted">{row.target_id === team?.id ? team.title : shortId(row.target_id)}</code>}
              </span> },
              { colKey: "at", title: tr("操作时间", "Time"), width: "20%", cell: ({ row }) => <span className="ck-time">{formatTime(row.at)}</span> },
              { colKey: "detail", title: tr("详情", "Detail"), width: 92, cell: ({ row }) => (
                <button type="button" className="ck-open" aria-label={tr(`查看记录 ${row.id}`, `Inspect record ${row.id}`)} onClick={(event) => {
                  event.stopPropagation();
                  setRecord(row);
                }}>{tr("查看", "Inspect")}<ChevronRightIcon /></button>
              ) },
            ]} />
          )}
          <ListPages cursor={cursor} pageSize={fetchLimit} next={state.data.next_cursor} onPage={setCursor} />
        </>}
      </section>
      )}
      {record && <WorkDrawer context={tr(`审计详情 · #${record.id}`, `Audit Detail · #${record.id}`)} title={auditActions[record.action] ?? record.action} onClose={() => setRecord(null)}>
        <div className="ck-drawer-body">
          <KV label={tr("操作时间", "Timestamp")}>{new Date(record.at).toLocaleString(isEn() ? "en-US" : "zh-CN", { hour12: false })}</KV>
          <KV label={tr("操作代码", "Action Code")}><code>{record.action}</code></KV>
          <KV label={tr("执行人", "Actor")}>{record.actor_user_id ? actorName(record.actor_user_id) : tr("未记录用户", "System")}</KV>
          <KV label={tr("操作对象", "Target")}>{targetName(record)}</KV>
          <section className="ck-section">
            <h3 className="ck-section-title">{tr("关联标识", "Identifiers")}</h3>
            <AuditId label={tr("对象 ID", "Target ID")} value={record.target_id} />
            <AuditId label={tr("用户 ID", "User ID")} value={record.actor_user_id} />
            <AuditId label="Agent ID" value={record.actor_agent_id} />
            <AuditId label={tr("请求 ID", "Request ID")} value={record.request_id} />
          </section>
          <section className="ck-section">
            <h3 className="ck-section-title">{tr("操作内容", "Payload Metadata")}</h3>
            {Object.keys(record.detail).length ? <pre className="ck-code ck-audit-data">{JSON.stringify(record.detail, null, 2)}</pre>
              : <p className="ck-muted">{tr("本次操作没有额外信息。", "No extra metadata recorded for this action.")}</p>}
          </section>
        </div>
      </WorkDrawer>}
    </>
  );
}

function AuditId(props: { label: string; value: string | null }) {
  return props.value && <KV label={props.label}><code>{props.value}</code> <CopyButton text={props.value} /></KV>;
}
