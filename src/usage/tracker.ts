// ─── OpenClawd: Usage & Cost Tracking ─────────────────────────────────────────
// Tracks token usage and estimated costs per session with daily/monthly aggregation.

import { appendFile, mkdir, readFile, readdir, stat, writeFile } from "fs/promises";
import { join } from "path";
import { homedir } from "os";

// ─── Types ─────────────────────────────────────────────────────────────────────

/** Pricing per 1M tokens for a model */
export interface ModelPricing {
  /** Model identifier (e.g., "gpt-4", "claude-3-opus") */
  model: string;
  /** Cost per 1M input tokens in USD */
  inputPerMillion: number;
  /** Cost per 1M output tokens in USD */
  outputPerMillion: number;
  /** Provider for this pricing */
  provider: "anthropic" | "openai" | "ollama" | "other";
}

/** Single usage record for a request */
export interface UsageRecord {
  /** Unix timestamp in milliseconds */
  timestamp: number;
  /** ISO timestamp for readability */
  isoTimestamp: string;
  /** Model used */
  model: string;
  /** Provider used */
  provider: string;
  /** Number of input/prompt tokens */
  inputTokens: number;
  /** Number of output/completion tokens */
  outputTokens: number;
  /** Total tokens */
  totalTokens: number;
  /** Estimated cost in USD */
  costUsd: number;
  /** Session or request identifier */
  sessionId?: string;
  /** Account identifier */
  accountId?: string;
  /** Request channel (api, web, discord, telegram) */
  channel: string;
}

/** Usage summary for a period */
export interface UsageSummary {
  /** Period type */
  period: "day" | "month" | "all";
  /** Start of period (ISO) */
  periodStart: string;
  /** End of period (ISO) */
  periodEnd: string;
  /** Total input tokens */
  totalInputTokens: number;
  /** Total output tokens */
  totalOutputTokens: number;
  /** Total tokens */
  totalTokens: number;
  /** Total estimated cost in USD */
  totalCostUsd: number;
  /** Total number of requests */
  requestCount: number;
  /** Breakdown by model */
  byModel: Record<string, {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
  }>;
  /** Breakdown by provider */
  byProvider: Record<string, {
    requests: number;
    tokens: number;
    costUsd: number;
  }>;
}

/** Options for the usage tracker */
export interface UsageTrackerOptions {
  /** Directory to store usage data (default: ~/.claude/claudeclaw/usage) */
  dataDir?: string;
  /** Enable/disable tracking */
  enabled?: boolean;
}

// ─── Model Pricing Data ────────────────────────────────────────────────────────

