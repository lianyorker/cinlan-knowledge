import { useEffect, useState } from "react";
import { Button, Select, Table, Textarea, MessagePlugin } from "tdesign-react";
import { ChevronRightIcon, RefreshIcon, TaskCheckedIcon } from "tdesign-icons-react";
import type { Review, ReviewKind, ReviewStatus } from "@cinlan/knowledge-sdk";
import { buildPath, useApp, useListRoute, useNavigate } from "../app/context.js";
import {
  EmptyState,
  ErrorBlock,
  KV,
  LoadingState,
  ListPages,
  PageHeader,
  RecordEntry,
  ReadonlyContent,
  ReviewKindTag,
  ReviewStatusTag,
  toApiError,
  useAsync,
  useMemberNames,
  WorkDrawer,
} from "../app/ui.js";
import { assetStatusLabel, formatTime, reviewKindLabel, visibilityLabel } from "../lib/format.js";
import { lineDiff } from "../lib/diff.js";
import { isTeamAdmin } from "../lib/roles.js";
import { mayDecide, reviewLabels, selected } from "../workflow.js";
import { ApiError } from "../lib/api.js";
import { tr } from "../lib/i18n.js";

function getStatusOptions(): { label: string; value: ReviewStatus }[] {
  return [
    { label: reviewLabels.pending, value: "pending" },
    { label: reviewLabels.approved, value: "approved" },
    { label: reviewLabels.rejected, value: "rejected" },
    { label: reviewLabels.withdrawn, value: "withdrawn" },
    { label: reviewLabels.stale, value: "stale" },
  ];
}

function getKindOptions(): { label: string; value: ReviewKind }[] {
  return [
    { label: reviewKindLabel("share"), value: "share" },
    { label: reviewKindLabel("update"), value: "update" },
    { label: reviewKindLabel("retire"), value: "retire" },
  ];
}

