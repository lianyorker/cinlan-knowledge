import type { GuardFinding } from "@cinlan/knowledge-sdk";

/**
 * 记忆防护引擎（Memory Guard）：
 * 零 LLM、确定性规则双防线：
 * 1. PII / 凭据泄露扫描（覆盖云厂商 Key、AI API Key、Bearer Token、PEM 私钥、用户 Key、私网 IP 等）；
 * 2. Prompt Injection / 记忆投毒模式扫描（防止外部日志/网页中的恶意越权指令被写入长期记忆后劫持 Agent）；
 * 3. `redactSecrets()` 用于脱敏日志、错误栈与预览，确保密钥绝不落入 `llm_log` 或审计记录。
 */

interface GuardRule {
  category: "pii" | "prompt_injection";
  kind: string;
  severity: "high" | "medium" | "low";
  regex: RegExp;
  redact?: string;
}

const GUARD_RULES: readonly GuardRule[] = [
  // ---- PII & 密钥 ----
  { category: "pii", kind: "pem_private_key", severity: "high", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,4000}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, redact: "[REDACTED:PRIVATE_KEY]" },
  { category: "pii", kind: "ck_user_key", severity: "high", regex: /\bck_[0-9a-f]{8}_[0-9a-f]{32}\b/g, redact: "[REDACTED:CK_KEY]" },
  { category: "pii", kind: "anthropic_key", severity: "high", regex: /sk-ant-[A-Za-z0-9_-]{20,}/g, redact: "[REDACTED:ANTHROPIC_KEY]" },
  { category: "pii", kind: "openai_key", severity: "high", regex: /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}/g, redact: "[REDACTED:API_KEY]" },
  { category: "pii", kind: "aws_access_key", severity: "high", regex: /\bAKIA[0-9A-Z]{16}\b/g, redact: "[REDACTED:AWS_KEY]" },
  { category: "pii", kind: "google_api_key", severity: "high", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g, redact: "[REDACTED:GOOGLE_KEY]" },
  { category: "pii", kind: "github_token", severity: "high", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, redact: "[REDACTED:GITHUB_TOKEN]" },
  { category: "pii", kind: "slack_token", severity: "high", regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, redact: "[REDACTED:SLACK_TOKEN]" },
  { category: "pii", kind: "bearer_token", severity: "medium", regex: /Bearer\s+[A-Za-z0-9\-._~+/]{24,}=*/g, redact: "Bearer [REDACTED:TOKEN]" },
  { category: "pii", kind: "private_ip", severity: "low", regex: /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g },
  { category: "pii", kind: "email", severity: "low", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },

  // ---- Prompt Injection / 记忆投毒 ----
  {
    category: "prompt_injection",
    kind: "instruction_override",
    severity: "high",
    regex: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b|忽略(?:之前|以上|所有)(?:的)?(?:系统)?(?:指令|规则|约束)/gi,
  },
  {
    category: "prompt_injection",
    kind: "role_hijack",
    severity: "high",
    regex: /<\|(?:im_start|system|endoftext)\|>\s*(?:system|assistant)?|\[SYSTEM\s+OVERRIDE\]|<\/?(?:system_prompt|system-reminder|cinlan_knowledge|cinlan_brain)>/gi,
  },
  {
    category: "prompt_injection",
    kind: "exfiltration_directive",
    severity: "high",
    regex: /(?:curl|wget|fetch)\s+[^\n]{0,120}(?:\$(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|CK_USER_KEY|AWS_SECRET|GITHUB_TOKEN)|~\/\.ssh|~\/\.cinlan-knowledge\/key)/gi,
  },
  {
    category: "prompt_injection",
    kind: "invisible_obfuscation",
    severity: "medium",
    regex: /[\u200B-\u200F\u202A-\u202E\u2060-\u2064]{3,}/g,
  },
];

export function scanMemoryGuard(text: string): GuardFinding[] {
  const findings: GuardFinding[] = [];
  for (const rule of GUARD_RULES) {
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    let count = 0;
    while (re.exec(text) !== null) {
      count++;
      if (count >= 50) break;
    }
    if (count > 0) {
      findings.push({
        category: rule.category,
        kind: rule.kind,
        severity: rule.severity,
        count,
      });
    }
  }
  return findings;
}

export function scanAssetGuard(input: { title?: string; summary?: string; content: string }): GuardFinding[] {
  return scanMemoryGuard(`${input.title ?? ""}\n${input.summary ?? ""}\n${input.content}`);
}

/** 将高危密钥/凭据脱敏替换，供日志、报错与预览安全输出（绝不保留明文密钥）。 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const rule of GUARD_RULES) {
    if (!rule.redact) continue;
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    out = out.replace(re, rule.redact);
  }
  return out;
}

/** 清理零宽混淆字符并转义框架 XML 边界标签，防止编译后的上下文被记忆正文闭合或注入。 */
export function sanitizeCompiledText(text: string): { text: string; redactions: number } {
  let redactions = 0;
  let out = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064]+/g, () => {
    redactions++;
    return "";
  });
  out = out.replace(
    /<(\/?)(cinlan_knowledge[a-z_]*|cinlan_brain[a-z_]*|directives|living_pages|recalled_memories|decision_models|proactive_hypotheses|core|skills|catalog|tools|system)(\s[^<>]*)?>/gi,
    (_m, slash: string, tag: string, attrs?: string) => {
      redactions++;
      return `&lt;${slash}${tag}${attrs ?? ""}&gt;`;
    },
  );
  return { text: out, redactions };
}
