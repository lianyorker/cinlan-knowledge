import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dialog, Drawer, Loading, Tag, Tooltip } from "tdesign-react";
import {
  BookOpenIcon, CheckIcon, CloseIcon, CopyIcon, FileCodeIcon, FileIcon, FolderOpenIcon,
  KeyIcon, LockOnIcon, ModuleIcon, RefreshIcon, RobotIcon, UsergroupIcon, UserSafetyIcon,
} from "tdesign-icons-react";
import type {
  AclPermission,
  AgentStatus,
  AssetStatus,
  AssetType,
  InjectionMode,
  ReviewKind,
  ReviewStatus,
  SkipReason,
  Visibility,
  ImportStatus,
} from "@cinlan/knowledge-sdk";
import { ApiError } from "../lib/api.js";
import { describeErrorCode } from "../lib/errors.js";
import { tr } from "../lib/i18n.js";
import { reviewLabels } from "../workflow.js";
import { useApp } from "./context.js";
import {
  agentStatusLabel,
  assetStatusLabel,
  assetTypeLabel,
  importStatusLabel,
  injectionModeLabel,
  reviewKindLabel,
  skipReasonLabel,
  visibilityLabel,
} from "../lib/format.js";

/* ---------- 数据加载 ---------- */

export interface AsyncState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload(): void;
}

/** 页面级加载：组件卸载时中止；AbortError 不算错误。 */
export function useAsync<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    loadRef.current(controller.signal)
      .then((value) => {
        if (!alive) return;
        setData(value);
        setLoading(false);
      })
      .catch((cause) => {
        if (!alive || (cause instanceof Error && cause.name === "AbortError")) return;
        setError(toApiError(cause));
        setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading, reload };
}

export function toApiError(cause: unknown): ApiError {
  if (cause instanceof ApiError) return cause;
  return new ApiError({
    code: "BAD_RESPONSE",
    status: 0,
    requestId: "",
    detail: cause instanceof Error ? cause.message : String(cause),
    data: {},
    retryAfter: null,
  });
}

/* ---------- 页面骨架 ---------- */

export function PageHeader(props: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ck-page-head">
      <div>
        <h1 className="ck-page-title">{props.title}</h1>
        {props.description ? <p className="ck-page-desc">{props.description}</p> : null}
      </div>
      {props.actions ? <div className="ck-page-actions">{props.actions}</div> : null}
    </div>
  );
}

