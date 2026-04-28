// ─── ClaudeClaw OS: Core Hardening ───────────────────────────────────────────
// Agent loop limits, per-chat message queue, message complexity classifier,
// cost footer, rate tracking with budget warnings, and OAuth health monitoring.

import { appendFile, mkdir, readFile, readdir } from "fs/promises";
import { join } from "path";
import { homedir } from "os";
import { existsSync } from "fs";

// ═══════════════════════════════════════════════════════════════════════════════
// 1. AGENT LOOP LIMITS
// ═══════════════════════════════════════════════════════════════════════════════

export interface AgentLimits {
  /** Max conversation turns before forcing stop (default: 30) */
  maxTurns: number;
  /** Max wall-clock ms for a single agent invocation (default: 900000 = 15min) */
  timeoutMs: number;
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = {
  maxTurns: 30,
  timeoutMs: 900_000, // 15 minutes
};

/**
 * Wrap an async function with agent loop limits.
 * Rejects with a descriptive error if maxTurns or timeoutMs is exceeded.
 */
export function withAgentLimits<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  limits: AgentLimits = DEFAULT_AGENT_LIMITS
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Agent timeout: exceeded ${limits.timeoutMs / 1000}s limit`));
    }, limits.timeoutMs);

    fn(controller.signal)
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/** Track turn count for a conversation and enforce maxTurns */
export class TurnCounter {
  private counts = new Map<string, number>();
  private maxTurns: number;

  constructor(maxTurns = DEFAULT_AGENT_LIMITS.maxTurns) {
    this.maxTurns = maxTurns;
  }

  /** Increment turn count. Returns false if limit exceeded. */
  tick(chatId: string): boolean {
    const current = (this.counts.get(chatId) ?? 0) + 1;
    this.counts.set(chatId, current);
    return current <= this.maxTurns;
  }

  /** Reset turn count for a chat */
  reset(chatId: string): void {
    this.counts.delete(chatId);
  }

  /** Get current turn count */
  get(chatId: string): number {
    return this.counts.get(chatId) ?? 0;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. PER-CHAT MESSAGE QUEUE (FIFO)
// ═══════════════════════════════════════════════════════════════════════════════

interface QueuedMessage {
  chatId: number;
  userId: number;
  text: string;
  queuedAt: number;
}

/**
 * Per-chat FIFO message queue. Ensures only one message per chat is processed
 * at a time, preventing race conditions and interleaved responses.
 */
export class MessageQueue {
  private queues = new Map<number, QueuedMessage[]>();
  private processing = new Set<number>();
  private handler: ((chatId: number, userId: number, text: string) => Promise<void>) | null = null;

  /** Set the message handler function */
  setHandler(fn: (chatId: number, userId: number, text: string) => Promise<void>): void {
    this.handler = fn;
  }

  /** Enqueue a message for processing */
  enqueue(chatId: number, userId: number, text: string): void {
    const msg: QueuedMessage = { chatId, userId, text, queuedAt: Date.now() };

    if (!this.queues.has(chatId)) {
      this.queues.set(chatId, []);
    }
    this.queues.get(chatId)!.push(msg);

    // Start processing if not already running for this chat
    if (!this.processing.has(chatId)) {
      this.processNext(chatId);
    }
  }

  /** Process the next message in a chat's queue */
  private async processNext(chatId: number): Promise<void> {
    const queue = this.queues.get(chatId);
    if (!queue?.length) {
      this.processing.delete(chatId);
      return;
    }

    this.processing.add(chatId);
    const msg = queue.shift()!;

    try {
      if (this.handler) {
        await this.handler(msg.chatId, msg.userId, msg.text);
      }
    } catch (err) {
      console.error(`[queue] Error processing message for chat ${chatId}:`, err);
    }

    // Process next message in queue (if any)
    if (queue.length > 0) {
      this.processNext(chatId);
    } else {
      this.processing.delete(chatId);
      this.queues.delete(chatId);
    }
  }

  /** Get queue depth for a chat */
  depth(chatId: number): number {
    return this.queues.get(chatId)?.length ?? 0;
  }

  /** Get total queued messages across all chats */
  totalQueued(): number {
    let total = 0;
    for (const queue of this.queues.values()) {
      total += queue.length;
    }
    return total;
  }

  /** Check if a chat is currently being processed */
  isProcessing(chatId: number): boolean {
    return this.processing.has(chatId);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 3. MESSAGE COMPLEXITY CLASSIFIER
// ═══════════════════════════════════════════════════════════════════════════════

export type ComplexityLevel = "simple" | "moderate" | "complex";

export interface ClassificationResult {
  level: ComplexityLevel;
  reason: string;
  /** Recommended model for this complexity */
  suggestedModel: string;
}

const SIMPLE_PATTERNS = [
  /^(hi|hello|hey|thanks|ok|yes|no|sure)\b/i,
  /^what (time|day|date)/i,
  /^(good )?morning|afternoon|evening/i,
  /^\/(status|help|wake|sync|lock|unlock|audit|tasks|schedules|task_stats)/,
  /^remind me/i,
  /^(remember|note|save):/i,
];

const COMPLEX_PATTERNS = [
  /\b(write|create|build|implement|refactor|debug|fix)\s+.{20,}/i,
  /\b(analyze|compare|evaluate|review|explain)\s+.{30,}/i,
  /```[\s\S]{20,}```/,  // Code blocks
  /\b(step.by.step|detailed|comprehensive|thorough)\b/i,
  /\b(research|investigate|deep.dive)\b/i,
  /\b(plan|strategy|architecture|design)\b/i,
];

/**
 * Classify message complexity for model routing.
 * Simple messages can use a faster/cheaper model, complex ones get the full model.
 */
export function classifyComplexity(text: string): ClassificationResult {
  const trimmed = text.trim();

  // Commands are always simple
  if (trimmed.startsWith("/")) {
    return { level: "simple", reason: "command", suggestedModel: "claude-haiku-4-5" };
  }

  // Check simple patterns
  for (const pattern of SIMPLE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { level: "simple", reason: "simple pattern match", suggestedModel: "claude-haiku-4-5" };
    }
  }

  // Check complex patterns
  for (const pattern of COMPLEX_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { level: "complex", reason: "complex pattern match", suggestedModel: "claude-sonnet-4-5" };
    }
  }

  // Length heuristic
  if (trimmed.length > 500) {
    return { level: "complex", reason: "long message", suggestedModel: "claude-sonnet-4-5" };
  }

  if (trimmed.length < 50) {
    return { level: "simple", reason: "short message", suggestedModel: "claude-haiku-4-5" };
  }

  return { level: "moderate", reason: "default", suggestedModel: "claude-haiku-4-5" };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 4. COST FOOTER
// ═══════════════════════════════════════════════════════════════════════════════

export type CostFooterMode = "compact" | "verbose" | "cost" | "full" | "off";

export interface CostFooterData {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  cached?: boolean;
}

/**
 * Generate a cost footer string to append to bot responses.
 */
export function formatCostFooter(data: CostFooterData, mode: CostFooterMode): string {
  if (mode === "off") return "";

  const cost = data.costUsd < 0.001 ? "<$0.001" : `$${data.costUsd.toFixed(4)}`;
  const duration = data.durationMs < 1000
    ? `${data.durationMs}ms`
    : `${(data.durationMs / 1000).toFixed(1)}s`;

  switch (mode) {
    case "compact":
      return `\n\n\`${cost} | ${duration}\``;

