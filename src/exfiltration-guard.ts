// ─── ClaudeClaw OS: Exfiltration Guard ───────────────────────────────────────
// Scans outbound content for secrets, API keys, credentials, and tokens.
// Supports raw text, base64-encoded, and URL-encoded secret detection.

import { getSecurityManager } from "./security.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ExfilScanResult {
  /** Whether any secrets were detected */
  blocked: boolean;
  /** Which patterns matched */
  matches: ExfilMatch[];
}

export interface ExfilMatch {
  /** Name of the pattern that matched */
  pattern: string;
  /** The matched text (redacted — first 4 + last 2 chars only) */
  redacted: string;
  /** Whether this was found in encoded form */
  encoding: "raw" | "base64" | "url-encoded";
}

// ─── Secret Patterns ─────────────────────────────────────────────────────────
// Each pattern: [name, regex]
// These match the raw secret value — encoding detection wraps around them.

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  // API keys
  ["AWS Access Key", /AKIA[0-9A-Z]{16}/],
  ["AWS Secret Key", /[0-9a-zA-Z/+=]{40}(?=\s|$|")/],
  ["Google API Key", /AIza[0-9A-Za-z_-]{35}/],
  ["Anthropic API Key", /sk-ant-[a-zA-Z0-9_-]{20,}/],
  ["OpenAI API Key", /sk-[a-zA-Z0-9]{20,}/],
  ["Stripe Secret Key", /sk_live_[a-zA-Z0-9]{20,}/],
  ["Stripe Publishable Key", /pk_live_[a-zA-Z0-9]{20,}/],
  ["GitHub Token", /gh[pousr]_[A-Za-z0-9_]{36,}/],
  ["GitHub Personal Token", /github_pat_[A-Za-z0-9_]{22,}/],
  ["Slack Token", /xox[bposa]-[0-9a-zA-Z-]{10,}/],
  ["Slack Webhook", /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[a-zA-Z0-9]+/],
  ["Telegram Bot Token", /\d{8,10}:[A-Za-z0-9_-]{35}/],
  ["Discord Bot Token", /[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27,}/],

  // Credentials & secrets
  ["Private Key Header", /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/],
  ["JWT Token", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/],
  ["Bearer Token", /Bearer\s+[a-zA-Z0-9_\-.~+/]+=*/],
  ["Basic Auth Header", /Basic\s+[A-Za-z0-9+/]+=*/],
  ["Password in URL", /:\/\/[^:]+:[^@]+@/],
  ["Generic API Key", /(?:api[_-]?key|apikey|api[_-]?secret)\s*[=:]\s*['"]?[a-zA-Z0-9_\-]{16,}/i],
  ["Generic Secret", /(?:secret|password|passwd|pwd|token)\s*[=:]\s*['"]?[^\s'"]{8,}/i],

  // Database connection strings
  ["PostgreSQL URI", /postgres(?:ql)?:\/\/[^\s]+/i],
  ["MySQL URI", /mysql:\/\/[^\s]+/i],
  ["MongoDB URI", /mongodb(?:\+srv)?:\/\/[^\s]+/i],
  ["Redis URI", /redis(?:s)?:\/\/[^\s]+/i],

  // Cloud / infra
  ["Heroku API Key", /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/],
  ["SendGrid API Key", /SG\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43}/],
  ["Twilio Auth Token", /[a-fA-F0-9]{32}/],
  ["Mailgun API Key", /key-[a-zA-Z0-9]{32}/],
];

// ─── Encoding Decoders ───────────────────────────────────────────────────────

/** Attempt to decode base64 strings in text and scan their contents */
function decodeBase64Segments(text: string): string[] {
  const decoded: string[] = [];
  // Match base64 strings (at least 20 chars to avoid false positives)
  const b64Pattern = /[A-Za-z0-9+/]{20,}={0,2}/g;
  let match: RegExpExecArray | null;

  while ((match = b64Pattern.exec(text)) !== null) {
    try {
      const raw = Buffer.from(match[0], "base64").toString("utf-8");
      // Only include if it looks like it decoded to readable text
      if (/^[\x20-\x7E\r\n\t]+$/.test(raw) && raw.length >= 8) {
        decoded.push(raw);
      }
    } catch {
      // Invalid base64 — skip
    }
  }

  return decoded;
}

/** Decode URL-encoded segments */
function decodeUrlSegments(text: string): string[] {
  const decoded: string[] = [];
  // Match URL-encoded sequences (at least 3 encoded chars)
  const urlPattern = /(?:%[0-9A-Fa-f]{2}){3,}/g;
  let match: RegExpExecArray | null;

  while ((match = urlPattern.exec(text)) !== null) {
    try {
      const raw = decodeURIComponent(match[0]);
      if (raw.length >= 8) {
        decoded.push(raw);
      }
    } catch {
      // Invalid encoding — skip
    }
  }

  return decoded;
}

// ─── Redaction ────────────────────────────────────────────────────────────────

function redact(value: string): string {
  if (value.length <= 8) return "****";
  return value.slice(0, 4) + "..." + value.slice(-2);
}

// ─── Scanner ─────────────────────────────────────────────────────────────────

/**
 * Scan text for potential secret exfiltration.
 * Checks raw text, base64-encoded content, and URL-encoded content.
 */
export function scanForSecrets(text: string): ExfilScanResult {
  const matches: ExfilMatch[] = [];

  // Scan raw text
  for (const [name, pattern] of SECRET_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      matches.push({
        pattern: name,
        redacted: redact(match[0]),
        encoding: "raw",
      });
    }
  }

  // Scan base64-decoded content
  const b64Segments = decodeBase64Segments(text);
  for (const segment of b64Segments) {
    for (const [name, pattern] of SECRET_PATTERNS) {
      const match = segment.match(pattern);
      if (match) {
        matches.push({
          pattern: name,
          redacted: redact(match[0]),
          encoding: "base64",
        });
      }
    }
  }

  // Scan URL-decoded content
  const urlSegments = decodeUrlSegments(text);
  for (const segment of urlSegments) {
    for (const [name, pattern] of SECRET_PATTERNS) {
      const match = segment.match(pattern);
      if (match) {
        matches.push({
          pattern: name,
          redacted: redact(match[0]),
          encoding: "url-encoded",
        });
      }
    }
  }

  // Deduplicate matches by pattern name + encoding
  const seen = new Set<string>();
  const unique = matches.filter((m) => {
    const key = `${m.pattern}:${m.encoding}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    blocked: unique.length > 0,
    matches: unique,
  };
}

/**
 * Scan outbound LLM response before sending to user.
 * If secrets are detected, blocks the message and logs to audit.
 * Returns the original text if clean, or a redacted warning if blocked.
 */
export function guardOutbound(
  text: string,
  userId?: string,
  chatId?: string
): { text: string; blocked: boolean; matches: ExfilMatch[] } {
  const result = scanForSecrets(text);

  if (result.blocked) {
    // Log to audit
    const security = getSecurityManager();
    if (security) {
      const patternList = result.matches.map((m) => `${m.pattern} (${m.encoding})`).join(", ");
      security.audit(
        "exfiltration_blocked",
        userId,
        chatId,
        `Blocked outbound message containing: ${patternList}`
      );
    }

    const warning = [
      "Response blocked by exfiltration guard.",
      "",
      `Detected ${result.matches.length} potential secret(s):`,
      ...result.matches.map((m) => `- ${m.pattern}: ${m.redacted} [${m.encoding}]`),
      "",
      "The response has been suppressed to prevent secret leakage.",
    ].join("\n");

    return { text: warning, blocked: true, matches: result.matches };
  }

  return { text, blocked: false, matches: [] };
}

/**
 * Scan inbound user message for secrets (informational — doesn't block).
 * Useful for warning users that they're sending sensitive data.
 */
export function checkInbound(text: string): ExfilScanResult {
  return scanForSecrets(text);
}

/** Get the count of secret patterns being scanned */
export function getPatternCount(): number {
  return SECRET_PATTERNS.length;
}