export function useOverlayFocus(label: string) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = back.current?.closest(".t-drawer__content-wrapper");
    dialog?.setAttribute("role", "dialog");
    dialog?.setAttribute("aria-modal", "true");
    dialog?.setAttribute("aria-label", label);
  }, [label]);
  useEffect(() => {
    const previous = document.activeElement;
    const shell = document.querySelector<HTMLElement>(".ck-shell");
    if (shell) shell.inert = true;
    const frame = requestAnimationFrame(() => back.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (shell) shell.inert = false;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return back;
}

export function WorkDrawer(props: { title: string; context?: string; onClose(): void; children: ReactNode; footer?: ReactNode }) {
  const back = useOverlayFocus([props.context, props.title].filter(Boolean).join(" · "));
  return (
    <Drawer visible size="min(660px, 100vw)" className="ck-work-drawer" closeBtn={false} closeOnEscKeydown
      closeOnOverlayClick={!props.footer} onClose={props.onClose} footer={props.footer ?? null}
      header={<>
        <div className="ck-drawer-nav">
          <button type="button" className="ck-back" ref={back} onClick={props.onClose}>{tr("‹ 返回清单", "‹ Back to list")}</button>
          {props.context && <span>{props.context}</span>}
          <button type="button" className="ck-icon-btn" onClick={props.onClose} aria-label={tr("关闭", "Close")}><CloseIcon /></button>
        </div>
        <h2>{props.title}</h2>
      </>}>
      {props.children}
    </Drawer>
  );
}

export function CreateActions(props: { busy: boolean; disabled: boolean; onCreate(): void; onCancel(): void }) {
  return (
    <div className="ck-form-actions">
      <Button variant="outline" disabled={props.busy} onClick={props.onCancel}>{tr("取消", "Cancel")}</Button>
      <Button theme="primary" loading={props.busy} disabled={props.disabled} onClick={props.onCreate}>{tr("创建", "Create")}</Button>
    </div>
  );
}

export function UserMark({ name }: { name: string }) {
  const initial = name.trim().match(/^[a-zA-Z0-9]{1,2}/)?.[0]?.toUpperCase() || Array.from(name.trim())[0] || "?";
  return <span aria-hidden="true" className="ck-user-mark" data-tone={(initial.codePointAt(0) ?? 0) % 4}>{initial}</span>;
}

export function RecordEntry(props: { icon?: ReactNode; title: ReactNode; meta?: ReactNode; onOpen(): void }) {
  return (
    <button type="button" className="ck-entry ck-record" onClick={(event) => {
      event.stopPropagation();
      props.onOpen();
    }}>
      {props.icon}
      <span className="ck-record-text">
        <span className="ck-record-title">{props.title}</span>
        {props.meta && <span className="ck-meta ck-muted">{props.meta}</span>}
      </span>
    </button>
  );
}

export function useMemberNames(teamId?: string) {
  const { call, verification } = useApp();
  const state = useAsync(
    (signal) => teamId && verification?.teams.some((entry) => entry.team_id === teamId)
      ? call("team-member/list", { team_id: teamId }, { signal }) : Promise.resolve(null),
    [teamId],
  );
  const members = state.data?.members ?? [];
  const name = (id: string) => id === verification?.user.id ? `${verification.user.display_name}${tr("（我）", " (me)")}`
    : members.find((entry) => entry.user_id === id)?.display_name ?? id;
  return { members, name, loading: state.loading, error: state.error, reload: state.reload };
}

export function ListPages(props: { cursor: string; next: string; pageSize?: number; onPage(cursor: string): void }) {
  if (!props.cursor && !props.next) return null;
  const offset = Number(props.cursor);
  const pageSize = props.pageSize ?? 20;
  const pageNum = Math.floor(offset / pageSize) + 1;
  return (
    <div className="ck-loadmore">
      <Button variant="text" disabled={!offset} onClick={() => props.onPage(offset <= pageSize ? "" : String(offset - pageSize))}>{tr("上一页", "Previous")}</Button>
      <span>{tr(`第 ${pageNum} 页`, `Page ${pageNum}`)}</span>
      <Button variant="text" disabled={!props.next} onClick={() => props.onPage(props.next)}>{tr("下一页", "Next")}</Button>
    </div>
  );
}

export function LoadingState(props: { text?: string }) {
  return (
    <div className="ck-state" role="status">
      <Loading loading size="small" />
      <span className="ck-state-text">{props.text ?? tr("加载中…", "Loading…")}</span>
    </div>
  );
}

/** 错误态：错误枚举 + 人读文案 + request_id + 重试。429 时按 retryAfter 倒计时再允许重试。 */
export function ErrorBlock(props: { error: ApiError; onRetry?: () => void; hint?: string; retryLabel?: string }) {
  const { error } = props;
  const [left, setLeft] = useState(error.retryAfter ?? 0);

  useEffect(() => {
    setLeft(error.retryAfter ?? 0);
  }, [error]);

  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);

  return (
    <div className="ck-error" role="alert">
      <div className="ck-error-head">
        <strong>{props.hint ?? describeErrorCode(error.code)}</strong>
        <Tag variant="light" theme="danger">
          {error.code}
        </Tag>
      </div>
      {!props.hint && error.detail ? <p className="ck-error-detail">{error.detail}</p> : null}
      <p className="ck-error-meta">
        {error.requestId ? `request_id ${error.requestId} · ` : ""}
        {error.status ? `HTTP ${error.status}` : tr("未收到 HTTP 响应", "No HTTP response")}
      </p>
      {props.onRetry ? (
        <Button
          variant="outline"
          icon={<RefreshIcon />}
          disabled={left > 0}
          onClick={props.onRetry}
        >
          {left > 0 ? tr(`${left} 秒后可重试`, `Retry in ${left}s`) : props.retryLabel ?? tr("重试", "Retry")}
        </Button>
      ) : null}
    </div>
  );
}

export function EmptyState(props: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="ck-empty">
      <FolderOpenIcon className="ck-empty-icon" size="32px" />
      <p className="ck-empty-title">{props.title}</p>
      {props.hint ? <p className="ck-empty-hint">{props.hint}</p> : null}
      {props.action ? <div className="ck-empty-action">{props.action}</div> : null}
    </div>
  );
}

/* ---------- 标签 ---------- */

type TagTheme = "default" | "primary" | "success" | "warning" | "danger";

const ASSET_STATUS_THEME: Record<AssetStatus, TagTheme> = {
  draft: "default",
  active: "success",
  deprecated: "warning",
  archived: "default",
};

export function AssetStatusTag({ status }: { status: AssetStatus }) {
  return <span className="ck-status" data-tone={ASSET_STATUS_THEME[status]}>{assetStatusLabel(status)}</span>;
}

export function AssetMark({ type }: { type: AssetType }) {
  const icons = { memory: <FileIcon />, skill: <ModuleIcon />, wiki: <BookOpenIcon />, codegraph: <FileCodeIcon /> };
  return <span className="ck-record-icon" data-kind={type} aria-hidden="true">{icons[type]}</span>;
}

