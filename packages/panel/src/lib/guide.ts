/**
 * /guide 客户端矩阵（panel-design.md §5）。
 * 宿主声明与模板由构建脚本打成本一份 JSON（PD-3 A）；这里只做分组与占位符替换，
 * 片段内容与 agents/<host>/templates/ 同源，不改写、不手抄。
 */

export interface TemplateFile {
  file: string;
  content: string;
}

export interface HostDeclaration {
  name: string;
  title: string;
  mcp: { file: string; format: "json" | "yaml" | "toml"; key: string; insert: boolean; plugin?: string };
  hook: { file: string; format: "json" | "yaml" | "toml"; key: string; matcher?: string; output?: string } | null;
  instructions: "full" | "brief" | "tool";
  skill_dir: string;
  rules_file?: string;
}

export interface HostBundle {
  hosts: { name: string; title: string; declaration: HostDeclaration; templates: TemplateFile[] }[];
}

export type GuideGroup = "ready" | "building" | "research";

export interface Snippet {
  file: string;
  /** 落点描述，如「~/.claude.json → mcpServers.ck」。 */
  target: string;
  language: "json" | "yaml" | "toml" | "text";
  /** 模板自带的说明（JSON `_comment` / YAML `#` 行），页面原样展示。 */
  comment: string;
  content: string;
}

export interface GuideCard {
  host: string;
  title: string;
  phase: "P1" | "P2";
  group: GuideGroup;
  /** A1 命令；building / research / 通用宿主卡为 null。 */
  setupCommand: string | null;
  snippets: Snippet[];
  /** 说明行：送达方式、skills 目录、验收口径。 */
  notes: string[];
}

export interface GuideContext {
  hubUrl: string;
  team: string;
  /** 占位 Agent 名，如 cc-ly。 */
  agentName: string;
}

const ROSTER: { host: string; title: string; phase: "P1" | "P2"; group: GuideGroup }[] = [
  { host: "dsh", title: "DeepSeek Harness", phase: "P1", group: "ready" },
  { host: "cinlan-harness", title: "Cinlan Harness", phase: "P1", group: "ready" },
  { host: "claude-code", title: "Claude Code", phase: "P1", group: "ready" },
  { host: "codex", title: "Codex CLI", phase: "P2", group: "ready" },
  { host: "gemini-cli", title: "Gemini CLI", phase: "P2", group: "ready" },
  { host: "opencode", title: "OpenCode", phase: "P2", group: "ready" },
  { host: "hermes", title: "Hermes", phase: "P2", group: "ready" },
  { host: "windsurf", title: "Windsurf (Cascade)", phase: "P2", group: "ready" },
];

export const GROUP_LABEL: Record<GuideGroup, string> = {
  ready: "已适配",
  building: "P2 在做",
  research: "P2 调研",
};

/** 宿主配置里要写 `ck` 的绝对路径；页面只给可读占位符，真实路径由 `ck setup` 填。 */
export const CK_ENTRY = "<ck 安装路径>/lib/bin.js";

export function fillPlaceholders(text: string, ctx: GuideContext): string {
  return text
    .replaceAll("{{HUB_URL}}", ctx.hubUrl)
    .replaceAll("{{CK_ENTRY}}", CK_ENTRY)
    .replaceAll("{{AGENT}}", `${ctx.team}/${ctx.agentName}`);
}