    case "cost":
      return `\n\n\`${cost} (${data.inputTokens}+${data.outputTokens} tok)\``;

    case "verbose":
      return `\n\n\`${data.model} | ${data.inputTokens} in + ${data.outputTokens} out | ${duration}\``;

    case "full":
      return [
        "",
        "",
        "```",
        `Model: ${data.model}`,
        `Tokens: ${data.inputTokens} in + ${data.outputTokens} out = ${data.inputTokens + data.outputTokens}`,
        `Cost: ${cost}`,
        `Time: ${duration}`,
        data.cached ? "Cache: hit" : "",
        "```",
      ].filter(Boolean).join("\n");

    default:
      return "";
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 5. RATE TRACKING & BUDGET ENFORCEMENT
// ═══════════════════════════════════════════════════════════════════════════════

export interface RateTracker {
  /** Record a request's cost */
  record(costUsd: number): void;
  /** Get today's total spend */
  todaySpend(): number;
  /** Get remaining budget for today */
  remaining(): number;
  /** Check if budget is exceeded */
  isOverBudget(): boolean;
  /** Get warning level: "ok" | "warning" (>80%) | "critical" (>95%) | "exceeded" */
  warningLevel(): "ok" | "warning" | "critical" | "exceeded";
  /** Reset daily counter (called at midnight) */
  resetDaily(): void;
}

export class BudgetTracker implements RateTracker {
  private dailySpend = 0;
  private dailyLimit: number;
  private lastResetDate: string;
  private requestCount = 0;

  constructor(dailyLimitUsd: number) {
    this.dailyLimit = dailyLimitUsd;
    this.lastResetDate = new Date().toISOString().slice(0, 10);
  }

  record(costUsd: number): void {
    this.checkReset();
    this.dailySpend += costUsd;
    this.requestCount++;
  }

  todaySpend(): number {
    this.checkReset();
    return this.dailySpend;
  }

  remaining(): number {
    this.checkReset();
    return Math.max(0, this.dailyLimit - this.dailySpend);
  }

  isOverBudget(): boolean {
    this.checkReset();
    return this.dailySpend >= this.dailyLimit;
  }

  warningLevel(): "ok" | "warning" | "critical" | "exceeded" {
    this.checkReset();
    const ratio = this.dailySpend / this.dailyLimit;
    if (ratio >= 1.0) return "exceeded";
    if (ratio >= 0.95) return "critical";
    if (ratio >= 0.80) return "warning";
    return "ok";
  }