/** 审批队列（panel-design.md §4.2）：团队维度的待办；mine 只看自己发起的。 */
export function ReviewsPage({ inbox }: { inbox?: "mine" | "team" } = {}) {
  const app = useApp();
  const { query, change, close } = useListRoute(inbox ? "inbox" : "reviews");
  const admin = isTeamAdmin(app.verification!, app.currentTeam);
  const people = useMemberNames(app.teams.find((team) => team.name === app.currentTeam)?.id);
  const mine = !admin || (inbox ? inbox === "mine" : query.get("mine") === "1");
  const statusOptions = getStatusOptions();
  const kindOptions = getKindOptions();
  const status = selected(query.get("status"), statusOptions) ?? (!mine && !query.has("status") ? "pending" : undefined);
  const kind = selected(query.get("kind"), kindOptions);
  const openId = query.get("id");
  const cursor = query.get("cursor") ?? "";
  const open = (id: string) => change({ id }, true);

  const state = useAsync(
    (signal) =>
      app.call(
        "review/list",
        {
          limit: 20,
          cursor,
          team: app.currentTeam ?? undefined,
          mine: mine || undefined,
          ...(status ? { status } : {}),
          ...(kind ? { kind } : {}),
        },
        { signal },
      ),
    [app.currentTeam, status, kind, mine, cursor],
  );

  const rows = state.data?.items ?? [];
  const teamObj = app.teams.find((t) => t.name === app.currentTeam);
  const selectableIds = rows
    .filter((r) => r.status === "pending" && mayDecide(app.verification!, r.team_id, r.requester_user_id, teamObj?.allow_self_approve))
    .map((r) => r.id);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchReason, setBatchReason] = useState("");
  const activePicked = pickedIds.filter((id) => selectableIds.includes(id));

  const togglePick = (id: string, checked: boolean) => {
    setPickedIds((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  };

  const runBatch = async (decision: "approve" | "reject") => {
    if (activePicked.length === 0) return;
    if (decision === "reject" && batchReason.trim() === "") {
      MessagePlugin.warning(tr("批量驳回请填写统一退回理由", "Please enter a rejection reason for batch reject"));
      return;
    }
    setBatchBusy(true);
    try {
      const res = await app.call("review/batch-decide", {
        review_ids: activePicked,
        decision,
        ...(batchReason.trim() ? { reason: batchReason.trim() } : {}),
      });
      const failNote = res.failed.length > 0 ? tr(`，失败 ${res.failed.length} 条`, `, ${res.failed.length} failed`) : "";
      MessagePlugin.success(
        tr(
          `批量处理完成：${decision === "approve" ? "通过" : "驳回"} ${res.decided.length} 条${failNote}`,
          `Batch ${decision === "approve" ? "approved" : "rejected"} ${res.decided.length} item(s)${failNote}`,
        ),
      );
      setPickedIds([]);
      setBatchReason("");
      state.reload();
    } catch (cause) {
      MessagePlugin.error(toApiError(cause).detail || toApiError(cause).code);
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={inbox ? tr("收件箱", "Inbox") : tr("审批", "Reviews")}
        description={mine ? tr("我的申请 · 查看审核结果和退回理由，待审核的申请可以撤回。", "My Requests · Track review status and reasons; pending requests can be withdrawn.") : tr("核对团队、范围和正文后再裁决。通过共享不会自动绑定 Agent。", "Verify team, visibility scope, and content before deciding. Approving a share does not auto-bind Agents.")}
        actions={
          <Button variant="outline" icon={<RefreshIcon />} onClick={state.reload}>
            {tr("刷新", "Refresh")}
          </Button>
        }
      />

      <section className="ck-panel ck-library">
      <div className="ck-filters ck-tools">
        <Select
          aria-label={tr("审批状态", "Review status")}
          value={status ?? "all"}
          options={[{ label: tr("全部状态", "All Statuses"), value: "all" }, ...statusOptions]}
          onChange={(value) => change({ status: value as string, cursor: undefined })}
          style={{ width: 150 }}
        />
        <Select
          aria-label={tr("申请类型", "Review kind")}
          value={kind}
          options={kindOptions}
          placeholder={tr("类型", "Kind")}
          clearable
          onChange={(value) => change({ kind: value as string | undefined, cursor: undefined })}
          style={{ width: 140 }}
        />
        {admin && !inbox && <label className="ck-check">
          <input type="checkbox" checked={mine} onChange={(event) => change({ mine: event.target.checked ? "1" : undefined, cursor: undefined })} />
          <span>{tr("只看我发起的", "Only my requests")}</span>
        </label>}
      </div>

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={status !== "pending" ? tr("暂无符合条件的申请", "No matching review requests") : mine ? tr("你没有待处理的申请", "You have no pending requests") : tr("当前没有待办的审批", "No pending reviews")}
          hint={status === "pending" ? tr("团队共享或修改提交后会出现在这里。", "Team share and update proposals will appear here.") : tr("换个状态筛选看看。", "Try changing the status filter above.")}
        />
      ) : null}

      {!state.loading && !state.error && rows.length > 0 ? (
        <>
          {!mine && selectableIds.length > 1 && (
            <div className="ck-row-actions" style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 8, background: "var(--ck-soft)" }}>
              <label className="ck-check" style={{ fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={activePicked.length > 0 && activePicked.length === selectableIds.length}
                  onChange={(e) => setPickedIds(e.target.checked ? selectableIds : [])}
                />
                <span>{tr(`全选待审（已选 ${activePicked.length}/${selectableIds.length}）`, `Select all pending (${activePicked.length}/${selectableIds.length})`)}</span>
              </label>
              {activePicked.length > 0 && (
                <>
                  <input
                    aria-label={tr("批量审批理由", "Batch decision reason")}
                    value={batchReason}
                    onChange={(e) => setBatchReason(e.target.value)}
                    placeholder={tr("批量意见（驳回必填）", "Batch note (required to reject)")}
                    style={{ height: 30, padding: "0 10px", border: "1px solid var(--ck-line)", borderRadius: 6, background: "var(--ck-card)", color: "var(--ck-ink)", minWidth: 180 }}
                  />
                  <Button size="small" theme="primary" loading={batchBusy} onClick={() => void runBatch("approve")}>
                    {tr(`批量通过 (${activePicked.length})`, `Batch Approve (${activePicked.length})`)}
                  </Button>
                  <Button size="small" variant="outline" theme="danger" loading={batchBusy} onClick={() => void runBatch("reject")}>
                    {tr("批量驳回", "Batch Reject")}
                  </Button>
                </>
              )}
            </div>
          )}
          <Table
            rowKey="id"
            data={rows}
            hover
            columns={[
              ...(!mine && selectableIds.length > 0
                ? [
                    {
                      colKey: "select",
                      title: "",
                      width: 38,
                      cell: ({ row }: { row: (typeof rows)[number] }) =>
                        selectableIds.includes(row.id) ? (
                          <input
                            type="checkbox"
                            aria-label={tr(`选择 ${row.asset_title || row.asset_id}`, `Select ${row.asset_title || row.asset_id}`)}
                            checked={activePicked.includes(row.id)}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => togglePick(row.id, e.target.checked)}
                          />
                        ) : null,
                    },
                  ]
                : []),
              { colKey: "asset_title", title: tr("申请内容", "Subject"), cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon"><TaskCheckedIcon /></span>} title={row.asset_title || row.asset_id}
                  onOpen={() => open(row.id)} meta={row.reason ? `${row.status === "rejected" ? tr("退回理由", "Rejection reason") : tr("裁决说明", "Decision note")}: ${row.reason}` : row.note} />
              ) },
              { colKey: "kind", title: tr("申请类型", "Kind"), width: "12%", cell: ({ row }) => <ReviewKindTag kind={row.kind} /> },
              { colKey: "requester", title: tr("发起人", "Requester"), width: "15%", cell: ({ row }) => <>
                <span className="ck-mobile-label ck-muted">{tr("发起人：", "Requester: ")}</span>{people.name(row.requester_user_id)}
              </> },
              {
                colKey: "status",
                title: tr("审批状态", "Status"),
                width: "14%",
                cell: ({ row }) => <ReviewStatusTag status={row.status} />,
              },
              { colKey: "created_at", title: tr("申请时间", "Submitted"), width: "19%", cell: ({ row }) => <span className="ck-time">{formatTime(row.created_at)}</span> },
              { colKey: "detail", title: "", width: 44, cell: () => <ChevronRightIcon className="ck-row-arrow" /> },
            ]}
            onRowClick={({ row }) => open(row.id)}
          />
        </>
      ) : null}
      <ListPages cursor={cursor} next={state.data?.next_cursor ?? ""} onPage={(value) => change({ cursor: value })} />
      </section>
      {openId && <ReviewDrawer
        key={openId}
        reviewId={openId}
        onClose={close}
        onDone={() => {
          close();
          state.reload();
        }}
      />}
    </>
  );
}

