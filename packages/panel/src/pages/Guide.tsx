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

const CHAPTERS = {
  start: { title: "从私有知识到 Agent", icon: <BookOpenIcon /> },
  setup: { title: "客户端接入指南", icon: <TerminalIcon /> },
  auto: { title: "零督促自动回忆", icon: <TerminalIcon /> },
  verify: { title: "新会话验证与工具", icon: <CheckCircleIcon /> },
  clients: { title: "客户端矩阵", icon: <LaptopIcon /> },
  import: { title: "批量导入技能与文档", icon: <FileImportIcon /> },
  help: { title: "常见问题", icon: <HelpCircleIcon /> },
};

function Chapter(props: { id: keyof typeof CHAPTERS; children: ReactNode }) {
  const chapter = CHAPTERS[props.id];
  return (
    <section className="ck-panel ck-guide-block" id={props.id} tabIndex={-1}>
      <h2>{chapter.icon}{chapter.title}</h2>
      {props.children}
    </section>
  );
}

function Contents() {
  const [active, setActive] = useState("start");
  useEffect(() => {
    const main = document.querySelector(".ck-main");
    if (!main) return;
    const chapters = main.querySelectorAll<HTMLElement>(".ck-guide-block");
    const track = () => {
      const top = main.getBoundingClientRect().top + 110;
      let current = "start";
      for (const chapter of chapters) {
        if (chapter.getBoundingClientRect().top <= top) current = chapter.id;
      }
      setActive(main.scrollHeight - main.scrollTop <= main.clientHeight + 1 ? "help" : current);
    };
    const fragment = location.hash.slice(1);
    const frame = requestAnimationFrame(() => {
      if (Object.hasOwn(CHAPTERS, fragment)) document.getElementById(fragment)?.scrollIntoView();
      track();
    });
    main.addEventListener("scroll", track, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      main.removeEventListener("scroll", track);
    };
  }, []);
  return (
    <nav className="ck-contents" aria-label="本页目录">
      <strong>本页目录</strong>
      {Object.entries(CHAPTERS).map(([id, chapter]) => <a key={id} href={`#${id}`} aria-current={active === id ? "location" : undefined}>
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
      <PageHeader title="使用指南" description="先在面板管理知识，再接入客户端，验证新会话能否使用已绑定的内容。"
        actions={member && <Button theme="primary" icon={<AddIcon />} onClick={() => navigate(buildPath({ name: "assets", query: { team: member.team, new: "1" } }))}>新建私有约定</Button>} />
      <div className="ck-guide">
        <Contents />
        <article>
          <Chapter id="start">
            {!member && <div className="ck-notice"><InfoCircleIcon />请先选择已加入的团队。没有团队时，请联系管理员添加你的账号。</div>}
            <ol className="ck-steps">
              <Step title="新建一条私有约定" action="资产库" onClick={() => go("assets")}>
                在「新建资产」中选择记忆，写下标题和正文。例如「发版前先核对变更记录」。保存后仅自己可读。
              </Step>
              <Step title="按需共享给团队" action="审批" onClick={() => go("reviews")}>
                在资产详情的「共享」中选择团队，按提示提交。若需审批，管理员核对正文后处理。被退回时，打开申请并点「返回资产修改」。
              </Step>
              <Step title="绑定 Agent 并查看预览" action="Agent 配装" onClick={() => go("agents")}>
                共享不会自动绑定。由 Agent 所有者或团队管理员点「选择 Agent」，依次选择「加入」「保存配装」。在预算预览中核对版本和提供方式。
              </Step>
              <Step title="在客户端开新会话" action="验证方法" onClick={() => { location.hash = "verify"; }}>
                首次使用请先完成客户端接入。面板预览只显示服务端解析结果，实际会话还需核对来源和回答。
              </Step>
            </ol>
          </Chapter>
          <Chapter id="setup">
            <p>选择客户端，填写自己的 Agent 名称。这里只生成示例命令，不会修改配置。</p>
            <div className="ck-guide-fields">
              <label className="ck-field"><span className="ck-field-label">客户端</span>
                <HostPicker value={host} onChange={setHost} />
              </label>
              <label className="ck-field"><span className="ck-field-label">Agent 名称</span>
                <Input value={agentName} onChange={setAgentName} placeholder="my-agent" maxlength={64} />
              </label>
            </div>
            {!valid && <p className="ck-error-strong" role="alert">请填写 1 至 64 位小写字母、数字或连字符，不能以连字符开头。</p>}
            {!member && <p className="ck-feedback">选择已加入的团队后，才能生成对应的接入命令。</p>}
            <h3>1. 安装命令行工具</h3>
            {downloadable === null ? <LoadingState text="检查安装包…" /> : downloadable ? (
              <Code text={`npm install -g ${hubUrl}/dl/ck.tgz`} />
            ) : <>
              <p>当前服务未提供安装包。可向管理员获取，或在源码根目录构建工具，再用 <code>node packages/cli/lib/bin.js</code> 替代示例中的 <code>ck</code>。</p>
              <Code text="pnpm --filter @cinlan/knowledge-cli... build" />
            </>}
            <h3>2. 登录当前服务</h3>
            <p>在<button type="button" className="ck-inline-link" onClick={() => navigate("/panel/access")}>访问控制</button>创建个人密钥。执行命令后按提示输入，不要把密钥写进命令或仓库。</p>
            <Code text={`ck login --hub ${hubUrl}`} />
            <h3>3. 预览并写入配置</h3>
            {state.error ? <ErrorBlock error={state.error} onRetry={state.reload} /> : state.loading ? <LoadingState /> :
              ready && selected?.setupCommand ? <>
                <Code text={selected.setupCommand} />
                <p>核对团队、Agent 和写入路径后，在命令末尾加 <code>--write</code> 再运行。随后检查连接。</p>
                <Code text={`ck doctor --host ${host}`} />
              </> : <p>请核对团队、Agent 名称和客户端是否已适配。</p>}
          </Chapter>
          <Chapter id="auto">
            <p>仅挂载 MCP 工具时，大模型在觉得“大概记得”时可能跳过主动检索。配合以下两个轻量钩子，可实现<strong>每次发问自动回忆相关方案 + 会话结束自动沉淀草稿</strong>（全部 fail-open 永不阻断会话）：</p>
            {member && valid ? <>
              <h3>1. 每轮提问前自动回忆（推荐）</h3>
              <p>在支持 <code>UserPromptSubmit</code> 的宿主（Claude Code / Gemini CLI / Codex / Hermes）中接入以下命令。你一发问，系统会在 1.5 秒内自动检索高相关历史方案并静默贴入上下文：</p>
              <Code text={`ck hook prompt-recall --host ${host} --agent ${member.team}/${agentName.trim()}`} />
              <p>Claude Code <code>~/.claude/settings.json</code> 钩子片段示例：</p>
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
              <h3>2. 会话结束零感知沉淀</h3>
              <p>自动从本轮对话记录提炼有价值的踩坑、约束与结论，落入个人收件箱草稿（不经审批绝不外泄）：</p>
              <Code text={`ck hook session-end --host ${host} --agent ${member.team}/${agentName.trim()}`} />
            </> : <p>请在上方<a href="#setup">客户端接入指南</a>确认团队和 Agent 名称后复制专属命令。</p>}
          </Chapter>
          <Chapter id="verify">
            <p>重新打开客户端并新建会话。先让客户端调用 <code>knowledge_status</code>，核对团队、Agent、密钥作用域（受限密钥会标明 <code>access_mode</code>）与 <code>loadout.sources</code> 中的资产 ID、版本及投递模式。</p>
            <p>再用一个没有透露答案的问题验证。例如针对第一步的约定，可以问：</p>
            <Code text="按团队约定，发版前我应该先做什么？请给出依据的知识标题和版本。" />
            <h3>13 个核心 MCP 工具速查</h3>
            <dl className="ck-answers">
              <dt>检索与溯源问答</dt><dd><code>knowledge_search</code>（混合语义+词法检索，支持 <code>soft_or</code> 与图谱替代提醒）、<code>knowledge_open</code>（按 ID 读全文）、<code>knowledge_ask</code>（RAG 溯源综合问答）、<code>knowledge_history</code>（查历史版本）。</dd>
              <dt>写入、沉淀与反馈</dt><dd><code>knowledge_save</code>（写入私有记忆）、<code>knowledge_share</code>（申请团队共享）、<code>knowledge_session_report</code>（提交多条草稿）、<code>knowledge_extract</code>（从原始对话自动提炼草稿）、<code>knowledge_feedback</code>（标注有用/过时/有误驱动自进化）。</dd>
              <dt>图谱、治理与自检</dt><dd><code>knowledge_link</code>（建立/查询/删除知识图谱关联）、<code>knowledge_forget</code> / <code>knowledge_restore</code>（归档与恢复）、<code>knowledge_status</code>（核对连接、配装与密钥权限）。</dd>
            </dl>
            <div className="ck-notice"><InfoCircleIcon /><span>来源只证明条目进入了当前配装。「仅目录」需要按需打开，模型是否正确使用知识要核对实际回答。</span></div>
          </Chapter>
          <Chapter id="clients">
            <p>展开查看对应的命令和配置片段。模板来自客户端声明，使用前请替换路径和占位值。</p>
            {state.loading && <LoadingState />}
            {state.error && <ErrorBlock error={state.error} onRetry={state.reload} />}
            {groupGuide(cards).map((group) => <div key={group.group}>
              {group.cards.map((card) => <HostCard key={card.host} card={card} ready={ready} />)}
            </div>)}
          </Chapter>
          <Chapter id="import">
            {member ? <>
              <h3>1. 批量导入本地 Markdown 文档 / Obsidian 笔记</h3>
              <p>递归扫描目录中的 <code>.md</code> 文件（自动跳过 <code>node_modules</code>、<code>.git</code>、<code>.obsidian</code>），解析 YAML Frontmatter 的标题、摘要、标签与分层，幂等同步至团队 <code>{member.team}</code>：</p>
              <Code text={`ck import --docs ./docs --team ${member.team} --type memory --dry-run`} />
              <p>确认清单后去掉 <code>--dry-run</code> 执行写入；文档后续修订需要更新现行版本时加 <code>--update</code>：</p>
              <Code text={`ck import --docs ./docs --team ${member.team} --type wiki --tags runbook --update`} />
              <h3>2. 导入客户端本机技能（SKILL.md）</h3>
              {selected?.setupCommand ? <>
                <p>导入 {selected.title} 的本机技能到团队 {member.team}，生成自己的私有资产：</p>
                <Code text={`ck import --source ${host} --team ${member.team}`} />
                <p>同名同内容会跳过。遇到同名不同内容的冲突，确认要生成新版本后再加 <code>--update</code>。</p>
              </> : <p>请在<a href="#setup">客户端接入指南</a>中选择已适配的客户端以查看技能导入命令。</p>}
            </> : <p>请先选择已加入的团队。</p>}
          </Chapter>
          <Chapter id="help">
            <dl className="ck-answers">
              <dt>连不上服务</dt><dd>运行 <code>ck doctor</code>，确认登录地址与当前浏览器地址一致。</dd>
              <dt>登录失效或 401</dt><dd>检查用户和密钥状态。密钥被吊销时，重新签发并登录。账号被禁用时请联系系统管理员。</dd>
              <dt>请求过于频繁</dt><dd>遇到 <code>RATE_LIMITED</code> 时，按响应的 <code>Retry-After</code> 等待后再试。</dd>
              <dt>配装里很多条显示「被跳过 · 预算不足」</dt><dd>手工绑定的条目优先级永久高于自动调度，若手工绑定过多会吃光 12,000 字符启动预算。前往「Agent 配装 → 详情」点击「释放手工槽位交由自动托管」，或在预览里开启「分层摘要压缩」，即可把核心条目留在首屏、其余转为目录按需打开（被跳过的条目仍可随时被 <code>knowledge_search</code> 搜到）。</dd>
              <dt>语义检索漏掉跨语言或长问句记忆</dt><dd>系统管理员可在「自进化与模型 → 语义向量脑配置」切换为 OpenAI 兼容神经网络向量模型（如 <code>baai/bge-m3</code> 1024d），点「测试并探测维度 → 保存向量配置」后等待几秒自动重算全库向量即可。</dd>
              <dt>新会话没主动查历史方案</dt><dd>运行 <code>ck doctor --host {host}</code> 检查 MCP 与启动钩子，并参照<a href="#auto">零督促自动回忆</a>配置 <code>UserPromptSubmit</code> 钩子，让模型每轮回答前自动带入相关方案。</dd>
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
    <CopyButton text={props.text} label={props.snippet ? "复制片段" : "复制"} />
  </div>;
}

function HostCard({ card, ready }: { card: GuideCard; ready: boolean }) {
  return (
    <details className="ck-host-card">
      <summary><span className="ck-host-title">{card.title}</span>
        <Tag variant="light">{card.setupCommand ? "命令行接入" : "手动配置"}</Tag><ChevronDownIcon />
      </summary>
      <div className="ck-host-body">
        {card.notes.map((note) => <p key={note}>{note}</p>)}
        {!ready ? <p>请先在<a href="#setup">接入指南</a>中核对团队和 Agent 名称。</p> : <>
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
