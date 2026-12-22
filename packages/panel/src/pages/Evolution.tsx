import { useEffect, useState } from "react";
import { Button, Checkbox, Input, MessagePlugin, Select, Switch, Table, Tag } from "tdesign-react";
import { RefreshIcon } from "tdesign-icons-react";
import { ArrowUp, Bell, Brain, Compass, Cpu, Database, GitMerge, HardDriveDownload, History, ListTree, Minimize2, Play, ShieldCheck, Sparkles, TestTube2, X, Zap } from "lucide-react";
import type { ActionRes, AssetLink, BackupInfo, CompactReport, IntegrityReport, SystemStats, WebhookEvent } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import { EmptyState, ErrorBlock, LoadingState, PageHeader, toApiError, useAsync } from "../app/ui.js";
import { auditActions, shortId } from "../lib/audit.js";
import { formatNumber, formatTime, visibilityLabel } from "../lib/format.js";
import { canSeeEvolution } from "../lib/roles.js";
import "./evolution.css";

type StatusData = ActionRes<"cognitive/status">;
type ConsolidateRes = ActionRes<"evolution/consolidate">;
type TickRes = ActionRes<"evolution/tick">;
type ProbeRes = ActionRes<"cognitive/test-connection">;

interface RunBanner {
  kind: "dry_run" | "consolidate" | "tick";
  at: string;
  consolidate?: ConsolidateRes;
  tick?: TickRes;
}

