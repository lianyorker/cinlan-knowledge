import { useState } from "react";
import { Button, Input, Popconfirm, Select, Table, Textarea, MessagePlugin } from "tdesign-react";
import { Sparkles } from "lucide-react";
import type { ExtractedCandidate } from "@cinlan/knowledge-sdk";
import { useDrafts } from "../app/drafts.js";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import { isTeamAdmin } from "../lib/roles.js";
import { ReviewsPage } from "./Reviews.js";
import { AssetMark, EmptyState, ErrorBlock, LoadingState, PageHeader, ReadonlyContent, RecordEntry, WorkDrawer, toApiError, useAsync } from "../app/ui.js";
import { assetTypeLabel, formatTime } from "../lib/format.js";
import { ApiError } from "../lib/api.js";
import "./inbox.css";

/**
 * 收件箱（O-7 自动沉淀的采纳面，auto-distill.md §3）：`session/report` 落下的
 * 私有草稿在这里裁决——采纳（activate，可选申请共享）、丢弃（archive）。
 * 草稿仅 owner 可见（access.ts 的 draft 谓词），他人的收件箱天然是空的。
 */

const DRAFT_TITLE = "收件箱";
const DRAFT_HINT = "查看从会话中提取的知识草稿。采纳前仅自己可见，采纳后再决定是否共享。";

export function InboxPage() {
  const { currentTeam, verification, route } = useApp();
  const navigate = useNavigate();
  const sections = [
    { name: "drafts", label: "个人草稿" },
    { name: "conflicts", label: "记忆冲突" },
    ...(isTeamAdmin(verification!, currentTeam) ? [{ name: "team", label: "团队审批" }] : []),
    { name: "mine", label: "我的申请" },
  ];
  const active = sections.find((item) => item.name === route.query.get("section"))?.name ?? "drafts";
  return <>
    <nav className="ck-inbox-nav" aria-label="收件箱分组">
      {sections.map((s) => <button key={s.name} aria-current={active === s.name ? "page" : undefined}
        onClick={() => navigate(buildPath({ name: "inbox", query: { team: currentTeam ?? undefined, section: s.name } }))}>
        {s.label}
      </button>)}
    </nav>
    {active === "mine" || active === "team" ? <ReviewsPage key={active} inbox={active} />
      : <DraftQueue key={active} conflicts={active === "conflicts"} />}
  </>;
}

function DraftQueue({ conflicts }: { conflicts: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const state = useDrafts();
  const rows = conflicts ? state.items.filter((item) => item.conflict) : state.items;
  const emptyTitle = conflicts ? "暂无待核对的冲突" : "收件箱是空的";

  return (
    <>
      <PageHeader
        title={DRAFT_TITLE}
        description={DRAFT_HINT}
        actions={
          <Button variant="outline" onClick={() => setExtracting(true)}>
            <Sparkles size={14} style={{ marginRight: 5 }} />
            从对话提炼草稿
          </Button>
        }
      />
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={emptyTitle}
          hint="会话生成的知识草稿会出现在这里，采纳后可在资产库中检索。"
        />
      ) : null}

      {!state.loading && !state.error && rows.length > 0 ? (
        <section className="ck-panel ck-library">
          <Table
            rowKey="id"
            data={rows}
            hover
            columns={[
              { colKey: "title", title: "草稿名称", cell: ({ row }) => <RecordEntry icon={<AssetMark type={row.type} />}
                title={row.title} meta={assetTypeLabel(row.type)} onOpen={() => setOpenId(row.id)} /> },
              { colKey: "layer", title: "记忆层", width: "16%", cell: ({ row }) => <span className="ck-muted">{row.layer ?? "—"}</span> },
              { colKey: "created_at", title: "收到时间", width: "23%", cell: ({ row }) => <span className="ck-time">{formatTime(row.created_at)}</span> },
              {
                colKey: "ops",
                title: "",
                width: 120,
                cell: ({ row }) => (
                  <Button variant="text" size="small" theme="primary" onClick={() => setOpenId(row.id)}>
                    {row.conflict ? "核对冲突" : "处理"}
                  </Button>
                ),
              },
            ]}
            onRowClick={({ row }) => setOpenId(row.id)}
          />
        </section>
      ) : null}

      {openId && <DraftDrawer
        key={openId} assetId={openId}
        onClose={() => setOpenId(null)}
        onDone={() => {
          setOpenId(null);
          state.reload();
        }}
      />}
      {extracting && (
        <ExtractDrawer
          onClose={() => setExtracting(false)}
          onDone={() => {
            setExtracting(false);
            state.reload();
          }}
        />
      )}
    </>
  );
}