function ReviewDrawer(props: { reviewId: string; onClose(): void; onDone(): void }) {
  const app = useApp();
  const navigate = useNavigate();
  const id = props.reviewId;
  const state = useAsync(
    (signal) => app.call("review/get", { review_id: id }, { signal }),
    [id],
  );

  const info = state.loading || state.error ? null : state.data;
  const review = info?.review;
  const team = app.teams.find((entry) => entry.id === review?.team_id);
  const people = useMemberNames(review?.team_id);
  const base = state.data?.base ?? null;
  const proposed = state.data?.proposed ?? null;
  const [deciding, setDeciding] = useState<"approve" | "reject" | "withdraw" | null>(null);
  const [reason, setReason] = useState("");
  const [decideError, setDecideError] = useState<ApiError | null>(null);
  useEffect(() => {
    setDeciding(null);
    setReason("");
    setDecideError(null);
  }, [id]);
  useEffect(() => {
    if (state.data) setDecideError(null);
  }, [state.data]);

  const decide = async (decision: "approve" | "reject") => {
    if (!base || !review) return;
    setDeciding(decision);
    setDecideError(null);
    try {
      const result = await app.call("review/decide", {
        review_id: review.id,
        decision,
        reason: reason.trim() || undefined,
        expected_version: review.kind === "share" && decision === "approve" ? base.version : undefined,
      });
      if (result.review.status === "stale") MessagePlugin.warning(tr("现行版本已变化，申请已失效，请重新提交。", "Base version changed; request is now stale. Please resubmit."));
      else MessagePlugin.success(result.review.status === "rejected" ? tr("已驳回，理由已返回申请人", "Rejected; reason returned to requester") : reviewLabels[result.review.status]);
      props.onDone();
    } catch (cause) {
      setDecideError(toApiError(cause));
      setDeciding(null);
    } finally {
      setDeciding(null);
    }
  };

  return (
    <WorkDrawer context={review ? tr(`${reviewKindLabel(review.kind)}审批`, `${reviewKindLabel(review.kind)} Review`) : tr("审批", "Review")} title={base?.title ?? review?.asset_id ?? tr("审批详情", "Review Detail")} onClose={props.onClose}>
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {review && info ? (
        <div className="ck-drawer-body">
          <div className="ck-row-actions ck-review-head">
            <ReviewKindTag kind={review.kind} />
            <ReviewStatusTag status={review.status} />
          </div>
          {info.is_stale && (
            <p className="ck-feedback" role="alert">
              {tr(
                "注意：原资产现行版本已变化，此修改申请已落后于最新基线，审批通过将转为「已失效」，建议退回由申请人基于最新版重提。",
                "Note: The asset's active version has changed since this proposal was filed. Approving will mark it stale; consider rejecting so the requester can rebase on the latest version.",
              )}
            </p>
          )}
          {info.warnings?.pii && info.warnings.pii.length > 0 && (
            <p className="ck-feedback" role="alert">
              {tr(
                `敏感信息提醒：检测到疑似 ${info.warnings.pii.map((p) => p.kind).join("、")}，请核对是否已脱敏后再批准团队共享。`,
                `Sensitive data warning: detected possible ${info.warnings.pii.map((p) => p.kind).join(", ")}. Verify redaction before approving team share.`,
              )}
            </p>
          )}
          {info.warnings?.similar && info.warnings.similar.length > 0 && (
            <p className="ck-feedback" role="status">
              {tr(
                `相似条目提醒：团队内已存在相近资产（${info.warnings.similar.map((s) => `《${s.title}》`).slice(0, 3).join("、")}），通过前建议确认是否需合并或去重。`,
                `Similar asset warning: close matches already exist (${info.warnings.similar.map((s) => `"${s.title}"`).slice(0, 3).join(", ")}). Consider merging or deduplicating.`,
              )}
            </p>
          )}
          <KV label={tr("目标团队", "Team")}>{team ? `${team.title} · ${team.name}` : review.team_id}</KV>
          {review.kind === "share" && info.requested_visibility && <>
            <KV label={tr("申请变更", "Requested Scope")}>{tr("私有", "Private")} → {visibilityLabel(info.requested_visibility)}{info.requested_visibility === "team" && tr("（团队成员可读，不自动绑定）", " (readable by team; not auto-bound)")}</KV>
            {info.requested_acl?.map((entry, index) => <KV key={index} label={tr("授权对象", "ACL Subject")}>
              {entry.subject_type === "user" ? people.name(entry.subject_id) : `${entry.subject_type} · ${entry.subject_id}`} · {entry.permission === "read" ? tr("读取", "Read") : tr("管理", "Manage")}
            </KV>)}
          </>}
          {info.requested_status && <KV label={tr("申请下线", "Requested Status")}>{assetStatusLabel(info.requested_status)}</KV>}
          {info.current_visibility && <KV label={tr("当前范围", "Current Scope")}>{visibilityLabel(info.current_visibility)}</KV>}
          <KV label={tr("发起人", "Requester")}>{people.name(review.requester_user_id)}</KV>
          <KV label={tr("发起时间", "Submitted")}>{formatTime(review.created_at)}</KV>
          <KV label={tr("说明", "Note")}>{review.note || "—"}</KV>
          {review.reason ? <KV label={review.status === "rejected" ? tr("退回理由", "Rejection Reason") : tr("裁决说明", "Decision Note")}>{review.reason}</KV> : null}
          {review.decided_at ? <KV label={tr("裁决时间", "Decided At")}>{formatTime(review.decided_at)}</KV> : null}

          {review.kind === "update" ? (
            <div className="ck-section">
              <h3 className="ck-section-title">
                {tr(`拟议变更（v${base?.version ?? "?"} → v${proposed?.version ?? "?"}）`, `Proposed Diff (v${base?.version ?? "?"} → v${proposed?.version ?? "?"})`)}
              </h3>
              {proposed && base ? (
                <>
                  {proposed.title !== base.title ? (
                    <p>
                      {tr("标题：", "Title: ")}<span className="ck-muted">{base.title}</span> → {proposed.title}
                    </p>
                  ) : null}
                  <div className="ck-diff" role="table" aria-label={tr("拟议变更差异", "Proposed change diff")}>
                    {lineDiff(base.content, proposed.content).map((row, index) => (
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
                </>
              ) : (
                <p className="ck-muted">{tr("这个审批没有拟议正文（历史数据）。", "No proposed body available for this historical review.")}</p>
              )}
            </div>
          ) : proposed ? (
            <div className="ck-section">
              <h3 className="ck-section-title">{tr("拟议正文", "Proposed Content")}</h3>
              <ReadonlyContent text={proposed.content} />
            </div>
          ) : base ? (
            <div className="ck-section">
              <h3 className="ck-section-title">{tr("现行正文", "Current Content")} · v{base.version}</h3>
              <ReadonlyContent text={base.content} />
            </div>
          ) : null}

          {review.status === "pending" && <DecideForm review={review} version={base?.version}
            complete={Boolean(base && (review.kind !== "share" || info.requested_visibility) && (review.kind !== "update" || proposed))}
            onRefresh={state.reload} onDone={props.onDone} deciding={deciding} setDeciding={setDeciding}
            reason={reason} setReason={setReason} decide={decide} decideError={decideError} />}
          {(review.requester_user_id === app.verification!.user.id || (review.status === "approved" && info.current_visibility !== "private")) && (
            <Button variant="outline" onClick={() => navigate(buildPath({ name: "assets", query: { team: team?.name, id: review.asset_id } }))}>
              {review.status === "rejected" ? tr("返回资产修改", "Edit Asset") : tr("查看资产与绑定", "View Asset & Bindings")}
            </Button>
          )}
        </div>
      ) : null}
    </WorkDrawer>
  );
}

function DecideForm(props: {
  review: Review; version?: number; complete: boolean; onRefresh(): void; onDone(): void;
  deciding: "approve" | "reject" | "withdraw" | null; setDeciding(value: "approve" | "reject" | "withdraw" | null): void;
  reason: string; setReason(value: string): void;
  decide(decision: "approve" | "reject"): Promise<void>;
  decideError: ApiError | null;
}) {
  const app = useApp();
  const team = app.teams.find((entry) => entry.id === props.review.team_id);
  const canDecide = mayDecide(app.verification!, props.review.team_id, props.review.requester_user_id, team?.allow_self_approve);
  const isMine = props.review.requester_user_id === app.verification?.user.id;
  const busy = props.deciding !== null;
  const [withdrawError, setWithdrawError] = useState<ApiError | null>(null);
  const error = props.decideError ?? withdrawError;

  const withdraw = async () => {
    props.setDeciding("withdraw");
    setWithdrawError(null);
    try {
      await app.call("review/withdraw", { review_id: props.review.id });
      MessagePlugin.success(tr("已撤回", "Request withdrawn"));
      props.onDone();
    } catch (cause) {
      setWithdrawError(toApiError(cause));
      props.setDeciding(null);
    } finally {
      props.setDeciding(null);
    }
  };

  if (!canDecide) {
    return (
      <div className="ck-section">
        <h3 className="ck-section-title">{tr("裁决", "Decision")}</h3>
        <p className="ck-muted">{tr("等待有权限的团队管理员处理。", "Awaiting decision from an authorized Team Admin.")}</p>
        {isMine ? (
          <Button variant="outline" loading={busy} onClick={() => void withdraw()}>
            {tr("撤回我的申请", "Withdraw My Request")}
          </Button>
        ) : null}
        {error ? <ErrorBlock error={error} onRetry={props.onRefresh} /> : null}
      </div>
    );
  }

  const reasonEmpty = props.reason.trim() === "";

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">{tr("审批裁决", "Review Decision")}</h3>
      {error ? <ErrorBlock error={error} onRetry={props.onRefresh} retryLabel={tr("重新读取申请", "Reload Request")}
        hint={error.code === "VERSION_CONFLICT" ? tr("正文已更新，本次通过未生效。请重新读取申请，核对版本和正文后再决定。", "Base version changed; approval was not applied. Reload to inspect the latest version before deciding.") : undefined} /> : null}
      {!props.complete && <p className="ck-feedback">{tr("缺少正文或申请范围，请刷新核对后再通过。", "Missing content or target scope; refresh to verify before approving.")}</p>}
      <Textarea
        aria-label={tr("审批意见", "Review comment")}
        value={props.reason}
        onChange={props.setReason}
        placeholder={tr("通过时可留空；驳回必须填写理由", "Optional when approving; required when rejecting")}
        maxlength={500}
        autosize={{ minRows: 3, maxRows: 6 }}
      />
      <div className="ck-row-actions">
        <Button theme="primary" loading={busy} disabled={!props.complete || error?.code === "VERSION_CONFLICT"} onClick={() => void props.decide("approve")}>
          {tr("通过", "Approve")}
        </Button>
        <Button
          theme="danger"
          variant="outline"
          loading={busy}
          disabled={reasonEmpty}
          onClick={() => void props.decide("reject")}
        >
          {tr("驳回", "Reject")}
        </Button>
        {isMine ? (
          <Button variant="text" loading={busy} onClick={() => void withdraw()}>
            {tr("撤回我的申请", "Withdraw My Request")}
          </Button>
        ) : null}
      </div>
      {reasonEmpty ? <p className="ck-field-hint">{tr("驳回要写明原因，对方会在详情里看到。", "A reason is required to reject; it will be shown to the requester.")}</p> : null}
    </div>
  );
}