export function EvolutionPage() {
  const app = useApp();
  const allowed = canSeeEvolution(app.verification!);
  const [reloadKey, setReloadKey] = useState(0);

  const state = useAsync(
    (signal) =>
      allowed
        ? app.call("cognitive/status", app.currentTeam ? { team: app.currentTeam } : {}, { signal })
        : Promise.resolve(null),
    [allowed, app.currentTeam, reloadKey],
  );
  const sysStats = useAsync(
    (signal) => (allowed ? app.call("system/stats", {}, { signal }) : Promise.resolve(null)),
    [allowed, reloadKey],
  );
  const graphGovernance = useAsync(
    (signal) =>
      allowed && app.currentTeam
        ? app.call("link/list", { team: app.currentTeam, limit: 100 }, { signal })
        : Promise.resolve(null),
    [allowed, app.currentTeam, reloadKey],
  );
  const govLinks: AssetLink[] = (graphGovernance.data?.links ?? []).filter(
    (l) => l.relation === "supersedes" || l.relation === "contradicts",
  );

  // LLM 睡眠整理表单
  const [autoTag, setAutoTag] = useState(false);
  const [autoReflect, setAutoReflect] = useState(false);
  const [cogEvery, setCogEvery] = useState("12h");
  const [minAtoms, setMinAtoms] = useState("5");
  const [llmUrl, setLlmUrl] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [llmTimeout, setLlmTimeout] = useState("45000");
  const [llmKey, setLlmKey] = useState("");
  const [clearLlmKey, setClearLlmKey] = useState(false);

  // 语义向量表单
  const [embProvider, setEmbProvider] = useState<"none" | "local" | "openai">("local");
  const [embDims, setEmbDims] = useState("256");
  const [embUrl, setEmbUrl] = useState("");
  const [embModel, setEmbModel] = useState("");
  const [embTimeout, setEmbTimeout] = useState("2500");
  const [embKey, setEmbKey] = useState("");
  const [clearEmbKey, setClearEmbKey] = useState(false);

  // 自进化与工作记忆调度表单
  const [autoLoadout, setAutoLoadout] = useState(false);
  const [evoEvery, setEvoEvery] = useState("6h");
  const [adoptHours, setAdoptHours] = useState("24");
  const [archiveDays, setArchiveDays] = useState("14");
  const [budgetChars, setBudgetChars] = useState("4500");
  const [injectMax, setInjectMax] = useState("6");
  const [catalogMax, setCatalogMax] = useState("25");

  // 事件通知 Webhook 表单
  const [whEnabled, setWhEnabled] = useState(false);
  const [whUrl, setWhUrl] = useState("");
  const [whEvents, setWhEvents] = useState<WebhookEvent[]>(["review.pending", "evolution.reflect", "system.error"]);
  const [whTimeout, setWhTimeout] = useState("5000");
  const [whSecret, setWhSecret] = useState("");
  const [clearWhSecret, setClearWhSecret] = useState(false);

  // 动作态
  const [busy, setBusy] = useState<string | null>(null);
  const [llmProbe, setLlmProbe] = useState<ProbeRes | null>(null);
  const [embProbe, setEmbProbe] = useState<ProbeRes | null>(null);
  const [whProbe, setWhProbe] = useState<ProbeRes | null>(null);
  const [banner, setBanner] = useState<RunBanner | null>(null);
  const [lastBackup, setLastBackup] = useState<BackupInfo | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const [compactReport, setCompactReport] = useState<CompactReport | null>(null);

  useEffect(() => {
    const cfg = state.data?.config;
    if (!cfg) return;
    setAutoTag(cfg.cognitive.auto_tag);
    setAutoReflect(cfg.cognitive.auto_reflect);
    setCogEvery(cfg.cognitive.every);
    setMinAtoms(String(cfg.cognitive.min_atoms_per_topic));
    setLlmUrl(cfg.cognitive.llm.url);
    setLlmModel(cfg.cognitive.llm.model);
    setLlmTimeout(String(cfg.cognitive.llm.timeout_ms));
    setLlmKey("");
    setClearLlmKey(false);

    setEmbProvider(cfg.embedding.provider);
    setEmbDims(String(cfg.embedding.dims));
    setEmbUrl(cfg.embedding.url);
    setEmbModel(cfg.embedding.provider === "openai" ? cfg.embedding.model : "");
    setEmbTimeout(String(cfg.embedding.timeout_ms));
    setEmbKey("");
    setClearEmbKey(false);

    setAutoLoadout(cfg.evolution.auto_loadout);
    setEvoEvery(cfg.evolution.every);
    setAdoptHours(String(cfg.evolution.adopt_after_hours));
    setArchiveDays(String(cfg.evolution.archive_after_days));
    setBudgetChars(String(cfg.evolution.auto_budget_chars));
    setInjectMax(String(cfg.evolution.auto_inject_max));
    setCatalogMax(String(cfg.evolution.auto_catalog_max));

    if (cfg.webhook) {
      setWhEnabled(cfg.webhook.enabled);
      setWhUrl(cfg.webhook.url);
      setWhEvents(cfg.webhook.events);
      setWhTimeout(String(cfg.webhook.timeout_ms));
      setWhSecret("");
      setClearWhSecret(false);
    }
  }, [state.data]);

  if (!allowed) {
    return (
      <>
        <PageHeader title="自进化与模型" />
        <EmptyState
          title="仅系统管理员可访问自进化与模型控制台"
          hint="大模型端点、语义向量配置与全库自进化调度属于系统级设置，请使用 System Admin 密钥登录。"
        />
      </>
    );
  }

  const refresh = () => setReloadKey((n) => n + 1);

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

  const saveLlm = () =>
    runAction("save-llm", async () => {
      const minA = Number(minAtoms);
      const tmo = Number(llmTimeout);
      await app.call("cognitive/config-set", {
        cognitive: {
          every: cogEvery.trim(),
          auto_tag: autoTag,
          auto_reflect: autoReflect,
          min_atoms_per_topic: minA,
          llm: {
            url: llmUrl.trim(),
            model: llmModel.trim(),
            timeout_ms: tmo,
            ...(llmKey.trim() ? { api_key: llmKey.trim() } : {}),
            ...(clearLlmKey ? { clear_api_key: true } : {}),
          },
        },
      });
      MessagePlugin.success("大模型与睡眠整理配置已热生效保存");
      refresh();
    });

  const testLlm = () =>
    runAction("test-llm", async () => {
      setLlmProbe(null);
      const res = await app.call("cognitive/test-connection", {
        target: "llm",
        url: llmUrl.trim() || undefined,
        model: llmModel.trim() || undefined,
        ...(llmKey.trim() ? { api_key: llmKey.trim() } : {}),
        timeout_ms: Math.min(30000, Number(llmTimeout) || 15000),
      });
      setLlmProbe(res);
      if (res.ok) MessagePlugin.success(`LLM 连通成功（${res.latency_ms} ms）`);
      else MessagePlugin.error(`LLM 连通失败：${res.detail}`);
    });

  const saveEmbedding = () =>
    runAction("save-emb", async () => {
      const res = await app.call("cognitive/config-set", {
        embedding: {
          provider: embProvider,
          dims: Number(embDims),
          ...(embProvider === "openai"
            ? {
                url: embUrl.trim(),
                model: embModel.trim(),
                timeout_ms: Number(embTimeout),
                ...(embKey.trim() ? { api_key: embKey.trim() } : {}),
                ...(clearEmbKey ? { clear_api_key: true } : {}),
              }
            : {}),
        },
      });
      if (res.rebuilt_index) {
        MessagePlugin.success(`已切换至 ${embDims}d 向量索引，正在后台全量重算向量`);
      } else if (res.backfill_triggered) {
        MessagePlugin.success("语义向量脑配置已保存，已触发后台向量回填");
      } else {
        MessagePlugin.success("语义向量脑配置已热生效保存");
      }
      refresh();
    });

  const rebuildEmbeddingsNow = () =>
    runAction("rebuild-emb", async () => {
      const res = await app.call("cognitive/rebuild-embeddings", { force_rebuild: true, limit: 200 });
      if (res.errors.length > 0) {
        MessagePlugin.warning(`重算完成 ${res.embedded} 条（${res.dims}d），另有 ${res.errors.length} 条报错：${res.errors[0]}`);
      } else {
        MessagePlugin.success(`向量索引已重建（${res.provider} · ${res.dims}d），共完成 ${res.embedded} 条资产重算`);
      }
      refresh();
    });

  const applyEmbPreset = (preset: { provider: "local" | "openai"; dims: string; url?: string; model?: string; timeout?: string }) => {
    setEmbProvider(preset.provider);
    setEmbDims(preset.dims);
    if (preset.url !== undefined) setEmbUrl(preset.url);
    if (preset.model !== undefined) setEmbModel(preset.model);
    if (preset.timeout !== undefined) setEmbTimeout(preset.timeout);
    setEmbProbe(null);
  };

  const testEmbedding = () =>
    runAction("test-emb", async () => {
      setEmbProbe(null);
      const res = await app.call("cognitive/test-connection", {
        target: "embedding",
        provider: embProvider === "openai" ? "openai" : "local",
        dims: Number(embDims) || 256,
        ...(embProvider === "openai"
          ? {
              url: embUrl.trim() || undefined,
              model: embModel.trim() || undefined,
              ...(embKey.trim() ? { api_key: embKey.trim() } : {}),
            }
          : {}),
      });
      setEmbProbe(res);
      if (res.ok) {
        if (res.dims_mismatch && res.dims) {
          setEmbDims(String(res.dims));
          MessagePlugin.success(`端点连通成功！模型实测 ${res.dims} 维已自动填入，点击保存即可重建索引`);
        } else {
          MessagePlugin.success(`向量端点就绪（${res.latency_ms} ms，${res.dims ?? embDims}d）`);
        }
      } else {
        MessagePlugin.error(`向量端点失败：${res.detail}`);
      }
    });

  const saveEvolution = () =>
    runAction("save-evo", async () => {
      await app.call("cognitive/config-set", {
        evolution: {
          every: evoEvery.trim(),
          adopt_after_hours: Number(adoptHours),
          archive_after_days: Number(archiveDays),
          auto_loadout: autoLoadout,
          auto_budget_chars: Number(budgetChars),
          auto_inject_max: Number(injectMax),
          auto_catalog_max: Number(catalogMax),
        },
      });
      MessagePlugin.success("自进化与工作记忆调度配置已热生效保存");
      refresh();
    });

  const toggleWhEvent = (evt: WebhookEvent, checked: boolean) => {
    setWhEvents((prev) => (checked ? [...new Set([...prev, evt])] : prev.filter((e) => e !== evt)));
  };

  const saveWebhook = () =>
    runAction("save-wh", async () => {
      await app.call("cognitive/config-set", {
        webhook: {
          enabled: whEnabled,
          url: whUrl.trim(),
          events: whEvents,
          timeout_ms: Number(whTimeout) || 5000,
          ...(whSecret.trim() ? { signing_secret: whSecret.trim() } : {}),
          ...(clearWhSecret ? { clear_signing_secret: true } : {}),
        },
      });
      MessagePlugin.success("事件通知 Webhook 配置已热生效保存");
      refresh();
    });

  const testWebhook = () =>
    runAction("test-wh", async () => {
      setWhProbe(null);
      const res = await app.call("cognitive/test-connection", {
        target: "webhook",
        url: whUrl.trim() || undefined,
        ...(whSecret.trim() ? { signing_secret: whSecret.trim() } : {}),
        timeout_ms: Math.min(30000, Number(whTimeout) || 5000),
      });
      setWhProbe(res);
      if (res.ok) MessagePlugin.success(`Webhook 测试推送成功（${res.latency_ms} ms）`);
      else MessagePlugin.error(`Webhook 推送失败：${res.detail}`);
    });

  const runDryPreview = () =>
    runAction("dry-run", async () => {
      const res = await app.call("evolution/consolidate", {
        dry_run: true,
        auto_tag: true,
        auto_reflect: true,
        embed: false,
        limit: 15,
      });
      setBanner({ kind: "dry_run", at: new Date().toISOString(), consolidate: res });
      if (res.errors.length > 0) {
        MessagePlugin.warning(`演练完成但有 ${res.errors.length} 条报错（待归类 ${res.tagged.length}，待蒸馏 ${res.reflected.length}）`);
      } else {
        MessagePlugin.success(`演练完成：待归类 ${res.tagged.length} 条，待蒸馏主题 ${res.reflected.length} 个`);
      }
    });

  const runTickNow = () =>
    runAction("tick", async () => {
      const res = await app.call("evolution/tick", {});
      setBanner({ kind: "tick", at: new Date().toISOString(), tick: res });
      MessagePlugin.success(
        `自进化完成：采纳 ${res.adopted.length}，归档 ${res.archived.length}，调度 Agent ${res.auto_loadout?.agents_updated ?? 0}`,
      );
      refresh();
    });

  const runConsolidateNow = () =>
    runAction("consolidate", async () => {
      const res = await app.call("evolution/consolidate", {
        auto_tag: true,
        auto_reflect: true,
        embed: true,
        limit: 30,
      });
      setBanner({ kind: "consolidate", at: new Date().toISOString(), consolidate: res });
      const summaryMsg = `睡眠整理完成：归类 ${res.tagged.length} 条，蒸馏 ${res.reflected.length} 个主题，向量回填 ${res.embedded} 条${res.links_created ? `，发现图谱关系 ${res.links_created} 条` : ""}`;
      if (res.errors.length > 0) {
        MessagePlugin.warning(`${summaryMsg}；另有 ${res.errors.length} 条报错请查看上方回执`);
      } else {
        MessagePlugin.success(summaryMsg);
      }
      refresh();
    });

  const runBackupNow = () =>
    runAction("sys-backup", async () => {
      const res = await app.call("system/backup", {});
      setLastBackup(res.backup);
      MessagePlugin.success(`热备份完成：${res.backup.file}（${(res.backup.bytes / 1024).toFixed(1)} KB）`);
      refresh();
    });

  const runIntegrityNow = () =>
    runAction("sys-integrity", async () => {
      const rep = await app.call("system/integrity", {});
      setIntegrity(rep);
      if (rep.ok) MessagePlugin.success(`完整性复算全绿：${rep.assets} 资产 · ${rep.versions.verified} 版本一致`);
      else MessagePlugin.warning(`完整性复算发现 ${rep.issue_count} 项异常，请核对下方明细`);
    });

  const runCompactNow = () =>
    runAction("sys-compact", async () => {
      const rep = await app.call("system/compact", {});
      setCompactReport(rep);
      const kb = (rep.reclaimed_bytes / 1024).toFixed(1);
      MessagePlugin.success(
        `空间压缩完成：清理孤儿向量 ${rep.orphan_chunks_removed} 块、陈旧拒稿 ${rep.rejected_versions_removed} 条，回收 ${kb} KB`,
      );
      refresh();
    });

  const archiveSuperseded = (link: AssetLink) =>
    runAction(`gov-arc-${link.id}`, async () => {
      const res = await app.call("asset/set-status", {
        asset_id: link.to_asset_id,
        action: "archive",
        note: `已被《${link.from_title ?? link.from_asset_id}》替代，经自进化治理归档`,
      });
      MessagePlugin.success("status" in res ? "已提交归档审批" : `已归档旧记忆《${link.to_title ?? link.to_asset_id}》`);
      refresh();
    });

  const mergeSuperseded = (link: AssetLink) =>
    runAction(`gov-mrg-${link.id}`, async () => {
      const res = await app.call("asset/merge", {
        source_asset_id: link.to_asset_id,
        target_asset_id: link.from_asset_id,
        append_content: true,
        note: "自进化图谱治理：合并被替代旧条到新版",
      });
      MessagePlugin.success(`已合并到新版 v${res.version} 并归档旧条（迁移 ${res.links_migrated} 条图谱边）`);
      refresh();
    });

  const dismissGovLink = (link: AssetLink) =>
    runAction(`gov-del-${link.id}`, async () => {
      await app.call("link/delete", { link_id: link.id });
      MessagePlugin.success("已解除该关联边");
      refresh();
    });

  const stats: SystemStats | null = sysStats.data ?? null;

  const data: StatusData | null = state.data ?? null;
  const tel = data?.telemetry;
  const cfg = data?.config;
  const embedRatio = tel && tel.active_assets > 0 ? Math.min(100, Math.round((tel.embedded_assets / tel.active_assets) * 100)) : 100;
  const maxSalience = Math.max(1, ...(data?.salience_top.map((s) => s.salience) ?? [1]));

  return (
    <div className="evo-page">
      <PageHeader
        title="自进化与模型"
        description="统一配置与监控外部 AGI 记忆引擎：自动工作记忆、语义向量脑、大模型睡眠整理与效用反馈闭环。保存即热生效，密钥仅落服务端 0600 文件。"
        actions={
          <>
            <Button variant="outline" loading={busy === "dry-run"} disabled={busy !== null} onClick={() => void runDryPreview()}>
              演练预览
            </Button>
            <Button variant="outline" loading={busy === "tick"} disabled={busy !== null} onClick={() => void runTickNow()}>
              立即自进化
            </Button>
            <Button theme="primary" loading={busy === "consolidate"} disabled={busy !== null} onClick={() => void runConsolidateNow()}>
              立即睡眠整理
            </Button>
            <Button variant="outline" icon={<RefreshIcon />} disabled={busy !== null} onClick={refresh}>
              刷新
            </Button>
          </>
        }
      />

      {state.error && <ErrorBlock error={state.error} onRetry={refresh} />}
      {state.loading && !data && <LoadingState text="正在读取自进化引擎状态与模型配置…" />}

      {data && tel && cfg && (
        <div className="evo-layout">
          <div className="evo-main">
          {/* 1. 四大引擎实时遥测 */}
          <section id="evo-overview" className="evo-kpis evo-section-anchor" aria-label="自进化引擎遥测">
            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>自动工作记忆</span>
                <Tag variant="light" theme={cfg.evolution.auto_loadout ? "success" : "default"}>
                  {cfg.evolution.auto_loadout ? "自动调度中" : "已关闭"}
                </Tag>
              </div>
              <div className="evo-kpi-val">{tel.bindings.auto_inject + tel.bindings.auto_tool}</div>
              <div className="evo-kpi-sub">
                自动注入 {tel.bindings.auto_inject} · 自动目录 {tel.bindings.auto_tool}；受保护手工 {tel.bindings.manual} / 模板 {tel.bindings.template}
                {cfg.evolution.auto_loadout && tel.bindings.auto_inject === 0 && tel.bindings.manual > 0
                  ? "（手工绑定已占满自动注入预算，调大下方预算或精简手工项可激活自动注入）"
                  : ""}
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>语义向量脑</span>
                <Tag variant="light" theme={tel.sqlite_vec_available && cfg.embedding.provider !== "none" ? "success" : "warning"}>
                  {cfg.embedding.provider === "none" ? "未启用" : tel.sqlite_vec_available ? `${cfg.embedding.provider} · ${cfg.embedding.dims}d` : "纯 FTS 降级"}
                </Tag>
              </div>
              <div className="evo-kpi-val">{embedRatio}%</div>
              <div className="evo-progress" aria-label="向量索引覆盖率">
                <i style={{ width: `${embedRatio}%` }} />
              </div>
              <div className="evo-kpi-sub">
                已向量化 {tel.embedded_assets} / {tel.active_assets} 条活跃资产（待补算 {tel.pending_embeddings} · 索引 {tel.vec_dims ?? "未建"}d）
                {tel.pending_embeddings > 0 && cfg.embedding.provider !== "none" ? " · 后台并发补算中，稍候点刷新查看进度" : ""}
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>大模型睡眠整理</span>
                <Tag variant="light" theme={cfg.cognitive.llm.model ? "primary" : "default"}>
                  {cfg.cognitive.llm.model || "未配 LLM"}
                </Tag>
              </div>
              <div className="evo-kpi-val">{tel.untagged_memories} 条未分类</div>
              <div className="evo-kpi-sub">
                心智模型 {tel.mental_models} 份 · 图谱边 {tel.links_total} 条 · 草稿 {tel.drafts_total} 条（含实证 {tel.drafts_with_evidence} 条）
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>效用反馈闭环</span>
                <Tag variant="outline">{cfg.source === "runtime_override" ? "控制台热配置" : "启动配置文件"}</Tag>
              </div>
              <div className="evo-kpi-val">
                +{tel.feedback_90d.helpful} / −{tel.feedback_90d.outdated + tel.feedback_90d.wrong}
              </div>
              <div className="evo-kpi-sub">
                90 天反馈：有用 {tel.feedback_90d.helpful} · 过时 {tel.feedback_90d.outdated} · 有误 {tel.feedback_90d.wrong}
              </div>
            </article>
          </section>

          {/* 2. 演练 / 手动执行回执 */}
          {banner && (
            <section className="evo-run-banner" role="status">
              <header>
                <h3>
                  <Sparkles size={15} />
                  {banner.kind === "dry_run"
                    ? "睡眠整理演练预览（未写库）"
                    : banner.kind === "consolidate"
                      ? "睡眠整理执行结果"
                      : "自进化 Tick 执行结果"}
                </h3>
                <Button variant="text" size="small" onClick={() => setBanner(null)}>
                  收起
                </Button>
              </header>
              {banner.tick && (
                <div className="evo-kpi-sub">
                  扫描草稿 {banner.tick.scanned} 条 · 自动采纳 {banner.tick.adopted.length} 条 · 自动归档 {banner.tick.archived.length} 条 · 负反馈降级{" "}
                  {banner.tick.demoted?.length ?? 0} 条 · 自动调度 Agent {banner.tick.auto_loadout?.agents_updated ?? 0}/
                  {banner.tick.auto_loadout?.agents_scanned ?? 0}（新增/更新 {banner.tick.auto_loadout?.bound ?? 0}，移除{" "}
                  {banner.tick.auto_loadout?.unbound ?? 0}）
                </div>
              )}
              {banner.consolidate && (
                <>
                  <div className="evo-kpi-sub">
                    向量回填 {banner.consolidate.embedded} 条 · 自动归类 {banner.consolidate.tagged.length} 条 · 心智模型蒸馏{" "}
                    {banner.consolidate.reflected.length} 个主题 · 图谱新边 {banner.consolidate.links_created ?? 0} 条 · 报错{" "}
                    {banner.consolidate.errors.length} 条
                  </div>
                  {banner.consolidate.tagged.length > 0 && (
                    <ul className="evo-preview-list">
                      {banner.consolidate.tagged.map((t) => (
                        <li key={t.asset_id}>
                          <code>{shortId(t.asset_id)}</code> → 标签：<b>{t.tags.join(", ")}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                  {banner.consolidate.reflected.length > 0 && (
                    <ul className="evo-preview-list">
                      {banner.consolidate.reflected.map((r, i) => (
                        <li key={`${r.topic}-${i}`}>
                          主题 <b>{r.topic}</b> → {r.action} {r.asset_id ? <code>{shortId(r.asset_id)}</code> : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  {banner.consolidate.errors.length > 0 && (
                    <div className="evo-probe" data-ok="false">
                      {banner.consolidate.errors.join("；")}
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* 3. 三块可视化配置表单 */}
          <section className="evo-grid" aria-label="模型与自进化配置">
            {/* 卡片 A：大模型 LLM 配置 */}
            <article id="evo-llm" className="evo-card evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Brain size={17} />
                    大模型 LLM 配置（睡眠整理与问答）
                  </h2>
                  <p>用于无标签自动归类、同主题碎片心智模型蒸馏、图谱语义关系识别与知识库综合问答（OpenAI 兼容接口）。</p>
                </div>
                <Tag variant="light" theme={cfg.cognitive.llm.has_api_key ? "success" : "warning"}>
                  {cfg.cognitive.llm.has_api_key ? `密钥 ${cfg.cognitive.llm.api_key_hint}` : "未配置密钥"}
                </Tag>
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>自动主题归类（Auto-Tag）</strong>
                  <small>定期把「未分类」活跃记忆归类到团队既有主题星云。</small>
                </div>
                <Switch value={autoTag} onChange={(v) => setAutoTag(Boolean(v))} />
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>主题心智模型蒸馏（Auto-Reflect）</strong>
                  <small>同主题碎片达到阈值后自动蒸馏常青 core 心智模型（团队共享仍走审批门）。</small>
                </div>
                <Switch value={autoReflect} onChange={(v) => setAutoReflect(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field evo-span-2">
                  <span>Base URL（OpenAI 兼容，如 http://127.0.0.1:8080/v1）</span>
                  <Input value={llmUrl} placeholder="http://127.0.0.1:8080/v1" onChange={(v) => setLlmUrl(String(v))} />
                </label>
                <label className="evo-field">
                  <span>模型名（Model）</span>
                  <Input value={llmModel} placeholder="deepseek-v4.1-flash" onChange={(v) => setLlmModel(String(v))} />
                </label>
                <label className="evo-field">
                  <span>定时整理周期（Nh）</span>
                  <Input value={cogEvery} placeholder="12h" onChange={(v) => setCogEvery(String(v))} />
                </label>
                <label className="evo-field">
                  <span>单主题蒸馏阈值（最少 atom 数）</span>
                  <Input value={minAtoms} placeholder="5" onChange={(v) => setMinAtoms(String(v))} />
                </label>
                <label className="evo-field">
                  <span>请求超时（ms）</span>
                  <Input value={llmTimeout} placeholder="45000" onChange={(v) => setLlmTimeout(String(v))} />
                </label>
                <label className="evo-field evo-span-2">
                  <span>
                    API Key（留空保留当前密钥；仅落服务端 0600 文件，永不回显）
                    {cfg.cognitive.llm.has_api_key && (
                      <Checkbox checked={clearLlmKey} onChange={(v) => setClearLlmKey(Boolean(v))}>
                        清除已有密钥
                      </Checkbox>
                    )}
                  </span>
                  <Input
                    type="password"
                    value={llmKey}
                    disabled={clearLlmKey}
                    placeholder={cfg.cognitive.llm.has_api_key ? `已配置（${cfg.cognitive.llm.api_key_hint}），留空不变` : "sk-..."}
                    onChange={(v) => setLlmKey(String(v))}
                  />
                </label>
              </div>

              {llmProbe && (
                <div className="evo-probe" data-ok={String(llmProbe.ok)}>
                  {llmProbe.ok ? "连通成功" : "连通失败"}（{llmProbe.latency_ms} ms）：{llmProbe.detail}
                </div>
              )}

              <div className="evo-actions">
                <Button
                  variant="outline"
                  icon={<TestTube2 size={14} />}
                  loading={busy === "test-llm"}
                  disabled={busy !== null}
                  onClick={() => void testLlm()}
                >
                  测试 LLM 连通性
                </Button>
                <Button theme="primary" loading={busy === "save-llm"} disabled={busy !== null} onClick={() => void saveLlm()}>
                  保存 LLM 配置
                </Button>
              </div>
            </article>

            {/* 卡片 B：语义向量脑配置 */}
            <article id="evo-embedding" className="evo-card evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Cpu size={17} />
                    语义向量脑配置（混合检索 RRF）
                  </h2>
                  <p>为 /api/v1/asset/search 与 /mcp 提供服务端常驻双路 FTS5 + sqlite-vec 语义召回。</p>
                </div>
                <Tag variant="light" theme={tel.sqlite_vec_available ? "success" : "warning"}>
                  sqlite-vec {tel.sqlite_vec_available ? "已加载" : "不可用"}
                </Tag>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
                <Button size="small" variant="outline" onClick={() => applyEmbPreset({ provider: "local", dims: "256" })}>
                  预设：本地双语 (256d)
                </Button>
                <Button
                  size="small"
                  variant="outline"
                  onClick={() =>
                    applyEmbPreset({
                      provider: "openai",
                      dims: "1024",
                      url: "https://openrouter.ai/api/v1",
                      model: "baai/bge-m3",
                      timeout: "5000",
                    })
                  }
                >
                  OpenRouter · bge-m3 (1024d)
                </Button>
                <Button
                  size="small"
                  variant="outline"
                  onClick={() =>
                    applyEmbPreset({
                      provider: "openai",
                      dims: "256",
                      url: "https://openrouter.ai/api/v1",
                      model: "google/gemini-embedding-001",
                      timeout: "5000",
                    })
                  }
                >
                  OpenRouter · gemini-embed (256d)
                </Button>
                <Button
                  size="small"
                  variant="outline"
                  onClick={() =>
                    applyEmbPreset({
                      provider: "openai",
                      dims: "256",
                      url: "https://openrouter.ai/api/v1",
                      model: "openai/text-embedding-3-small",
                      timeout: "5000",
                    })
                  }
                >
                  OpenRouter · embed-3-small (256d)
                </Button>
              </div>

              <div className="evo-form-grid">
                <label className="evo-field">
                  <span>向量引擎模式（Provider）</span>
                  <Select
                    value={embProvider}
                    options={[
                      { label: "local（内置中英双语哈希，零依赖）", value: "local" },
                      { label: "openai（OpenAI 兼容 /embeddings 端点）", value: "openai" },
                      { label: "none（关闭服务端自动向量化）", value: "none" },
                    ]}
                    onChange={(v) => setEmbProvider(v as "none" | "local" | "openai")}
                  />
                </label>
                <label className="evo-field">
                  <span>向量维度（dims，须与索引一致）</span>
                  <Input value={embDims} disabled={embProvider === "none"} placeholder="256" onChange={(v) => setEmbDims(String(v))} />
                </label>

                {embProvider === "openai" && (
                  <>
                    <label className="evo-field evo-span-2">
                      <span>Embeddings Base URL</span>
                      <Input value={embUrl} placeholder="https://api.openai.com/v1" onChange={(v) => setEmbUrl(String(v))} />
                    </label>
                    <label className="evo-field">
                      <span>Embedding 模型名</span>
                      <Input value={embModel} placeholder="text-embedding-3-small / BAAI/bge-m3" onChange={(v) => setEmbModel(String(v))} />
                    </label>
                    <label className="evo-field">
                      <span>查询向量超时（ms，超限降级 FTS）</span>
                      <Input value={embTimeout} placeholder="2500" onChange={(v) => setEmbTimeout(String(v))} />
                    </label>
                    <label className="evo-field evo-span-2">
                      <span>
                        Embeddings API Key（留空保留当前密钥）
                        {cfg.embedding.has_api_key && (
                          <Checkbox checked={clearEmbKey} onChange={(v) => setClearEmbKey(Boolean(v))}>
                            清除已有密钥
                          </Checkbox>
                        )}
                      </span>
                      <Input
                        type="password"
                        value={embKey}
                        disabled={clearEmbKey}
                        placeholder={cfg.embedding.has_api_key ? `已配置（${cfg.embedding.api_key_hint}），留空不变` : "sk-..."}
                        onChange={(v) => setEmbKey(String(v))}
                      />
                    </label>
                  </>
                )}
              </div>

              {embProbe && (
                <div className="evo-probe" data-ok={String(embProbe.ok)}>
                  {embProbe.ok ? "向量端点就绪" : "向量测试失败"}（{embProbe.latency_ms} ms）：{embProbe.detail}
                </div>
              )}

              <div className="evo-actions">
                <Button
                  variant="outline"
                  icon={<Play size={14} />}
                  loading={busy === "test-emb"}
                  disabled={busy !== null || embProvider === "none"}
                  onClick={() => void testEmbedding()}
                >
                  测试并探测维度
                </Button>
                <Button
                  variant="outline"
                  icon={<RefreshIcon />}
                  loading={busy === "rebuild-emb"}
                  disabled={busy !== null || cfg.embedding.provider === "none"}
                  onClick={() => void rebuildEmbeddingsNow()}
                >
                  重算全部向量
                </Button>
                <Button theme="primary" loading={busy === "save-emb"} disabled={busy !== null} onClick={() => void saveEmbedding()}>
                  保存向量配置
                </Button>
              </div>
            </article>

            {/* 卡片 C：外部 AGI 自进化与自动配装调度 */}
            <article id="evo-auto" className="evo-card evo-card-full evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Zap size={17} />
                    外部 AGI 自进化与零手工工作记忆调度
                  </h2>
                  <p>按记忆显著性自动编排每个活跃 Agent 的 auto 槽位，手工与团队模板槽位永久受保护。</p>
                </div>
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>启用零手工自动工作记忆调度（auto_loadout）</strong>
                  <small>新建记忆、采纳草稿或收到效用反馈后自动刷新各 Agent 的注入与目录槽位，无需人工逐条绑定。</small>
                </div>
                <Switch value={autoLoadout} onChange={(v) => setAutoLoadout(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field">
                  <span>自动注入字符预算上限（auto_budget_chars）</span>
                  <Input value={budgetChars} placeholder="4500" onChange={(v) => setBudgetChars(String(v))} />
                </label>
                <label className="evo-field">
                  <span>自动注入条数上限 / 自动目录上限</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <Input value={injectMax} placeholder="注入上限 6" onChange={(v) => setInjectMax(String(v))} />
                    <Input value={catalogMax} placeholder="目录上限 25" onChange={(v) => setCatalogMax(String(v))} />
                  </div>
                </label>
                <label className="evo-field">
                  <span>实证草稿自动采纳等待（小时）</span>
                  <Input value={adoptHours} placeholder="24" onChange={(v) => setAdoptHours(String(v))} />
                </label>
                <label className="evo-field">
                  <span>无实证陈旧草稿自动归档（天）</span>
                  <Input value={archiveDays} placeholder="14" onChange={(v) => setArchiveDays(String(v))} />
                </label>
                <label className="evo-field">
                  <span>自进化定时巡检周期（Nh）</span>
                  <Input value={evoEvery} placeholder="6h" onChange={(v) => setEvoEvery(String(v))} />
                </label>
              </div>

              <div className="evo-actions">
                <span className="evo-kpi-sub">
                  当前预算：{formatNumber(cfg.evolution.auto_budget_chars)} 字符 · 自动注入 ≤ {cfg.evolution.auto_inject_max} 条 · 自动目录 ≤{" "}
                  {cfg.evolution.auto_catalog_max} 条
                </span>
                <Button theme="primary" loading={busy === "save-evo"} disabled={busy !== null} onClick={() => void saveEvolution()}>
                  保存自进化配置
                </Button>
              </div>
            </article>

            {/* 卡片 D：事件通知 Webhook */}
            <article id="evo-webhook" className="evo-card evo-card-full evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Bell size={17} />
                    事件通知 Webhook
                  </h2>
                  <p>审批待裁决、心智模型蒸馏完成或后台调度异常时异步推送 JSON 事件（支持 HMAC-SHA256 签名，失败不阻塞主链路）。</p>
                </div>
                {cfg.webhook?.has_secret && (
                  <Tag variant="light" theme="success">
                    签名 {cfg.webhook.secret_hint}
                  </Tag>
                )}
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>启用异步事件 Webhook 推送</strong>
                  <small>关闭后保留 URL 与订阅设置，不发出任何外发通知。</small>
                </div>
                <Switch value={whEnabled} onChange={(v) => setWhEnabled(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field">
                  <span>Webhook 接收地址（HTTP/HTTPS）</span>
                  <Input value={whUrl} placeholder="https://hooks.example.com/cinlan-knowledge" onChange={(v) => setWhUrl(String(v))} />
                </label>
                <label className="evo-field">
                  <span>单次推送超时（ms，500..30000）</span>
                  <Input value={whTimeout} placeholder="5000" onChange={(v) => setWhTimeout(String(v))} />
                </label>
                <div className="evo-field evo-span-2">
                  <span>订阅事件</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 18px", paddingTop: 4 }}>
                    <Checkbox checked={whEvents.includes("review.pending")} onChange={(v) => toggleWhEvent("review.pending", Boolean(v))}>
                      待审批提醒（review.pending）
                    </Checkbox>
                    <Checkbox checked={whEvents.includes("evolution.reflect")} onChange={(v) => toggleWhEvent("evolution.reflect", Boolean(v))}>
                      心智模型蒸馏完成（evolution.reflect）
                    </Checkbox>
                    <Checkbox checked={whEvents.includes("system.error")} onChange={(v) => toggleWhEvent("system.error", Boolean(v))}>
                      后台调度异常（system.error）
                    </Checkbox>
                  </div>
                </div>
                <label className="evo-field evo-span-2">
                  <span>
                    HMAC-SHA256 签名密钥（可选；留空保留当前密钥，请求头 X-CK-Signature）
                    {cfg.webhook?.has_secret && (
                      <Checkbox checked={clearWhSecret} onChange={(v) => setClearWhSecret(Boolean(v))}>
                        清除已有密钥
                      </Checkbox>
                    )}
                  </span>
                  <Input
                    type="password"
                    value={whSecret}
                    disabled={clearWhSecret}
                    placeholder={cfg.webhook?.has_secret ? `已配置（${cfg.webhook.secret_hint}），留空不变` : "可选：输入任意签名密钥"}
                    onChange={(v) => setWhSecret(String(v))}
                  />
                </label>
              </div>

              {whProbe && (
                <div className="evo-probe" data-ok={String(whProbe.ok)}>
                  {whProbe.ok ? "测试推送成功" : "测试推送失败"}（{whProbe.latency_ms} ms）：{whProbe.detail}
                </div>
              )}

              <div className="evo-actions">
                <Button
                  variant="outline"
                  icon={<Play size={14} />}
                  loading={busy === "test-wh"}
                  disabled={busy !== null || !whUrl.trim()}
                  onClick={() => void testWebhook()}
                >
                  测试推送
                </Button>
                <Button theme="primary" loading={busy === "save-wh"} disabled={busy !== null} onClick={() => void saveWebhook()}>
                  保存通知配置
                </Button>
              </div>
            </article>
          </section>

          {/* 4. 工作记忆显著性 Top 15 实时预览 */}
          <section id="evo-salience" className="evo-card evo-section-anchor" aria-label="工作记忆显著性预览">
            <div className="evo-card-head">
              <div>
                <h2>工作记忆显著性 Top 15 实时预览</h2>
                <p>实时展示自进化引擎按「层级 × 遗忘曲线 × 30 天使用热度 × 实证信念 × 效用反馈」算出的优先队列。</p>
              </div>
              <Tag variant="outline">{app.currentTeam ? `团队 ${app.currentTeam}` : "全库"}</Tag>
            </div>
            {data.salience_top.length === 0 ? (
              <EmptyState title="暂无活跃记忆" hint="创建或采纳记忆后，这里会实时展示显著性排序。" />
            ) : (
              <Table
                rowKey="asset_id"
                data={data.salience_top}
                size="small"
                columns={[
                  {
                    colKey: "title",
                    title: "记忆标题",
                    cell: ({ row }) => (
                      <div>
                        <strong>{row.title}</strong>
                        <div className="evo-tags" style={{ marginTop: 3 }}>
                          <Tag size="small" variant="light" theme={row.layer === "core" ? "primary" : row.layer === "profile" ? "success" : "default"}>
                            {row.layer ?? row.type}
                          </Tag>
                          <Tag size="small" variant="outline">
                            {visibilityLabel(row.visibility)}
                          </Tag>
                          {row.tags.map((t) => (
                            <Tag key={t} size="small" variant="light">
                              #{t}
                            </Tag>
                          ))}
                        </div>
                      </div>
                    ),
                  },
                  {
                    colKey: "salience",
                    title: "显著性分",
                    width: 170,
                    cell: ({ row }) => (
                      <div className="evo-salience-cell">
                        <span className="evo-salience-bar">
                          <i style={{ width: `${Math.max(8, Math.round((row.salience / maxSalience) * 100))}%` }} />
                        </span>
                        <code>{row.salience.toFixed(2)}</code>
                      </div>
                    ),
                  },
                  {
                    colKey: "usage_30d",
                    title: "30天活跃",
                    width: 96,
                    cell: ({ row }) => formatNumber(row.usage_30d),
                  },
                  {
                    colKey: "feedback_net",
                    title: "反馈净值",
                    width: 96,
                    cell: ({ row }) => (
                      <Tag size="small" variant="light" theme={row.feedback_net > 0 ? "success" : row.feedback_net < 0 ? "danger" : "default"}>
                        {row.feedback_net > 0 ? `+${row.feedback_net}` : row.feedback_net}
                      </Tag>
                    ),
                  },
                  {
                    colKey: "auto_bound_agents",
                    title: "自动挂载",
                    width: 96,
                    cell: ({ row }) => `${row.auto_bound_agents} Agent`,
                  },
                ]}
              />
            )}
          </section>

          {/* 4.5 图谱替代与冲突一键治理 */}
          {app.currentTeam && govLinks.length > 0 && (
            <section id="evo-governance" className="evo-card evo-section-anchor" aria-label="图谱替代与冲突治理">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <GitMerge size={17} /> 已被替代与冲突记忆治理（{govLinks.length}）
                  </h2>
                  <p>图谱识别出新版替代旧版（supersedes）或内容冲突（contradicts）的活跃记忆对，可一键合并、归档旧条或解除误报关联。</p>
                </div>
              </div>
              <Table
                rowKey="id"
                data={govLinks}
                size="small"
                columns={[
                  {
                    colKey: "relation",
                    title: "关系",
                    width: 90,
                    cell: ({ row }) => (
                      <Tag size="small" variant="light" theme={row.relation === "contradicts" ? "danger" : "warning"}>
                        {row.relation === "contradicts" ? "内容冲突" : "已被替代"}
                      </Tag>
                    ),
                  },
                  {
                    colKey: "from",
                    title: "新版 / 起点记忆",
                    cell: ({ row }) => (
                      <div>
                        <strong>{row.from_title || row.from_asset_id}</strong>
                        <div className="evo-run-detail">{row.note || shortId(row.from_asset_id)}</div>
                      </div>
                    ),
                  },
                  {
                    colKey: "to",
                    title: "旧版 / 对端记忆",
                    cell: ({ row }) => (
                      <div>
                        <span>{row.to_title || row.to_asset_id}</span>
                        <div className="evo-run-detail">{shortId(row.to_asset_id)}</div>
                      </div>
                    ),
                  },
                  {
                    colKey: "ops",
                    title: "治理操作",
                    width: 240,
                    cell: ({ row }) => (
                      <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                        {row.relation === "supersedes" && (
                          <>
                            <Button
                              size="small"
                              variant="outline"
                              loading={busy === `gov-mrg-${row.id}`}
                              disabled={busy !== null}
                              onClick={() => void mergeSuperseded(row)}
                            >
                              合并到新版
                            </Button>
                            <Button
                              size="small"
                              variant="outline"
                              theme="warning"
                              loading={busy === `gov-arc-${row.id}`}
                              disabled={busy !== null}
                              onClick={() => void archiveSuperseded(row)}
                            >
                              归档旧条
                            </Button>
                          </>
                        )}
                        <Button
                          size="small"
                          variant="text"
                          loading={busy === `gov-del-${row.id}`}
                          disabled={busy !== null}
                          onClick={() => void dismissGovLink(row)}
                        >
                          忽略关联
                        </Button>
                      </span>
                    ),
                  },
                ]}
              />
            </section>
          )}

          {/* 5. 系统健康与数据备份（SA 运维入口） */}
          <section id="evo-health" className="evo-card evo-section-anchor" aria-label="系统健康与数据备份">
            <div className="evo-card-head">
              <div>
                <h2>
                  <Database size={17} /> 系统健康与数据备份
                </h2>
                <p>SQLite 存储体量、资产时效巡检、一键 VACUUM INTO 热备份与全库哈希/FTS 完整性复算。</p>
              </div>
              <div className="evo-actions-group">
                <Button
                  variant="outline"
                  icon={<Minimize2 size={14} />}
                  loading={busy === "sys-compact"}
                  disabled={busy !== null}
                  onClick={() => void runCompactNow()}
                >
                  空间压缩
                </Button>
                <Button
                  variant="outline"
                  icon={<ShieldCheck size={14} />}
                  loading={busy === "sys-integrity"}
                  disabled={busy !== null}
                  onClick={() => void runIntegrityNow()}
                >
                  完整性复算
                </Button>
                <Button
                  variant="outline"
                  icon={<HardDriveDownload size={14} />}
                  loading={busy === "sys-backup"}
                  disabled={busy !== null}
                  onClick={() => void runBackupNow()}
                >
                  立即热备份
                </Button>
              </div>
            </div>

            {stats && (
              <div className="evo-kpis">
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>SQLite 数据库</span>
                    <Tag variant="outline">Schema v{stats.schema_version}</Tag>
                  </div>
                  <div className="evo-kpi-val">
                    {stats.db_bytes >= 1024 * 1024
                      ? `${(stats.db_bytes / 1024 / 1024).toFixed(2)} MB`
                      : `${(stats.db_bytes / 1024).toFixed(1)} KB`}
                  </div>
                  <div className="evo-kpi-sub">
                    资产 {stats.assets.total} · 版本 {stats.versions} · 审计 {formatNumber(stats.audit_rows)}
                  </div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>用户与 Agent</span>
                    <Tag variant="light" theme="primary">{stats.teams} 团队</Tag>
                  </div>
                  <div className="evo-kpi-val">{stats.agents.active} 活跃</div>
                  <div className="evo-kpi-sub">
                    用户 {stats.users.active}/{stats.users.total} · 模板 Agent {stats.agents.templates}
                  </div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>时效治理</span>
                    <Tag variant="light" theme={stats.assets.expired > 0 ? "warning" : "success"}>
                      {stats.assets.expired > 0 ? `${stats.assets.expired} 已过期` : "无过期"}
                    </Tag>
                  </div>
                  <div className="evo-kpi-val">{stats.assets.expiring_7d}</div>
                  <div className="evo-kpi-sub">7 天内将过期 · 待审批 {stats.reviews.pending}</div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>资产结构</span>
                    <Tag variant="outline">现行 {stats.assets.by_status.active}</Tag>
                  </div>
                  <div className="evo-kpi-val">{stats.assets.by_type.memory} 记忆</div>
                  <div className="evo-kpi-sub">
                    技能 {stats.assets.by_type.skill} · Wiki {stats.assets.by_type.wiki} · 代码图 {stats.assets.by_type.codegraph}
                  </div>
                </article>
              </div>
            )}

            {data.scheduler && (
              <div className="evo-probe" data-ok="true" style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px", alignItems: "center" }}>
                <strong>后台调度器：</strong>
                {(
                  [
                    ["自动备份", data.scheduler.backup],
                    ["自进化", data.scheduler.evolution],
                    ["睡眠整理", data.scheduler.cognitive],
                  ] as const
                ).map(([label, item]) => (
                  <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Tag size="small" variant="light" theme={item.enabled ? (item.last_ok === false ? "danger" : "success") : "default"}>
                      {label} {item.enabled ? `每 ${item.every}` : "未启用"}
                    </Tag>
                    {item.next_run_at && <small className="ck-muted">下次 {formatTime(item.next_run_at)}</small>}
                  </span>
                ))}
              </div>
            )}

            {compactReport && (
              <div className="evo-probe" data-ok="true">
                <strong>最近空间压缩：</strong>
                {(compactReport.before_bytes / 1024).toFixed(1)} KB → {(compactReport.after_bytes / 1024).toFixed(1)} KB（回收{" "}
                {(compactReport.reclaimed_bytes / 1024).toFixed(1)} KB · 清理孤儿向量 {compactReport.orphan_chunks_removed} 块 · 清理陈旧拒稿{" "}
                {compactReport.rejected_versions_removed} 条）
              </div>
            )}

            {lastBackup && (
              <div className="evo-probe" data-ok="true">
                <strong>最近热备份：</strong>
                <code>{lastBackup.file}</code>（{(lastBackup.bytes / 1024).toFixed(1)} KB · {formatTime(lastBackup.created_at)}）
              </div>
            )}

            {integrity && (
              <div className="evo-probe" data-ok={String(integrity.ok)}>
                <strong>{integrity.ok ? "完整性复算通过" : `完整性复算发现 ${integrity.issue_count} 项异常`}：</strong>
                核对 {integrity.assets} 条资产、{integrity.versions.verified}/{integrity.versions.total} 版本一致（不可复算历史{" "}
                {integrity.versions.unverifiable}，不一致 {integrity.versions.mismatched}）、FTS 已索引 {integrity.fts.indexed}（缺失{" "}
                {integrity.fts.missing} / 陈旧 {integrity.fts.stale} / 孤儿 {integrity.fts.orphaned}）
              </div>
            )}
          </section>

          {/* 6. 最近自进化与配置审计流水 */}
          <section id="evo-runs" className="evo-card evo-section-anchor" aria-label="最近自进化流水">
            <div className="evo-card-head">
              <div>
                <h2>最近自进化与模型操作流水</h2>
                <p>自动采纳、自动归档、自动配装、自动归类、心智模型蒸馏、效用反馈与配置热更新全留痕。</p>
              </div>
            </div>
            {data.recent_runs.length === 0 ? (
              <EmptyState title="暂无自进化流水" hint="点击上方「立即自进化」或「立即睡眠整理」触发首轮运行。" />
            ) : (
              <Table
                rowKey="id"
                data={data.recent_runs}
                size="small"
                columns={[
                  {
                    colKey: "action",
                    title: "动作",
                    width: 190,
                    cell: ({ row }) => (
                      <div>
                        <strong>{auditActions[row.action] ?? row.action}</strong>
                        <div className="evo-run-detail">{row.action}</div>
                      </div>
                    ),
                  },
                  {
                    colKey: "target",
                    title: "对象",
                    width: 150,
                    cell: ({ row }) => (row.target_id ? <code>{shortId(row.target_id)}</code> : "—"),
                  },
                  {
                    colKey: "detail",
                    title: "摘要",
                    cell: ({ row }) => <span className="evo-run-detail">{JSON.stringify(row.detail)}</span>,
                  },
                  {
                    colKey: "at",
                    title: "时间",
                    width: 150,
                    cell: ({ row }) => formatTime(row.at),
                  },
                ]}
              />
            )}
          </section>
          </div>
          <EvolutionQuickNav hasGovernance={Boolean(app.currentTeam && govLinks.length > 0)} />
        </div>
      )}
    </div>
  );
}

const QUICK_NAV_ITEMS = [
  { id: "evo-overview", label: "状态总览", icon: Compass },
  { id: "evo-llm", label: "大模型 LLM", icon: Brain },
  { id: "evo-embedding", label: "语义向量脑", icon: Cpu },
  { id: "evo-auto", label: "自进化调度", icon: Zap },
  { id: "evo-webhook", label: "事件 Webhook", icon: Bell },
  { id: "evo-salience", label: "显著性 Top 15", icon: ListTree },
  { id: "evo-governance", label: "图谱冲突治理", icon: GitMerge, governanceOnly: true },
  { id: "evo-health", label: "健康与备份", icon: Database },
  { id: "evo-runs", label: "操作流水", icon: History },
] as const;

function EvolutionQuickNav({ hasGovernance }: { hasGovernance: boolean }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [active, setActive] = useState("evo-overview");
  const items = QUICK_NAV_ITEMS.filter((it) => !("governanceOnly" in it && it.governanceOnly) || hasGovernance);

  useEffect(() => {
    const scroller = document.querySelector(".ck-main");
    if (!scroller) return;
    const track = () => {
      const topLine = scroller.getBoundingClientRect().top + 140;
      let cur = items[0]?.id ?? "evo-overview";
      for (const it of items) {
        const el = document.getElementById(it.id);
        if (el && el.getBoundingClientRect().top <= topLine) cur = it.id;
      }
      if (scroller.scrollHeight - scroller.scrollTop <= scroller.clientHeight + 4) {
        cur = items[items.length - 1]?.id ?? cur;
      }
      setActive(cur);
    };
    track();
    scroller.addEventListener("scroll", track, { passive: true });
    return () => scroller.removeEventListener("scroll", track);
  }, [hasGovernance]);

  const jump = (id: string) => {
    setActive(id);
    setDrawerOpen(false);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollTop = () => {
    const scroller = document.querySelector(".ck-main");
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
    setActive("evo-overview");
    setDrawerOpen(false);
  };

  const navList = (closable: boolean) => (
    <nav className="evo-quick-nav-card" aria-label="快捷导航">
      <div className="evo-quick-nav-head">
        <span>快捷导航</span>
        {closable && (
          <button type="button" aria-label="收起快捷导航" onClick={() => setDrawerOpen(false)}>
            <X size={13} />
          </button>
        )}
      </div>
      {items.map((it) => {
        const Icon = it.icon;
        return (
          <button
            key={it.id}
            type="button"
            className="evo-quick-nav-item"
            data-active={active === it.id ? "true" : undefined}
            onClick={() => jump(it.id)}
          >
            <Icon size={13} />
            <span>{it.label}</span>
          </button>
        );
      })}
      <div className="evo-quick-nav-foot">
        <button type="button" className="evo-quick-nav-item" onClick={scrollTop}>
          <ArrowUp size={13} />
          <span>回到顶部</span>
        </button>
      </div>
    </nav>
  );

  return (
    <>
      <aside className="evo-quick-rail" aria-label="快捷导航栏">
        {navList(false)}
      </aside>
      <aside className="evo-quick-fab-wrap" aria-label="移动端快捷导航">
        {drawerOpen ? (
          navList(true)
        ) : (
          <button
            type="button"
            className="evo-quick-nav-fab"
            title="快捷导航"
            aria-label="展开快捷导航"
            onClick={() => setDrawerOpen(true)}
          >
            <Compass size={18} />
          </button>
        )}
      </aside>
    </>
  );
}
