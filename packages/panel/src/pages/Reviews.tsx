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

const STATUS_OPTIONS: { label: string; value: ReviewStatus }[] = [
  { label: "待审核", value: "pending" },
  { label: "已通过", value: "approved" },
  { label: "被退回", value: "rejected" },
  { label: "已撤回", value: "withdrawn" },
  { label: "已失效", value: "stale" },
];

const KIND_OPTIONS: { label: string; value: ReviewKind }[] = [
  { label: "共享", value: "share" },
  { label: "修改", value: "update" },
  { label: "下线", value: "retire" },
];

/** 审批队列（panel-design.md §4.2）：团队维度的待办；mine 只看自己发起的。 */
export function ReviewsPage({ inbox }: { inbox?: "mine" | "team" } = {}) {
  const app = useApp();
  const { query, change, close } = useListRoute(inbox ? "inbox" : "reviews");
  const admin = isTeamAdmin(app.verification!, app.currentTeam);
  const people = useMemberNames(app.teams.find((team) => team.name === app.currentTeam)?.id);
  const mine = !admin || (inbox ? inbox === "mine" : query.get("mine") === "1");
  const status = selected(query.get("status"), STATUS_OPTIONS) ?? (!mine && !query.has("status") ? "pending" : undefined);
  const kind = selected(query.get("kind"), KIND_OPTIONS);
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
      MessagePlugin.warning("批量驳回请填写统一退回理由");
      return;
    }
    setBatchBusy(true);
    try {
      const res = await app.call("review/batch-decide", {
        review_ids: activePicked,
        decision,
        ...(batchReason.trim() ? { reason: batchReason.trim() } : {}),
      });
      const failNote = res.failed.length > 0 ? `，失败 ${res.failed.length} 条` : "";
      MessagePlugin.success(`批量处理完成：${decision === "approve" ? "通过" : "驳回"} ${res.decided.length} 条${failNote}`);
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
        title={inbox ? "收件箱" : "审批"}
        description={mine ? "我的申请 · 查看审核结果和退回理由，待审核的申请可以撤回。" : "核对团队、范围和正文后再裁决。通过共享不会自动绑定 Agent。"}
        actions={
          <Button variant="outline" icon={<RefreshIcon />} onClick={state.reload}>
            刷新
          </Button>
        }
      />

      <section className="ck-panel ck-library">
      <div className="ck-filters ck-tools">
        <Select
          aria-label="审批状态"
          value={status ?? "all"}
          options={[{ label: "全部状态", value: "all" }, ...STATUS_OPTIONS]}
          onChange={(value) => change({ status: value as string, cursor: undefined })}
          style={{ width: 140 }}
        />
        <Select
          aria-label="申请类型"
          value={kind}
          options={KIND_OPTIONS}
          placeholder="类型"
          clearable
          onChange={(value) => change({ kind: value as string | undefined, cursor: undefined })}
          style={{ width: 140 }}
        />
        {admin && !inbox && <label className="ck-check">
          <input type="checkbox" checked={mine} onChange={(event) => change({ mine: event.target.checked ? "1" : undefined, cursor: undefined })} />
          <span>只看我发起的</span>
        </label>}
      </div>

      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={status !== "pending" ? "暂无符合条件的申请" : mine ? "你没有待处理的申请" : "当前没有待办的审批"}
          hint={status === "pending" ? "团队共享或修改提交后会出现在这里。" : "换个状态筛选看看。"}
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
                <span>全选待审（已选 {activePicked.length}/{selectableIds.length}）</span>
              </label>
              {activePicked.length > 0 && (
                <>
                  <input
                    aria-label="批量审批理由"
                    value={batchReason}
                    onChange={(e) => setBatchReason(e.target.value)}
                    placeholder="批量意见（驳回必填）"
                    style={{ height: 30, padding: "0 10px", border: "1px solid var(--ck-line)", borderRadius: 6, background: "var(--ck-card)", color: "var(--ck-ink)", minWidth: 180 }}
                  />
                  <Button size="small" theme="primary" loading={batchBusy} onClick={() => void runBatch("approve")}>
                    批量通过 ({activePicked.length})
                  </Button>
                  <Button size="small" variant="outline" theme="danger" loading={batchBusy} onClick={() => void runBatch("reject")}>
                    批量驳回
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
                            aria-label={`选择 ${row.asset_title || row.asset_id}`}
                            checked={activePicked.includes(row.id)}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => togglePick(row.id, e.target.checked)}
                          />
                        ) : null,
                    },
                  ]
                : []),
              { colKey: "asset_title", title: "申请内容", cell: ({ row }) => (
                <RecordEntry icon={<span className="ck-record-icon"><TaskCheckedIcon /></span>} title={row.asset_title || row.asset_id}
                  onOpen={() => open(row.id)} meta={row.reason ? `${row.status === "rejected" ? "退回理由" : "裁决说明"}：${row.reason}` : row.note} />
              ) },
              { colKey: "kind", title: "申请类型", width: "12%", cell: ({ row }) => <ReviewKindTag kind={row.kind} /> },
              { colKey: "requester", title: "发起人", width: "15%", cell: ({ row }) => <>
                <span className="ck-mobile-label ck-muted">发起人：</span>{people.name(row.requester_user_id)}
              </> },
              {
                colKey: "status",
                title: "审批状态",
                width: "14%",
                cell: ({ row }) => <ReviewStatusTag status={row.status} />,
              },
              { colKey: "created_at", title: "申请时间", width: "19%", cell: ({ row }) => <span className="ck-time">{formatTime(row.created_at)}</span> },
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
  // 仅在成功读取新快照后解除旧版裁决的冲突提示。加载失败仍不可操作。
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
      if (result.review.status === "stale") MessagePlugin.warning("现行版本已变化，申请已失效，请重新提交。");
      else MessagePlugin.success(result.review.status === "rejected" ? "已驳回，理由已返回申请人" : reviewLabels[result.review.status]);
      props.onDone();
    } catch (cause) {
      setDecideError(toApiError(cause));
      setDeciding(null);
    } finally {
      setDeciding(null);
    }
  };

  return (
    <WorkDrawer context={review ? `${reviewKindLabel(review.kind)}审批` : "审批"} title={base?.title ?? review?.asset_id ?? "审批详情"} onClose={props.onClose}>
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
              注意：原资产现行版本已变化，此修改申请已落后于最新基线，审批通过将转为「已失效」，建议退回由申请人基于最新版重提。
            </p>
          )}
          {info.warnings?.pii && info.warnings.pii.length > 0 && (
            <p className="ck-feedback" role="alert">
              敏感信息提醒：检测到疑似 {info.warnings.pii.map((p) => p.kind).join("、")}，请核对是否已脱敏后再批准团队共享。
            </p>
          )}
          {info.warnings?.similar && info.warnings.similar.length > 0 && (
            <p className="ck-feedback" role="status">
              相似条目提醒：团队内已存在相近资产（{info.warnings.similar.map((s) => `《${s.title}》`).slice(0, 3).join("、")}），通过前建议确认是否需合并或去重。
            </p>
          )}
          <KV label="目标团队">{team ? `${team.title} · ${team.name}` : review.team_id}</KV>
          {review.kind === "share" && info.requested_visibility && <>
            <KV label="申请变更">私有 → {visibilityLabel(info.requested_visibility)}{info.requested_visibility === "team" && "（团队成员可读，不自动绑定）"}</KV>
            {info.requested_acl?.map((entry, index) => <KV key={index} label="授权对象">
              {entry.subject_type === "user" ? people.name(entry.subject_id) : `${entry.subject_type} · ${entry.subject_id}`} · {entry.permission === "read" ? "读取" : "管理"}
            </KV>)}
          </>}
          {info.requested_status && <KV label="申请下线">{assetStatusLabel(info.requested_status)}</KV>}
          {info.current_visibility && <KV label="当前范围">{visibilityLabel(info.current_visibility)}</KV>}
          <KV label="发起人">{people.name(review.requester_user_id)}</KV>
          <KV label="发起时间">{formatTime(review.created_at)}</KV>
          <KV label="说明">{review.note || "—"}</KV>
          {review.reason ? <KV label={review.status === "rejected" ? "退回理由" : "裁决说明"}>{review.reason}</KV> : null}
          {review.decided_at ? <KV label="裁决时间">{formatTime(review.decided_at)}</KV> : null}

          {review.kind === "update" ? (
            <div className="ck-section">
              <h3 className="ck-section-title">
                拟议变更（v{base?.version ?? "?"} → v{proposed?.version ?? "?"}）
              </h3>
              {proposed && base ? (
                <>
                  {proposed.title !== base.title ? (
                    <p>
                      标题：<span className="ck-muted">{base.title}</span> → {proposed.title}
                    </p>
                  ) : null}
                  <div className="ck-diff" role="table" aria-label="拟议变更差异">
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
                <p className="ck-muted">这个审批没有拟议正文（历史数据）。</p>
              )}
            </div>
          ) : proposed ? (
            <div className="ck-section">
              <h3 className="ck-section-title">拟议正文</h3>
              <ReadonlyContent text={proposed.content} />
            </div>
          ) : base ? (
            <div className="ck-section">
              <h3 className="ck-section-title">现行正文 · v{base.version}</h3>
              <ReadonlyContent text={base.content} />
            </div>
          ) : null}

          {review.status === "pending" && <DecideForm review={review} version={base?.version}
            complete={Boolean(base && (review.kind !== "share" || info.requested_visibility) && (review.kind !== "update" || proposed))}
            onRefresh={state.reload} onDone={props.onDone} deciding={deciding} setDeciding={setDeciding}
            reason={reason} setReason={setReason} decide={decide} decideError={decideError} />}
          {(review.requester_user_id === app.verification!.user.id || (review.status === "approved" && info.current_visibility !== "private")) && (
            <Button variant="outline" onClick={() => navigate(buildPath({ name: "assets", query: { team: team?.name, id: review.asset_id } }))}>
              {review.status === "rejected" ? "返回资产修改" : "查看资产与绑定"}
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
      MessagePlugin.success("已撤回");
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
        <h3 className="ck-section-title">裁决</h3>
        <p className="ck-muted">等待有权限的团队管理员处理。</p>
        {isMine ? (
          <Button variant="outline" loading={busy} onClick={() => void withdraw()}>
            撤回我的申请
          </Button>
        ) : null}
        {error ? <ErrorBlock error={error} onRetry={props.onRefresh} /> : null}
      </div>
    );
  }

  const reasonEmpty = props.reason.trim() === "";

  return (
    <div className="ck-section">
      <h3 className="ck-section-title">审批裁决</h3>
      {error ? <ErrorBlock error={error} onRetry={props.onRefresh} retryLabel="重新读取申请"
        hint={error.code === "VERSION_CONFLICT" ? "正文已更新，本次通过未生效。请重新读取申请，核对版本和正文后再决定。" : undefined} /> : null}
      {!props.complete && <p className="ck-feedback">缺少正文或申请范围，请刷新核对后再通过。</p>}
      <Textarea
        aria-label="审批意见"
        value={props.reason}
        onChange={props.setReason}
        placeholder="通过时可留空；驳回必须填写理由"
        maxlength={500}
        autosize={{ minRows: 3, maxRows: 6 }}
      />
      <div className="ck-row-actions">
        <Button theme="primary" loading={busy} disabled={!props.complete || error?.code === "VERSION_CONFLICT"} onClick={() => void props.decide("approve")}>
          通过
        </Button>
        <Button
          theme="danger"
          variant="outline"
          loading={busy}
          disabled={reasonEmpty}
          onClick={() => void props.decide("reject")}
        >
          驳回
        </Button>
        {isMine ? (
          <Button variant="text" loading={busy} onClick={() => void withdraw()}>
            撤回我的申请
          </Button>
        ) : null}
      </div>
      {reasonEmpty ? <p className="ck-field-hint">驳回要写明原因，对方会在详情里看到。</p> : null}
    </div>
  );
}