/** Default pricing for common models (per 1M tokens) */
export const MODEL_PRICING: ModelPricing[] = [
  // OpenAI models
  { model: "gpt-4", inputPerMillion: 30.00, outputPerMillion: 60.00, provider: "openai" },
  { model: "gpt-4-turbo", inputPerMillion: 10.00, outputPerMillion: 30.00, provider: "openai" },
  { model: "gpt-4-turbo-preview", inputPerMillion: 10.00, outputPerMillion: 30.00, provider: "openai" },
  { model: "gpt-4o", inputPerMillion: 5.00, outputPerMillion: 15.00, provider: "openai" },
  { model: "gpt-4o-mini", inputPerMillion: 0.15, outputPerMillion: 0.60, provider: "openai" },
  { model: "gpt-3.5-turbo", inputPerMillion: 0.50, outputPerMillion: 1.50, provider: "openai" },

  // Anthropic models
  { model: "claude-3-opus", inputPerMillion: 15.00, outputPerMillion: 75.00, provider: "anthropic" },
  { model: "claude-3-opus-20240229", inputPerMillion: 15.00, outputPerMillion: 75.00, provider: "anthropic" },
  { model: "claude-3-sonnet", inputPerMillion: 3.00, outputPerMillion: 15.00, provider: "anthropic" },
  { model: "claude-3-sonnet-20240229", inputPerMillion: 3.00, outputPerMillion: 15.00, provider: "anthropic" },
  { model: "claude-3-5-sonnet", inputPerMillion: 3.00, outputPerMillion: 15.00, provider: "anthropic" },
  { model: "claude-3-5-sonnet-20241022", inputPerMillion: 3.00, outputPerMillion: 15.00, provider: "anthropic" },
  { model: "claude-3-haiku", inputPerMillion: 0.25, outputPerMillion: 1.25, provider: "anthropic" },
  { model: "claude-3-haiku-20240307", inputPerMillion: 0.25, outputPerMillion: 1.25, provider: "anthropic" },
  { model: "claude-sonnet-4-20250514", inputPerMillion: 3.00, outputPerMillion: 15.00, provider: "anthropic" },
  { model: "claude-opus-4-20250514", inputPerMillion: 15.00, outputPerMillion: 75.00, provider: "anthropic" },

  // Ollama models (free, but we track usage)
  { model: "llama3.2", inputPerMillion: 0, outputPerMillion: 0, provider: "ollama" },
  { model: "llama3.1", inputPerMillion: 0, outputPerMillion: 0, provider: "ollama" },
  { model: "llama3", inputPerMillion: 0, outputPerMillion: 0, provider: "ollama" },
  { model: "mistral", inputPerMillion: 0, outputPerMillion: 0, provider: "ollama" },
  { model: "codellama", inputPerMillion: 0, outputPerMillion: 0, provider: "ollama" },
];

/** Default pricing for unknown models */
const DEFAULT_PRICING: ModelPricing = {
  model: "unknown",
  inputPerMillion: 1.00,
  outputPerMillion: 3.00,
  provider: "other",
};

// ─── Helper Functions ───────────────────────────────────────────────────────────

/**
 * Get pricing for a specific model
 */
export function getModelPricing(model: string): ModelPricing {
  // Try exact match first
  let pricing = MODEL_PRICING.find((p) => p.model === model);

  // Try case-insensitive exact match
  if (!pricing) {
    const lowerModel = model.toLowerCase();
    pricing = MODEL_PRICING.find((p) => lowerModel === p.model.toLowerCase());
  }

  // Try prefix match (e.g., "gpt-4-0125-preview" matches "gpt-4")
  // Sort by length descending to match longer prefixes first (gpt-4o before gpt-4)
  if (!pricing) {
    const sorted = [...MODEL_PRICING].sort((a, b) => b.model.length - a.model.length);
    pricing = sorted.find((p) => model.startsWith(p.model));
  }

  // Try case-insensitive prefix match
  if (!pricing) {
    const lowerModel = model.toLowerCase();
    const sorted = [...MODEL_PRICING].sort((a, b) => b.model.length - a.model.length);
    pricing = sorted.find((p) => lowerModel.startsWith(p.model.toLowerCase()));
  }

  return pricing ?? DEFAULT_PRICING;
}

/**
 * Calculate cost for a request
 */
export function calculateCost(
  inputTokens: number,
  outputTokens: number,
  model: string
): number {
  const pricing = getModelPricing(model);
  const inputCost = (inputTokens / 1_000_000) * pricing.inputPerMillion;
  const outputCost = (outputTokens / 1_000_000) * pricing.outputPerMillion;
  return inputCost + outputCost;
}

/**
 * Get the date string for a timestamp (YYYY-MM-DD)
 */
function getDateString(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/**
 * Get the month string for a timestamp (YYYY-MM)
 */
function getMonthString(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 7);
}

/**
 * Get default data directory
 */
function getDefaultDataDir(): string {
  return join(homedir(), ".claude", "claudeclaw", "usage");
}

/**
 * Ensure a directory exists
 */
async function ensureDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
}

/**
 * Format number for CSV export
 */
function formatCsvNumber(value: number): string {
  return value.toFixed(6);
}

// ─── UsageTracker Class ─────────────────────────────────────────────────────────