function stripYamlComments(text: string): { body: string; comment: string } {
  const lines = text.split("\n");
  const comment = lines
    .filter((line) => line.trimStart().startsWith("#"))
    .map((line) => line.replace(/^\s*#\s?/, ""))
    .join("\n")
    .trim();
  const body = lines.filter((line) => !line.trimStart().startsWith("#")).join("\n").trim();
  return { body, comment };
}

/** JSON 模板把落点写成属性名（`mcpServers.ck`）并带 `_comment`；展示时展开成落点处的内容。 */
function unfoldJson(text: string): { key: string | null; value: unknown; comment: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const comment = Array.isArray(obj["_comment"])
    ? (obj["_comment"] as unknown[]).filter((line): line is string => typeof line === "string").join("\n")
    : "";
  const dotted = Object.keys(obj).filter((k) => k !== "_comment" && k.includes("."));
  const key = dotted[0] ?? null;
  if (key === null) return { key: null, value: parsed, comment };
  const rest = { ...obj };
  delete rest["_comment"];
  delete rest[key];
  return { key, value: obj[key], comment };
}

function targetOf(decl: HostDeclaration, file: string, jsonKey: string | null): string {
  const key = jsonKey ?? (file.includes("hook") ? (decl.hook?.key ?? decl.mcp.key) : decl.mcp.key);
  const target = file.includes("hook") ? (decl.hook?.file ?? decl.mcp.file) : decl.mcp.file;
  return `${target} → ${key}`;
}

function snippetOf(host: HostBundle["hosts"][number], tpl: TemplateFile, ctx: GuideContext): Snippet {
  const file = tpl.file;
  const language = file.endsWith(".json") ? "json" : file.endsWith(".toml") ? "toml" : "yaml";
  if (language === "json") {
    const unfolded = unfoldJson(tpl.content);
    if (unfolded) {
      return {
        file,
        target: targetOf(host.declaration, file, unfolded.key),
        language,
        comment: unfolded.comment,
        content: fillPlaceholders(JSON.stringify(unfolded.value, null, 2), ctx),
      };
    }
  }
  const yaml = stripYamlComments(tpl.content);
  return {
    file,
    target: targetOf(host.declaration, file, null),
    language,
    comment: yaml.comment,
    content: fillPlaceholders(yaml.body, ctx),
  };
}

/** 通用 MCP 宿主（A0）：不装 ck，直连远端 /mcp。key 只能是占位符，页面须提示优先 A1。 */
export function genericSnippet(ctx: GuideContext): Snippet {
  return {
    file: "mcp.json",
    target: "宿主的 MCP 配置",
    language: "json",
    comment: [
      "直接连接远端 /mcp 时，无需在本机安装 ck。",
      "请核对客户端的密钥存储方式。远端要求 Origin 与 Hub 同源或已放行。",
    ].join("\n"),
    content: JSON.stringify(
      {
        mcpServers: {
          ck: {
            type: "http",
            url: `${ctx.hubUrl}/mcp`,
            headers: {
              Authorization: "Bearer <your-user-key>",
              "x-ck-agent": `${ctx.team}/${ctx.agentName}`,
              "x-ck-host": "<host-name>",
              "x-ck-baseline": "brief",
            },
          },
        },
      },
      null,
      2,
    ),
  };
}

function deliveryLabel(decl: HostDeclaration): string {
  if (decl.instructions === "full") return "完整上下文和 MCP 工具";
  if (decl.instructions === "brief") return "简短说明和 MCP 工具";
  return "按需调用 MCP 工具";
}

/**
 * 客户端矩阵（panel-design.md §5 Block B）。顺序固定：dsh → cinlan-harness → claude-code
 * → codex → gemini-cli → opencode → hermes → 通用 MCP 宿主。
 * bundle 里没有的宿主（还没落地 agents/<host>/）按 roster 里的分组出卡，但不给片段。
 */
export function buildGuide(bundle: HostBundle, ctx: GuideContext): GuideCard[] {
  const byName = new Map(bundle.hosts.map((h) => [h.name, h]));
  const cards: GuideCard[] = ROSTER.map((entry) => {
    const host = byName.get(entry.host);
    if (!host) {
      return {
        host: entry.host,
        title: entry.title,
        phase: entry.phase,
        group: entry.group,
        setupCommand: null,
        snippets: [],
        notes:
          entry.group === "building"
            ? ["适配在做：三件套落地前先按 hosts.md 手写片段，暂不提供复制。"]
            : ["P2 调研中：只记录结论，不提供片段。"],
      };
    }
    return {
      host: entry.host,
      title: host.title,
      phase: entry.phase,
      group: "ready",
      setupCommand: `ck setup --host ${entry.host} --agent ${ctx.team}/${ctx.agentName}`,
      snippets: host.templates.map((tpl) => snippetOf(host, tpl, ctx)),
      notes: [
        `接入方式：${deliveryLabel(host.declaration)}`,
        `技能目录：${host.declaration.skill_dir}`,
      ],
    };
  });

  const generic: GuideCard = {
    host: "generic",
    title: "通用 MCP 宿主",
    phase: "P2",
    group: "ready",
    setupCommand: null,
    snippets: [genericSnippet(ctx)],
    notes: ["远端配置会涉及密钥。优先使用本地 stdio 连接，不要把密钥提交到仓库。"],
  };
  return [...cards, generic];
}

/** 分组顺序固定，空组不渲染。 */
export function groupGuide(cards: GuideCard[]): { group: GuideGroup; label: string; cards: GuideCard[] }[] {
  return (["ready", "building", "research"] as const)
    .map((group) => ({ group, label: GROUP_LABEL[group], cards: cards.filter((c) => c.group === group) }))
    .filter((g) => g.cards.length > 0);
}
