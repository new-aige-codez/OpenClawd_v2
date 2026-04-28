// ─── OpenClawd Sentinel: Task Escalation Classifier ──────────────────────────
// Decides whether an incoming message should be handled locally (Sentinel/Pi)
// or escalated to the full OpenClawd workstation instance (ThinkStation).
// Active only when OPENCLAWD_MODE=sentinel.

export type EscalationDecision = "local" | "escalate";

export interface ClassificationResult {
  decision: EscalationDecision;
  reason: string;
  confidence: "high" | "medium" | "low";
}

// ─── Escalation patterns ──────────────────────────────────────────────────────
// These trigger escalation to the workstation

const ESCALATION_PATTERNS: { pattern: RegExp; reason: string }[] = [
  // Coding / development
  { pattern: /\b(write|create|build|implement|refactor|debug|fix|code|develop)\b.*\b(component|function|class|module|feature|app|script|api|endpoint)\b/i, reason: "code generation task" },
  { pattern: /\b(claude\s*(?:code|claw)|antigravity|open.?clawd|codebase|repository|repo|github)\b/i, reason: "codebase/dev tool reference" },
  // Multi-agent / research
  { pattern: /\b(deep\s*research|comprehensive\s*research|multi.?step|pipeline|workflow|langgraph|n8n)\b/i, reason: "multi-step or research task" },
  { pattern: /\b(research|analyze|investigate|study|compare|benchmark|audit)\b.{0,60}\b(and|then|after|followed)\b/i, reason: "chained research task" },
  // GUI / browser
  { pattern: /\b(browser|screen(shot)?|click|fill|navigate|playwright|selenium|computer.?use|gui|rdp|remote\s*desktop)\b/i, reason: "browser/GUI automation" },
  // Heavy compute
  { pattern: /\b(generate|render|create)\b.{0,30}\b(video|image|audio|3d|cad|solidworks)\b/i, reason: "media generation task" },
  // Long-running
  { pattern: /\b(all\s*night|overnight|long.?running|batch|process\s*all|every\s*(file|page|item|record))\b/i, reason: "long-running batch task" },
  // Explicit upgrade request
  { pattern: /\b(big\s*machine|full\s*mode|thinkstation|escalate|use\s*the\s*big|use\s*openclawd)\b/i, reason: "explicit escalation request" },
  // Lead gen / scraping pipelines
  { pattern: /\b(scrape|crawl|lead\s*(gen|generation)|prospect|enrich|crm|outreach\s*sequence)\b/i, reason: "lead gen or scraping pipeline" },
  // Content pipelines
  { pattern: /\b(content\s*calendar|linkedin\s*(sequence|campaign)|marketing\s*campaign|full\s*article|long.?form)\b/i, reason: "content pipeline task" },
];

// ─── Local-only patterns ──────────────────────────────────────────────────────
// These strongly indicate the Sentinel can handle it

const LOCAL_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\b(remind\s*me|set\s*(?:a\s*)?(?:reminder|alarm|timer)|alert\s*me)\b/i, reason: "scheduling/reminder" },
  { pattern: /\b(what\s*(is|was|are|were)|tell\s*me|explain|describe|summarize|list)\b.{0,80}\b(project|status|notes?|memory|facts?)\b/i, reason: "knowledge/memory query" },
  { pattern: /\b(is\s*(?:the\s*)?thinkstation|thinkstation\s*(?:on|awake|up|running|status|alive))\b/i, reason: "thinkstation status check" },
  { pattern: /\b(what\s*(time|day|date)|current\s*time|today|tomorrow)\b/i, reason: "time/date query" },
  { pattern: /\b(remember|note|save|store|add\s*to\s*memory|log\s*this)\b/i, reason: "memory write request" },
  { pattern: /\b(good\s*morning|good\s*night|hello|hi|hey|how\s*are\s*you)\b/i, reason: "conversational greeting" },
  { pattern: /\b(quick\s*(question|q)|simple|easy|fast|just|only|briefly)\b/i, reason: "explicitly simple request" },
];

/**
 * Classify an incoming message as local or escalate.
 * Uses regex heuristics — fast, deterministic, no API call needed.
 */
export function classifyMessage(message: string): ClassificationResult {
  const text = message.trim();

  // 1. Check for explicit local patterns first
  for (const { pattern, reason } of LOCAL_PATTERNS) {
    if (pattern.test(text)) {
      return { decision: "local", reason, confidence: "high" };
    }
  }

  // 2. Check for escalation patterns
  for (const { pattern, reason } of ESCALATION_PATTERNS) {
    if (pattern.test(text)) {
      return { decision: "escalate", reason, confidence: "high" };
    }
  }

  // 3. Length heuristic: very long messages often imply complex tasks
  if (text.length > 500) {
    return { decision: "escalate", reason: "long/complex message", confidence: "medium" };
  }

  // 4. Default: escalate to workstation (OAuth-only architecture)
  return { decision: "escalate", reason: "default to workstation (OAuth-only architecture)", confidence: "low" };
}

/**
 * Build a user-facing message to send when escalating.
 */
export function buildEscalationMessage(reason: string, workstationAwake: boolean): string {
  if (workstationAwake) {
    return `🔄 Routing to workstation (${reason}) — handing off now...`;
  }
  return `⚡ Waking workstation (${reason}) — this will take about 30–60 seconds. I'll route your task once it's online.`;
}