function ExtractDrawer(props: { onClose(): void; onDone(): void }) {
  const app = useApp();
  const [transcript, setTranscript] = useState("");
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ExtractedCandidate[]>([]);
  const [error, setError] = useState<ApiError | null>(null);

  const runExtract = async (save: boolean) => {
    if (!app.currentTeam) {
      MessagePlugin.warning("请先选择当前团队");
      return;
    }
    if (transcript.trim().length < 16) {
      MessagePlugin.warning("请粘贴至少 16 字的对话、排障或会议记录");
      return;
    }
    setBusy(save ? "save" : "preview");
    setError(null);
    try {
      const res = await app.call("session/extract", {
        team: app.currentTeam,
        transcript: transcript.trim(),
        save_drafts: save,
      });
      setMode(res.mode === "llm" ? `LLM · ${res.model}` : "规则分段提炼");
      setCandidates(res.candidates);
      if (save) {
        MessagePlugin.success(`已提炼并写入 ${res.created_draft_ids.length} 条草稿到收件箱${res.skipped ? `（跳过重复 ${res.skipped} 条）` : ""}`);
        props.onDone();
      } else if (res.candidates.length === 0) {
        MessagePlugin.info("未发现值得长期沉淀的独立知识点");
      }
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <WorkDrawer context="收件箱 · 自动沉淀" title="从原始对话记录提炼记忆草稿" onClose={props.onClose}>
      <div className="ck-drawer-body" style={{ display: "grid", gap: 14 }}>
        <p className="ck-muted" style={{ margin: 0 }}>
          粘贴一段排障过程、会议纪要或 Agent 会话日志；大脑会自动抽取可独立复用的原子知识，并做敏感凭据与相似记忆预检，最终落为仅自己可见的私有草稿。
        </p>
        {error && <ErrorBlock error={error} onRetry={() => setError(null)} />}
        <Textarea
          value={transcript}
          autosize={{ minRows: 6, maxRows: 12 }}
          placeholder="粘贴原始对话、报错排查总结或评审结论…"
          onChange={(v) => setTranscript(String(v))}
        />
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <Button variant="outline" loading={busy === "preview"} disabled={busy !== null} onClick={() => void runExtract(false)}>
            预览提炼结果
          </Button>
          <Button theme="primary" loading={busy === "save"} disabled={busy !== null} onClick={() => void runExtract(true)}>
            提炼并写入收件箱草稿
          </Button>
        </div>
        {candidates.length > 0 && (
          <div style={{ display: "grid", gap: 10 }}>
            <div className="ck-muted">
              共提炼 {candidates.length} 条候选（{mode}）：
            </div>
            {candidates.map((c, idx) => (
              <section key={idx} className="ck-inbox-choice">
                <div style={{ fontWeight: 600 }}>{c.title} <span className="ck-muted">· {c.layer}{c.tags.length ? ` · #${c.tags.join(" #")}` : ""}</span></div>
                <ReadonlyContent text={c.content} />
                {c.warnings?.similar && c.warnings.similar.length > 0 && (
                  <div className="ck-muted">相似预警：已有高度相关记忆「{c.warnings.similar[0]!.title}」</div>
                )}
                {c.warnings?.pii && c.warnings.pii.length > 0 && (
                  <div style={{ color: "var(--ck-danger)", fontSize: 12 }}>凭据预警：疑似包含 {c.warnings.pii.map((p) => p.kind).join(", ")}</div>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </WorkDrawer>
  );
}

export function DraftDrawer(props: { assetId: string; onClose(): void; onDone(): void }) {
  const app = useApp();
  const [visibility, setVisibility] = useState<"keep" | "team">("keep");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const state = useAsync(
    (signal) => app.call("inbox/compare", { asset_id: props.assetId }, { signal }),
    [props.assetId],
  );

  const [selected, setSelected] = useState<string | null>(null);
  const choices = state.data?.choices ?? [];
  const snapshot = state.data?.snapshot;
  const asset = choices.find(({ asset }) => asset.id === props.assetId)?.asset ?? null;
  const chosen = snapshot ? choices.find(({ asset }) => asset.id === selected)?.asset : asset;
  const keepActive = chosen?.status === "active";

  const adopt = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const out = await app.call("inbox/adopt", {
        asset_id: chosen.id,
        ...(snapshot ? { snapshot } : {}),
        ...(!keepActive && visibility === "team" ? { visibility: "team", note: note.trim() || undefined } : {}),
      });
      if (keepActive) {
        MessagePlugin.success("已保留当前记忆，其他版本已归档。");
      } else if (out.review_id !== null && out.review_id !== undefined) {
        MessagePlugin.success("已采纳；共享申请进入审批队列。");
      } else {
        MessagePlugin.success(visibility === "team" ? "已采纳并共享给团队。" : "已采纳（保持私有）。");
      }
      setNote("");
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    if (asset === null) return;
    setBusy(true);
    setError(null);
    try {
      await app.call("asset/set-status", { asset_id: asset.id, action: "archive", note: "草稿丢弃" });
      MessagePlugin.success("已丢弃（归档）。");
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <WorkDrawer context="收件箱 · 草稿" title={asset?.title ?? "草稿详情"} onClose={props.onClose}>
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {asset && !state.loading && !state.error ? (
        <div className="ck-drawer-body">
          {error ? <ErrorBlock error={error} onRetry={() => { setError(null); setSelected(null); state.reload(); }} /> : null}
          {snapshot && <div role="note"><strong>同名记忆冲突</strong> · 请选择保留的版本，确认后其余版本将归档。</div>}
          <div className="ck-inbox-choices">
            {choices.map(({ asset: item, content }, index) => {
              const ids = item.source.session_ids ?? (item.source.session_id ? [item.source.session_id] : []);
              return (
                <section key={item.id} className="ck-inbox-choice" data-selected={selected === item.id}>
                  {snapshot && <label>
                    <input type="radio" name="fact" disabled={busy} checked={selected === item.id} onChange={() => setSelected(item.id)} />
                    保留版本 {index + 1}{item.status === "active" ? "（当前生效）" : ""}
                  </label>}
                  <ReadonlyContent text={content} />
                  <div className="ck-muted">收到于 {formatTime(item.created_at)} · {ids.length ? `${ids.length} 份来源` : "未提供会话 ID"}</div>
                  {ids.map((id) => {
                    const at = item.source.session_times?.find((entry) => entry.session_id === id)?.at;
                    return <div key={id} className="ck-muted">会话 {id}{at && ` · ${formatTime(at)}`}</div>;
                  })}
                </section>
              );
            })}
          </div>
          <div className="ck-section">
            <h3 className="ck-section-title">采纳</h3>
            <div className="ck-row-actions">
              {!keepActive && <Select
                value={visibility}
                options={[
                  { label: "保持私有", value: "keep" },
                  { label: "同时申请共享给团队", value: "team" },
                ]}
                onChange={(value) => setVisibility(value === "team" ? "team" : "keep")}
                style={{ width: 220 }}
              />}
              <Button theme="primary" loading={busy} disabled={!chosen} onClick={() => void adopt()}>
                {snapshot ? "确认保留并归档其他版本" : "采纳"}
              </Button>
            </div>
            {!keepActive && visibility === "team" ? (
              <div className="ck-row-actions" style={{ marginTop: 8 }}>
                <Input
                  value={note}
                  onChange={(value) => setNote(value)}
                  placeholder="给审批人的说明（可留空）"
                  style={{ flex: 1 }}
                />
              </div>
            ) : null}
            <p className="ck-muted" style={{ marginTop: 8 }}>
              采纳后草稿转正进入检索；共享到团队按团队策略可能需要管理员审批。
            </p>
          </div>
          {!snapshot && <div className="ck-section">
            <h3 className="ck-section-title">丢弃</h3>
            <Popconfirm content="丢弃即归档，之后可在资产库里恢复。继续？" onConfirm={() => void discard()}>
              <Button variant="outline" theme="danger" loading={busy}>
                丢弃这条草稿
              </Button>
            </Popconfirm>
          </div>}
        </div>
      ) : null}
    </WorkDrawer>
  );
}