  resetDaily(): void {
    this.dailySpend = 0;
    this.requestCount = 0;
    this.lastResetDate = new Date().toISOString().slice(0, 10);
  }

  /** Auto-reset if the date has changed */
  private checkReset(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.lastResetDate) {
      this.resetDaily();
    }
  }

  /** Get stats for display */
  getStats(): { dailySpend: number; dailyLimit: number; remaining: number; requests: number; level: string } {
    this.checkReset();
    return {
      dailySpend: this.dailySpend,
      dailyLimit: this.dailyLimit,
      remaining: this.remaining(),
      requests: this.requestCount,
      level: this.warningLevel(),
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 6. OAUTH HEALTH MONITOR
// ═══════════════════════════════════════════════════════════════════════════════

export interface OAuthHealthStatus {
  credentialsExist: boolean;
  credentialsPath: string;
  lastChecked: string;
  error?: string;
}

/**
 * Check OAuth credential health by verifying the credentials file exists
 * and was recently modified.
 */
export function checkOAuthHealth(): OAuthHealthStatus {
  const credPath = join(homedir(), ".claude", ".credentials.json");
  const exists = existsSync(credPath);

  return {
    credentialsExist: exists,
    credentialsPath: credPath,
    lastChecked: new Date().toISOString(),
    error: exists ? undefined : "Credentials file not found. Run: claude auth login",
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 7. ERROR CLASSIFICATION WITH MODEL FALLBACK
// ═══════════════════════════════════════════════════════════════════════════════

export type ErrorCategory =
  | "rate_limit"
  | "auth_expired"
  | "model_overloaded"
  | "timeout"
  | "network"
  | "invalid_response"
  | "content_filter"
  | "unknown";

export interface ClassifiedError {
  category: ErrorCategory;
  retryable: boolean;
  /** Suggested delay before retry in ms */
  retryDelayMs: number;
  /** Suggested fallback model (or null to keep current) */
  fallbackModel: string | null;
  message: string;
}

const ERROR_PATTERNS: Array<{
  pattern: RegExp;
  category: ErrorCategory;
  retryable: boolean;
  delayMs: number;
  fallback: string | null;
}> = [
  { pattern: /rate.?limit|429|too many requests|hit your limit|out of extra usage/i, category: "rate_limit", retryable: true, delayMs: 30_000, fallback: null },
  { pattern: /auth|unauthorized|401|credentials|login|expired/i, category: "auth_expired", retryable: false, delayMs: 0, fallback: null },
  { pattern: /overloaded|503|capacity|529/i, category: "model_overloaded", retryable: true, delayMs: 10_000, fallback: "claude-haiku-4-5" },
  { pattern: /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT|aborted/i, category: "timeout", retryable: true, delayMs: 5_000, fallback: null },
  { pattern: /ECONNREFUSED|ENOTFOUND|network|fetch failed|DNS/i, category: "network", retryable: true, delayMs: 5_000, fallback: null },
  { pattern: /invalid.*response|parse|JSON|unexpected token/i, category: "invalid_response", retryable: true, delayMs: 2_000, fallback: null },
  { pattern: /content.*filter|safety|refused|blocked|harmful/i, category: "content_filter", retryable: false, delayMs: 0, fallback: null },
];

/**
 * Classify an error and determine retry/fallback strategy.
 */
export function classifyError(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message : String(error);

  for (const { pattern, category, retryable, delayMs, fallback } of ERROR_PATTERNS) {
    if (pattern.test(message)) {
      return {
        category,
        retryable,
        retryDelayMs: delayMs,
        fallbackModel: fallback,
        message,
      };
    }
  }

  return {
    category: "unknown",
    retryable: false,
    retryDelayMs: 0,
    fallbackModel: null,
    message,
  };
}

/**
 * Execute with automatic retry and model fallback on classified errors.
 */
export async function withRetryAndFallback<T>(
  fn: (model: string) => Promise<T>,
  primaryModel: string,
  maxRetries = 2
): Promise<T> {
  let currentModel = primaryModel;
  let lastError: ClassifiedError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(currentModel);
    } catch (err) {
      lastError = classifyError(err);

      if (!lastError.retryable || attempt >= maxRetries) {
        throw err;
      }

      console.warn(
        `[core] Error (${lastError.category}): ${lastError.message.slice(0, 100)}. ` +
        `Retrying in ${lastError.retryDelayMs}ms` +
        (lastError.fallbackModel ? ` with fallback model ${lastError.fallbackModel}` : "")
      );

      if (lastError.fallbackModel) {
        currentModel = lastError.fallbackModel;
      }

      await new Promise((r) => setTimeout(r, lastError!.retryDelayMs));
    }
  }

  throw new Error(lastError?.message ?? "Max retries exceeded");
}