export function AssetTypeTag({ type }: { type: AssetType }) {
  return <Tag variant="outline">{assetTypeLabel(type)}</Tag>;
}

export function VisibilityTag({ visibility }: { visibility: Visibility }) {
  const icons = { team: <UsergroupIcon />, private: <LockOnIcon />, restricted: <UserSafetyIcon />, agent: <RobotIcon /> };
  return <span className="ck-scope">{icons[visibility]}{visibilityLabel(visibility)}</span>;
}

const REVIEW_STATUS_THEME: Record<ReviewStatus, TagTheme> = {
  pending: "primary",
  approved: "success",
  rejected: "danger",
  withdrawn: "default",
  stale: "warning",
};

export function ReviewStatusTag({ status }: { status: ReviewStatus }) {
  return (
    <Tag variant="light" theme={REVIEW_STATUS_THEME[status]}>
      {reviewLabels[status]}
    </Tag>
  );
}

export function ReviewKindTag({ kind }: { kind: ReviewKind }) {
  return <Tag variant="outline">{reviewKindLabel(kind)}</Tag>;
}

export function AgentStatusTag({ status }: { status: AgentStatus }) {
  return <span className="ck-status" data-tone={status === "active" ? "success" : "default"}>{agentStatusLabel(status)}</span>;
}

export function InjectionModeTag({ mode }: { mode: InjectionMode }) {
  return <Tag variant="light">{injectionModeLabel(mode)}</Tag>;
}

export function SkipReasonTag({ reason }: { reason: SkipReason }) {
  return (
    <Tag variant="light" theme="warning">
      {skipReasonLabel(reason)}
    </Tag>
  );
}

export function PermissionTag({ permission }: { permission: AclPermission }) {
  return <Tag variant="outline">{permission === "manage" ? tr("管理", "Manage") : tr("读取", "Read")}</Tag>;
}

export function ImportStatusTag({ status }: { status: ImportStatus }) {
  const theme: TagTheme = status === "created" ? "success" : status === "conflict" ? "warning" : "default";
  return (
    <Tag variant="light" theme={theme}>
      {importStatusLabel(status)}
    </Tag>
  );
}

/** 可见但无权限的按钮：禁用 + Tooltip 说明原因（panel-design.md §6.5）。 */
export function LockedAction(props: { label: string; reason: string; onClick?: () => void }) {
  return (
    <Tooltip content={props.reason}>
      <span>
        <Button variant="outline" disabled>
          {props.label}
        </Button>
      </span>
    </Tooltip>
  );
}

/* ---------- 复制 ---------- */

export function CopyButton(props: { text: string; label?: string; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "done" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setState("done");
    } catch {
      setState("fail");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }, [props.text]);

  return (
    <Button
      size="small"
      variant="text"
      disabled={props.disabled}
      icon={state === "done" ? <CheckIcon /> : state === "fail" ? <CloseIcon /> : <CopyIcon />}
      onClick={() => void copy()}
    >
      {state === "done" ? tr("已复制", "Copied") : state === "fail" ? tr("复制失败", "Copy failed") : (props.label ?? tr("复制", "Copy"))}
    </Button>
  );
}

/** 一次性明文 key：只在该响应里出现一次，关闭后不可再查看。 */
export function KeyReveal(props: { open: boolean; title?: string; text: string; onClose(): void }) {
  return (
    <Dialog
      visible={props.open}
      header={<span className="ck-dialog-title"><KeyIcon />{props.title ?? tr("新建的 key 只显示这一次", "Save your new key now — shown only once")}</span>}
      confirmBtn={{ content: tr("我已保存", "I have saved it"), theme: "primary" }}
      cancelBtn={null}
      closeOnOverlayClick={false}
      onConfirm={props.onClose}
      onClose={props.onClose}
      width="min(520px, calc(100vw - 32px))"
    >
      <p className="ck-note">{tr("请立即复制并安全保存。关闭窗口后只能查看前缀，无法再获取完整密钥。", "Copy and store this key securely right away. Once closed, only the key prefix remains visible.")}</p>
      <pre className="ck-code ck-code-key">{props.text}</pre>
      <CopyButton text={props.text} label={tr("复制 key", "Copy key")} />
    </Dialog>
  );
}

/* ---------- 正文 ---------- */

/** 只读 Markdown / 纯文本：不引渲染库，保留换行与空白（panel-design.md §6.4）。 */
export function ReadonlyContent(props: { text: string }) {
  return <pre className="ck-content">{props.text}</pre>;
}

export function KV(props: { label: string; children: ReactNode }) {
  return (
    <div className="ck-kv">
      <span className="ck-kv-label">{props.label}</span>
      <span className="ck-kv-value">{props.children}</span>
    </div>
  );
}