/**
 * Usage tracker for recording and querying token usage and costs
 */
export class UsageTracker {
  private dataDir: string;
  private enabled: boolean;
  private todayRecords: UsageRecord[] = [];
  private todayDate: string;
  private flushPromise: Promise<void> | null = null;
  private pendingRecords: UsageRecord[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: UsageTrackerOptions = {}) {
    this.dataDir = options.dataDir ?? getDefaultDataDir();
    this.enabled = options.enabled ?? true;
    this.todayDate = getDateString(Date.now());

    // Flush pending records periodically
    this.flushTimer = setInterval(() => {
      this.flushPending().catch(console.error);
    }, 5000);
  }

  /**
   * Check if tracking is enabled
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Enable or disable tracking
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * Record a usage event
   */
  record(record: Omit<UsageRecord, "timestamp" | "isoTimestamp" | "totalTokens" | "costUsd">): void {
    if (!this.enabled) return;

    const now = Date.now();
    const fullRecord: UsageRecord = {
      ...record,
      timestamp: now,
      isoTimestamp: new Date(now).toISOString(),
      totalTokens: record.inputTokens + record.outputTokens,
      costUsd: calculateCost(record.inputTokens, record.outputTokens, record.model),
    };

    // Check if we need to roll over to a new day
    const today = getDateString(now);
    if (today !== this.todayDate) {
      this.todayDate = today;
      this.todayRecords = [];
    }

    this.todayRecords.push(fullRecord);
    this.pendingRecords.push(fullRecord);

    // Trigger async flush (non-blocking)
    this.flushPending().catch(console.error);
  }

  /**
   * Flush pending records to disk
   */
  private async flushPending(): Promise<void> {
    if (this.pendingRecords.length === 0) return;
    if (this.flushPromise) {
      await this.flushPromise;
      return;
    }

    const recordsToFlush = [...this.pendingRecords];
    this.pendingRecords = [];

    this.flushPromise = this.writeRecords(recordsToFlush);

    try {
      await this.flushPromise;
    } finally {
      this.flushPromise = null;
    }
  }

  /**
   * Write records to JSONL file
   */
  private async writeRecords(records: UsageRecord[]): Promise<void> {
    if (records.length === 0) return;

    // Ensure data directory exists
    await ensureDir(this.dataDir);

    // Group by date
    const byDate = new Map<string, UsageRecord[]>();
    for (const record of records) {
      const date = getDateString(record.timestamp);
      const existing = byDate.get(date) ?? [];
      existing.push(record);
      byDate.set(date, existing);
    }

    // Append to each date file
    for (const [date, dateRecords] of byDate) {
      const filePath = join(this.dataDir, `${date}.jsonl`);
      const lines = dateRecords.map((r) => JSON.stringify(r)).join("\n") + "\n";
      await appendFile(filePath, lines, "utf-8");
    }
  }

  /**
   * Get usage summary for a specific day
   */
  async getDayUsage(date: string): Promise<UsageSummary> {
    const filePath = join(this.dataDir, `${date}.jsonl`);
    const records = await this.loadRecords(filePath);

    const periodStart = new Date(`${date}T00:00:00.000Z`).toISOString();
    const periodEnd = new Date(`${date}T23:59:59.999Z`).toISOString();

    return this.summarizeRecords(records, "day", periodStart, periodEnd);
  }

