import { useMemo, useState } from "react";
import { Button, Dialog, Drawer, Input, MessagePlugin, Select, Tag, Textarea } from "tdesign-react";
import { RefreshIcon } from "tdesign-icons-react";
import {
  Activity,
  BookOpen,
  Brain,
  CheckCircle2,
  Compass,
  FileText,
  Lightbulb,
  Network,
  Pause,
  Play,
  Plus,
  Route as RouteIcon,
  Sparkles,
  Trash2,
  Wand2,
  XCircle,
} from "lucide-react";
import type {
  ActionRes,
  DecisionModel,
  Entity,
  EntityDetail,
  EntityKind,
  Hypothesis,
  LivingPage,
  Trajectory,
  TrajectoryOutcome,
} from "@cinlan/knowledge-sdk";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import { EmptyState, ErrorBlock, LoadingState, PageHeader, toApiError, useAsync } from "../app/ui.js";
import { formatTime } from "../lib/format.js";
import { canManageTeam } from "../lib/roles.js";
import { localizedRecord, tr } from "../lib/i18n.js";
import "./brain.css";

type BrainTab = "pages" | "entities" | "trends" | "thinking";

const ENTITY_KIND_LABELS: Record<EntityKind, string> = localizedRecord(
  {
    service: "服务/模块",
    repo: "仓库/项目",
    tool: "工具/技术",
    person: "人员",
    host: "宿主",
    concept: "概念",
    file: "文件/路径",
    tag: "标签",
  },
  {
    service: "Service",
    repo: "Repo",
    tool: "Tool",
    person: "Person",
    host: "Host",
    concept: "Concept",
    file: "File",
    tag: "Tag",
  },
);

