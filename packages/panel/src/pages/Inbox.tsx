import { useState } from "react";
import { Button, Input, Popconfirm, Select, Table, Textarea, MessagePlugin } from "tdesign-react";
import { Sparkles } from "lucide-react";
import type { ExtractedCandidate } from "@cinlan/knowledge-sdk";
import { useDrafts } from "../app/drafts.js";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import { ReviewsPage } from "./Reviews.js";
import { AssetMark, EmptyState, ErrorBlock, LoadingState, PageHeader, ReadonlyContent, RecordEntry, WorkDrawer, toApiError, useAsync } from "../app/ui.js";
import { assetTypeLabel, formatTime, memoryLayerLabel } from "../lib/format.js";
import { ApiError } from "../lib/api.js";
import { tr } from "../lib/i18n.js";
import "./inbox.css";

/**
 * 收件箱（O-7 自动沉淀的采纳面，auto-distill.md §3）：`session/report` 落下的
 * 私有草稿在这里裁决——采纳（activate，可选申请共享）、丢弃（archive）。
 * 草稿仅 owner 可见（access.ts 的 draft 谓词），他人的收件箱天然是空的。
 */

export function InboxPage() {
  const { currentTeam, route } = useApp();
  const navigate = useNavigate();
  const sections = [
    { name: "drafts", label: tr("个人草稿", "Personal Drafts") },
    { name: "conflicts", label: tr("草稿冲突", "Draft Conflicts") },
    { name: "mine", label: tr("我的申请", "My Requests") },
  ];
  const active = sections.find((item) => item.name === route.query.get("section"))?.name ?? "drafts";
  return <>
    <nav className="ck-inbox-nav" aria-label={tr("收件箱分组", "Inbox sections")}>
      {sections.map((s) => <button key={s.name} aria-current={active === s.name ? "page" : undefined}
        onClick={() => navigate(buildPath({ name: "inbox", query: { team: currentTeam ?? undefined, section: s.name } }))}>
        {s.label}
      </button>)}
      <a
        href={buildPath({ name: "reviews", query: { team: currentTeam ?? undefined } })}
        style={{ marginLeft: "auto", fontSize: 13, alignSelf: "center", textDecoration: "none", color: "var(--ck-muted)" }}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          navigate(buildPath({ name: "reviews", query: { team: currentTeam ?? undefined } }));
        }}
      >
        {tr("团队审批工作台 →", "Team Reviews →")}
      </a>
    </nav>
    {active === "mine" ? <ReviewsPage key={active} inbox="mine" />
      : <DraftQueue key={active} conflicts={active === "conflicts"} />}
  </>;
}