  /**
   * Get usage summary for a specific month
   */
  async getMonthUsage(yearMonth: string): Promise<UsageSummary> {
    const [year, month] = yearMonth.split("-").map(Number);
    const records: UsageRecord[] = [];

    // Load all daily files for the month
    for (let day = 1; day <= 31; day++) {
      const date = `${yearMonth}-${String(day).padStart(2, "0")}`;
      const filePath = join(this.dataDir, `${date}.jsonl`);
      try {
        const dayRecords = await this.loadRecords(filePath);
        records.push(...dayRecords);
      } catch {
        // File doesn't exist, skip
      }
    }

    const periodStart = new Date(Date.UTC(year, month - 1, 1)).toISOString();
    const periodEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)).toISOString();

    return this.summarizeRecords(records, "month", periodStart, periodEnd);
  }

  /**
   * Get usage summary for a date range
   */
  async getRangeUsage(startDate: string, endDate: string): Promise<UsageSummary> {
    const records: UsageRecord[] = [];
    const start = new Date(startDate);
    const end = new Date(endDate);

    // Iterate through each day in the range
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      const filePath = join(this.dataDir, `${date}.jsonl`);
      try {
        const dayRecords = await this.loadRecords(filePath);
        records.push(...dayRecords);
      } catch {
        // File doesn't exist, skip
      }
    }

    return this.summarizeRecords(records, "all", startDate, endDate);
  }

  /**
   * Get all-time usage summary
   */
  async getAllTimeUsage(): Promise<UsageSummary> {
    const records: UsageRecord[] = [];

    // Load all available daily files
    try {
      const files = await readdir(this.dataDir);
      const jsonlFiles = files.filter((f) => f.endsWith(".jsonl"));

      for (const file of jsonlFiles) {
        const filePath = join(this.dataDir, file);
        const fileRecords = await this.loadRecords(filePath);
        records.push(...fileRecords);
      }
    } catch {
      // Directory doesn't exist yet
    }

    // Include in-memory records that haven't been flushed yet
    const persistedTimestamps = new Set(records.map((r) => r.timestamp));
    const memoryRecords = this.todayRecords.filter((r) => !persistedTimestamps.has(r.timestamp));
    records.push(...memoryRecords);

    const sorted = records.sort((a, b) => a.timestamp - b.timestamp);
    const periodStart = sorted[0]?.isoTimestamp ?? new Date().toISOString();
    const periodEnd = sorted[sorted.length - 1]?.isoTimestamp ?? new Date().toISOString();

    return this.summarizeRecords(records, "all", periodStart, periodEnd);
  }

  /**
   * Get available usage dates
   */
  async getAvailableDates(): Promise<string[]> {
    try {
      const files = await readdir(this.dataDir);
      return files
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => f.replace(".jsonl", ""))
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * Get available usage months
   */
  async getAvailableMonths(): Promise<string[]> {
    const dates = await this.getAvailableDates();
    const months = new Set(dates.map((d) => d.slice(0, 7)));
    return Array.from(months).sort();
  }

  /**
   * Export usage to CSV format
   */
  async exportToCsv(startDate?: string, endDate?: string): Promise<string> {
    const records: UsageRecord[] = [];

    if (startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);

      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const date = d.toISOString().slice(0, 10);
        const filePath = join(this.dataDir, `${date}.jsonl`);
        try {
          const dayRecords = await this.loadRecords(filePath);
          records.push(...dayRecords);
        } catch {
          // File doesn't exist, skip
        }
      }
    } else {
      // Export all available records
      try {
        const files = await readdir(this.dataDir);
        const jsonlFiles = files.filter((f) => f.endsWith(".jsonl"));

        for (const file of jsonlFiles) {
          const filePath = join(this.dataDir, file);
          const fileRecords = await this.loadRecords(filePath);
          records.push(...fileRecords);
        }
      } catch {
        // Directory doesn't exist yet
      }
    }

    // Sort by timestamp
    records.sort((a, b) => a.timestamp - b.timestamp);

    // Build CSV
    const headers = [
      "timestamp",
      "model",
      "provider",
      "input_tokens",
      "output_tokens",
      "total_tokens",
      "cost_usd",
      "session_id",
      "account_id",
      "channel",
    ];

    const rows = records.map((r) => [
      r.isoTimestamp,
      r.model,
      r.provider,
      r.inputTokens,
      r.outputTokens,
      r.totalTokens,
      formatCsvNumber(r.costUsd),
      r.sessionId ?? "",
      r.accountId ?? "",
      r.channel,
    ]);

    const csv = [
      headers.join(","),
      ...rows.map((row) => row.map((cell) => `"${cell}"`).join(",")),
    ].join("\n");

    return csv;
  }

  /**
   * Load records from a JSONL file
   */
  private async loadRecords(filePath: string): Promise<UsageRecord[]> {
    try {
      const content = await readFile(filePath, "utf-8");
      const lines = content.trim().split("\n");
      return lines
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as UsageRecord);
    } catch {
      return [];
    }
  }

  /**
   * Summarize records into a usage summary
   */
  private summarizeRecords(
    records: UsageRecord[],
    period: UsageSummary["period"],
    periodStart: string,
    periodEnd: string
  ): UsageSummary {
    const summary: UsageSummary = {
      period,
      periodStart,
      periodEnd,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      requestCount: records.length,
      byModel: {},
      byProvider: {},
    };

    for (const record of records) {
      summary.totalInputTokens += record.inputTokens;
      summary.totalOutputTokens += record.outputTokens;
      summary.totalTokens += record.totalTokens;
      summary.totalCostUsd += record.costUsd;

      // By model
      if (!summary.byModel[record.model]) {
        summary.byModel[record.model] = {
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: 0,
        };
      }
      const modelStats = summary.byModel[record.model];
      modelStats.requests++;
      modelStats.inputTokens += record.inputTokens;
      modelStats.outputTokens += record.outputTokens;
      modelStats.totalTokens += record.totalTokens;
      modelStats.costUsd += record.costUsd;

      // By provider
      if (!summary.byProvider[record.provider]) {
        summary.byProvider[record.provider] = {
          requests: 0,
          tokens: 0,
          costUsd: 0,
        };
      }
      const providerStats = summary.byProvider[record.provider];
      providerStats.requests++;
      providerStats.tokens += record.totalTokens;
      providerStats.costUsd += record.costUsd;
    }

    return summary;
  }

  /**
   * Get today's in-memory records (for real-time display)
   */
  getTodayRecords(): UsageRecord[] {
    const today = getDateString(Date.now());
    if (today !== this.todayDate) {
      this.todayDate = today;
      this.todayRecords = [];
    }
    return [...this.todayRecords];
  }

  /**
   * Get today's usage summary (combines in-memory + disk)
   */
  async getTodayUsage(): Promise<UsageSummary> {
    const today = getDateString(Date.now());

    // Load persisted records
    const filePath = join(this.dataDir, `${today}.jsonl`);
    const persistedRecords = await this.loadRecords(filePath);

    // Combine with in-memory records (avoiding duplicates by timestamp)
    const persistedTimestamps = new Set(persistedRecords.map((r) => r.timestamp));
    const memoryRecords = this.todayRecords.filter((r) => !persistedTimestamps.has(r.timestamp));

    const allRecords = [...persistedRecords, ...memoryRecords];

    const periodStart = new Date(`${today}T00:00:00.000Z`).toISOString();
    const periodEnd = new Date(`${today}T23:59:59.999Z`).toISOString();

    return this.summarizeRecords(allRecords, "day", periodStart, periodEnd);
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    // Final flush
    this.flushPending().catch(console.error);
  }
}

// ─── Factory Function ──────────────────────────────────────────────────────────

/**
 * Create a usage tracker instance
 */
export function createUsageTracker(options?: UsageTrackerOptions): UsageTracker {
  return new UsageTracker(options);
}

// ─── Singleton Instance ────────────────────────────────────────────────────────

let defaultTracker: UsageTracker | null = null;

/**
 * Get the default usage tracker instance
 */
export function getUsageTracker(): UsageTracker {
  if (!defaultTracker) {
    defaultTracker = createUsageTracker();
  }
  return defaultTracker;
}

/**
 * Set the default usage tracker instance
 */
export function setUsageTracker(tracker: UsageTracker | null): void {
  defaultTracker = tracker;
}
