import { useEffect, useState } from "react";
import { Button, Checkbox, Input, MessagePlugin, Select, Switch, Table, Tag, Textarea } from "tdesign-react";
import { RefreshIcon } from "tdesign-icons-react";
import { Activity, ArrowUp, Bell, Brain, Compass, Cpu, Database, GitMerge, HardDriveDownload, History, ListTree, Minimize2, Play, ShieldAlert, ShieldCheck, Sparkles, TestTube2, X, Zap } from "lucide-react";
import type { ActionRes, AssetLink, BackupInfo, CompactReport, IntegrityReport, RetainStrategy, SystemStats, WebhookEvent } from "@cinlan/knowledge-sdk";
import { useApp } from "../app/context.js";
import { EmptyState, ErrorBlock, LoadingState, PageHeader, toApiError, useAsync } from "../app/ui.js";
import { auditActions, shortId } from "../lib/audit.js";
import { formatNumber, formatTime, visibilityLabel } from "../lib/format.js";
import { canSeeEvolution } from "../lib/roles.js";
import { tr } from "../lib/i18n.js";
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

  // LLM Requests 日志 + Retain & Guard 沙盒状态
  const [llmOnlyErr, setLlmOnlyErr] = useState(false);
  const llmLogsState = useAsync(
    (signal) => (allowed ? app.call("cognitive/llm-logs", { limit: 40, only_errors: llmOnlyErr }, { signal }) : Promise.resolve(null)),
    [allowed, llmOnlyErr, reloadKey],
  );
  const [sbStrategy, setSbStrategy] = useState<RetainStrategy>("concise");
  const [sbScope, setSbScope] = useState("global");
  const [sbText, setSbText] = useState("");
  const [sbResult, setSbResult] = useState<ActionRes<"cognitive/test-extract"> | null>(null);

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
        <PageHeader title={tr("自进化与模型", "Evolution & Models")} />
        <EmptyState
          title={tr("仅系统管理员可访问自进化与模型控制台", "System Admin required for Evolution & Models")}
          hint={tr("大模型端点、语义向量配置与全库自进化调度属于系统级设置，请使用 System Admin 密钥登录。", "LLM endpoints, vector brain settings, and global evolution schedules are system-level settings.")}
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
      MessagePlugin.success(tr("大模型与睡眠整理配置已热生效保存", "LLM & Sleep Consolidation settings saved and hot-reloaded"));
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
      if (res.ok) MessagePlugin.success(tr(`LLM 连通成功（${res.latency_ms} ms）`, `LLM connected (${res.latency_ms} ms)`));
      else MessagePlugin.error(tr(`LLM 连通失败：${res.detail}`, `LLM connection failed: ${res.detail}`));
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
        MessagePlugin.success(tr(`已切换至 ${embDims}d 向量索引，正在后台全量重算向量`, `Switched to ${embDims}d vector index; rebuilding embeddings in background`));
      } else if (res.backfill_triggered) {
        MessagePlugin.success(tr("语义向量脑配置已保存，已触发后台向量回填", "Vector brain settings saved; background backfill triggered"));
      } else {
        MessagePlugin.success(tr("语义向量脑配置已热生效保存", "Vector brain settings saved and hot-reloaded"));
      }
      refresh();
    });

  const rebuildEmbeddingsNow = () =>
    runAction("rebuild-emb", async () => {
      const res = await app.call("cognitive/rebuild-embeddings", { force_rebuild: true, limit: 200 });
      if (res.errors.length > 0) {
        MessagePlugin.warning(tr(`重算完成 ${res.embedded} 条（${res.dims}d），另有 ${res.errors.length} 条报错：${res.errors[0]}`, `Rebuilt ${res.embedded} embeddings (${res.dims}d) with ${res.errors.length} error(s): ${res.errors[0]}`));
      } else {
        MessagePlugin.success(tr(`向量索引已重建（${res.provider} · ${res.dims}d），共完成 ${res.embedded} 条资产重算`, `Vector index rebuilt (${res.provider} · ${res.dims}d), ${res.embedded} assets embedded`));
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
          MessagePlugin.success(tr(`端点连通成功！模型实测 ${res.dims} 维已自动填入，点击保存即可重建索引`, `Endpoint ready! Detected ${res.dims} dimensions auto-filled — click Save to rebuild index`));
        } else {
          MessagePlugin.success(tr(`向量端点就绪（${res.latency_ms} ms，${res.dims ?? embDims}d）`, `Embedding endpoint ready (${res.latency_ms} ms, ${res.dims ?? embDims}d)`));
        }
      } else {
        MessagePlugin.error(tr(`向量端点失败：${res.detail}`, `Embedding endpoint failed: ${res.detail}`));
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
      MessagePlugin.success(tr("自进化与工作记忆调度配置已热生效保存", "Self-Evolution & Auto-Loadout settings saved and hot-reloaded"));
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
      MessagePlugin.success(tr("事件通知 Webhook 配置已热生效保存", "Webhook notification settings saved and hot-reloaded"));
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
      if (res.ok) MessagePlugin.success(tr(`Webhook 测试推送成功（${res.latency_ms} ms）`, `Webhook test ping delivered (${res.latency_ms} ms)`));
      else MessagePlugin.error(tr(`Webhook 推送失败：${res.detail}`, `Webhook ping failed: ${res.detail}`));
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
        MessagePlugin.warning(tr(`演练完成但有 ${res.errors.length} 条报错（待归类 ${res.tagged.length}，待蒸馏 ${res.reflected.length}）`, `Dry run finished with ${res.errors.length} error(s) (to tag: ${res.tagged.length}, to reflect: ${res.reflected.length})`));
      } else {
        MessagePlugin.success(tr(`演练完成：待归类 ${res.tagged.length} 条，待蒸馏主题 ${res.reflected.length} 个`, `Dry run complete: ${res.tagged.length} to tag, ${res.reflected.length} topic(s) to reflect`));
      }
    });

  const runTickNow = () =>
    runAction("tick", async () => {
      const res = await app.call("evolution/tick", {});
      setBanner({ kind: "tick", at: new Date().toISOString(), tick: res });
      MessagePlugin.success(
        tr(
          `自进化完成：采纳 ${res.adopted.length}，归档 ${res.archived.length}，调度 Agent ${res.auto_loadout?.agents_updated ?? 0}`,
          `Evolution tick done: adopted ${res.adopted.length}, archived ${res.archived.length}, scheduled ${res.auto_loadout?.agents_updated ?? 0} Agent(s)`,
        ),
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
      const summaryMsg = tr(
        `睡眠整理完成：归类 ${res.tagged.length} 条，蒸馏 ${res.reflected.length} 个主题，向量回填 ${res.embedded} 条${res.links_created ? `，发现图谱关系 ${res.links_created} 条` : ""}`,
        `Sleep consolidation done: tagged ${res.tagged.length}, reflected ${res.reflected.length} topic(s), embedded ${res.embedded}${res.links_created ? `, discovered ${res.links_created} graph edge(s)` : ""}`,
      );
      if (res.errors.length > 0) {
        MessagePlugin.warning(tr(`${summaryMsg}；另有 ${res.errors.length} 条报错请查看上方回执`, `${summaryMsg}; ${res.errors.length} error(s) — see banner above`));
      } else {
        MessagePlugin.success(summaryMsg);
      }
      refresh();
    });

  const runBackupNow = () =>
    runAction("sys-backup", async () => {
      const res = await app.call("system/backup", {});
      setLastBackup(res.backup);
      MessagePlugin.success(tr(`热备份完成：${res.backup.file}（${(res.backup.bytes / 1024).toFixed(1)} KB）`, `Hot backup created: ${res.backup.file} (${(res.backup.bytes / 1024).toFixed(1)} KB)`));
      refresh();
    });

  const runIntegrityNow = () =>
    runAction("sys-integrity", async () => {
      const rep = await app.call("system/integrity", {});
      setIntegrity(rep);
      if (rep.ok) MessagePlugin.success(tr(`完整性复算全绿：${rep.assets} 资产 · ${rep.versions.verified} 版本一致`, `Integrity verified: ${rep.assets} assets · ${rep.versions.verified} versions consistent`));
      else MessagePlugin.warning(tr(`完整性复算发现 ${rep.issue_count} 项异常，请核对下方明细`, `Integrity check found ${rep.issue_count} issue(s)`));
    });

  const runCompactNow = () =>
    runAction("sys-compact", async () => {
      const rep = await app.call("system/compact", {});
      setCompactReport(rep);
      const kb = (rep.reclaimed_bytes / 1024).toFixed(1);
      MessagePlugin.success(
        tr(
          `空间压缩完成：清理孤儿向量 ${rep.orphan_chunks_removed} 块、陈旧拒稿 ${rep.rejected_versions_removed} 条，回收 ${kb} KB`,
          `Compaction complete: pruned ${rep.orphan_chunks_removed} orphan chunk(s), ${rep.rejected_versions_removed} rejected draft(s), reclaimed ${kb} KB`,
        ),
      );
      refresh();
    });

  const archiveSuperseded = (link: AssetLink) =>
    runAction(`gov-arc-${link.id}`, async () => {
      const res = await app.call("asset/set-status", {
        asset_id: link.to_asset_id,
        action: "archive",
        note: `Superseded by ${link.from_title ?? link.from_asset_id}`,
      });
      MessagePlugin.success("status" in res ? tr("已提交归档审批", "Submitted archive review") : tr(`已归档旧记忆《${link.to_title ?? link.to_asset_id}》`, `Archived superseded asset "${link.to_title ?? link.to_asset_id}"`));
      refresh();
    });

  const mergeSuperseded = (link: AssetLink) =>
    runAction(`gov-mrg-${link.id}`, async () => {
      const res = await app.call("asset/merge", {
        source_asset_id: link.to_asset_id,
        target_asset_id: link.from_asset_id,
        append_content: true,
        note: "Evolution governance merge",
      });
      MessagePlugin.success(tr(`已合并到新版 v${res.version} 并归档旧条（迁移 ${res.links_migrated} 条图谱边）`, `Merged into v${res.version} and archived old asset (${res.links_migrated} graph edges migrated)`));
      refresh();
    });

  const dismissGovLink = (link: AssetLink) =>
    runAction(`gov-del-${link.id}`, async () => {
      await app.call("link/delete", { link_id: link.id });
      MessagePlugin.success(tr("已解除该关联边", "Graph link dismissed"));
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
        title={tr("自进化与模型", "Evolution & Models")}
        description={tr(
          "统一配置与监控外部 AGI 记忆引擎：自动工作记忆、语义向量脑、大模型睡眠整理与效用反馈闭环。保存即热生效，密钥仅落服务端 0600 文件。",
          "Configure and monitor the external AGI memory engine: auto working memory, semantic vector brain, LLM sleep consolidation, and utility feedback loop. Changes take effect immediately; keys are stored exclusively in server-side 0600 files.",
        )}
        actions={
          <>
            <Button variant="outline" loading={busy === "dry-run"} disabled={busy !== null} onClick={() => void runDryPreview()}>
              {tr("演练预览", "Dry-Run Preview")}
            </Button>
            <Button variant="outline" loading={busy === "tick"} disabled={busy !== null} onClick={() => void runTickNow()}>
              {tr("立即自进化", "Run Evolution")}
            </Button>
            <Button theme="primary" loading={busy === "consolidate"} disabled={busy !== null} onClick={() => void runConsolidateNow()}>
              {tr("立即睡眠整理", "Consolidate Now")}
            </Button>
            <Button variant="outline" icon={<RefreshIcon />} disabled={busy !== null} onClick={refresh}>
              {tr("刷新", "Refresh")}
            </Button>
          </>
        }
      />

      {state.error && <ErrorBlock error={state.error} onRetry={refresh} />}
      {state.loading && !data && <LoadingState text={tr("正在读取自进化引擎状态与模型配置…", "Loading evolution engine telemetry and model configuration…")} />}

      {data && tel && cfg && (
        <div className="evo-layout">
          <div className="evo-main">
          {/* 1. 四大引擎实时遥测 */}
          <section id="evo-overview" className="evo-kpis evo-section-anchor" aria-label={tr("自进化引擎遥测", "Evolution Engine Telemetry")}>
            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>{tr("自动工作记忆", "Auto Working Memory")}</span>
                <Tag variant="light" theme={cfg.evolution.auto_loadout ? "success" : "default"}>
                  {cfg.evolution.auto_loadout ? tr("自动调度中", "Scheduling") : tr("已关闭", "Disabled")}
                </Tag>
              </div>
              <div className="evo-kpi-val">{tel.bindings.auto_inject + tel.bindings.auto_tool}</div>
              <div className="evo-kpi-sub">
                {tr(
                  `自动注入 ${tel.bindings.auto_inject} · 自动目录 ${tel.bindings.auto_tool}；受保护手工 ${tel.bindings.manual} / 模板 ${tel.bindings.template}`,
                  `Auto-inject ${tel.bindings.auto_inject} · Auto-catalog ${tel.bindings.auto_tool}; Protected manual ${tel.bindings.manual} / template ${tel.bindings.template}`,
                )}
                {cfg.evolution.auto_loadout && tel.bindings.auto_inject === 0 && tel.bindings.manual > 0
                  ? tr(
                      "（手工绑定已占满自动注入预算，调大下方预算或精简手工项可激活自动注入）",
                      " (Manual bindings fill the auto-inject budget; raise budget below or trim manual bindings to activate auto-inject)",
                    )
                  : ""}
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>{tr("语义向量脑", "Semantic Vector Brain")}</span>
                <Tag variant="light" theme={tel.sqlite_vec_available && cfg.embedding.provider !== "none" ? "success" : "warning"}>
                  {cfg.embedding.provider === "none"
                    ? tr("未启用", "Disabled")
                    : tel.sqlite_vec_available
                      ? `${cfg.embedding.provider} · ${cfg.embedding.dims}d`
                      : tr("纯 FTS 降级", "FTS Fallback")}
                </Tag>
              </div>
              <div className="evo-kpi-val">{embedRatio}%</div>
              <div className="evo-progress" aria-label={tr("向量索引覆盖率", "Vector Index Coverage")}>
                <i style={{ width: `${embedRatio}%` }} />
              </div>
              <div className="evo-kpi-sub">
                {tr(
                  `已向量化 ${tel.embedded_assets} / ${tel.active_assets} 条活跃资产（待补算 ${tel.pending_embeddings} · 索引 ${tel.vec_dims ?? "未建"}d）`,
                  `Embedded ${tel.embedded_assets} / ${tel.active_assets} active assets (pending ${tel.pending_embeddings} · index ${tel.vec_dims ?? "none"}d)`,
                )}
                {tel.pending_embeddings > 0 && cfg.embedding.provider !== "none"
                  ? tr(" · 后台并发补算中，稍候点刷新查看进度", " · Backfilling in background, click Refresh shortly")
                  : ""}
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>{tr("大模型睡眠整理", "LLM Sleep Consolidation")}</span>
                <Tag variant="light" theme={cfg.cognitive.llm.model ? "primary" : "default"}>
                  {cfg.cognitive.llm.model || tr("未配 LLM", "No LLM")}
                </Tag>
              </div>
              <div className="evo-kpi-val">{tr(`${tel.untagged_memories} 条未分类`, `${tel.untagged_memories} untagged`)}</div>
              <div className="evo-kpi-sub">
                {tr(
                  `心智模型 ${tel.mental_models} 份 · 图谱边 ${tel.links_total} 条 · 草稿 ${tel.drafts_total} 条（含实证 ${tel.drafts_with_evidence} 条）`,
                  `Mental models ${tel.mental_models} · Graph links ${tel.links_total} · Drafts ${tel.drafts_total} (${tel.drafts_with_evidence} verified)`,
                )}
              </div>
            </article>

            <article className="evo-kpi">
              <div className="evo-kpi-head">
                <span>{tr("效用反馈闭环", "Utility Feedback Loop")}</span>
                <Tag variant="outline">{cfg.source === "runtime_override" ? tr("控制台热配置", "Runtime Override") : tr("启动配置文件", "Config File")}</Tag>
              </div>
              <div className="evo-kpi-val">
                +{tel.feedback_90d.helpful} / −{tel.feedback_90d.outdated + tel.feedback_90d.wrong}
              </div>
              <div className="evo-kpi-sub">
                {tr(
                  `90 天反馈：有用 ${tel.feedback_90d.helpful} · 过时 ${tel.feedback_90d.outdated} · 有误 ${tel.feedback_90d.wrong}`,
                  `90d feedback: helpful ${tel.feedback_90d.helpful} · outdated ${tel.feedback_90d.outdated} · wrong ${tel.feedback_90d.wrong}`,
                )}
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
                    ? tr("睡眠整理演练预览（未写库）", "Sleep Consolidation Dry-Run Preview (no writes)")
                    : banner.kind === "consolidate"
                      ? tr("睡眠整理执行结果", "Sleep Consolidation Result")
                      : tr("自进化 Tick 执行结果", "Evolution Tick Result")}
                </h3>
                <Button variant="text" size="small" onClick={() => setBanner(null)}>
                  {tr("收起", "Dismiss")}
                </Button>
              </header>
              {banner.tick && (
                <div className="evo-kpi-sub">
                  {tr(
                    `扫描草稿 ${banner.tick.scanned} 条 · 自动采纳 ${banner.tick.adopted.length} 条 · 自动归档 ${banner.tick.archived.length} 条 · 负反馈降级 ${banner.tick.demoted?.length ?? 0} 条 · 自动调度 Agent ${banner.tick.auto_loadout?.agents_updated ?? 0}/${banner.tick.auto_loadout?.agents_scanned ?? 0}（新增/更新 ${banner.tick.auto_loadout?.bound ?? 0}，移除 ${banner.tick.auto_loadout?.unbound ?? 0}）`,
                    `Scanned ${banner.tick.scanned} drafts · Adopted ${banner.tick.adopted.length} · Archived ${banner.tick.archived.length} · Demoted ${banner.tick.demoted?.length ?? 0} · Auto-scheduled Agents ${banner.tick.auto_loadout?.agents_updated ?? 0}/${banner.tick.auto_loadout?.agents_scanned ?? 0} (+${banner.tick.auto_loadout?.bound ?? 0} / -${banner.tick.auto_loadout?.unbound ?? 0})`,
                  )}
                </div>
              )}
              {banner.consolidate && (
                <>
                  <div className="evo-kpi-sub">
                    {tr(
                      `向量回填 ${banner.consolidate.embedded} 条 · 自动归类 ${banner.consolidate.tagged.length} 条 · 心智模型蒸馏 ${banner.consolidate.reflected.length} 个主题 · 图谱新边 ${banner.consolidate.links_created ?? 0} 条 · 报错 ${banner.consolidate.errors.length} 条`,
                      `Backfilled ${banner.consolidate.embedded} vectors · Auto-tagged ${banner.consolidate.tagged.length} · Distilled ${banner.consolidate.reflected.length} topics · Graph links +${banner.consolidate.links_created ?? 0} · Errors ${banner.consolidate.errors.length}`,
                    )}
                  </div>
                  {banner.consolidate.tagged.length > 0 && (
                    <ul className="evo-preview-list">
                      {banner.consolidate.tagged.map((t) => (
                        <li key={t.asset_id}>
                          <code>{shortId(t.asset_id)}</code> → {tr("标签：", "Tags: ")}<b>{t.tags.join(", ")}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                  {banner.consolidate.reflected.length > 0 && (
                    <ul className="evo-preview-list">
                      {banner.consolidate.reflected.map((r, i) => (
                        <li key={`${r.topic}-${i}`}>
                          {tr("主题", "Topic")} <b>{r.topic}</b> → {r.action} {r.asset_id ? <code>{shortId(r.asset_id)}</code> : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  {banner.consolidate.errors.length > 0 && (
                    <div className="evo-probe" data-ok="false">
                      {banner.consolidate.errors.join(tr("；", "; "))}
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* 3. 三块可视化配置表单 */}
          <section className="evo-grid" aria-label={tr("模型与自进化配置", "Models and Evolution Settings")}>
            {/* 卡片 A：大模型 LLM 配置 */}
            <article id="evo-llm" className="evo-card evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Brain size={17} />
                    {tr("大模型 LLM 配置（睡眠整理与问答）", "LLM Configuration (Sleep Consolidation & Q&A)")}
                  </h2>
                  <p>
                    {tr(
                      "用于无标签自动归类、同主题碎片心智模型蒸馏、图谱语义关系识别与知识库综合问答（OpenAI 兼容接口）。",
                      "Powers untagged memory classification, topic mental-model distillation, semantic graph relation extraction, and grounded Q&A (OpenAI-compatible API).",
                    )}
                  </p>
                </div>
                <Tag variant="light" theme={cfg.cognitive.llm.has_api_key ? "success" : "warning"}>
                  {cfg.cognitive.llm.has_api_key
                    ? tr(`密钥 ${cfg.cognitive.llm.api_key_hint}`, `Key ${cfg.cognitive.llm.api_key_hint}`)
                    : tr("未配置密钥", "No API Key")}
                </Tag>
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>{tr("自动主题归类（Auto-Tag）", "Automatic Topic Classification (Auto-Tag)")}</strong>
                  <small>{tr("定期把「未分类」活跃记忆归类到团队既有主题星云。", "Periodically classifies untagged active memories into existing team topics.")}</small>
                </div>
                <Switch value={autoTag} onChange={(v) => setAutoTag(Boolean(v))} />
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>{tr("主题心智模型蒸馏（Auto-Reflect）", "Topic Mental-Model Distillation (Auto-Reflect)")}</strong>
                  <small>{tr("同主题碎片达到阈值后自动蒸馏常青 core 心智模型（团队共享仍走审批门）。", "Automatically distills evergreen core mental models once topic atoms reach the threshold (team sharing still respects review gates).")}</small>
                </div>
                <Switch value={autoReflect} onChange={(v) => setAutoReflect(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field evo-span-2">
                  <span>{tr("Base URL（OpenAI 兼容，如 http://127.0.0.1:8080/v1）", "Base URL (OpenAI-compatible, e.g. http://127.0.0.1:8080/v1)")}</span>
                  <Input value={llmUrl} placeholder="http://127.0.0.1:8080/v1" onChange={(v) => setLlmUrl(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("模型名（Model）", "Model Name")}</span>
                  <Input value={llmModel} placeholder="deepseek-v4.1-flash" onChange={(v) => setLlmModel(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("定时整理周期（Nh）", "Consolidation Interval (Nh)")}</span>
                  <Input value={cogEvery} placeholder="12h" onChange={(v) => setCogEvery(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("单主题蒸馏阈值（最少 atom 数）", "Distillation Threshold (min atoms)")}</span>
                  <Input value={minAtoms} placeholder="5" onChange={(v) => setMinAtoms(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("请求超时（ms）", "Request Timeout (ms)")}</span>
                  <Input value={llmTimeout} placeholder="45000" onChange={(v) => setLlmTimeout(String(v))} />
                </label>
                <label className="evo-field evo-span-2">
                  <span>
                    {tr(
                      "API Key（留空保留当前密钥；仅落服务端 0600 文件，永不回显）",
                      "API Key (leave blank to keep current key; stored in 0600 server file, never echoed)",
                    )}
                    {cfg.cognitive.llm.has_api_key && (
                      <Checkbox checked={clearLlmKey} onChange={(v) => setClearLlmKey(Boolean(v))}>
                        {tr("清除已有密钥", "Clear existing key")}
                      </Checkbox>
                    )}
                  </span>
                  <Input
                    type="password"
                    value={llmKey}
                    disabled={clearLlmKey}
                    placeholder={
                      cfg.cognitive.llm.has_api_key
                        ? tr(`已配置（${cfg.cognitive.llm.api_key_hint}），留空不变`, `Configured (${cfg.cognitive.llm.api_key_hint}), leave blank to keep`)
                        : "sk-..."
                    }
                    onChange={(v) => setLlmKey(String(v))}
                  />
                </label>
              </div>

              {llmProbe && (
                <div className="evo-probe" data-ok={String(llmProbe.ok)}>
                  {llmProbe.ok ? tr("连通成功", "Connected") : tr("连通失败", "Connection failed")} ({llmProbe.latency_ms} ms): {llmProbe.detail}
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
                  {tr("测试 LLM 连通性", "Test LLM Connectivity")}
                </Button>
                <Button theme="primary" loading={busy === "save-llm"} disabled={busy !== null} onClick={() => void saveLlm()}>
                  {tr("保存 LLM 配置", "Save LLM Settings")}
                </Button>
              </div>
            </article>

            {/* 卡片 B：语义向量脑配置 */}
            <article id="evo-embedding" className="evo-card evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Cpu size={17} />
                    {tr("语义向量脑配置（混合检索 RRF）", "Semantic Vector Brain (Hybrid RRF Search)")}
                  </h2>
                  <p>
                    {tr(
                      "为 /api/v1/asset/search 与 /mcp 提供服务端常驻双路 FTS5 + sqlite-vec 语义召回。",
                      "Provides persistent dual-path FTS5 + sqlite-vec semantic recall for /api/v1/asset/search and /mcp.",
                    )}
                  </p>
                </div>
                <Tag variant="light" theme={tel.sqlite_vec_available ? "success" : "warning"}>
                  sqlite-vec {tel.sqlite_vec_available ? tr("已加载", "Loaded") : tr("不可用", "Unavailable")}
                </Tag>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
                <Button size="small" variant="outline" onClick={() => applyEmbPreset({ provider: "local", dims: "256" })}>
                  {tr("预设：本地双语 (256d)", "Preset: Local Bilingual (256d)")}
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
                  <span>{tr("向量引擎模式（Provider）", "Embedding Provider")}</span>
                  <Select
                    value={embProvider}
                    options={[
                      { label: tr("local（内置中英双语哈希，零依赖）", "local (built-in bilingual hash, zero dependency)"), value: "local" },
                      { label: tr("openai（OpenAI 兼容 /embeddings 端点）", "openai (OpenAI-compatible /embeddings endpoint)"), value: "openai" },
                      { label: tr("none（关闭服务端自动向量化）", "none (disable server-side vectorization)"), value: "none" },
                    ]}
                    onChange={(v) => setEmbProvider(v as "none" | "local" | "openai")}
                  />
                </label>
                <label className="evo-field">
                  <span>{tr("向量维度（dims，须与索引一致）", "Vector Dimensions (dims)")}</span>
                  <Input value={embDims} disabled={embProvider === "none"} placeholder="256" onChange={(v) => setEmbDims(String(v))} />
                </label>

                {embProvider === "openai" && (
                  <>
                    <label className="evo-field evo-span-2">
                      <span>Embeddings Base URL</span>
                      <Input value={embUrl} placeholder="https://api.openai.com/v1" onChange={(v) => setEmbUrl(String(v))} />
                    </label>
                    <label className="evo-field">
                      <span>{tr("Embedding 模型名", "Embedding Model")}</span>
                      <Input value={embModel} placeholder="text-embedding-3-small / BAAI/bge-m3" onChange={(v) => setEmbModel(String(v))} />
                    </label>
                    <label className="evo-field">
                      <span>{tr("查询向量超时（ms，超限降级 FTS）", "Query Vector Timeout (ms, FTS fallback)")}</span>
                      <Input value={embTimeout} placeholder="2500" onChange={(v) => setEmbTimeout(String(v))} />
                    </label>
                    <label className="evo-field evo-span-2">
                      <span>
                        {tr("Embeddings API Key（留空保留当前密钥）", "Embeddings API Key (leave blank to keep current key)")}
                        {cfg.embedding.has_api_key && (
                          <Checkbox checked={clearEmbKey} onChange={(v) => setClearEmbKey(Boolean(v))}>
                            {tr("清除已有密钥", "Clear existing key")}
                          </Checkbox>
                        )}
                      </span>
                      <Input
                        type="password"
                        value={embKey}
                        disabled={clearEmbKey}
                        placeholder={
                          cfg.embedding.has_api_key
                            ? tr(`已配置（${cfg.embedding.api_key_hint}），留空不变`, `Configured (${cfg.embedding.api_key_hint}), leave blank to keep`)
                            : "sk-..."
                        }
                        onChange={(v) => setEmbKey(String(v))}
                      />
                    </label>
                  </>
                )}
              </div>

              {embProbe && (
                <div className="evo-probe" data-ok={String(embProbe.ok)}>
                  {embProbe.ok ? tr("向量端点就绪", "Embedding endpoint ready") : tr("向量测试失败", "Embedding test failed")} ({embProbe.latency_ms} ms): {embProbe.detail}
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
                  {tr("测试并探测维度", "Test & Detect Dims")}
                </Button>
                <Button
                  variant="outline"
                  icon={<RefreshIcon />}
                  loading={busy === "rebuild-emb"}
                  disabled={busy !== null || cfg.embedding.provider === "none"}
                  onClick={() => void rebuildEmbeddingsNow()}
                >
                  {tr("重算全部向量", "Rebuild All Vectors")}
                </Button>
                <Button theme="primary" loading={busy === "save-emb"} disabled={busy !== null} onClick={() => void saveEmbedding()}>
                  {tr("保存向量配置", "Save Embedding Settings")}
                </Button>
              </div>
            </article>

            {/* 卡片 C：外部 AGI 自进化与自动配装调度 */}
            <article id="evo-auto" className="evo-card evo-card-full evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Zap size={17} />
                    {tr("外部 AGI 自进化与零手工工作记忆调度", "External AGI Self-Evolution & Zero-Manual Working Memory")}
                  </h2>
                  <p>
                    {tr(
                      "按记忆显著性自动编排每个活跃 Agent 的 auto 槽位，手工与团队模板槽位永久受保护。",
                      "Automatically schedules each active Agent's auto slots by salience score while permanently protecting manual and template bindings.",
                    )}
                  </p>
                </div>
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>{tr("启用零手工自动工作记忆调度（auto_loadout）", "Enable Zero-Manual Working Memory Scheduling (auto_loadout)")}</strong>
                  <small>
                    {tr(
                      "新建记忆、采纳草稿或收到效用反馈后自动刷新各 Agent 的注入与目录槽位，无需人工逐条绑定。",
                      "Refreshes Agent inject and catalog slots automatically after memory creation, draft adoption, or feedback without manual binding.",
                    )}
                  </small>
                </div>
                <Switch value={autoLoadout} onChange={(v) => setAutoLoadout(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field">
                  <span>{tr("自动注入字符预算上限（auto_budget_chars）", "Auto-Inject Char Budget (auto_budget_chars)")}</span>
                  <Input value={budgetChars} placeholder="4500" onChange={(v) => setBudgetChars(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("自动注入条数上限 / 自动目录上限", "Max Auto-Inject Items / Max Auto-Catalog Items")}</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <Input value={injectMax} placeholder={tr("注入上限 6", "Max inject 6")} onChange={(v) => setInjectMax(String(v))} />
                    <Input value={catalogMax} placeholder={tr("目录上限 25", "Max catalog 25")} onChange={(v) => setCatalogMax(String(v))} />
                  </div>
                </label>
                <label className="evo-field">
                  <span>{tr("实证草稿自动采纳等待（小时）", "Verified Draft Auto-Adopt Delay (hours)")}</span>
                  <Input value={adoptHours} placeholder="24" onChange={(v) => setAdoptHours(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("无实证陈旧草稿自动归档（天）", "Unverified Stale Draft Auto-Archive (days)")}</span>
                  <Input value={archiveDays} placeholder="14" onChange={(v) => setArchiveDays(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("自进化定时巡检周期（Nh）", "Evolution Tick Interval (Nh)")}</span>
                  <Input value={evoEvery} placeholder="6h" onChange={(v) => setEvoEvery(String(v))} />
                </label>
              </div>

              <div className="evo-actions">
                <span className="evo-kpi-sub">
                  {tr(
                    `当前预算：${formatNumber(cfg.evolution.auto_budget_chars)} 字符 · 自动注入 ≤ ${cfg.evolution.auto_inject_max} 条 · 自动目录 ≤ ${cfg.evolution.auto_catalog_max} 条`,
                    `Current budget: ${formatNumber(cfg.evolution.auto_budget_chars)} chars · Auto-inject ≤ ${cfg.evolution.auto_inject_max} · Auto-catalog ≤ ${cfg.evolution.auto_catalog_max}`,
                  )}
                </span>
                <Button theme="primary" loading={busy === "save-evo"} disabled={busy !== null} onClick={() => void saveEvolution()}>
                  {tr("保存自进化配置", "Save Evolution Settings")}
                </Button>
              </div>
            </article>

            {/* 卡片 D：事件通知 Webhook */}
            <article id="evo-webhook" className="evo-card evo-card-full evo-section-anchor">
              <div className="evo-card-head">
                <div>
                  <h2>
                    <Bell size={17} />
                    {tr("事件通知 Webhook", "Event Notification Webhook")}
                  </h2>
                  <p>
                    {tr(
                      "审批待裁决、心智模型蒸馏完成或后台调度异常时异步推送 JSON 事件（支持 HMAC-SHA256 签名，失败不阻塞主链路）。",
                      "Asynchronously delivers JSON events on pending reviews, mental-model distillation, or scheduler errors (HMAC-SHA256 signed, non-blocking).",
                    )}
                  </p>
                </div>
                {cfg.webhook?.has_secret && (
                  <Tag variant="light" theme="success">
                    {tr(`签名 ${cfg.webhook.secret_hint}`, `HMAC ${cfg.webhook.secret_hint}`)}
                  </Tag>
                )}
              </div>

              <div className="evo-switch-row">
                <div>
                  <strong>{tr("启用异步事件 Webhook 推送", "Enable Asynchronous Event Webhook")}</strong>
                  <small>{tr("关闭后保留 URL 与订阅设置，不发出任何外发通知。", "Keeps URL and subscribed events when disabled without sending outbound requests.")}</small>
                </div>
                <Switch value={whEnabled} onChange={(v) => setWhEnabled(Boolean(v))} />
              </div>

              <div className="evo-form-grid">
                <label className="evo-field">
                  <span>{tr("Webhook 接收地址（HTTP/HTTPS）", "Webhook Endpoint URL (HTTP/HTTPS)")}</span>
                  <Input value={whUrl} placeholder="https://hooks.example.com/cinlan-knowledge" onChange={(v) => setWhUrl(String(v))} />
                </label>
                <label className="evo-field">
                  <span>{tr("单次推送超时（ms，500..30000）", "Delivery Timeout (ms, 500..30000)")}</span>
                  <Input value={whTimeout} placeholder="5000" onChange={(v) => setWhTimeout(String(v))} />
                </label>
                <div className="evo-field evo-span-2">
                  <span>{tr("订阅事件", "Subscribed Events")}</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 18px", paddingTop: 4 }}>
                    <Checkbox checked={whEvents.includes("review.pending")} onChange={(v) => toggleWhEvent("review.pending", Boolean(v))}>
                      {tr("待审批提醒（review.pending）", "Pending Review (review.pending)")}
                    </Checkbox>
                    <Checkbox checked={whEvents.includes("evolution.reflect")} onChange={(v) => toggleWhEvent("evolution.reflect", Boolean(v))}>
                      {tr("心智模型蒸馏完成（evolution.reflect）", "Mental Model Distilled (evolution.reflect)")}
                    </Checkbox>
                    <Checkbox checked={whEvents.includes("system.error")} onChange={(v) => toggleWhEvent("system.error", Boolean(v))}>
                      {tr("后台调度异常（system.error）", "Scheduler Error (system.error)")}
                    </Checkbox>
                  </div>
                </div>
                <label className="evo-field evo-span-2">
                  <span>
                    {tr(
                      "HMAC-SHA256 签名密钥（可选；留空保留当前密钥，请求头 X-CK-Signature）",
                      "HMAC-SHA256 Signing Secret (optional; leave blank to keep current secret, sent via X-CK-Signature)",
                    )}
                    {cfg.webhook?.has_secret && (
                      <Checkbox checked={clearWhSecret} onChange={(v) => setClearWhSecret(Boolean(v))}>
                        {tr("清除已有密钥", "Clear existing secret")}
                      </Checkbox>
                    )}
                  </span>
                  <Input
                    type="password"
                    value={whSecret}
                    disabled={clearWhSecret}
                    placeholder={
                      cfg.webhook?.has_secret
                        ? tr(`已配置（${cfg.webhook.secret_hint}），留空不变`, `Configured (${cfg.webhook.secret_hint}), leave blank to keep`)
                        : tr("可选：输入任意签名密钥", "Optional: enter signing secret")
                    }
                    onChange={(v) => setWhSecret(String(v))}
                  />
                </label>
              </div>

              {whProbe && (
                <div className="evo-probe" data-ok={String(whProbe.ok)}>
                  {whProbe.ok ? tr("测试推送成功", "Test webhook succeeded") : tr("测试推送失败", "Test webhook failed")} ({whProbe.latency_ms} ms): {whProbe.detail}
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
                  {tr("测试推送", "Send Test Ping")}
                </Button>
                <Button theme="primary" loading={busy === "save-wh"} disabled={busy !== null} onClick={() => void saveWebhook()}>
                  {tr("保存通知配置", "Save Webhook Settings")}
                </Button>
              </div>
            </article>
          </section>

          {/* 4. 工作记忆显著性 Top 15 实时预览 */}
          <section id="evo-salience" className="evo-card evo-section-anchor" aria-label={tr("工作记忆显著性预览", "Working Memory Salience Preview")}>
            <div className="evo-card-head">
              <div>
                <h2>{tr("工作记忆显著性 Top 15 实时预览", "Working Memory Salience Top 15 Live Queue")}</h2>
                <p>
                  {tr(
                    "实时展示自进化引擎按「层级 × 遗忘曲线 × 30 天使用热度 × 实证信念 × 效用反馈」算出的优先队列。",
                    "Live priority queue scored by Layer × Decay Curve × 30d Usage Heat × Empirical Evidence × Utility Feedback.",
                  )}
                </p>
              </div>
              <Tag variant="outline">{app.currentTeam ? tr(`团队 ${app.currentTeam}`, `Team ${app.currentTeam}`) : tr("全库", "All Teams")}</Tag>
            </div>
            {data.salience_top.length === 0 ? (
              <EmptyState title={tr("暂无活跃记忆", "No active memories")} hint={tr("创建或采纳记忆后，这里会实时展示显著性排序。", "Salience rankings appear here once memories are created or adopted.")} />
            ) : (
              <Table
                rowKey="asset_id"
                data={data.salience_top}
                size="small"
                columns={[
                  {
                    colKey: "title",
                    title: tr("记忆标题", "Memory Title"),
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
                    title: tr("显著性分", "Salience"),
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
                    title: tr("30天活跃", "30d Hits"),
                    width: 96,
                    cell: ({ row }) => formatNumber(row.usage_30d),
                  },
                  {
                    colKey: "feedback_net",
                    title: tr("反馈净值", "Net Feedback"),
                    width: 108,
                    cell: ({ row }) => (
                      <Tag size="small" variant="light" theme={row.feedback_net > 0 ? "success" : row.feedback_net < 0 ? "danger" : "default"}>
                        {row.feedback_net > 0 ? `+${row.feedback_net}` : row.feedback_net}
                      </Tag>
                    ),
                  },
                  {
                    colKey: "auto_bound_agents",
                    title: tr("自动挂载", "Auto-Bound"),
                    width: 104,
                    cell: ({ row }) => `${row.auto_bound_agents} Agent`,
                  },
                ]}
              />
            )}
          </section>

          {/* 4.5 图谱替代与冲突一键治理 */}
          {app.currentTeam && govLinks.length > 0 && (
            <section id="evo-governance" className="evo-card evo-section-anchor" aria-label={tr("图谱替代与冲突治理", "Graph Supersede & Conflict Governance")}>
              <div className="evo-card-head">
                <div>
                  <h2>
                    <GitMerge size={17} /> {tr(`已被替代与冲突记忆治理（${govLinks.length}）`, `Superseded & Conflicting Memories (${govLinks.length})`)}
                  </h2>
                  <p>
                    {tr(
                      "图谱识别出新版替代旧版（supersedes）或内容冲突（contradicts）的活跃记忆对，可一键合并、归档旧条或解除误报关联。",
                      "Active memory pairs flagged as supersedes or contradicts in the knowledge graph — merge, archive outdated entries, or dismiss false positives in one click.",
                    )}
                  </p>
                </div>
              </div>
              <Table
                rowKey="id"
                data={govLinks}
                size="small"
                columns={[
                  {
                    colKey: "relation",
                    title: tr("关系", "Relation"),
                    width: 104,
                    cell: ({ row }) => (
                      <Tag size="small" variant="light" theme={row.relation === "contradicts" ? "danger" : "warning"}>
                        {row.relation === "contradicts" ? tr("内容冲突", "Contradicts") : tr("已被替代", "Superseded")}
                      </Tag>
                    ),
                  },
                  {
                    colKey: "from",
                    title: tr("新版 / 起点记忆", "Newer / Source Memory"),
                    cell: ({ row }) => (
                      <div>
                        <strong>{row.from_title || row.from_asset_id}</strong>
                        <div className="evo-run-detail">{row.note || shortId(row.from_asset_id)}</div>
                      </div>
                    ),
                  },
                  {
                    colKey: "to",
                    title: tr("旧版 / 对端记忆", "Older / Target Memory"),
                    cell: ({ row }) => (
                      <div>
                        <span>{row.to_title || row.to_asset_id}</span>
                        <div className="evo-run-detail">{shortId(row.to_asset_id)}</div>
                      </div>
                    ),
                  },
                  {
                    colKey: "ops",
                    title: tr("治理操作", "Actions"),
                    width: 250,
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
                              {tr("合并到新版", "Merge into Newer")}
                            </Button>
                            <Button
                              size="small"
                              variant="outline"
                              theme="warning"
                              loading={busy === `gov-arc-${row.id}`}
                              disabled={busy !== null}
                              onClick={() => void archiveSuperseded(row)}
                            >
                              {tr("归档旧条", "Archive Older")}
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
                          {tr("忽略关联", "Dismiss")}
                        </Button>
                      </span>
                    ),
                  },
                ]}
              />
            </section>
          )}

          {/* 5. 系统健康与数据备份（SA 运维入口） */}
          <section id="evo-health" className="evo-card evo-section-anchor" aria-label={tr("系统健康与数据备份", "System Health & Backups")}>
            <div className="evo-card-head">
              <div>
                <h2>
                  <Database size={17} /> {tr("系统健康与数据备份", "System Health & Hot Backups")}
                </h2>
                <p>
                  {tr(
                    "SQLite 存储体量、资产时效巡检、一键 VACUUM INTO 热备份与全库哈希/FTS 完整性复算。",
                    "SQLite storage footprint, asset TTL inspection, one-click VACUUM INTO hot backup, and full SHA-256 / FTS5 integrity verification.",
                  )}
                </p>
              </div>
              <div className="evo-actions-group">
                <Button
                  variant="outline"
                  icon={<Minimize2 size={14} />}
                  loading={busy === "sys-compact"}
                  disabled={busy !== null}
                  onClick={() => void runCompactNow()}
                >
                  {tr("空间压缩", "Compact DB")}
                </Button>
                <Button
                  variant="outline"
                  icon={<ShieldCheck size={14} />}
                  loading={busy === "sys-integrity"}
                  disabled={busy !== null}
                  onClick={() => void runIntegrityNow()}
                >
                  {tr("完整性复算", "Verify Integrity")}
                </Button>
                <Button
                  variant="outline"
                  icon={<HardDriveDownload size={14} />}
                  loading={busy === "sys-backup"}
                  disabled={busy !== null}
                  onClick={() => void runBackupNow()}
                >
                  {tr("立即热备份", "Hot Backup Now")}
                </Button>
              </div>
            </div>

            {stats && (
              <div className="evo-kpis">
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>{tr("SQLite 数据库", "SQLite Database")}</span>
                    <Tag variant="outline">Schema v{stats.schema_version}</Tag>
                  </div>
                  <div className="evo-kpi-val">
                    {stats.db_bytes >= 1024 * 1024
                      ? `${(stats.db_bytes / 1024 / 1024).toFixed(2)} MB`
                      : `${(stats.db_bytes / 1024).toFixed(1)} KB`}
                  </div>
                  <div className="evo-kpi-sub">
                    {tr(
                      `资产 ${stats.assets.total} · 版本 ${stats.versions} · 审计 ${formatNumber(stats.audit_rows)}`,
                      `Assets ${stats.assets.total} · Versions ${stats.versions} · Audit ${formatNumber(stats.audit_rows)}`,
                    )}
                  </div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>{tr("用户与 Agent", "Users & Agents")}</span>
                    <Tag variant="light" theme="primary">{tr(`${stats.teams} 团队`, `${stats.teams} Teams`)}</Tag>
                  </div>
                  <div className="evo-kpi-val">{tr(`${stats.agents.active} 活跃`, `${stats.agents.active} active`)}</div>
                  <div className="evo-kpi-sub">
                    {tr(
                      `用户 ${stats.users.active}/${stats.users.total} · 模板 Agent ${stats.agents.templates}`,
                      `Users ${stats.users.active}/${stats.users.total} · Templates ${stats.agents.templates}`,
                    )}
                  </div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>{tr("时效治理", "TTL Governance")}</span>
                    <Tag variant="light" theme={stats.assets.expired > 0 ? "warning" : "success"}>
                      {stats.assets.expired > 0 ? tr(`${stats.assets.expired} 已过期`, `${stats.assets.expired} expired`) : tr("无过期", "None expired")}
                    </Tag>
                  </div>
                  <div className="evo-kpi-val">{stats.assets.expiring_7d}</div>
                  <div className="evo-kpi-sub">
                    {tr(
                      `7 天内将过期 · 待审批 ${stats.reviews.pending}`,
                      `Expiring in 7d · Pending reviews ${stats.reviews.pending}`,
                    )}
                  </div>
                </article>
                <article className="evo-kpi">
                  <div className="evo-kpi-head">
                    <span>{tr("资产结构", "Asset Breakdown")}</span>
                    <Tag variant="outline">{tr(`现行 ${stats.assets.by_status.active}`, `Active ${stats.assets.by_status.active}`)}</Tag>
                  </div>
                  <div className="evo-kpi-val">{tr(`${stats.assets.by_type.memory} 记忆`, `${stats.assets.by_type.memory} Memories`)}</div>
                  <div className="evo-kpi-sub">
                    {tr(
                      `技能 ${stats.assets.by_type.skill} · Wiki ${stats.assets.by_type.wiki} · 代码图 ${stats.assets.by_type.codegraph}`,
                      `Skills ${stats.assets.by_type.skill} · Wikis ${stats.assets.by_type.wiki} · Codegraphs ${stats.assets.by_type.codegraph}`,
                    )}
                  </div>
                </article>
              </div>
            )}

            {data.scheduler && (
              <div className="evo-probe" data-ok="true" style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px", alignItems: "center" }}>
                <strong>{tr("后台调度器：", "Background Scheduler:")}</strong>
                {(
                  [
                    [tr("自动备份", "Auto Backup"), data.scheduler.backup],
                    [tr("自进化", "Evolution"), data.scheduler.evolution],
                    [tr("睡眠整理", "Consolidation"), data.scheduler.cognitive],
                  ] as const
                ).map(([label, item]) => (
                  <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Tag size="small" variant="light" theme={item.enabled ? (item.last_ok === false ? "danger" : "success") : "default"}>
                      {label} {item.enabled ? tr(`每 ${item.every}`, `every ${item.every}`) : tr("未启用", "off")}
                    </Tag>
                    {item.next_run_at && <small className="ck-muted">{tr("下次", "Next")} {formatTime(item.next_run_at)}</small>}
                  </span>
                ))}
              </div>
            )}

            {compactReport && (
              <div className="evo-probe" data-ok="true">
                <strong>{tr("最近空间压缩：", "Last Compaction: ")}</strong>
                {tr(
                  `${(compactReport.before_bytes / 1024).toFixed(1)} KB → ${(compactReport.after_bytes / 1024).toFixed(1)} KB（回收 ${(compactReport.reclaimed_bytes / 1024).toFixed(1)} KB · 清理孤儿向量 ${compactReport.orphan_chunks_removed} 块 · 清理陈旧拒稿 ${compactReport.rejected_versions_removed} 条）`,
                  `${(compactReport.before_bytes / 1024).toFixed(1)} KB → ${(compactReport.after_bytes / 1024).toFixed(1)} KB (reclaimed ${(compactReport.reclaimed_bytes / 1024).toFixed(1)} KB · removed ${compactReport.orphan_chunks_removed} orphan vectors · pruned ${compactReport.rejected_versions_removed} rejected versions)`,
                )}
              </div>
            )}

            {lastBackup && (
              <div className="evo-probe" data-ok="true">
                <strong>{tr("最近热备份：", "Last Hot Backup: ")}</strong>
                <code>{lastBackup.file}</code> ({(lastBackup.bytes / 1024).toFixed(1)} KB · {formatTime(lastBackup.created_at)})
              </div>
            )}

            {integrity && (
              <div className="evo-probe" data-ok={String(integrity.ok)}>
                <strong>
                  {integrity.ok
                    ? tr("完整性复算通过：", "Integrity Check Passed: ")
                    : tr(`完整性复算发现 ${integrity.issue_count} 项异常：`, `Integrity Check Found ${integrity.issue_count} Issues: `)}
                </strong>
                {tr(
                  `核对 ${integrity.assets} 条资产、${integrity.versions.verified}/${integrity.versions.total} 版本一致（不可复算历史 ${integrity.versions.unverifiable}，不一致 ${integrity.versions.mismatched}）、FTS 已索引 ${integrity.fts.indexed}（缺失 ${integrity.fts.missing} / 陈旧 ${integrity.fts.stale} / 孤儿 ${integrity.fts.orphaned}）`,
                  `Verified ${integrity.assets} assets, ${integrity.versions.verified}/${integrity.versions.total} versions matched (unverifiable ${integrity.versions.unverifiable}, mismatched ${integrity.versions.mismatched}), FTS indexed ${integrity.fts.indexed} (missing ${integrity.fts.missing} / stale ${integrity.fts.stale} / orphaned ${integrity.fts.orphaned})`,
                )}
              </div>
            )}
          </section>

          {/* 5b. Retain 提取与 Memory Guard 安全沙盒（零落库） */}
          <section id="evo-sandbox" className="evo-card evo-section-anchor" aria-label={tr("提取与记忆防护沙盒", "Retain & Memory Guard Sandbox")}>
            <div className="evo-card-head">
              <div>
                <h2>
                  <ShieldAlert size={17} />
                  {tr("Retain 策略提取与 Memory Guard 防护沙盒（零落库）", "Retain Extraction & Memory Guard Sandbox (Zero-Write)")}
                </h2>
                <p>
                  {tr(
                    "在线测试 4 种提取策略（concise / exhaustive / verbatim / git），即时预览候选记忆、实体抽取与 PII / Prompt Injection 防护告警，不写入数据库。",
                    "Test extraction strategies (concise / exhaustive / verbatim / git) and preview candidates, extracted entities, and PII / Prompt Injection guard findings without writing to DB.",
                  )}
                </p>
              </div>
              <Tag variant="light" theme="primary">{tr("零写入预览", "Zero-Write")}</Tag>
            </div>
            <div className="evo-form-grid" style={{ marginBottom: 10 }}>
              <label className="evo-field">
                <span>{tr("摄取策略（Strategy）", "Retain Strategy")}</span>
                <Select
                  value={sbStrategy}
                  options={[
                    { value: "concise", label: tr("concise（精炼高信噪比，默认）", "concise (high-signal summary)") },
                    { value: "exhaustive", label: tr("exhaustive（详尽全量拆解）", "exhaustive (capture all facts)") },
                    { value: "verbatim", label: tr("verbatim（原样分块，零 LLM）", "verbatim (exact chunks, no LLM)") },
                    { value: "git", label: tr("git（代码库/提交记录提炼）", "git (repo & commit mining)") },
                  ]}
                  onChange={(v) => setSbStrategy(v as RetainStrategy)}
                />
              </label>
              <label className="evo-field">
                <span>{tr("测试作用域（Scope）", "Target Scope")}</span>
                <Input value={sbScope} placeholder="global / project:my-repo" onChange={(v) => setSbScope(String(v))} />
              </label>
              <label className="evo-field evo-span-2">
                <span>{tr("待测试原文（对话记录 / 排障日志 / Git 变更）", "Sample Transcript / Log / Git Diff")}</span>
                <Textarea
                  value={sbText}
                  autosize={{ minRows: 3, maxRows: 8 }}
                  placeholder={tr("粘贴一段对话或日志（≥16 字符），例如包含架构事实、踩坑经验，或测试密钥/提示词注入检测…", "Paste a conversation or log (>=16 chars) to preview extraction, entities, and guard alerts…")}
                  onChange={(v) => setSbText(String(v))}
                />
              </label>
            </div>
            <div className="evo-actions">
              <Button
                theme="primary"
                icon={<TestTube2 size={14} />}
                loading={busy === "sandbox"}
                disabled={busy !== null || !app.currentTeam}
                onClick={() =>
                  void runAction("sandbox", async () => {
                    if (sbText.trim().length < 16) {
                      MessagePlugin.warning(tr("请至少输入 16 个字符的测试文本。", "Please enter at least 16 characters."));
                      return;
                    }
                    const res = await app.call("cognitive/test-extract", {
                      team: app.currentTeam!,
                      transcript: sbText.trim(),
                      strategy: sbStrategy,
                      scope: sbScope.trim() || "global",
                    });
                    setSbResult(res);
                  })
                }
              >
                {tr("运行沙盒预演（不落库）", "Run Sandbox Test")}
              </Button>
            </div>
            {sbResult && (
              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: 12.5 }}>
                  <Tag variant="light" theme="primary">{sbResult.mode} · {sbResult.strategy}</Tag>
                  <Tag variant="light" theme={sbResult.guard_findings.length === 0 ? "success" : "danger"}>
                    {sbResult.guard_findings.length === 0
                      ? tr("Memory Guard: 安全通过", "Memory Guard: Clean")
                      : tr(`Memory Guard: 检出 ${sbResult.guard_findings.length} 类风险`, `Memory Guard: ${sbResult.guard_findings.length} finding(s)`)}
                  </Tag>
                  {sbResult.guard_findings.map((g, idx) => (
                    <Tag key={idx} size="small" theme={g.severity === "high" ? "danger" : "warning"} variant="outline">
                      {g.category}:{g.kind} ×{g.count}
                    </Tag>
                  ))}
                </div>
                {sbResult.entities.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 12 }}>
                    <span className="ck-muted">{tr("抽取实体：", "Entities: ")}</span>
                    {sbResult.entities.map((e) => (
                      <Tag key={`${e.kind}:${e.canonical}`} size="small" variant="light">{e.canonical} ({e.kind})</Tag>
                    ))}
                  </div>
                )}
                {sbResult.candidates.map((c, idx) => (
                  <div key={idx} className="evo-probe" data-ok="true" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <strong>#{idx + 1} {c.title}</strong>
                      <Tag size="small" variant="light">{c.memory_kind ?? "world"}</Tag>
                      <Tag size="small" variant="outline">{c.layer}</Tag>
                      <code>{c.scope ?? "global"}</code>
                    </div>
                    <div className="ck-muted" style={{ fontSize: 12 }}>{c.summary}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 5c. LLM / 向量请求可观测日志 */}
          <section id="evo-llm-logs" className="evo-card evo-section-anchor" aria-label={tr("LLM 请求日志", "LLM Requests Log")}>
            <div className="evo-card-head">
              <div>
                <h2>
                  <Activity size={17} />
                  {tr("LLM Requests 调用可观测日志", "LLM Requests Observability")}
                </h2>
                <p>
                  {tr(
                    "记录反思问答、活页面刷新、策略提取与技能蒸馏的耗时、Token 与脱敏错误，绝不留存任何明文密钥或私有正文。",
                    "Tracks latency, tokens, and secret-redacted errors for Reflect, Living Pages, Extraction, and Skill Distillation — never logs secrets or private bodies.",
                  )}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 12.5, color: "var(--ck-muted)" }}>{tr("仅看失败", "Errors only")}</span>
                <Switch value={llmOnlyErr} onChange={(v) => setLlmOnlyErr(Boolean(v))} />
              </div>
            </div>
            {llmLogsState.data && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
                <Tag variant="light">{tr("总计", "Total")}: {llmLogsState.data.summary.total}</Tag>
                <Tag variant="light" theme="success">{tr("成功", "OK")}: {llmLogsState.data.summary.ok}</Tag>
                <Tag variant="light" theme={llmLogsState.data.summary.failed > 0 ? "danger" : "default"}>
                  {tr("失败", "Failed")}: {llmLogsState.data.summary.failed}
                </Tag>
                <Tag variant="light" theme="primary">
                  {tr("平均耗时", "Avg Latency")}: {llmLogsState.data.summary.avg_latency_ms} ms
                </Tag>
                <Tag variant="light">{tr("累计 Token", "Total Tokens")}: {formatNumber(llmLogsState.data.summary.total_tokens)}</Tag>
              </div>
            )}
            {llmLogsState.loading ? (
              <LoadingState text={tr("正在读取 LLM 调用日志…", "Loading LLM request logs…")} />
            ) : (llmLogsState.data?.logs.length ?? 0) === 0 ? (
              <EmptyState
                title={tr("暂无 LLM 调用记录", "No LLM request logs yet")}
                hint={tr("执行 AI 深度问答、活页面刷新或沙盒提取后，调用遥测将自动记录在此。", "Run Agentic Reflect, Living Page refresh, or Sandbox extraction to see telemetry here.")}
              />
            ) : (
              <Table
                rowKey="id"
                size="small"
                data={llmLogsState.data!.logs}
                columns={[
                  { colKey: "operation", title: tr("操作", "Operation"), width: 150, cell: ({ row }) => <code>{row.operation}</code> },
                  { colKey: "model", title: tr("模型", "Model"), width: 170 },
                  {
                    colKey: "ok",
                    title: tr("状态", "Status"),
                    width: 80,
                    cell: ({ row }) => <Tag size="small" variant="light" theme={row.ok ? "success" : "danger"}>{row.ok ? "OK" : "ERR"}</Tag>,
                  },
                  { colKey: "latency_ms", title: tr("耗时", "Latency"), width: 90, cell: ({ row }) => `${row.latency_ms} ms` },
                  {
                    colKey: "tokens",
                    title: "Tokens",
                    width: 110,
                    cell: ({ row }) =>
                      row.prompt_tokens !== null || row.completion_tokens !== null
                        ? `${row.prompt_tokens ?? 0} / ${row.completion_tokens ?? 0}`
                        : `${row.prompt_chars}c`,
                  },
                  {
                    colKey: "error",
                    title: tr("脱敏详情", "Redacted Detail"),
                    cell: ({ row }) => <span className="evo-run-detail">{row.error ?? "—"}</span>,
                  },
                  { colKey: "created_at", title: tr("时间", "Time"), width: 150, cell: ({ row }) => formatTime(row.created_at) },
                ]}
              />
            )}
          </section>

          {/* 6. 最近自进化与配置审计流水 */}
          <section id="evo-runs" className="evo-card evo-section-anchor" aria-label={tr("最近自进化流水", "Recent Evolution Runs")}>
            <div className="evo-card-head">
              <div>
                <h2>{tr("最近自进化与模型操作流水", "Recent Evolution & Model Audit Stream")}</h2>
                <p>
                  {tr(
                    "自动采纳、自动归档、自动配装、自动归类、心智模型蒸馏、效用反馈与配置热更新全留痕。",
                    "Full audit trail of auto-adoption, auto-archiving, auto-loadout, auto-tagging, mental-model distillation, feedback, and runtime config updates.",
                  )}
                </p>
              </div>
            </div>
            {data.recent_runs.length === 0 ? (
              <EmptyState
                title={tr("暂无自进化流水", "No evolution runs yet")}
                hint={tr("点击上方「立即自进化」或「立即睡眠整理」触发首轮运行。", "Click 'Run Evolution' or 'Consolidate Now' above to trigger the first run.")}
              />
            ) : (
              <Table
                rowKey="id"
                data={data.recent_runs}
                size="small"
                columns={[
                  {
                    colKey: "action",
                    title: tr("动作", "Action"),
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
                    title: tr("对象", "Target"),
                    width: 150,
                    cell: ({ row }) => (row.target_id ? <code>{shortId(row.target_id)}</code> : "—"),
                  },
                  {
                    colKey: "detail",
                    title: tr("摘要", "Summary"),
                    cell: ({ row }) => <span className="evo-run-detail">{JSON.stringify(row.detail)}</span>,
                  },
                  {
                    colKey: "at",
                    title: tr("时间", "Time"),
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
  { id: "evo-overview", zh: "状态总览", en: "Overview", icon: Compass },
  { id: "evo-llm", zh: "大模型 LLM", en: "LLM Settings", icon: Brain },
  { id: "evo-embedding", zh: "语义向量脑", en: "Vector Brain", icon: Cpu },
  { id: "evo-auto", zh: "自进化调度", en: "Auto-Evolution", icon: Zap },
  { id: "evo-webhook", zh: "事件 Webhook", en: "Event Webhook", icon: Bell },
  { id: "evo-salience", zh: "显著性 Top 15", en: "Salience Top 15", icon: ListTree },
  { id: "evo-governance", zh: "图谱冲突治理", en: "Graph Governance", icon: GitMerge, governanceOnly: true },
  { id: "evo-health", zh: "健康与备份", en: "Health & Backup", icon: Database },
  { id: "evo-sandbox", zh: "提取防护沙盒", en: "Guard Sandbox", icon: ShieldAlert },
  { id: "evo-llm-logs", zh: "LLM 调用日志", en: "LLM Requests", icon: Activity },
  { id: "evo-runs", zh: "操作流水", en: "Audit Stream", icon: History },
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
    <nav className="evo-quick-nav-card" aria-label={tr("快捷导航", "Quick Navigation")}>
      <div className="evo-quick-nav-head">
        <span>{tr("快捷导航", "Quick Nav")}</span>
        {closable && (
          <button type="button" aria-label={tr("收起快捷导航", "Collapse quick navigation")} onClick={() => setDrawerOpen(false)}>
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
            <span>{tr(it.zh, it.en)}</span>
          </button>
        );
      })}
      <div className="evo-quick-nav-foot">
        <button type="button" className="evo-quick-nav-item" onClick={scrollTop}>
          <ArrowUp size={13} />
          <span>{tr("回到顶部", "Back to Top")}</span>
        </button>
      </div>
    </nav>
  );

  return (
    <>
      <aside className="evo-quick-rail" aria-label={tr("快捷导航栏", "Quick Navigation Rail")}>
        {navList(false)}
      </aside>
      <aside className="evo-quick-fab-wrap" aria-label={tr("移动端快捷导航", "Mobile Quick Navigation")}>
        {drawerOpen ? (
          navList(true)
        ) : (
          <button
            type="button"
            className="evo-quick-nav-fab"
            title={tr("快捷导航", "Quick Nav")}
            aria-label={tr("展开快捷导航", "Open quick navigation")}
            onClick={() => setDrawerOpen(true)}
          >
            <Compass size={18} />
          </button>
        )}
      </aside>
    </>
  );
}
