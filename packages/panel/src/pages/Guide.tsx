import { useEffect, useState, type ReactNode } from "react";
import { Button, Input, Tag } from "tdesign-react";
import {
  AddIcon, ArrowRightIcon, BookOpenIcon, CheckCircleIcon, ChevronDownIcon, FileImportIcon,
  HelpCircleIcon, InfoCircleIcon, LaptopIcon, TerminalIcon,
} from "tdesign-icons-react";
import { buildPath, useApp, useNavigate } from "../app/context.js";
import { CopyButton, ErrorBlock, LoadingState, PageHeader, useAsync } from "../app/ui.js";
import { HostPicker } from "../components/HostPicker.js";
import { isValidSlug } from "../lib/format.js";
import { findMembership } from "../lib/roles.js";
import { buildGuide, groupGuide, type GuideCard, type HostBundle } from "../lib/guide.js";
import { tr } from "../lib/i18n.js";

function getChapters() {
  return {
    start: { title: tr("从私有知识到 Agent", "From Private Notes to Agents"), icon: <BookOpenIcon /> },
    setup: { title: tr("客户端接入指南", "Client Setup"), icon: <TerminalIcon /> },
    auto: { title: tr("零督促自动回忆", "Zero-Prompt Auto-Recall"), icon: <TerminalIcon /> },
    verify: { title: tr("新会话验证与工具", "Session Verification & Tools"), icon: <CheckCircleIcon /> },
    clients: { title: tr("客户端矩阵", "Host Matrix"), icon: <LaptopIcon /> },
    import: { title: tr("批量导入技能与文档", "Bulk Import Skills & Docs"), icon: <FileImportIcon /> },
    help: { title: tr("常见问题", "Troubleshooting"), icon: <HelpCircleIcon /> },
  };
}

type ChapterId = keyof ReturnType<typeof getChapters>;

function Chapter(props: { id: ChapterId; children: ReactNode }) {
  const chapter = getChapters()[props.id];
  return (
    <section className="ck-panel ck-guide-block" id={props.id} tabIndex={-1}>
      <h2>{chapter.icon}{chapter.title}</h2>
      {props.children}
    </section>
  );
}

function Contents() {
  const [active, setActive] = useState("start");
  const chapters = getChapters();
  useEffect(() => {
    const main = document.querySelector(".ck-main");
    if (!main) return;
    const nodes = main.querySelectorAll<HTMLElement>(".ck-guide-block");
    const track = () => {
      const top = main.getBoundingClientRect().top + 110;
      let current = "start";
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= top) current = node.id;
      }
      setActive(main.scrollHeight - main.scrollTop <= main.clientHeight + 1 ? "help" : current);
    };
    const fragment = location.hash.slice(1);
    const frame = requestAnimationFrame(() => {
      if (Object.hasOwn(chapters, fragment)) document.getElementById(fragment)?.scrollIntoView();
      track();
    });
    main.addEventListener("scroll", track, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      main.removeEventListener("scroll", track);
    };
  }, []);
  return (
    <nav className="ck-contents" aria-label={tr("本页目录", "On this page")}>
      <strong>{tr("本页目录", "On this page")}</strong>
      {Object.entries(chapters).map(([id, chapter]) => <a key={id} href={`#${id}`} aria-current={active === id ? "location" : undefined}>
        {chapter.icon}{chapter.title}
      </a>)}
    </nav>
  );
}