function DraftQueue({ conflicts }: { conflicts: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const state = useDrafts();
  const rows = conflicts ? state.items.filter((item) => item.conflict) : state.items;
  const emptyTitle = conflicts ? tr("暂无待核对的冲突", "No conflicts to resolve") : tr("收件箱是空的", "Your Inbox is empty");

  return (
    <>
      <PageHeader
        title={tr("收件箱", "Inbox")}
        description={tr("查看从会话中提取的知识草稿。采纳前仅自己可见，采纳后再决定是否共享。", "Review knowledge drafts captured from sessions. Drafts stay private until you adopt and optionally share them.")}
        actions={
          <Button variant="outline" icon={<Sparkles size={14} />} onClick={() => setExtracting(true)}>
            {tr("从对话提炼草稿", "Extract from Transcript")}
          </Button>
        }
      />
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}

      {!state.loading && !state.error && rows.length === 0 ? (
        <EmptyState
          title={emptyTitle}
          hint={tr("会话生成的知识草稿会出现在这里，采纳后可在资产库中检索。", "Drafts extracted from agent sessions appear here and enter active search once adopted.")}
        />
      ) : null}

      {!state.loading && !state.error && rows.length > 0 ? (
        <section className="ck-panel ck-library">
          <Table
            rowKey="id"
            data={rows}
            hover
            columns={[
              { colKey: "title", title: tr("草稿名称", "Draft Title"), cell: ({ row }) => <RecordEntry icon={<AssetMark type={row.type} />}
                title={row.title} meta={assetTypeLabel(row.type)} onOpen={() => setOpenId(row.id)} /> },
              { colKey: "layer", title: tr("记忆层", "Layer"), width: "16%", cell: ({ row }) => <span className="ck-muted">{row.layer ? memoryLayerLabel(row.layer) : "—"}</span> },
              { colKey: "created_at", title: tr("收到时间", "Received"), width: "23%", cell: ({ row }) => <span className="ck-time">{formatTime(row.created_at)}</span> },
              {
                colKey: "ops",
                title: "",
                width: 120,
                cell: ({ row }) => (
                  <Button variant="text" size="small" theme="primary" onClick={() => setOpenId(row.id)}>
                    {row.conflict ? tr("核对冲突", "Resolve") : tr("处理", "Review")}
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
      MessagePlugin.warning(tr("请先选择当前团队", "Please select a team first"));
      return;
    }
    if (transcript.trim().length < 16) {
      MessagePlugin.warning(tr("请粘贴至少 16 字的对话、排障或会议记录", "Please paste at least 16 characters of transcript or debugging notes"));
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
      setMode(res.mode === "llm" ? `LLM · ${res.model}` : tr("规则分段提炼", "Heuristic extraction"));
      setCandidates(res.candidates);
      if (save) {
        MessagePlugin.success(
          tr(
            `已提炼并写入 ${res.created_draft_ids.length} 条草稿到收件箱${res.skipped ? `（跳过重复 ${res.skipped} 条）` : ""}`,
            `Extracted and saved ${res.created_draft_ids.length} draft(s) to Inbox${res.skipped ? ` (${res.skipped} duplicate skipped)` : ""}`,
          ),
        );
        props.onDone();
      } else if (res.candidates.length === 0) {
        MessagePlugin.info(tr("未发现值得长期沉淀的独立知识点", "No standalone reusable takeaways detected"));
      }
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <WorkDrawer context={tr("收件箱 · 自动沉淀", "Inbox · Auto Extraction")} title={tr("从原始对话记录提炼记忆草稿", "Extract Memory Drafts from Transcript")} onClose={props.onClose}>
      <div className="ck-drawer-body" style={{ display: "grid", gap: 14 }}>
        <p className="ck-muted" style={{ margin: 0 }}>
          {tr(
            "粘贴一段排障过程、会议纪要或 Agent 会话日志；大脑会自动抽取可独立复用的原子知识，并做敏感凭据与相似记忆预检，最终落为仅自己可见的私有草稿。",
            "Paste debugging logs, meeting notes, or agent transcripts. The engine extracts reusable atomic takeaways, scans for secrets and similar memories, and saves them as private drafts.",
          )}
        </p>
        {error && <ErrorBlock error={error} onRetry={() => setError(null)} />}
        <Textarea
          value={transcript}
          autosize={{ minRows: 6, maxRows: 12 }}
          placeholder={tr("粘贴原始对话、报错排查总结或评审结论…", "Paste raw conversation, debugging summary, or review takeaways…")}
          onChange={(v) => setTranscript(String(v))}
        />
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <Button variant="outline" loading={busy === "preview"} disabled={busy !== null} onClick={() => void runExtract(false)}>
            {tr("预览提炼结果", "Preview Candidates")}
          </Button>
          <Button theme="primary" loading={busy === "save"} disabled={busy !== null} onClick={() => void runExtract(true)}>
            {tr("提炼并写入收件箱草稿", "Extract & Save to Inbox")}
          </Button>
        </div>
        {candidates.length > 0 && (
          <div style={{ display: "grid", gap: 10 }}>
            <div className="ck-muted">
              {tr(`共提炼 ${candidates.length} 条候选（${mode}）：`, `Extracted ${candidates.length} candidate(s) (${mode}):`)}
            </div>
            {candidates.map((c, idx) => (
              <section key={idx} className="ck-inbox-choice">
                <div style={{ fontWeight: 600 }}>{c.title} <span className="ck-muted">· {memoryLayerLabel(c.layer)}{c.tags.length ? ` · #${c.tags.join(" #")}` : ""}</span></div>
                <ReadonlyContent text={c.content} />
                {c.warnings?.similar && c.warnings.similar.length > 0 && (
                  <div className="ck-muted">{tr(`相似预警：已有高度相关记忆「${c.warnings.similar[0]!.title}」`, `Similar existing asset: "${c.warnings.similar[0]!.title}"`)}</div>
                )}
                {c.warnings?.pii && c.warnings.pii.length > 0 && (
                  <div style={{ color: "var(--ck-danger)", fontSize: 12 }}>{tr(`凭据预警：疑似包含 ${c.warnings.pii.map((p) => p.kind).join(", ")}`, `Secret warning: detected possible ${c.warnings.pii.map((p) => p.kind).join(", ")}`)}</div>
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
        MessagePlugin.success(tr("已保留当前记忆，其他版本已归档。", "Kept active memory; other versions archived."));
      } else if (out.review_id !== null && out.review_id !== undefined) {
        MessagePlugin.success(tr("已采纳；共享申请进入审批队列。", "Adopted; share request submitted for review."));
      } else {
        MessagePlugin.success(visibility === "team" ? tr("已采纳并共享给团队。", "Adopted and shared with the team.") : tr("已采纳（保持私有）。", "Adopted (kept private)."));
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
      await app.call("asset/set-status", { asset_id: asset.id, action: "archive", note: tr("草稿丢弃", "Draft discarded") });
      MessagePlugin.success(tr("已丢弃（归档）。", "Discarded (archived)."));
      props.onDone();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <WorkDrawer context={tr("收件箱 · 草稿", "Inbox · Draft")} title={asset?.title ?? tr("草稿详情", "Draft Detail")} onClose={props.onClose}>
      {state.loading ? <LoadingState /> : null}
      {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : null}
      {asset && !state.loading && !state.error ? (
        <div className="ck-drawer-body">
          {error ? <ErrorBlock error={error} onRetry={() => { setError(null); setSelected(null); state.reload(); }} /> : null}
          {snapshot && <div role="note"><strong>{tr("同名记忆冲突", "Title Conflict")}</strong> · {tr("请选择保留的版本，确认后其余版本将归档。", "Pick the version to keep; other versions will be archived.")}</div>}
          <div className="ck-inbox-choices">
            {choices.map(({ asset: item, content }, index) => {
              const ids = item.source.session_ids ?? (item.source.session_id ? [item.source.session_id] : []);
              return (
                <section key={item.id} className="ck-inbox-choice" data-selected={selected === item.id}>
                  {snapshot && <label>
                    <input type="radio" name="fact" disabled={busy} checked={selected === item.id} onChange={() => setSelected(item.id)} />
                    {tr(`保留版本 ${index + 1}`, `Keep version ${index + 1}`)}{item.status === "active" ? tr("（当前生效）", " (currently active)") : ""}
                  </label>}
                  <ReadonlyContent text={content} />
                  <div className="ck-muted">{tr(`收到于 ${formatTime(item.created_at)}`, `Received ${formatTime(item.created_at)}`)} · {ids.length ? tr(`${ids.length} 份来源`, `${ids.length} source(s)`) : tr("未提供会话 ID", "No session ID")}</div>
                  {ids.map((id) => {
                    const at = item.source.session_times?.find((entry) => entry.session_id === id)?.at;
                    return <div key={id} className="ck-muted">{tr("会话", "Session")} {id}{at && ` · ${formatTime(at)}`}</div>;
                  })}
                </section>
              );
            })}
          </div>
          <div className="ck-section">
            <h3 className="ck-section-title">{tr("采纳", "Adopt")}</h3>
            <div className="ck-row-actions">
              {!keepActive && <Select
                value={visibility}
                options={[
                  { label: tr("保持私有", "Keep Private"), value: "keep" },
                  { label: tr("同时申请共享给团队", "Also Share with Team"), value: "team" },
                ]}
                onChange={(value) => setVisibility(value === "team" ? "team" : "keep")}
                style={{ width: 220 }}
              />}
              <Button theme="primary" loading={busy} disabled={!chosen} onClick={() => void adopt()}>
                {snapshot ? tr("确认保留并归档其他版本", "Keep Selected & Archive Others") : tr("采纳", "Adopt")}
              </Button>
            </div>
            {!keepActive && visibility === "team" ? (
              <div className="ck-row-actions" style={{ marginTop: 8 }}>
                <Input
                  value={note}
                  onChange={(value) => setNote(value)}
                  placeholder={tr("给审批人的说明（可留空）", "Note for reviewer (optional)")}
                  style={{ flex: 1 }}
                />
              </div>
            ) : null}
            <p className="ck-muted" style={{ marginTop: 8 }}>
              {tr("采纳后草稿转正进入检索；共享到团队按团队策略可能需要管理员审批。", "Once adopted, the draft enters active search; sharing to team follows your team's review policy.")}
            </p>
          </div>
          {!snapshot && <div className="ck-section">
            <h3 className="ck-section-title">{tr("丢弃", "Discard")}</h3>
            <Popconfirm content={tr("丢弃即归档，之后可在资产库里恢复。继续？", "Discarding archives this draft (restorable from Assets). Continue?")} onConfirm={() => void discard()}>
              <Button variant="outline" theme="danger" loading={busy}>
                {tr("丢弃这条草稿", "Discard Draft")}
              </Button>
            </Popconfirm>
          </div>}
        </div>
      ) : null}
    </WorkDrawer>
  );
}