export function BrainPage() {
  const app = useApp();
  const navigate = useNavigate();
  const team = app.currentTeam;
  const isAdmin = canManageTeam(app.verification!, team);

  const [tab, setTab] = useState<BrainTab>(() => {
    const raw = app.route.query.get("tab");
    return raw === "entities" || raw === "thinking" || raw === "trends" ? raw : "pages";
  });
  const switchTab = (next: BrainTab) => {
    setTab(next);
    const params = new URLSearchParams(location.search);
    if (next === "pages") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    history.replaceState(history.state, "", qs ? `${location.pathname}?${qs}` : location.pathname);
  };
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  // Living Pages state
  const [scopeFilter, setScopeFilter] = useState("");
  const [selectedPageId, setSelectedPageId] = useState<string>("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newScope, setNewScope] = useState("global");
  const [newQuery, setNewQuery] = useState("");
  const [newInstructions, setNewInstructions] = useState("");

  // Entity Graph state
  const [entityQuery, setEntityQuery] = useState("");
  const [entityKind, setEntityKind] = useState<string>("");
  const [activeEntityId, setActiveEntityId] = useState<string | null>(null);

  // Trends & Skill Evolution state
  const [days, setDays] = useState<number>(30);
  const [distillScope, setDistillScope] = useState("");
  const [minExp, setMinExp] = useState<number>(2);
  const [distillResult, setDistillResult] = useState<ActionRes<"evolution/distill-skills"> | null>(null);

  // Autonomous Thinking state (v3.0)
  const [thinkingScope, setThinkingScope] = useState("");
  const [trajOpen, setTrajOpen] = useState(false);
  const [trajGoal, setTrajGoal] = useState("");
  const [trajApproach, setTrajApproach] = useState("");
  const [trajPreconditions, setTrajPreconditions] = useState("");
  const [trajScope, setTrajScope] = useState("global");
  const [trajOutcome, setTrajOutcome] = useState<TrajectoryOutcome>("partial");
  const [trajLessons, setTrajLessons] = useState("");
  const [trajConstraints, setTrajConstraints] = useState("");
  const [trajTags, setTrajTags] = useState("");
  const [trajVis, setTrajVis] = useState<"private" | "team">("team");
  const [lastDreamSummary, setLastDreamSummary] = useState<string | null>(null);
  const [promotedByHyp, setPromotedByHyp] = useState<Record<string, string>>({});

  const pagesState = useAsync(
    (signal) =>
      team
        ? app.call(
            "page/list",
            { team, ...(scopeFilter.trim() ? { scope: scopeFilter.trim() } : {}), include_content: true },
            { signal },
          )
        : Promise.resolve(null),
    [team, scopeFilter, reloadKey],
  );

  const trendsState = useAsync(
    (signal) => (team ? app.call("cognitive/trends", { team, days }, { signal }) : Promise.resolve(null)),
    [team, days, reloadKey],
  );

  const entitiesState = useAsync(
    (signal) =>
      team && tab === "entities"
        ? app.call(
            "entity/list",
            {
              team,
              ...(entityQuery.trim() ? { query: entityQuery.trim() } : {}),
              ...(entityKind ? { kind: entityKind as EntityKind } : {}),
              limit: 80,
            },
            { signal },
          )
        : Promise.resolve(null),
    [team, tab, entityQuery, entityKind, reloadKey],
  );

  const entityDetailState = useAsync(
    (signal) => (activeEntityId ? app.call("entity/get", { entity_id: activeEntityId, limit: 30 }, { signal }) : Promise.resolve(null)),
    [activeEntityId],
  );

  const thinkingState = useAsync(
    async (signal) => {
      if (!team || tab !== "thinking") return null;
      const sc = thinkingScope.trim() || undefined;
      const [hypRes, decRes, trajRes] = await Promise.all([
        app.call("hypothesis/list", { team, ...(sc ? { scope: sc } : {}), limit: 40 }, { signal }),
        app.call("decision/list", { team, ...(sc ? { scope: sc } : {}), limit: 30 }, { signal }),
        app.call("trajectory/list", { team, ...(sc ? { scope: sc } : {}), limit: 30 }, { signal }),
      ]);
      return {
        hypotheses: hypRes.hypotheses,
        decisions: decRes.decisions,
        trajectories: trajRes.trajectories,
      };
    },
    [team, tab, thinkingScope, reloadKey],
  );

  const pages: LivingPage[] = pagesState.data?.pages ?? [];
  const selectedPage = useMemo(
    () => pages.find((p) => p.id === selectedPageId) ?? pages[0] ?? null,
    [pages, selectedPageId],
  );
  const scopesAvailable = useMemo(
    () => [...new Set(["global", ...pages.map((p) => p.scope)])],
    [pages],
  );

  if (!team) {
    return (
      <section className="brain-page">
        <PageHeader title={tr("认知大脑", "Cognitive Brain")} />
        <EmptyState
          title={tr("请先选择团队", "Select a team first")}
          hint={tr("在顶部栏选择已加入的团队，即可查看活页面、实体图谱与记忆演进趋势。", "Choose a team in the top bar to inspect Living Pages, Entity Graph, and Memory Trends.")}
        />
      </section>
    );
  }

  const refreshAll = () => setReloadKey((k) => k + 1);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      MessagePlugin.error(toApiError(err).message);
    } finally {
      setBusy(null);
    }
  };

  const handleBootstrap = () =>
    runAction("bootstrap", async () => {
      const targetScope = scopeFilter.trim() || "global";
      const out = await app.call("page/bootstrap", { team, scope: targetScope, refresh: true });
      MessagePlugin.success(
        tr(
          `已为 ${targetScope} 初始化 ${out.created.length} 份标准活页面（已有 ${out.existing.length} 份）`,
          `Bootstrapped ${out.created.length} Living Pages for ${targetScope} (${out.existing.length} existing)`,
        ),
      );
      refreshAll();
    });

  const handleRefreshPage = (pageId?: string, force = true) =>
    runAction(pageId ? `refresh-${pageId}` : "refresh-all", async () => {
      const out = await app.call("page/refresh", {
        team,
        ...(pageId ? { page_id: pageId } : {}),
        ...(scopeFilter.trim() ? { scope: scopeFilter.trim() } : {}),
        force,
      });
      MessagePlugin.success(
        tr(
          `已刷新 ${out.refreshed.length} 份活页面${out.errors.length > 0 ? `（${out.errors.length} 份失败）` : ""}`,
          `Refreshed ${out.refreshed.length} Living Page(s)${out.errors.length > 0 ? ` (${out.errors.length} failed)` : ""}`,
        ),
      );
      refreshAll();
    });

  const handleCreatePage = () =>
    runAction("create-page", async () => {
      if (!newSlug.trim() || !newTitle.trim() || !newQuery.trim()) {
        MessagePlugin.warning(tr("请填写 Slug、标题和源查询词。", "Please fill slug, title, and source query."));
        return;
      }
      const out = await app.call("page/create", {
        team,
        slug: newSlug.trim(),
        title: newTitle.trim(),
        scope: newScope.trim() || "global",
        source_query: newQuery.trim(),
        instructions: newInstructions.trim(),
      });
      setSelectedPageId(out.page.id);
      setCreateOpen(false);
      setNewSlug("");
      setNewTitle("");
      setNewQuery("");
      setNewInstructions("");
      MessagePlugin.success(tr("活页面已创建，点击「立即刷新」生成正文。", "Living Page created. Click Refresh to synthesize content."));
      refreshAll();
    });

  const handleTogglePause = (page: LivingPage) =>
    runAction(`toggle-${page.id}`, async () => {
      const next = page.status === "paused" ? "active" : "paused";
      await app.call("page/update", { page_id: page.id, status: next });
      MessagePlugin.success(next === "paused" ? tr("已暂停自动刷新", "Paused auto-refresh") : tr("已恢复自动刷新", "Resumed auto-refresh"));
      refreshAll();
    });

  const handleDeletePage = (page: LivingPage) =>
    runAction(`del-${page.id}`, async () => {
      await app.call("page/delete", { page_id: page.id });
      MessagePlugin.success(tr("已删除活页面定义", "Living Page deleted"));
      setSelectedPageId("");
      refreshAll();
    });

  const handleReindexEntities = () =>
    runAction("reindex", async () => {
      const out = await app.call("entity/reindex", { team });
      MessagePlugin.success(
        tr(
          `扫描 ${out.assets_scanned} 条资产，索引 ${out.entities_upserted} 个实体（${out.mentions_written} 条提及）`,
          `Scanned ${out.assets_scanned} assets, indexed ${out.entities_upserted} entities (${out.mentions_written} mentions)`,
        ),
      );
      refreshAll();
    });

  const handleDistill = (dryRun: boolean) =>
    runAction(dryRun ? "distill-dry" : "distill-save", async () => {
      const out = await app.call("evolution/distill-skills", {
        team,
        ...(distillScope.trim() ? { scope: distillScope.trim() } : {}),
        min_experiences: minExp,
        dry_run: dryRun,
        save_drafts: !dryRun,
      });
      setDistillResult(out);
      if (!dryRun) {
        MessagePlugin.success(
          tr(
            `已蒸馏 ${out.created_draft_ids.length} 份可执行 SKILL.md 私有草稿到收件箱`,
            `Distilled ${out.created_draft_ids.length} SKILL.md private draft(s) to Inbox`,
          ),
        );
      }
    });

  const handleRecordTrajectory = () =>
    runAction("record-traj", async () => {
      if (!trajGoal.trim() || !trajApproach.trim()) {
        MessagePlugin.warning(tr("请填写任务目标和已尝试方法。", "Please enter both task goal and approach."));
        return;
      }
      const constraints = trajConstraints
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tags = trajTags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await app.call("trajectory/record", {
        team,
        scope: trajScope.trim() || "global",
        goal: trajGoal.trim(),
        approach: trajApproach.trim(),
        preconditions: trajPreconditions.trim() || undefined,
        outcome: trajOutcome,
        lessons: trajLessons.trim() || undefined,
        constraints,
        tags,
        visibility: isAdmin ? trajVis : "private",
      });
      setTrajOpen(false);
      setTrajGoal("");
      setTrajApproach("");
      setTrajPreconditions("");
      setTrajLessons("");
      setTrajConstraints("");
      setTrajTags("");
      MessagePlugin.success(tr("推理轨迹已记录，可供后台自主推演消化。", "Trajectory recorded for autonomous thinking."));
      refreshAll();
    });

  const handleDream = (personal: boolean) =>
    runAction(personal ? "dream-personal" : "dream-team", async () => {
      const out = await app.call("brain/dream", {
        team,
        ...(thinkingScope.trim() ? { scope: thinkingScope.trim() } : {}),
        personal,
      });
      const scopeLabel = personal ? tr("个人私有", "personal") : tr("团队共享", "team");
      const msg = tr(
        `自主思考完成（${out.mode} · ${scopeLabel}）：分析 ${out.trajectories_analyzed} 条轨迹，演化 ${out.decisions_evolved.length} 个策略模型，提出 ${out.hypotheses_created.length} 条盲区假设。`,
        `Dream cycle complete (${out.mode} · ${scopeLabel}): analyzed ${out.trajectories_analyzed} trajectories, evolved ${out.decisions_evolved.length} decision model(s), dreamed ${out.hypotheses_created.length} hypothesis(es).`,
      );
      setLastDreamSummary(msg);
      MessagePlugin.success(msg);
      refreshAll();
    });

  const handleClaimHypothesis = (hyp: Hypothesis) =>
    runAction(`hyp-${hyp.id}-claim`, async () => {
      const out = await app.call("hypothesis/claim", { hypothesis_id: hyp.id, lease_minutes: 30 });
      if (out.claimed) {
        MessagePlugin.success(tr("已认领该假设（锁定 30 分钟验真租约），实证完成后点击「实证转正」或「证伪」", "Hypothesis claimed (30-min verification lease); submit Validate or Reject once tested"));
      }
      refreshAll();
    });

  const handleResolveHypothesis = (hyp: Hypothesis, status: "validated" | "rejected" | "dismissed") =>
    runAction(`hyp-${hyp.id}-${status}`, async () => {
      const out = await app.call("hypothesis/resolve", {
        hypothesis_id: hyp.id,
        status,
        promote_memory: status === "validated",
      });
      if (out.promoted_asset_id) {
        setPromotedByHyp((prev) => ({ ...prev, [hyp.id]: out.promoted_asset_id! }));
      }
      MessagePlugin.success(
        status === "validated"
          ? tr(
              out.promoted_asset_id ? `假设已实证并转正为经验记忆（${out.promoted_asset_id}）` : "假设已标记为实证成立",
              out.promoted_asset_id ? `Validated & promoted to experience memory (${out.promoted_asset_id})` : "Hypothesis validated",
            )
          : status === "rejected"
            ? tr("假设已标记证伪（用于反例校准）", "Hypothesis marked rejected")
            : tr("假设已忽略归档", "Hypothesis dismissed"),
      );
      refreshAll();
    });

  const ep = trendsState.data?.epistemic_totals ?? { directive: 0, world: 0, experience: 0, observation: 0 };
  const epTotal = Math.max(1, ep.directive + ep.world + ep.experience + ep.observation);
  const graphTotals = trendsState.data?.graph_totals ?? {
    entities: 0,
    entity_mentions: 0,
    links: 0,
    living_pages: pages.length,
    dirty_pages: pages.filter((p) => p.dirty).length,
  };

  return (
    <section className="brain-page">
      <PageHeader
        title={tr("认知大脑", "Cognitive Brain")}
        description={tr(
          "常驻源查询活页面（Living Pages）、零噪声实体图谱、认识论演进趋势与经验→技能自动蒸馏。",
          "Standing-query Living Pages, high-signal Entity Graph, epistemic ingestion trends, and Experience-to-Skill distillation.",
        )}
        actions={
          <Button variant="outline" icon={<RefreshIcon />} onClick={refreshAll}>
            {tr("刷新", "Refresh")}
          </Button>
        }
      />

      {/* Top KPI Summary Strip */}
      <div className="brain-kpi-grid">
        <div className="brain-kpi">
          <div className="brain-kpi-label"><FileText size={14} />{tr("常驻活页面", "Living Pages")}</div>
          <div className="brain-kpi-value">{graphTotals.living_pages}</div>
          <div className="brain-kpi-sub">
            {graphTotals.dirty_pages > 0
              ? tr(`${graphTotals.dirty_pages} 份待刷新`, `${graphTotals.dirty_pages} dirty`)
              : tr("全部最新", "All up to date")}
          </div>
        </div>
        <div className="brain-kpi">
          <div className="brain-kpi-label"><Network size={14} />{tr("可见实体与提及", "Readable Entities")}</div>
          <div className="brain-kpi-value">{graphTotals.entities}</div>
          <div className="brain-kpi-sub">{tr(`${graphTotals.entity_mentions} 条实体关联`, `${graphTotals.entity_mentions} mentions`)}</div>
        </div>
        <div className="brain-kpi">
          <div className="brain-kpi-label"><Brain size={14} />{tr("语义关联边", "Semantic Links")}</div>
          <div className="brain-kpi-value">{graphTotals.links}</div>
          <div className="brain-kpi-sub">{tr("按当前账号可见边界统计", "Scoped to your readable boundary")}</div>
        </div>
        <div className="brain-kpi">
          <div className="brain-kpi-label"><Activity size={14} />{tr("认识论记忆构成", "Epistemic Composition")}</div>
          <div className="brain-epistemic-bar" aria-label={tr("认识论比例条", "Epistemic ratio bar")}>
            <div className="brain-ep-directive" style={{ width: `${(ep.directive / epTotal) * 100}%` }} />
            <div className="brain-ep-world" style={{ width: `${(ep.world / epTotal) * 100}%` }} />
            <div className="brain-ep-experience" style={{ width: `${(ep.experience / epTotal) * 100}%` }} />
            <div className="brain-ep-observation" style={{ width: `${(ep.observation / epTotal) * 100}%` }} />
          </div>
          <div className="brain-ep-legend">
            <span><i className="brain-dot brain-ep-directive" />{tr("铁律", "Directive")} {ep.directive}</span>
            <span><i className="brain-dot brain-ep-world" />{tr("事实", "World")} {ep.world}</span>
            <span><i className="brain-dot brain-ep-experience" />{tr("经历", "Experience")} {ep.experience}</span>
            <span><i className="brain-dot brain-ep-observation" />{tr("观察", "Observation")} {ep.observation}</span>
          </div>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="brain-tabs" role="tablist">
        <button type="button" role="tab" className="brain-tab-btn" data-active={tab === "pages"} onClick={() => switchTab("pages")}>
          <BookOpen size={15} />{tr("常驻活页面", "Living Pages")} ({pages.length})
        </button>
        <button type="button" role="tab" className="brain-tab-btn" data-active={tab === "entities"} onClick={() => switchTab("entities")}>
          <Network size={15} />{tr("实体图谱", "Entity Graph")} ({graphTotals.entities})
        </button>
        <button type="button" role="tab" className="brain-tab-btn" data-active={tab === "thinking"} onClick={() => switchTab("thinking")}>
          <Lightbulb size={15} />{tr("自主思考与假设", "Autonomous Thinking")}
        </button>
        <button type="button" role="tab" className="brain-tab-btn" data-active={tab === "trends"} onClick={() => switchTab("trends")}>
          <Sparkles size={15} />{tr("摄入趋势与技能蒸馏", "Trends & Skill Distillation")}
        </button>
      </div>

      {/* TAB 1: Living Pages */}
      {tab === "pages" && (
        <>
          <div className="brain-toolbar">
            <div className="brain-toolbar-group">
              <Input
                style={{ width: 220 }}
                value={scopeFilter}
                placeholder={tr("按作用域筛选（如 global / project:xxx）", "Filter scope (e.g. global / project:xxx)")}
                clearable
                onChange={(v) => setScopeFilter(String(v))}
              />
              {scopesAvailable.slice(0, 5).map((sc) => (
                <Tag
                  key={sc}
                  variant={scopeFilter === sc ? "dark" : "light"}
                  theme="primary"
                  style={{ cursor: "pointer" }}
                  onClick={() => setScopeFilter(scopeFilter === sc ? "" : sc)}
                >
                  {sc}
                </Tag>
              ))}
            </div>
            {isAdmin && (
              <div className="brain-toolbar-group">
                <Button variant="outline" icon={<Wand2 size={14} />} loading={busy === "bootstrap"} onClick={() => void handleBootstrap()}>
                  {tr("初始化 4 份标准活页", "Bootstrap 4 Default Pages")}
                </Button>
                <Button variant="outline" icon={<RefreshIcon />} loading={busy === "refresh-all"} onClick={() => void handleRefreshPage(undefined, false)}>
                  {tr("刷新全部脏页", "Refresh Dirty Pages")}
                </Button>
                <Button theme="primary" icon={<Plus size={14} />} onClick={() => setCreateOpen(true)}>
                  {tr("新建活页面", "New Living Page")}
                </Button>
              </div>
            )}
          </div>

          {pagesState.loading ? (
            <LoadingState text={tr("正在加载活页面…", "Loading Living Pages…")} />
          ) : pagesState.error ? (
            <ErrorBlock error={pagesState.error} onRetry={pagesState.reload} />
          ) : pages.length === 0 ? (
            <EmptyState
              title={tr("当前作用域尚无常驻活页面", "No Living Pages yet")}
              hint={
                isAdmin
                  ? tr("点击上方「初始化 4 份标准活页」自动创建架构地图、规范红线、关键决策与运维手册。", "Click 'Bootstrap 4 Default Pages' above to auto-create Component Map, Conventions, Key Decisions, and Initiatives.")
                  : tr("联系团队管理员初始化常驻活页面。", "Ask a team admin to bootstrap Living Pages.")
              }
            />
          ) : (
            <div className="brain-split">
              <div className="brain-card brain-page-list">
                {pages.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="brain-page-item"
                    data-active={selectedPage?.id === p.id}
                    onClick={() => setSelectedPageId(p.id)}
                  >
                    <div className="brain-page-item-top">
                      <span>{p.title}</span>
                      {p.status === "paused" ? (
                        <Tag size="small" theme="warning" variant="light">{tr("已暂停", "Paused")}</Tag>
                      ) : p.dirty ? (
                        <Tag size="small" theme="primary" variant="light">{tr("待刷新", "Dirty")}</Tag>
                      ) : (
                        <Tag size="small" theme="success" variant="light">{tr("最新", "Fresh")}</Tag>
                      )}
                    </div>
                    <div className="brain-page-item-meta">
                      <code>{p.scope}</code>
                      <span>·</span>
                      <span>{p.refreshed_at ? formatTime(p.refreshed_at) : tr("未刷新", "Never refreshed")}</span>
                    </div>
                  </button>
                ))}
              </div>

              {selectedPage && (
                <div className="brain-card">
                  <div className="brain-toolbar">
                    <div>
                      <h2 style={{ margin: 0, fontSize: 18 }}>{selectedPage.title}</h2>
                      <div className="brain-page-item-meta" style={{ marginTop: 4 }}>
                        <code>{selectedPage.slug}</code>
                        <span>·</span>
                        <code>{selectedPage.scope}</code>
                        <span>·</span>
                        <span>
                          {selectedPage.refreshed_at
                            ? `${tr("最近刷新", "Last refreshed")}: ${formatTime(selectedPage.refreshed_at)}`
                            : tr("尚未生成正文", "Not synthesized yet")}
                        </span>
                      </div>
                    </div>
                    {isAdmin && (
                      <div className="brain-toolbar-group">
                        <Button
                          size="small"
                          theme="primary"
                          icon={<RefreshIcon />}
                          loading={busy === `refresh-${selectedPage.id}`}
                          onClick={() => void handleRefreshPage(selectedPage.id, true)}
                        >
                          {tr("立即刷新", "Refresh Now")}
                        </Button>
                        <Button
                          size="small"
                          variant="outline"
                          icon={selectedPage.status === "paused" ? <Play size={13} /> : <Pause size={13} />}
                          loading={busy === `toggle-${selectedPage.id}`}
                          onClick={() => void handleTogglePause(selectedPage)}
                        >
                          {selectedPage.status === "paused" ? tr("恢复", "Resume") : tr("暂停", "Pause")}
                        </Button>
                        <Button
                          size="small"
                          variant="outline"
                          theme="danger"
                          icon={<Trash2 size={13} />}
                          loading={busy === `del-${selectedPage.id}`}
                          onClick={() => void handleDeletePage(selectedPage)}
                        >
                          {tr("删除", "Delete")}
                        </Button>
                      </div>
                    )}
                  </div>

                  <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--ck-muted)" }}>
                    <strong>{tr("源查询：", "Source Query: ")}</strong>
                    <code>{selectedPage.source_query}</code>
                    {selectedPage.instructions && (
                      <div style={{ marginTop: 4 }}>
                        <strong>{tr("维护指令：", "Instructions: ")}</strong>
                        {selectedPage.instructions}
                      </div>
                    )}
                    {selectedPage.last_error && (
                      <div style={{ marginTop: 4, color: "var(--ck-danger)" }}>
                        <strong>{tr("最近刷新警告：", "Last Warning: ")}</strong>
                        {selectedPage.last_error}
                      </div>
                    )}
                  </div>

                  <div className="brain-page-body">
                    {selectedPage.content?.trim()
                      ? selectedPage.content
                      : tr("正文为空。点击右上角「立即刷新」从当前团队共享记忆中自动综合生成。", "Empty body. Click 'Refresh Now' to synthesize from team-visible memories.")}
                  </div>

                  {selectedPage.based_on.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <div style={{ fontSize: 12, color: "var(--ck-muted)", fontWeight: 600 }}>
                        {tr(`溯源证据链（${selectedPage.based_on.length} 条可读团队资产）`, `Provenance Citations (${selectedPage.based_on.length} readable sources)`)}
                      </div>
                      <div className="brain-chips">
                        {selectedPage.based_on.map((src) => {
                          const href = buildPath({ name: "assets", query: { team, id: src.asset_id } });
                          return (
                            <a
                              key={src.asset_id}
                              href={href}
                              className="brain-chip-link"
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                e.preventDefault();
                                navigate(href);
                              }}
                            >
                              {src.title} (v{src.version})
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* TAB 2: Entity Graph */}
      {tab === "entities" && (
        <>
          <div className="brain-toolbar">
            <div className="brain-toolbar-group">
              <Input
                style={{ width: 240 }}
                value={entityQuery}
                placeholder={tr("搜索实体名（服务/文件/工具/仓库…）", "Search entities (service/file/tool/repo…)")}
                clearable
                onChange={(v) => setEntityQuery(String(v))}
              />
              <Select
                style={{ width: 150 }}
                value={entityKind}
                clearable
                placeholder={tr("全部类型", "All kinds")}
                options={(Object.keys(ENTITY_KIND_LABELS) as EntityKind[]).map((k) => ({
                  value: k,
                  label: ENTITY_KIND_LABELS[k],
                }))}
                onChange={(v) => setEntityKind(String(v ?? ""))}
              />
            </div>
            {isAdmin && (
              <Button variant="outline" icon={<RefreshIcon />} loading={busy === "reindex"} onClick={() => void handleReindexEntities()}>
                {tr("全量重建实体索引", "Reindex Team Entities")}
              </Button>
            )}
          </div>

          {entitiesState.loading ? (
            <LoadingState text={tr("正在加载实体图谱…", "Loading Entity Graph…")} />
          ) : entitiesState.error ? (
            <ErrorBlock error={entitiesState.error} onRetry={entitiesState.reload} />
          ) : (entitiesState.data?.entities.length ?? 0) === 0 ? (
            <EmptyState
              title={tr("暂无匹配实体", "No readable entities found")}
              hint={
                isAdmin
                  ? tr("点击「全量重建实体索引」为存量资产生成轻量实体图谱。", "Click 'Reindex Team Entities' to extract entities from existing assets.")
                  : tr("尝试更换搜索关键词或清除类型筛选。", "Try another search query or clear the kind filter.")
              }
            />
          ) : (
            <div className="brain-entity-grid">
              {(entitiesState.data?.entities ?? []).map((ent: Entity) => (
                <button
                  key={ent.id}
                  type="button"
                  className="brain-entity-card"
                  onClick={() => setActiveEntityId(ent.id)}
                >
                  <div className="brain-page-item-top">
                    <span className="brain-entity-name">{ent.canonical}</span>
                    <Tag size="small" variant="light" theme="primary">
                      {ENTITY_KIND_LABELS[ent.kind] ?? ent.kind}
                    </Tag>
                  </div>
                  <div className="brain-page-item-meta">
                    <span>{tr(`${ent.mention_count} 条可读提及`, `${ent.mention_count} readable mentions`)}</span>
                    <span>·</span>
                    <span>{formatTime(ent.last_seen_at)}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* TAB 3: Trends & Skill Evolution */}
      {tab === "trends" && (
        <>
          <div className="brain-card">
            <div className="brain-toolbar" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 16 }}>{tr("记忆每日摄入趋势", "Daily Memory Ingestion Trend")}</h2>
                <div className="brain-kpi-sub">
                  {tr("按发生/创建时间统计当前账号可见的记忆、技能与 Wiki 摄入量。", "Counts readable memories, skills, and wikis by occurred/created date.")}
                </div>
              </div>
              <div className="brain-toolbar-group">
                {[7, 30, 90].map((d) => (
                  <Button key={d} size="small" variant={days === d ? "base" : "outline"} theme={days === d ? "primary" : "default"} onClick={() => setDays(d)}>
                    {d}d
                  </Button>
                ))}
              </div>
            </div>

            {trendsState.loading ? (
              <LoadingState text={tr("正在汇总趋势…", "Loading trends…")} />
            ) : trendsState.error ? (
              <ErrorBlock error={trendsState.error} onRetry={trendsState.reload} />
            ) : (
              <TrendSvgChart points={trendsState.data?.points ?? []} />
            )}
          </div>

          <div className="brain-card">
            <div className="brain-toolbar">
              <div>
                <h2 style={{ margin: 0, fontSize: 16, display: "flex", alignItems: "center", gap: 6 }}>
                  <Sparkles size={16} />
                  {tr("Experience → Skill 自动技能蒸馏引擎", "Experience → Skill Distillation Engine")}
                </h2>
                <div className="brain-kpi-sub" style={{ marginTop: 4 }}>
                  {tr(
                    "自动聚类高频复现的实战排障/部署经历，生成标准可执行 SKILL.md 私有草稿进入收件箱（绝不越权自动公开）。",
                    "Clusters recurring operational experiences into executable SKILL.md private drafts in your Inbox (never auto-published).",
                  )}
                </div>
              </div>
            </div>

            <div className="brain-toolbar" style={{ marginTop: 12 }}>
              <div className="brain-toolbar-group">
                <Input
                  style={{ width: 220 }}
                  value={distillScope}
                  placeholder={tr("可选作用域（留空全局扫描）", "Optional scope (blank = all)")}
                  clearable
                  onChange={(v) => setDistillScope(String(v))}
                />
                <Select
                  style={{ width: 170 }}
                  value={minExp}
                  options={[
                    { value: 2, label: tr("最少 2 条相似经历", "Min 2 experiences") },
                    { value: 3, label: tr("最少 3 条相似经历", "Min 3 experiences") },
                    { value: 5, label: tr("最少 5 条相似经历", "Min 5 experiences") },
                  ]}
                  onChange={(v) => setMinExp(Number(v))}
                />
              </div>
              <div className="brain-toolbar-group">
                <Button variant="outline" loading={busy === "distill-dry"} onClick={() => void handleDistill(true)}>
                  {tr("预览候选技能（零写入）", "Preview Candidates (Dry Run)")}
                </Button>
                <Button theme="primary" icon={<Wand2 size={14} />} loading={busy === "distill-save"} onClick={() => void handleDistill(false)}>
                  {tr("蒸馏至收件箱草稿", "Distill to Inbox Drafts")}
                </Button>
              </div>
            </div>

            {distillResult && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="brain-kpi-sub">
                  {tr(
                    `模式：${distillResult.mode} · 发现 ${distillResult.suggestions.length} 个技能候选 · 新建草稿 ${distillResult.created_draft_ids.length} 份`,
                    `Mode: ${distillResult.mode} · ${distillResult.suggestions.length} suggestion(s) · ${distillResult.created_draft_ids.length} draft(s) created`,
                  )}
                  {distillResult.created_draft_ids.length > 0 && (
                    <>
                      {" · "}
                      <a
                        href="/panel/inbox"
                        onClick={(e) => {
                          e.preventDefault();
                          navigate("/panel/inbox");
                        }}
                      >
                        {tr("前往收件箱审阅采纳 →", "Review in Inbox →")}
                      </a>
                    </>
                  )}
                </div>
                {distillResult.suggestions.length === 0 ? (
                  <EmptyState
                    title={tr("当前未发现满足聚类阈值的重复经历", "No experience clusters met threshold")}
                    hint={tr("多沉淀带相同标签的 experience 类型记忆后再试，或调低最少条数。", "Record more experience-kind memories sharing a tag, or lower the threshold.")}
                  />
                ) : (
                  distillResult.suggestions.map((s) => (
                    <div key={s.name} className="brain-card" style={{ padding: 12 }}>
                      <div className="brain-page-item-top">
                        <span>{s.title} (<code>{s.name}</code>)</span>
                        <Tag size="small" theme={s.created_asset_id ? "success" : "primary"} variant="light">
                          {s.created_asset_id
                            ? s.reused
                              ? tr("已存在同名技能", "Already exists")
                              : tr("已写入私有草稿", "Saved to Inbox")
                            : tr("仅预览", "Preview")}
                        </Tag>
                      </div>
                      <div className="brain-kpi-sub" style={{ marginTop: 4 }}>{s.summary}</div>
                      <pre className="brain-skill-preview">{s.content}</pre>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 4: Autonomous Thinking & Proactive Hypotheses (v3.0) */}
      {tab === "thinking" && (
        <>
          <div className="brain-toolbar">
            <div className="brain-toolbar-group">
              <Input
                style={{ width: 220 }}
                value={thinkingScope}
                placeholder={tr("按作用域筛选（留空查看全部）", "Filter scope (blank = all)")}
                clearable
                onChange={(v) => setThinkingScope(String(v))}
              />
            </div>
            <div className="brain-toolbar-group">
              <Button variant="outline" icon={<Plus size={14} />} onClick={() => setTrajOpen(true)}>
                {tr("记录推理轨迹", "Record Trajectory")}
              </Button>
              <Button variant="outline" icon={<Lightbulb size={14} />} loading={busy === "dream-personal"} onClick={() => void handleDream(true)}>
                {tr("个人自主推演", "Personal Dream")}
              </Button>
              {isAdmin && (
                <Button theme="primary" icon={<Sparkles size={14} />} loading={busy === "dream-team"} onClick={() => void handleDream(false)}>
                  {tr("团队自主思考 (Dream)", "Run Team Dream")}
                </Button>
              )}
            </div>
          </div>

          {lastDreamSummary && (
            <div className="brain-dream-banner">{lastDreamSummary}</div>
          )}

          {thinkingState.loading ? (
            <LoadingState text={tr("正在读取自主思考模型与假设队列…", "Loading autonomous thinking models & hypotheses…")} />
          ) : thinkingState.error ? (
            <ErrorBlock error={thinkingState.error} onRetry={thinkingState.reload} />
          ) : (
            <div className="brain-thinking-stack">
              {/* 1. Proactive Hypotheses */}
              <div className="brain-card">
                <div className="brain-section-head">
                  <h3><Lightbulb size={16} />{tr("后台推演盲区假设（主动注入上下文）", "Dreamed Hypotheses (Proactively Compiled)")}</h3>
                  <span className="brain-kpi-sub">
                    {tr(
                      `共 ${thinkingState.data?.hypotheses.length ?? 0} 条 · 验证成立将自动转正为经验记忆`,
                      `${thinkingState.data?.hypotheses.length ?? 0} total · Validating promotes to verified experience`,
                    )}
                  </span>
                </div>
                {(thinkingState.data?.hypotheses.length ?? 0) === 0 ? (
                  <EmptyState
                    title={tr("尚无后台推演假设", "No hypotheses dreamed yet")}
                    hint={tr("先记录任务推理轨迹，再点击上方「自主思考 (Dream)」让大脑归纳新策略并提出未覆盖的假设路径。", "Record a task trajectory and run Dream to synthesize decision models and novel hypotheses.")}
                  />
                ) : (
                  <div className="brain-thinking-grid">
                    {(thinkingState.data?.hypotheses ?? []).map((h: Hypothesis) => (
                      <div key={h.id} className="brain-thinking-item">
                        <div className="brain-page-item-top">
                          <span>{h.title}</span>
                          <div className="brain-toolbar-group">
                            <Tag size="small" variant="light" theme={h.visibility === "private" ? "warning" : "primary"}>
                              {h.visibility === "private" ? tr("私有", "Private") : tr("团队", "Team")}
                            </Tag>
                            <Tag
                              size="small"
                              variant="light"
                              theme={
                                h.status === "validated"
                                  ? "success"
                                  : h.status === "rejected"
                                    ? "danger"
                                    : h.status === "dismissed"
                                      ? "default"
                                      : "primary"
                              }
                            >
                              {h.status}
                            </Tag>
                          </div>
                        </div>
                        <div className="brain-page-item-meta">
                          <code>{h.scope}</code>
                          <span>·</span>
                          <span>{tr("置信度", "Conf")} {Math.round(h.confidence * 100)}%</span>
                          <span>·</span>
                          <span>{tr("新颖度", "Novelty")} {Math.round(h.novelty_score * 100)}%</span>
                          <span>·</span>
                          <span>{formatTime(h.created_at)}</span>
                        </div>
                        <p className="brain-thinking-text">
                          <strong>{tr("触发模式：", "Pattern: ")}</strong>{h.problem_pattern}
                        </p>
                        {h.reasoning && <p className="brain-thinking-text">{h.reasoning}</p>}
                        {h.suggested_paths.length > 0 && (
                          <ul className="brain-path-list">
                            {h.suggested_paths.map((p, idx) => (
                              <li key={idx}>
                                <strong>{p.title}</strong>
                                {p.rationale ? ` — ${p.rationale}` : ""}
                                {p.verification ? (
                                  <span className="brain-verify-pill">
                                    {tr("验证：", "Verify: ")}{p.verification}
                                  </span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                        {h.verification_spec && (
                          <p className="brain-thinking-text">
                            <strong>{tr("最小验真规约：", "Verification Spec: ")}</strong>{h.verification_spec}
                          </p>
                        )}
                        {h.claimed_by && h.status === "open" && (
                          <div className="brain-page-item-meta" style={{ marginTop: 4 }}>
                            <Tag size="small" variant="light" theme="warning">
                              {tr("验真进行中", "Verification Claimed")}
                              {h.claim_expires_at ? ` · ${tr("租约至", "until")} ${formatTime(h.claim_expires_at)}` : ""}
                            </Tag>
                          </div>
                        )}
                        {promotedByHyp[h.id] && (
                          <div className="brain-page-item-meta" style={{ marginTop: 6 }}>
                            <a
                              href={buildPath({ name: "assets", query: { team, id: promotedByHyp[h.id] } })}
                              className="brain-chip-link"
                              onClick={(e) => {
                                e.preventDefault();
                                navigate(buildPath({ name: "assets", query: { team, id: promotedByHyp[h.id] } }));
                              }}
                            >
                              {tr("已转正记忆 →", "Promoted Memory →")} {promotedByHyp[h.id]}
                            </a>
                          </div>
                        )}
                        {h.status === "open" && (
                          <div className="brain-toolbar-group" style={{ marginTop: 8 }}>
                            <Button
                              size="small"
                              theme="primary"
                              variant="outline"
                              loading={busy === `hyp-${h.id}-claim`}
                              onClick={() => void handleClaimHypothesis(h)}
                            >
                              {h.claimed_by ? tr("续期认领", "Renew Claim") : tr("认领验真", "Claim")}
                            </Button>
                            <Button
                              size="small"
                              theme="success"
                              variant="outline"
                              icon={<CheckCircle2 size={13} />}
                              loading={busy === `hyp-${h.id}-validated`}
                              onClick={() => void handleResolveHypothesis(h, "validated")}
                            >
                              {tr("实证转正", "Validate & Promote")}
                            </Button>
                            <Button
                              size="small"
                              theme="danger"
                              variant="outline"
                              icon={<XCircle size={13} />}
                              loading={busy === `hyp-${h.id}-rejected`}
                              onClick={() => void handleResolveHypothesis(h, "rejected")}
                            >
                              {tr("证伪", "Reject")}
                            </Button>
                            <Button
                              size="small"
                              variant="text"
                              loading={busy === `hyp-${h.id}-dismissed`}
                              onClick={() => void handleResolveHypothesis(h, "dismissed")}
                            >
                              {tr("忽略", "Dismiss")}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Abstract Decision Models */}
              <div className="brain-card">
                <div className="brain-section-head">
                  <h3><Compass size={16} />{tr("抽象策略决策模型（前提 → 多分支策略 → 反模式）", "Abstract Decision Models (Preconditions → Strategies → Anti-Patterns)")}</h3>
                  <span className="brain-kpi-sub">{thinkingState.data?.decisions.length ?? 0}</span>
                </div>
                {(thinkingState.data?.decisions.length ?? 0) === 0 ? (
                  <EmptyState
                    title={tr("尚无抽象决策模型", "No decision models yet")}
                    hint={tr("运行自主思考后，大脑会自动从多条相似任务轨迹中提炼可跨场景迁移的策略树。", "Run Dream to abstract reusable precondition → strategy trees from trajectories.")}
                  />
                ) : (
                  <div className="brain-thinking-grid">
                    {(thinkingState.data?.decisions ?? []).map((m: DecisionModel) => {
                      const totalSamples = (m.success_count ?? 0) + (m.failure_count ?? 0);
                      const winPct = m.success_rate !== null && m.success_rate !== undefined ? Math.round(m.success_rate * 100) : null;
                      return (
                      <div key={m.id} className="brain-thinking-item">
                        <div className="brain-page-item-top">
                          <span>{m.title}</span>
                          <div className="brain-toolbar-group">
                            <Tag size="small" variant="light" theme={m.visibility === "private" ? "warning" : "primary"}>
                              {m.visibility === "private" ? tr("私有", "Private") : tr("团队", "Team")}
                            </Tag>
                            <Tag size="small" variant="outline">v{m.version ?? 1}</Tag>
                            <Tag size="small" variant="light" theme="default">{m.domain_tags[0] || "general"}</Tag>
                          </div>
                        </div>
                        <div className="brain-page-item-meta">
                          <code>{m.scope}</code>
                          <span>·</span>
                          <span>{tr("置信度", "Conf")} {Math.round(m.confidence * 100)}%</span>
                          <span>·</span>
                          <span>{tr(`证据 ${m.evidence_count} 条`, `${m.evidence_count} evidence`)}</span>
                          {winPct !== null && totalSamples > 0 && (
                            <>
                              <span>·</span>
                              <Tag
                                size="small"
                                variant="light"
                                theme={winPct >= 70 ? "success" : winPct >= 40 ? "warning" : "danger"}
                              >
                                {tr(
                                  `胜率 ${winPct}% (${m.success_count}胜/${m.failure_count}败)`,
                                  `Win ${winPct}% (${m.success_count}W/${m.failure_count}L)`,
                                )}
                              </Tag>
                            </>
                          )}
                        </div>
                        {m.preconditions && (
                          <p className="brain-thinking-text">
                            <strong>{tr("适用前提：", "Preconditions: ")}</strong>{m.preconditions}
                          </p>
                        )}
                        {m.strategies.length > 0 && (
                          <ul className="brain-path-list">
                            {m.strategies.slice(0, 4).map((s, idx) => {
                              const stTotal = (s.success_count ?? 0) + (s.failure_count ?? 0);
                              return (
                                <li key={idx}>
                                  <strong>{s.name}</strong>
                                  {stTotal > 0 ? ` [${s.success_count ?? 0}W/${s.failure_count ?? 0}L]` : ""}
                                  {s.when ? ` (${s.when})` : ""}
                                  {s.steps.length > 0 ? ` — ${s.steps.slice(0, 2).join(" → ")}` : ""}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {m.anti_patterns.length > 0 && (
                          <div className="brain-antipatterns">
                            <strong>{tr("规避反模式：", "Anti-patterns: ")}</strong>
                            {m.anti_patterns.join(" · ")}
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 3. Recent Trajectories */}
              <div className="brain-card">
                <div className="brain-section-head">
                  <h3><RouteIcon size={16} />{tr("近期任务推理轨迹（成功 / 失败 / 部分成功）", "Recent Reasoning Trajectories")}</h3>
                  <span className="brain-kpi-sub">{thinkingState.data?.trajectories.length ?? 0}</span>
                </div>
                {(thinkingState.data?.trajectories.length ?? 0) === 0 ? (
                  <EmptyState
                    title={tr("尚无推理轨迹记录", "No trajectories recorded yet")}
                    hint={tr("Agent 可通过 MCP 工具 knowledge_record_trajectory 或右上角按钮沉淀结构化尝试与阻断约束。", "Agents record trajectories via knowledge_record_trajectory or the button above.")}
                  />
                ) : (
                  <div className="brain-page-list">
                    {(thinkingState.data?.trajectories ?? []).map((t: Trajectory) => (
                      <div key={t.id} className="brain-thinking-item">
                        <div className="brain-page-item-top">
                          <span>{t.goal}</span>
                          <div className="brain-toolbar-group">
                            <Tag size="small" variant="light" theme={t.visibility === "private" ? "warning" : "default"}>
                              {t.visibility}
                            </Tag>
                            <Tag
                              size="small"
                              variant="light"
                              theme={t.outcome === "success" ? "success" : t.outcome === "failure" ? "danger" : "warning"}
                            >
                              {t.outcome}
                            </Tag>
                          </div>
                        </div>
                        <div className="brain-page-item-meta">
                          <code>{t.scope}</code>
                          {t.constraints.length > 0 && (
                            <>
                              <span>·</span>
                              <span>{tr("约束", "Constraints")}: {t.constraints.join(", ")}</span>
                            </>
                          )}
                          <span>·</span>
                          <span>{formatTime(t.created_at)}</span>
                        </div>
                        <p className="brain-thinking-text">
                          <strong>{tr("尝试方案：", "Approach: ")}</strong>{t.approach}
                        </p>
                        {t.lessons && (
                          <p className="brain-thinking-text">
                            <strong>{tr("复盘教训：", "Lessons: ")}</strong>{t.lessons}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Record Trajectory Dialog */}
      <Dialog
        visible={trajOpen}
        header={tr("记录任务推理轨迹", "Record Reasoning Trajectory")}
        confirmBtn={tr("保存轨迹", "Save Trajectory")}
        cancelBtn={tr("取消", "Cancel")}
        confirmLoading={busy === "record-traj"}
        onClose={() => setTrajOpen(false)}
        onConfirm={() => void handleRecordTrajectory()}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Input value={trajGoal} placeholder={tr("任务目标（如 排查网关跨节点内存增长与超时）", "Task goal")} onChange={(v) => setTrajGoal(String(v))} />
          <Textarea
            value={trajApproach}
            placeholder={tr("已尝试方法/策略（必填，描述具体思路与路径）", "Approach attempted (required)")}
            autosize={{ minRows: 2, maxRows: 4 }}
            onChange={(v) => setTrajApproach(String(v))}
          />
          <Input value={trajPreconditions} placeholder={tr("触发前提与环境上下文（可选）", "Preconditions / environment context (optional)")} onChange={(v) => setTrajPreconditions(String(v))} />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <Input value={trajScope} placeholder={tr("作用域（如 global / project:xxx）", "Scope")} onChange={(v) => setTrajScope(String(v))} />
            <Select
              value={trajOutcome}
              options={[
                { value: "success", label: tr("成功 (success)", "Success") },
                { value: "partial", label: tr("部分受阻 (partial)", "Partial") },
                { value: "failure", label: tr("失败/阻断 (failure)", "Failure") },
              ]}
              onChange={(v) => setTrajOutcome(String(v) as TrajectoryOutcome)}
            />
          </div>
          {isAdmin && (
            <Select
              value={trajVis}
              options={[
                { value: "team", label: tr("团队可见（参与团队自主思考）", "Team visible") },
                { value: "private", label: tr("仅自己可见（参与个人推演）", "Private only") },
              ]}
              onChange={(v) => setTrajVis(String(v) as "private" | "team")}
            />
          )}
          <Input value={trajConstraints} placeholder={tr("遇到的约束或环境边界（逗号分隔）", "Observed constraints (comma-separated)")} onChange={(v) => setTrajConstraints(String(v))} />
          <Input value={trajTags} placeholder={tr("领域标签（逗号分隔，如 infra, gateway）", "Domain tags (comma-separated)")} onChange={(v) => setTrajTags(String(v))} />
          <Textarea
            value={trajLessons}
            placeholder={tr("复盘教训与关键信号（可选）", "Lessons learned & key signals (optional)")}
            autosize={{ minRows: 2, maxRows: 4 }}
            onChange={(v) => setTrajLessons(String(v))}
          />
        </div>
      </Dialog>

      {/* Create Living Page Dialog */}
      <Dialog
        visible={createOpen}
        header={tr("新建常驻活页面（Living Page）", "Create Living Page")}
        confirmBtn={tr("创建", "Create")}
        cancelBtn={tr("取消", "Cancel")}
        confirmLoading={busy === "create-page"}
        onClose={() => setCreateOpen(false)}
        onConfirm={() => void handleCreatePage()}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Input value={newSlug} placeholder={tr("唯一英文 slug（如 deploy-runbook）", "Unique slug (e.g. deploy-runbook)")} onChange={(v) => setNewSlug(String(v))} />
          <Input value={newTitle} placeholder={tr("页面标题（如 部署与回滚手册）", "Page title (e.g. Deployment Runbook)")} onChange={(v) => setNewTitle(String(v))} />
          <Input value={newScope} placeholder={tr("作用域（global 或 project:<repo>）", "Scope (global or project:<repo>)")} onChange={(v) => setNewScope(String(v))} />
          <Input value={newQuery} placeholder={tr("常驻源查询词（如 deploy systemd nginx 回滚）", "Standing source query (e.g. deploy systemd rollback)")} onChange={(v) => setNewQuery(String(v))} />
          <Textarea
            value={newInstructions}
            placeholder={tr("可选维护指令：告诉大模型如何组织章节、强调红线或引用出处", "Optional synthesis instructions for organizing sections and guardrails")}
            autosize={{ minRows: 3, maxRows: 6 }}
            onChange={(v) => setNewInstructions(String(v))}
          />
        </div>
      </Dialog>

      {/* Entity Detail Drawer */}
      <Drawer
        visible={activeEntityId !== null}
        header={entityDetailState.data?.entity.canonical ?? tr("实体详情", "Entity Detail")}
        size="min(520px, 92vw)"
        footer={false}
        onClose={() => setActiveEntityId(null)}
      >
        {entityDetailState.loading ? (
          <LoadingState text={tr("正在读取实体关联…", "Loading entity graph…")} />
        ) : entityDetailState.error ? (
          <ErrorBlock error={entityDetailState.error} onRetry={entityDetailState.reload} />
        ) : (
          entityDetailState.data && (
            <EntityDetailBody
              detail={entityDetailState.data}
              team={team}
              onPickEntity={(id) => setActiveEntityId(id)}
              onOpenAsset={(id) => {
                setActiveEntityId(null);
                navigate(buildPath({ name: "assets", query: { team, id } }));
              }}
            />
          )
        )}
      </Drawer>
    </section>
  );
}

function EntityDetailBody({
  detail,
  onPickEntity,
  onOpenAsset,
}: {
  detail: EntityDetail;
  team: string;
  onPickEntity(id: string): void;
  onOpenAsset(id: string): void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="brain-page-item-meta">
        <Tag size="small" theme="primary" variant="light">{ENTITY_KIND_LABELS[detail.entity.kind] ?? detail.entity.kind}</Tag>
        <span>{tr(`${detail.entity.mention_count} 条可读资产`, `${detail.entity.mention_count} readable assets`)}</span>
        <span>·</span>
        <span>{tr("最近出现", "Last seen")}: {formatTime(detail.entity.last_seen_at)}</span>
      </div>

      {detail.co_entities.length > 0 && (
        <div>
          <h3 style={{ margin: "0 0 8px", fontSize: 13 }}>{tr("共现邻居实体（2-hop 关联）", "Co-occurring Neighbor Entities")}</h3>
          <div className="brain-chips">
            {detail.co_entities.map((co) => (
              <Tag
                key={co.id}
                variant="light"
                theme="default"
                style={{ cursor: "pointer" }}
                onClick={() => onPickEntity(co.id)}
              >
                {co.canonical} ({co.shared_assets})
              </Tag>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 style={{ margin: "0 0 8px", fontSize: 13 }}>{tr("相关可读资产", "Linked Readable Assets")}</h3>
        <div className="brain-page-list">
          {detail.assets.map((a) => (
            <button key={a.asset_id} type="button" className="brain-page-item" onClick={() => onOpenAsset(a.asset_id)}>
              <div className="brain-page-item-top">
                <span>{a.title}</span>
                <Tag size="small" variant="light">{a.type}</Tag>
              </div>
              <div className="brain-page-item-meta">
                <code>{a.scope}</code>
                {a.memory_kind && <Tag size="small" variant="outline">{a.memory_kind}</Tag>}
                <span>{formatTime(a.updated_at)}</span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function TrendSvgChart({ points }: { points: ActionRes<"cognitive/trends">["points"] }) {
  if (points.length === 0) {
    return <EmptyState title={tr("暂无趋势数据", "No trend data yet")} />;
  }
  const w = 720;
  const h = 200;
  const pad = { top: 16, right: 16, bottom: 28, left: 36 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;
  const maxVal = Math.max(4, ...points.map((p) => p.total));

  const xOf = (i: number) => pad.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const yOf = (v: number) => pad.top + plotH - (v / maxVal) * plotH;

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.total).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${xOf(points.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} L${xOf(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;

  const stepLabel = Math.max(1, Math.ceil(points.length / 7));

  return (
    <div className="brain-chart-wrap">
      <svg className="brain-chart-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={tr("记忆每日摄入趋势图", "Daily ingestion trend chart")}>
        <defs>
          <linearGradient id="ckBrainArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((ratio) => {
          const y = pad.top + plotH * (1 - ratio);
          const val = Math.round(maxVal * ratio);
          return (
            <g key={ratio}>
              <line x1={pad.left} y1={y} x2={w - pad.right} y2={y} stroke="var(--ck-border)" strokeDasharray="3 3" />
              <text x={pad.left - 6} y={y + 4} textAnchor="end" fontSize="10" fill="var(--ck-muted)">
                {val}
              </text>
            </g>
          );
        })}
        <path d={areaPath} fill="url(#ckBrainArea)" />
        <path d={linePath} fill="none" stroke="#3b82f6" strokeWidth="2.2" strokeLinejoin="round" />
        {points.map((p, i) => (
          <g key={p.day}>
            {p.total > 0 && <circle cx={xOf(i)} cy={yOf(p.total)} r="3" fill="#3b82f6"><title>{`${p.day}: ${p.total}`}</title></circle>}
            {(i % stepLabel === 0 || i === points.length - 1) && (
              <text x={xOf(i)} y={h - 6} textAnchor="middle" fontSize="10" fill="var(--ck-muted)">
                {p.day.slice(5)}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}