export function GuidePage() {
  const app = useApp();
  const navigate = useNavigate();
  const member = findMembership(app.verification!, app.currentTeam);
  const [agentName, setAgentName] = useState("my-agent");
  const [host, setHost] = useState("claude-code");
  const [downloadable, setDownloadable] = useState<boolean | null>(null);
  const hubUrl = location.origin;
  const valid = isValidSlug(agentName.trim());
  const ready = !!member && valid;
  const state = useAsync(async (signal) => {
    const response = await fetch("/panel/hosts.json", { signal });
    if (!response.ok) throw new Error(`hosts.json HTTP ${response.status}`);
    return (await response.json()) as HostBundle;
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/dl/ck.tgz", { method: "HEAD", signal: controller.signal })
      .then((response) => setDownloadable(response.ok))
      .catch(() => { if (!controller.signal.aborted) setDownloadable(false); });
    return () => controller.abort();
  }, []);
  const cards = state.data ? buildGuide(state.data, {
    hubUrl, team: member?.team ?? "", agentName: valid ? agentName.trim() : "",
  }) : [];
  const selected = cards.find((card) => card.host === host);
  const go = (name: "assets" | "reviews" | "agents") => navigate(buildPath({ name, query: { team: member?.team } }));

  return (
    <>
      <PageHeader title={tr("使用指南", "User Guide")} description={tr("先在面板管理知识，再接入客户端，验证新会话能否使用已绑定的内容。", "Curate knowledge in the console, wire up your coding host, and verify live recall in a fresh session.")}
        actions={member && <Button theme="primary" icon={<AddIcon />} onClick={() => navigate(buildPath({ name: "assets", query: { team: member.team, new: "1" } }))}>{tr("新建私有约定", "New Private Memory")}</Button>} />
      <div className="ck-guide">
        <Contents />
        <article>
          <Chapter id="start">
            {!member && <div className="ck-notice"><InfoCircleIcon />{tr("请先选择已加入的团队。没有团队时，请联系管理员添加你的账号。", "Select a joined team first. Ask an admin to invite your account if you haven't joined any team.")}</div>}
            <ol className="ck-steps">
              <Step title={tr("新建一条私有约定", "Create a private memory")} action={tr("资产库", "Assets")} onClick={() => go("assets")}>
                {tr("在「新建资产」中选择记忆，写下标题和正文。例如「发版前先核对变更记录」。保存后仅自己可读。", "Under 'New Asset', select Memory and write a clear title and body (e.g., 'Verify changelog before release'). Saved assets start private.")}
              </Step>
              <Step title={tr("按需共享给团队", "Share with your team")} action={tr("审批", "Reviews")} onClick={() => go("reviews")}>
                {tr("在资产详情的「共享」中选择团队，按提示提交。若需审批，管理员核对正文后处理。被退回时，打开申请并点「返回资产修改」。", "Open the asset detail drawer and promote visibility to Team. If review gates are enabled, a Team Admin approves or returns the request.")}
              </Step>
              <Step title={tr("绑定 Agent 并查看预览", "Bind Agent & preview budget")} action={tr("Agent 配装", "Agent Loadout")} onClick={() => go("agents")}>
                {tr("共享不会自动绑定。由 Agent 所有者或团队管理员点「选择 Agent」，依次选择「加入」「保存配装」。在预算预览中核对版本和提供方式。", "Pin key memories or skills to an Agent, or let Auto-Loadout schedule high-salience items dynamically. Check exact token/char delivery in the live preview.")}
              </Step>
              <Step title={tr("在客户端开新会话", "Verify in a fresh client session")} action={tr("验证方法", "Verify")} onClick={() => { location.hash = "verify"; }}>
                {tr("首次使用请先完成客户端接入。面板预览只显示服务端解析结果，实际会话还需核对来源和回答。", "Complete client setup once, open a new session, and verify both loadout provenance and grounded recall.")}
              </Step>
            </ol>
          </Chapter>
          <Chapter id="setup">
            <p>{tr("选择客户端，填写自己的 Agent 名称。这里只生成示例命令，不会修改配置。", "Pick your coding client and enter an Agent slug. This generator previews commands without modifying local files.")}</p>
            <div className="ck-guide-fields">
              <label className="ck-field"><span className="ck-field-label">{tr("客户端", "Client Host")}</span>
                <HostPicker value={host} onChange={setHost} />
              </label>
              <label className="ck-field"><span className="ck-field-label">{tr("Agent 名称", "Agent Slug")}</span>
                <Input value={agentName} onChange={setAgentName} placeholder="my-agent" maxlength={64} />
              </label>
            </div>
            {!valid && <p className="ck-error-strong" role="alert">{tr("请填写 1 至 64 位小写字母、数字或连字符，不能以连字符开头。", "Use 1–64 lowercase letters, digits, or hyphens (cannot start with a hyphen).")}</p>}
            {!member && <p className="ck-feedback">{tr("选择已加入的团队后，才能生成对应的接入命令。", "Join and select a team first to generate personalized setup commands.")}</p>}
            <h3>{tr("1. 安装命令行工具", "1. Install the ck CLI")}</h3>
            {downloadable === null ? <LoadingState text={tr("检查安装包…", "Checking CLI bundle…")} /> : downloadable ? (
              <Code text={`npm install -g ${hubUrl}/dl/ck.tgz`} />
            ) : <>
              <p>{tr("当前服务未提供安装包。可向管理员获取，或在源码根目录构建工具，再用 ", "CLI bundle not published on /dl/ck.tgz yet. Build from source and substitute ")}<code>node packages/cli/lib/bin.js</code>{tr(" 替代示例中的 ", " for ")}<code>ck</code>.</p>
              <Code text="pnpm --filter @cinlan/knowledge-cli... build" />
            </>}
            <h3>{tr("2. 登录当前服务", "2. Authenticate with Hub")}</h3>
            <p>{tr("在", "Issue a personal key under ")}<button type="button" className="ck-inline-link" onClick={() => navigate("/panel/access")}>{tr("访问控制", "Access Control")}</button>{tr("创建个人密钥。执行命令后按提示输入，不要把密钥写进命令或仓库。", ". Run the command below and paste the key when prompted — never hardcode keys in git.")}</p>
            <Code text={`ck login --hub ${hubUrl}`} />
            <h3>{tr("3. 预览并写入配置", "3. Preview & Write Host Config")}</h3>
            {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.loading ? <LoadingState /> :
              ready && selected?.setupCommand ? <>
                <Code text={selected.setupCommand} />
                <p>{tr("核对团队、Agent 和写入路径后，在命令末尾加 ", "Verify the previewed diff, then append ")}<code>--write</code>{tr(" 再运行。随后检查连接。", " to apply and run doctor:")}</p>
                <Code text={`ck doctor --host ${host}`} />
              </> : <p>{tr("请核对团队、Agent 名称和客户端是否已适配。", "Verify your active team, Agent slug, and selected host.")}</p>}
          </Chapter>
          <Chapter id="auto">
            <p>{tr("仅挂载 MCP 工具时，大模型在觉得“大概记得”时可能跳过主动检索。配合以下轻量钩子与本地监听器，可实现", "With MCP tools alone, models sometimes skip searching when they feel confident. Wire these fail-open hooks and local session watcher for ")}<strong>{tr("问前主动编译（铁律 + 活页 + 决策树 + 盲区假设）+ 会话后全自动自进化闭环", "pre-prompt active context compilation + end-of-session self-evolution")}</strong>{tr("（全部 fail-open 永不阻断会话）：", ":")}</p>
            {member && valid ? <>
              <h3>{tr("1. 每轮提问前主动编译上下文（推荐）", "1. Pre-Prompt Active Context Compilation (Recommended)")}</h3>
              <p>{tr("在支持 ", "In hosts supporting ")}<code>UserPromptSubmit</code>{tr(" 的宿主（Claude Code / Gemini CLI / Codex / Hermes）中接入以下命令。你一发问，系统会优先调用 ", " (Claude Code / Gemini CLI / Codex / Hermes), wire the hook below to call ")}<code>context/compile</code>{tr("（旧版 Hub 自动降级检索），在 2 秒内静默注入匹配的铁律、常驻活页面、带实证胜率的策略决策模型与后台推演假设：", " (auto-falling back to search on older hubs), injecting directives, Living Pages, decision models with win-rates, and open hypotheses within 2s:")}</p>
              <Code text={`ck hook prompt-recall --host ${host} --agent ${member.team}/${agentName.trim()}`} />
              <p>{tr("Claude Code ", "Example Claude Code ")}<code>~/.claude/settings.json</code>{tr(" 钩子片段示例：", " hook snippet:")}</p>
              <Code snippet text={JSON.stringify({
                hooks: {
                  UserPromptSubmit: [{
                    matcher: "",
                    hooks: [{
                      type: "command",
                      command: `ck hook prompt-recall --host claude-code --agent ${member.team}/${agentName.trim()}`,
                      timeout: 5,
                    }],
                  }],
                  SessionEnd: [{
                    matcher: "",
                    hooks: [{
                      type: "command",
                      command: `ck hook session-end --host claude-code --agent ${member.team}/${agentName.trim()}`,
                      timeout: 15,
                    }],
                  }],
                },
              }, null, 2)} />
              <h3>{tr("2. 会话结束单次全自动自进化沉淀", "2. End-of-Session Autonomous Extraction")}</h3>
              <p>{tr("单次调用 ", "Calls ")}<code>session/extract</code>{tr(" 同时完成四件事：提炼个人收件箱草稿、自动沉淀私有推理轨迹并更新策略胜率、对引用记忆写入隐式效用反馈、自动核验开放假设（全私有隔离，不经审批绝不外泄）：", " in one pass to extract private Inbox drafts, record a private reasoning trajectory (evolving strategy win-rates), submit implicit utility feedback, and verify open hypotheses:")}</p>
              <Code text={`ck hook session-end --host ${host} --agent ${member.team}/${agentName.trim()}`} />
              <h3>{tr("3. 纯 MCP 宿主本地会话监听器（Windsurf / Cursor / Antigravity 等）", "3. Local Session Watcher for Pure-MCP Hosts (Windsurf / Cursor / Antigravity)")}</h3>
              <p>{tr("对于不支持 ", "For hosts without native ")}<code>SessionEnd</code>{tr(" 钩子的宿主，可按需或后台运行 ", " hooks, run ")}<code>ck watch</code>{tr(" 自动扫描本机已结束的会话日志并去重同步至自进化引擎（支持 ", " to discover settled local session transcripts and ingest them deduplicated into the evolution engine (use ")}<code>--dir</code>{tr(" 指定自定义目录，先加 ", " for custom folders or ")}<code>--dry-run</code>{tr(" 预览）：", " to preview):")}</p>
              <Code text={`ck watch --team ${member.team} --once --dry-run`} />
              <Code text={`ck watch --team ${member.team} --interval 60`} />
            </> : <p>{tr("请在上方", "Confirm your team and Agent slug under ")}<a href="#setup">{tr("客户端接入指南", "Client Setup")}</a>{tr("确认团队和 Agent 名称后复制专属命令。", " above to generate commands.")}</p>}
          </Chapter>
          <Chapter id="verify">
            <p>{tr("重新打开客户端并新建会话。先让客户端调用 ", "Restart your client and open a fresh session. Ask the agent to call ")}<code>knowledge_status</code>{tr("，核对团队、Agent、密钥作用域（受限密钥会标明 ", " to verify team, Agent, active key scopes (")}<code>access_mode</code>{tr("）与 ", "), and ")}<code>loadout.sources</code>{tr(" 中的资产 ID、版本及投递模式。", " asset IDs, versions, and delivery modes.")}</p>
            <p>{tr("再用一个没有透露答案的问题验证。例如针对第一步的约定，可以问：", "Then test with a question that does not give away the answer, for example:")}</p>
            <Code text={tr("按团队约定，发版前我应该先做什么？请给出依据的知识标题和版本。", "According to our team conventions, what should I check before releasing? Cite the memory title and version.")} />
            <h3>{tr("18 个核心 MCP 工具速查", "18 Core MCP Tools Reference")}</h3>
            <dl className="ck-answers">
              <dt>{tr("检索与溯源问答 (4)", "Retrieval & Reflect QA (4)")}</dt><dd><code>knowledge_search</code>{tr("（四路混合检索，支持 ", " (4-way hybrid recall with ")}<code>soft_or</code>{tr("、实体与图谱替代提醒）、", ", entities & supersession alerts), ")}<code>knowledge_open</code>{tr("（按 ID 读全文）、", " (read full body & files), ")}<code>knowledge_ask</code>{tr("（支持 ", " (cited multi-step Agentic Reflect with ")}<code>budget=low|medium|high</code>{tr(" 的多步反思问答）、", "), ")}<code>knowledge_history</code>{tr("（查历史版本）。", " (version history).")}</dd>
              <dt>{tr("写入、沉淀与反馈 (5)", "Capture & Feedback (5)")}</dt><dd><code>knowledge_save</code>{tr("（写入私有记忆）、", " (save private memory), ")}<code>knowledge_share</code>{tr("（申请团队共享）、", " (promote to team), ")}<code>knowledge_session_report</code>{tr("（提交多条草稿）、", " (batch session drafts), ")}<code>knowledge_extract</code>{tr("（从原始对话自动提炼草稿+轨迹+反馈+假设核验）、", " (one-pass draft, trajectory, feedback & hypothesis extraction), ")}<code>knowledge_feedback</code>{tr("（标注有用/过时/有误驱动自进化）。", " (helpful/outdated/wrong salience feedback).")}</dd>
              <dt>{tr("图谱、治理与自检 (4)", "Graph, Governance & Status (4)")}</dt><dd><code>knowledge_link</code>{tr("（建立/查询/删除知识图谱关联）、", " (manage semantic graph edges), ")}<code>knowledge_forget</code> / <code>knowledge_restore</code>{tr("（归档与恢复）、", " (archive & restore), ")}<code>knowledge_status</code>{tr("（核对连接、配装与密钥权限）。", " (connectivity, loadout & key scope diagnostics).")}</dd>
              <dt>{tr("认知大脑与自主思考 (5)", "Cognitive Brain & Autonomous Thinking (5)")}</dt><dd><code>knowledge_compile_context</code>{tr("（按任务动态编译铁律+活页+策略模型+盲区假设+召回）、", " (compile directives + living pages + decision models + hypotheses + recall), ")}<code>knowledge_pages</code>{tr("（读写与刷新常驻活页面）、", " (list/refresh Living Pages), ")}<code>knowledge_record_trajectory</code>{tr("（沉淀推理轨迹并实时校准策略胜率）、", " (record reasoning trajectories & evolve strategy win-rates), ")}<code>knowledge_hypotheses</code>{tr("（查看决策树与假设、", " (list decisions/hypotheses, ")}<code>claim</code>{tr(" 认领隔离验真、", " for verification lease, ")}<code>resolve</code>{tr(" 实证转正或证伪）、", " to validate/reject), ")}<code>knowledge_dream</code>{tr("（触发个人私有或团队后台自主推演）。", " (trigger personal or team Dream cycle).")}</dd>
            </dl>
            <div className="ck-notice"><InfoCircleIcon /><span>{tr("来源只证明条目进入了当前配装。「仅目录」需要按需打开，模型是否正确使用知识要核对实际回答。", "Loadout provenance confirms delivery mode. Catalog items are opened on demand via knowledge_open.")}</span></div>
          </Chapter>
          <Chapter id="clients">
            <p>{tr("展开查看对应的命令和配置片段。模板来自客户端声明，使用前请替换路径和占位值。", "Expand any host card below for tailored setup commands and configuration snippets.")}</p>
            {state.loading && <LoadingState />}
            {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
            {groupGuide(cards).map((group) => <div key={group.group}>
              {group.cards.map((card) => <HostCard key={card.host} card={card} ready={ready} />)}
            </div>)}
          </Chapter>
          <Chapter id="import">
            {member ? <>
              <h3>{tr("1. 批量导入本地 Markdown 文档 / Wiki 知识库", "1. Bulk Import Markdown Docs / Wiki Vaults")}</h3>
              <p>{tr("递归扫描目录中的 ", "Recursively scans ")}<code>.md</code>{tr(" 文件（自动跳过 ", " files (skipping ")}<code>node_modules</code>, <code>.git</code>, <code>.obsidian</code>{tr("），解析 YAML Frontmatter 的标题、摘要、标签与分层，幂等同步至团队 ", "), parses YAML Frontmatter, and syncs idempotently to team ")}<code>{member.team}</code>:</p>
              <Code text={`ck import --docs ./docs --team ${member.team} --type wiki --dry-run`} />
              <p>{tr("确认清单后去掉 ", "Remove ")}<code>--dry-run</code>{tr(" 执行写入；加 ", " to execute; add ")}<code>--share</code>{tr(" 直接提升为团队可见，后续修订加 ", " to share with team, and ")}<code>--update</code>{tr(" 更新版本：", " for new revisions:")}</p>
              <Code text={`ck import --docs ./docs --team ${member.team} --type wiki --tags runbook --share --update`} />
              <h3>{tr("2. 批量导入技能包目录或客户端技能（SKILL.md）", "2. Bulk Import Skill Directories or Host Skills (SKILL.md)")}</h3>
              <p>{tr("递归导入任意本地技能库目录（含附属脚本与参考资料）：", "Recursively import any local skill bundle tree (preserving attached scripts and reference files):")}</p>
              <Code text={`ck import --skills ./skills --team ${member.team} --share --yes`} />
              {selected?.setupCommand ? <>
                <p>{tr(`或导入 ${selected.title} 的本机技能到团队 ${member.team}：`, `Or import local skills from ${selected.title} into team ${member.team}:`)}</p>
                <Code text={`ck import --source ${host} --team ${member.team}`} />
              </> : null}
            </> : <p>{tr("请先选择已加入的团队。", "Please select a joined team first.")}</p>}
          </Chapter>
          <Chapter id="help">
            <dl className="ck-answers">
              <dt>{tr("连不上服务", "Cannot connect to Hub")}</dt><dd>{tr("运行 ", "Run ")}<code>ck doctor</code>{tr("，确认登录地址与当前浏览器地址一致。", " and verify the configured Hub URL matches your browser origin.")}</dd>
              <dt>{tr("登录失效或 401", "401 Unauthorized")}</dt><dd>{tr("检查用户和密钥状态。密钥被吊销时，重新签发并登录。账号被禁用时请联系系统管理员。", "Check key expiration/revocation status under Access Control, or issue a new key and run ck login.")}</dd>
              <dt>{tr("请求过于频繁", "429 Rate Limited")}</dt><dd>{tr("遇到 ", "On ")}<code>RATE_LIMITED</code>{tr(" 时，按响应的 ", ", wait for the ")}<code>Retry-After</code>{tr(" 等待后再试。", " window before retrying.")}</dd>
              <dt>{tr("配装里很多条显示「被跳过 · 预算不足」", "Many loadout items show 'Skipped · Over budget'")}</dt><dd>{tr("手工绑定的条目优先级永久高于自动调度，若手工绑定过多会吃光 12,000 字符启动预算。前往「Agent 配装 → 详情」点击「释放手工槽位交由自动托管」，或在预览里开启「分层摘要压缩」，即可把核心条目留在首屏、其余转为目录按需打开（被跳过的条目仍可随时被 ", "Manual bindings take priority over Auto-Loadout and can exhaust the 12,000-char startup budget. Open Agent Loadout → Detail and click 'Release manual slots to Auto-Loadout', or enable Tiered Compaction. Skipped items remain searchable via ")}<code>knowledge_search</code>{tr(" 搜到）。", ".")}</dd>
              <dt>{tr("语义检索漏掉跨语言或长问句记忆", "Cross-lingual or natural-language queries miss memories")}</dt><dd>{tr("系统管理员可在「模型与自进化 → 模型与向量 → 语义向量脑配置」切换为 OpenAI 兼容神经网络向量模型（如 ", "Under Models & Evolution → Models & Vectors → Semantic Vector Brain, switch to an OpenAI-compatible neural embedding model (e.g., ")}<code>baai/bge-m3</code>{tr(" 1024d），点「测试并探测维度 → 保存向量配置」后等待几秒自动重算全库向量即可。", " 1024d), click 'Test & Probe Dimensions', and save to auto-backfill vectors.")}</dd>
              <dt>{tr("新会话没主动查历史方案", "New sessions don't recall past solutions automatically")}</dt><dd>{tr("运行 ", "Run ")}<code>ck doctor --host {host}</code>{tr(" 检查 MCP 与启动钩子，并参照", " and configure the ")}<a href="#auto">{tr("零督促自动回忆", "Zero-Prompt Auto-Recall")}</a> <code>UserPromptSubmit</code>{tr(" 钩子，让模型每轮回答前自动带入相关方案、策略树与假设。", " hook so relevant context, decision models, and hypotheses are injected before every turn.")}</dd>
              <dt>{tr("自进化大脑哪些自动跑、哪些需要人工确认？", "What runs autonomously vs what requires human sign-off?")}</dt><dd>{tr("全自动运行：6 小时周期自进化（带实证/复现草稿自动转正为私有、陈旧/高度重复草稿归档、私有被替代旧条超 7 天归档、跨天复用隐式效用反馈、连续低胜率策略树自然淘汰、自动工作记忆配装）+ 12 小时 7 阶段睡眠整理（归类、心智模型、向量、语义连边、活页刷新、团队/私有隔离 Dreaming 与经验→技能蒸馏）。需人工确认的仅两处：把私有记忆提升为「团队共享」走审批门，以及拍板高风险假设的验证转正。", "Autonomous: 6h evolution ticks (auto-adopt evidenced drafts privately, archive stale/duplicate drafts, archive superseded private items >7d, implicit reuse feedback, failing strategy pruning, auto-loadout) + 12h 7-phase sleep consolidation (auto-tag, reflect, embed, semantic links, Living Pages, isolated personal/team dreaming, skill distillation). Human sign-off is only required when promoting private knowledge to team-wide visibility or confirming sensitive hypothesis promotions.")}</dd>
            </dl>
          </Chapter>
        </article>
      </div>
    </>
  );
}

function Step(props: { title: string; action: string; onClick(): void; children: ReactNode }) {
  return <li>
    <div><h3>{props.title}</h3><p>{props.children}</p></div>
    <button type="button" className="ck-open" onClick={props.onClick}>{props.action}<ArrowRightIcon /></button>
  </li>;
}

function Code(props: { text: string; snippet?: boolean }) {
  return <div className="ck-code-row">
    <pre className="ck-code">{props.text}</pre>
    <CopyButton text={props.text} label={props.snippet ? tr("复制片段", "Copy snippet") : tr("复制", "Copy")} />
  </div>;
}

function HostCard({ card, ready }: { card: GuideCard; ready: boolean }) {
  return (
    <details className="ck-host-card">
      <summary><span className="ck-host-title">{card.title}</span>
        <Tag variant="light">{card.setupCommand ? tr("命令行接入", "CLI Setup") : tr("手动配置", "Manual Config")}</Tag><ChevronDownIcon />
      </summary>
      <div className="ck-host-body">
        {card.notes.map((note) => <p key={note}>{note}</p>)}
        {!ready ? <p>{tr("请先在", "Confirm your team and Agent slug under ")}<a href="#setup">{tr("接入指南", "Client Setup")}</a>{tr("中核对团队和 Agent 名称。", " first.")}</p> : <>
          {card.setupCommand && <Code text={card.setupCommand} />}
          {card.snippets.map((snippet) => <div key={snippet.file} className="ck-snippet">
            <strong>{snippet.file}</strong><p>{snippet.target}</p>
            {snippet.comment && <pre className="ck-comment">{snippet.comment}</pre>}
            <Code text={snippet.content} snippet />
          </div>)}
        </>}
      </div>
    </details>
  );
}
