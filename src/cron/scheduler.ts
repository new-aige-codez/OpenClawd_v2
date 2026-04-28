// ─── OpenClawd: Cron Job Scheduler with Isolated Sessions ───────────────────────
// Provides cron-based job scheduling with isolated session management.

import { CronExpressionParser } from "cron-parser";
import { getScheduledTaskStore, getMissionQueue } from "../mission.js";
import { createHmac } from "crypto";
import { SessionManager, CronSession, createSessionManager } from "../sessions.js";
import {
  RetryManager,
  RetryPolicy,
  RetryState,
  createRetryManager,
  DEFAULT_RETRY_POLICY,
} from "./retry.js";

/** Job execution result */
export interface JobResult {
  /** Job name */
  name: string;
  /** Run timestamp */
  timestamp: string;
  /** Session ID used for this run */
  sessionId: string;
  /** Whether the session was reused */
  sessionReused: boolean;
  /** Success status */
  success: boolean;
  /** Result data from the job */
  data?: unknown;
  /** Error message if failed */
  error?: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Webhook delivery result (if webhook configured) */
  webhookDelivery?: WebhookDeliveryResult;
}

/** Webhook delivery result */
export interface WebhookDeliveryResult {
  /** Whether delivery was successful */
  success: boolean;
  /** Webhook URL (redacted for security) */
  url: string;
  /** HTTP status code returned */
  statusCode?: number;
  /** Number of attempts made */
  attempts: number;
  /** Error message if failed */
  error?: string;
  /** Delivery timestamp */
  timestamp: string;
}

/** Payload sent to external webhooks */
export interface JobWebhookPayload {
  /** Job name */
  jobName: string;
  /** Job execution timestamp */
  timestamp: string;
  /** Session ID used */
  sessionId: string;
  /** Whether session was reused */
  sessionReused: boolean;
  /** Success status */
  success: boolean;
  /** Result data (if successful) */
  data?: unknown;
  /** Error message (if failed) */
  error?: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Job metadata */
  metadata: {
    /** Job description */
    description?: string;
    /** Job tags */
    tags?: string[];
    /** Run number */
    runNumber: number;
    /** Schedule expression */
    schedule: string;
  };
}

/** Webhook delivery configuration for job results */
export interface JobWebhookConfig {
  /** Webhook URL to POST results to */
  url: string;
  /** Optional: Custom headers to include in the request */
  headers?: Record<string, string>;
  /** Optional: Secret for HMAC signature (X-Signature header) */
  secret?: string;
  /** Optional: Maximum retry attempts (default: 3) */
  maxRetries?: number;
  /** Optional: Base delay for exponential backoff in ms (default: 1000) */
  retryDelayMs?: number;
  /** Optional: Timeout for webhook request in ms (default: 10000) */
  timeoutMs?: number;
  /** Optional: Only deliver on success/failure/always (default: "always") */
  deliverOn?: "success" | "failure" | "always";
}

/** Job definition */
export interface JobDefinition {
  /** Unique job name */
  name: string;
  /** Cron schedule expression (e.g., "0 * * * *" for hourly) */
  schedule: string;
  /** Whether the job is enabled */
  enabled: boolean;
  /** Job handler function */
  handler: JobHandler;
  /** Session configuration for this job */
  sessionConfig?: {
    /** Reuse sessions across runs (default: false) */
    reuseSessions?: boolean;
    /** Max sessions to keep before cleanup (default: 10) */
    maxSessionsPerJob?: number;
    /** Custom session prefix */
    sessionPrefix?: string;
  };
  /** Model to use for this job (optional) */
  model?: string;
  /** Job description */
  description?: string;
  /** Tags for categorization */
  tags?: string[];
  /** Webhook configuration for delivering job results */
  webhook?: JobWebhookConfig;
  /** Retry policy for failed executions */
  retryPolicy?: Partial<RetryPolicy>;
}

/** Job handler function type */
export type JobHandler = (context: JobContext) => Promise<unknown>;

/** Context passed to job handlers */
export interface JobContext {
  /** Session manager for creating isolated sessions */
  sessionManager: SessionManager;
  /** Current job session */
  session: CronSession;
  /** Job definition */
  job: JobDefinition;
  /** Run number for this job */
  runNumber: number;
  /** Logger function */
  log: (message: string, level?: "debug" | "info" | "warn" | "error") => void;
}

/** Scheduler state for a job */
interface JobState {
  definition: JobDefinition;
  runCount: number;
  lastRun?: Date;
  lastResult?: JobResult;
  nextRun?: Date;
  intervalId?: ReturnType<typeof setInterval>;
  /** Current retry state for this job */
  retryState?: RetryState;
}

/** Scheduler configuration */
export interface SchedulerConfig {
  /** Check interval in milliseconds (default: 60000 = 1 minute) */
  checkIntervalMs: number;
  /** Enable/disable the scheduler */
  enabled: boolean;
  /** Default session configuration for all jobs */
  defaultSessionConfig?: {
    reuseSessions?: boolean;
    maxSessionsPerJob?: number;
    sessionPrefix?: string;
  };
  /** Default retry policy for failed jobs */
  defaultRetryPolicy?: Partial<RetryPolicy>;
}

/** Default scheduler configuration */
export const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
  checkIntervalMs: 60000,
  enabled: true,
  defaultSessionConfig: {
    reuseSessions: false,
    maxSessionsPerJob: 10,
    sessionPrefix: "cron",
  },
  defaultRetryPolicy: DEFAULT_RETRY_POLICY,
};

/**
 * Simple cron expression parser
 * Supports: asterisk (any), step values (slash-n), and specific values for each field
 * Format: minute hour day-of-month month day-of-week
 */
export function parseCronExpression(expression: string): {
  shouldRun: (date: Date) => boolean;
  estimateNextRun: (from: Date) => Date;
} {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(
      `Invalid cron expression: ${expression}. Expected 5 fields (minute hour day-of-month month day-of-week)`
    );
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;

  // Parse each field
  const parseField = (
    field: string,
    min: number,
    max: number
  ): number[] | null => {
    if (field === "*") return null; // Any value
    if (field.startsWith("*/")) {
      const step = parseInt(field.slice(2), 10);
      if (isNaN(step) || step <= 0) {
        throw new Error(`Invalid step value in: ${field}`);
      }
      const values: number[] = [];
      for (let i = min; i <= max; i += step) {
        values.push(i);
      }
      return values;
    }
    const value = parseInt(field, 10);
    if (isNaN(value) || value < min || value > max) {
      throw new Error(`Invalid value in: ${field}`);
    }
    return [value];
  };

  const minuteValues = parseField(minute, 0, 59);
  const hourValues = parseField(hour, 0, 23);
  const dayOfMonthValues = parseField(dayOfMonth, 1, 31);
  const monthValues = parseField(month, 1, 12);
  const dayOfWeekValues = parseField(dayOfWeek, 0, 6);

  const shouldRun = (date: Date): boolean => {
    if (minuteValues !== null && !minuteValues.includes(date.getUTCMinutes())) {
      return false;
    }
    if (hourValues !== null && !hourValues.includes(date.getUTCHours())) {
      return false;
    }
    if (dayOfMonthValues !== null && !dayOfMonthValues.includes(date.getUTCDate())) {
      return false;
    }
    if (monthValues !== null && !monthValues.includes(date.getUTCMonth() + 1)) {
      return false;
    }
    if (dayOfWeekValues !== null && !dayOfWeekValues.includes(date.getUTCDay())) {
      return false;
    }
    return true;
  };

  const estimateNextRun = (from: Date): Date => {
    const next = new Date(from);
    // Simple estimation: advance in 1-minute increments
    // More sophisticated parsing would be needed for complex expressions
    next.setUTCSeconds(0, 0);
    next.setUTCMinutes(next.getUTCMinutes() + 1);

    // Limit iterations to prevent infinite loops
    for (let i = 0; i < 366 * 24 * 60; i++) {
      if (shouldRun(next)) {
        return next;
      }
      next.setUTCMinutes(next.getUTCMinutes() + 1);
    }

    // Fallback: return a year from now
    return new Date(from.getTime() + 365 * 24 * 60 * 60 * 1000);
  };

  return { shouldRun, estimateNextRun };
}

/**
 * Generate HMAC-SHA256 signature for webhook payload
 */
function generateWebhookSignature(payload: string, secret: string): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(payload);
  return `sha256=${hmac.digest("hex")}`;
}

/**
 * Redact URL for safe logging (hide credentials, show domain)
 */
function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

/**
 * Sleep for a given number of milliseconds
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deliver job result to external webhook
 *
 * @param config - Webhook configuration
 * @param payload - Job result payload
 * @param log - Logger function
 * @returns Delivery result
 */
export async function deliverJobWebhook(
  config: JobWebhookConfig,
  payload: JobWebhookPayload,
  log: (message: string, level: "debug" | "info" | "warn" | "error") => void
): Promise<WebhookDeliveryResult> {
  const {
    url,
    headers = {},
    secret,
    maxRetries = 3,
    retryDelayMs = 1000,
    timeoutMs = 10000,
  } = config;

  const redactedUrl = redactUrl(url);
  const payloadStr = JSON.stringify(payload);

  // Build headers
  const requestHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "OpenClawd-Cron/1.0",
    ...headers,
  };

  // Add HMAC signature if secret is configured
  if (secret) {
    requestHeaders["X-Signature"] = generateWebhookSignature(payloadStr, secret);
  }

  // Add custom headers for job identification
  requestHeaders["X-Job-Name"] = payload.jobName;
  requestHeaders["X-Job-Success"] = String(payload.success);
  requestHeaders["X-Job-Timestamp"] = payload.timestamp;

  log(
    `Delivering webhook to ${redactedUrl} (job: ${payload.jobName})`,
    "debug"
  );

  let lastError: string | undefined;
  let attempts = 0;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    attempts = attempt;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(url, {
        method: "POST",
        headers: requestHeaders,
        body: payloadStr,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        log(
          `Webhook delivered successfully to ${redactedUrl} (attempt ${attempt}/${maxRetries})`,
          "info"
        );

        return {
          success: true,
          url: redactedUrl,
          statusCode: response.status,
          attempts,
          timestamp: new Date().toISOString(),
        };
      }

      // Non-2xx response
      const responseText = await response.text().catch(() => "");
      lastError = `HTTP ${response.status}: ${responseText.slice(0, 200)}`;

      log(
        `Webhook delivery failed: ${lastError} (attempt ${attempt}/${maxRetries})`,
        "warn"
      );

      // Don't retry on 4xx client errors (except 429)
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        log(
          `Webhook delivery aborted due to client error: HTTP ${response.status}`,
          "error"
        );
        break;
      }
    } catch (error) {
      if (error instanceof Error) {
        if (error.name === "AbortError") {
          lastError = `Request timed out after ${timeoutMs}ms`;
        } else {
          lastError = error.message;
        }
      } else {
        lastError = String(error);
      }

      log(
        `Webhook delivery error: ${lastError} (attempt ${attempt}/${maxRetries})`,
        "warn"
      );
    }

    // Wait before retrying (exponential backoff)
    if (attempt < maxRetries) {
      const delay = retryDelayMs * Math.pow(2, attempt - 1);
      log(`Retrying webhook in ${delay}ms...`, "debug");
      await sleep(delay);
    }
  }

  log(
    `Webhook delivery failed after ${attempts} attempt(s): ${lastError}`,
    "error"
  );

  return {
    success: false,
    url: redactedUrl,
    attempts,
    error: lastError,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Cron Job Scheduler with isolated session support
 */
export class CronScheduler {
  private config: SchedulerConfig;
  private jobs: Map<string, JobState> = new Map();
  private sessionManager: SessionManager;
  private retryManager: RetryManager;
  private checkIntervalId?: ReturnType<typeof setInterval>;
  private lastCheckMinute: number = -1;
  private logs: Array<{ timestamp: string; level: string; message: string }> =
    [];
  private maxLogs = 500;

  constructor(
    config: Partial<SchedulerConfig> = {},
    sessionManager?: SessionManager
  ) {
    this.config = { ...DEFAULT_SCHEDULER_CONFIG, ...config };
    this.sessionManager =
      sessionManager ??
      createSessionManager({
        reuseSessions: this.config.defaultSessionConfig?.reuseSessions ?? false,
        maxSessionsPerJob:
          this.config.defaultSessionConfig?.maxSessionsPerJob ?? 10,
        sessionPrefix: this.config.defaultSessionConfig?.sessionPrefix ?? "cron",
      });

    // Initialize retry manager with logging
    this.retryManager = createRetryManager(
      this.config.defaultRetryPolicy,
      (message, level) => this.log(message, level)
    );

    // Set up retry callback to re-execute jobs
    this.retryManager.setRetryCallback(async (jobName: string) => {
      const state = this.jobs.get(jobName);
      if (state && state.definition.enabled) {
        await this.executeJob(state);
      }
    });
  }

  /**
   * Add a log entry
   */
  private log(
    message: string,
    level: "debug" | "info" | "warn" | "error" = "info"
  ): void {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.shift();
    }
  }

  /**
   * Get logs
   */
  getLogs(): Array<{ timestamp: string; level: string; message: string }> {
    return [...this.logs];
  }

  /**
   * Deliver job result to configured webhook
   */
  private async deliverWebhook(
    definition: JobDefinition,
    result: JobResult,
    runNumber: number
  ): Promise<WebhookDeliveryResult | undefined> {
    const { webhook } = definition;
    if (!webhook) {
      return undefined;
    }

    // Check if we should deliver based on deliverOn setting
    const deliverOn = webhook.deliverOn ?? "always";
    if (deliverOn === "success" && !result.success) {
      this.log(
        `Skipping webhook delivery for ${definition.name} (deliverOn: success, job failed)`,
        "debug"
      );
      return undefined;
    }
    if (deliverOn === "failure" && result.success) {
      this.log(
        `Skipping webhook delivery for ${definition.name} (deliverOn: failure, job succeeded)`,
        "debug"
      );
      return undefined;
    }

    // Build webhook payload
    const payload: JobWebhookPayload = {
      jobName: result.name,
      timestamp: result.timestamp,
      sessionId: result.sessionId,
      sessionReused: result.sessionReused,
      success: result.success,
      data: result.data,
      error: result.error,
      durationMs: result.durationMs,
      metadata: {
        description: definition.description,
        tags: definition.tags,
        runNumber,
        schedule: definition.schedule,
      },
    };

    // Deliver webhook
    return deliverJobWebhook(
      {
        url: webhook.url,
        headers: webhook.headers,
        secret: webhook.secret,
        maxRetries: webhook.maxRetries ?? 3,
        retryDelayMs: webhook.retryDelayMs ?? 1000,
        timeoutMs: webhook.timeoutMs ?? 10000,
      },
      payload,
      (message, level) => this.log(`[${definition.name}] ${message}`, level)
    );
  }

  /**
   * Register a new job
   */
  registerJob(definition: JobDefinition): void {
    if (this.jobs.has(definition.name)) {
      throw new Error(`Job already registered: ${definition.name}`);
    }

    // Validate cron expression
    parseCronExpression(definition.schedule);

    const state: JobState = {
      definition,
      runCount: 0,
    };

    this.jobs.set(definition.name, state);
    this.log(`Registered job: ${definition.name} (${definition.schedule})`);
  }

  /**
   * Unregister a job
   */
  unregisterJob(name: string): boolean {
    const state = this.jobs.get(name);
    if (state) {
      if (state.intervalId) {
        clearInterval(state.intervalId);
      }
      // Cancel any pending retries
      this.retryManager.cancelPendingRetry(name);
      this.retryManager.clearRetryState(name);
      this.jobs.delete(name);
      this.log(`Unregistered job: ${name}`);
      return true;
    }
    return false;
  }

  /**
   * Get a job by name
   */
  getJob(name: string): JobDefinition | undefined {
    return this.jobs.get(name)?.definition;
  }

  /**
   * Get all registered jobs
   */
  getAllJobs(): Array<JobDefinition & { state: { runCount: number; lastRun?: Date; nextRun?: Date } }> {
    return Array.from(this.jobs.entries()).map(([name, state]) => {
      const parser = parseCronExpression(state.definition.schedule);
      const nextRun = state.definition.enabled
        ? parser.estimateNextRun(new Date())
        : undefined;
      return {
        ...state.definition,
        state: {
          runCount: state.runCount,
          lastRun: state.lastRun,
          nextRun,
        },
      };
    });
  }

  /**
   * Enable a job
   */
  enableJob(name: string): boolean {
    const state = this.jobs.get(name);
    if (state) {
      state.definition.enabled = true;
      this.log(`Enabled job: ${name}`);
      return true;
    }
    return false;
  }

  /**
   * Disable a job
   */
  disableJob(name: string): boolean {
    const state = this.jobs.get(name);
    if (state) {
      state.definition.enabled = false;
      this.log(`Disabled job: ${name}`);
      return true;
    }
    return false;
  }

  /**
   * Run a job immediately (bypassing schedule)
   */
  async runJobNow(name: string): Promise<JobResult> {
    const state = this.jobs.get(name);
    if (!state) {
      throw new Error(`Job not found: ${name}`);
    }

    return this.executeJob(state);
  }

  /**
   * Execute a job with isolated session
   */
  private async executeJob(state: JobState): Promise<JobResult> {
    const { definition } = state;
    const startTime = Date.now();
    state.runCount++;

    // Determine session configuration
    const sessionConfig = {
      reuseSessions:
        definition.sessionConfig?.reuseSessions ??
        this.config.defaultSessionConfig?.reuseSessions ??
        false,
    };

    // Find previous session if reuse is enabled
    let reuseFromId: string | undefined;
    if (sessionConfig.reuseSessions) {
      const previousSession = this.sessionManager.getLatestCronSession(
        definition.name
      );
      if (previousSession) {
        reuseFromId = previousSession.id;
      }
    }

    // Create isolated session for this job run
    const session = this.sessionManager.createCronSession(
      definition.name,
      definition.model ?? "default",
      state.runCount,
      reuseFromId
    );

    this.log(
      `Starting job: ${definition.name} (session: ${session.id}, reused: ${session.reused})`
    );

    // Create job context
    const context: JobContext = {
      sessionManager: this.sessionManager,
      session,
      job: definition,
      runNumber: state.runCount,
      log: (message, level = "info") => this.log(`[${definition.name}] ${message}`, level),
    };

    try {
      // Execute the job handler
      const data = await definition.handler(context);

      // Mark session as completed
      this.sessionManager.completeSession(session.id);

      const result: JobResult = {
        name: definition.name,
        timestamp: new Date().toISOString(),
        sessionId: session.id,
        sessionReused: session.reused,
        success: true,
        data,
        durationMs: Date.now() - startTime,
      };

      state.lastRun = new Date();
      state.lastResult = result;

      // Reset retry state on successful execution
      this.retryManager.recordSuccess(definition.name);
      state.retryState = undefined;

      this.log(
        `Job completed: ${definition.name} (${result.durationMs}ms)`,
        "info"
      );

      // Deliver webhook if configured
      if (definition.webhook) {
        try {
          const webhookResult = await this.deliverWebhook(definition, result, state.runCount);
          if (webhookResult) {
            result.webhookDelivery = webhookResult;
          }
        } catch (webhookError) {
          this.log(
            `Webhook delivery error for ${definition.name}: ${webhookError instanceof Error ? webhookError.message : String(webhookError)}`,
            "error"
          );
        }
      }

      return result;
    } catch (error) {
      // Mark session as errored
      this.sessionManager.errorSession(session.id);

      const errorMessage =
        error instanceof Error ? error.message : String(error);

      const result: JobResult = {
        name: definition.name,
        timestamp: new Date().toISOString(),
        sessionId: session.id,
        sessionReused: session.reused,
        success: false,
        error: errorMessage,
        durationMs: Date.now() - startTime,
      };

      state.lastRun = new Date();
      state.lastResult = result;

      // Apply retry policy if configured
      const retryPolicy = definition.retryPolicy ?? this.config.defaultRetryPolicy;
      const maxAttempts = retryPolicy?.maxAttempts ?? DEFAULT_RETRY_POLICY.maxAttempts;

      if (maxAttempts > 0) {
        // Temporarily set the policy for this job if it differs from default
        if (definition.retryPolicy) {
          this.retryManager.setPolicy({
            ...this.config.defaultRetryPolicy,
            ...definition.retryPolicy,
          });
        }

        const retryScheduled = this.retryManager.recordFailure(
          definition.name,
          errorMessage
        );

        // Update state with retry information
        state.retryState = this.retryManager.getRetryState(definition.name);

        if (retryScheduled) {
          this.log(
            `Job failed: ${definition.name} - ${errorMessage}. Retry scheduled (attempt ${state.retryState?.attempt}/${maxAttempts})`,
            "warn"
          );
        } else {
          this.log(
            `Job failed: ${definition.name} - ${errorMessage}. Max retries (${maxAttempts}) exceeded.`,
            "error"
          );
        }

        // Reset to default policy
        if (this.config.defaultRetryPolicy) {
          this.retryManager.setPolicy(this.config.defaultRetryPolicy);
        }
      } else {
        this.log(`Job failed: ${definition.name} - ${errorMessage}`, "error");
      }

      // Deliver webhook if configured
      if (definition.webhook) {
        try {
          const webhookResult = await this.deliverWebhook(definition, result, state.runCount);
          if (webhookResult) {
            result.webhookDelivery = webhookResult;
          }
        } catch (webhookError) {
          this.log(
            `Webhook delivery error for ${definition.name}: ${webhookError instanceof Error ? webhookError.message : String(webhookError)}`,
            "error"
          );
        }
      }

      return result;
    }
  }

  /**
   * Check and run scheduled jobs
   */
  private checkAndRun(): void {
    if (!this.config.enabled) {
      return;
    }

    const now = new Date();
    const currentMinute = now.getHours() * 60 + now.getMinutes();

    // Only check once per minute
    if (currentMinute === this.lastCheckMinute) {
      return;
    }
    this.lastCheckMinute = currentMinute;

    for (const [name, state] of this.jobs) {
      if (!state.definition.enabled) {
        continue;
      }

      try {
        const parser = parseCronExpression(state.definition.schedule);
        if (parser.shouldRun(now)) {
          // Run job asynchronously without awaiting
          this.executeJob(state).catch((error) => {
            this.log(
              `Error running job ${name}: ${
                error instanceof Error ? error.message : String(error)
              }`,
              "error"
            );
          });
        }
      } catch (error) {
        this.log(
          `Error checking schedule for ${name}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          "error"
        );
      }
    }
  }

  /**
   * Start the scheduler
   */
  start(): void {
    if (this.checkIntervalId) {
      return; // Already running
    }

    this.checkIntervalId = setInterval(
      () => this.checkAndRun(),
      this.config.checkIntervalMs
    );

    // Run initial check
    this.checkAndRun();

    this.log("Scheduler started");
  }

  /**
   * Stop the scheduler
   */
  stop(): void {
    if (this.checkIntervalId) {
      clearInterval(this.checkIntervalId);
      this.checkIntervalId = undefined;
    }
    // Clean up pending retry timers
    this.retryManager.cleanup();
    this.log("Scheduler stopped");
  }

  /**
   * Check if the scheduler is running
   */
  isRunning(): boolean {
    return this.checkIntervalId !== undefined;
  }

  /**
   * Get the session manager
   */
  getSessionManager(): SessionManager {
    return this.sessionManager;
  }

  /**
   * Get job sessions
   */
  getJobSessions(jobName: string): CronSession[] {
    return this.sessionManager.getJobSessions(jobName);
  }

  /**
   * Get the retry manager
   */
  getRetryManager(): RetryManager {
    return this.retryManager;
  }

  /**
   * Get retry state for a job
   */
  getJobRetryState(jobName: string): RetryState | undefined {
    return this.retryManager.getRetryState(jobName);
  }

  /**
   * Cancel pending retry for a job
   */
  cancelJobRetry(jobName: string): boolean {
    return this.retryManager.cancelPendingRetry(jobName);
  }

  /**
   * Clean up old sessions for all jobs
   */
  cleanupAllJobSessions(): number {
    let total = 0;
    for (const [name] of this.jobs) {
      total += this.sessionManager.cleanupJobSessions(name);
    }
    return total;
  }

  /**
   * Clean up expired sessions
   */
  cleanupExpiredSessions(): number {
    return this.sessionManager.cleanupExpiredSessions();
  }
}

/**
 * Create a new cron scheduler
 */
export function createCronScheduler(
  config?: Partial<SchedulerConfig>,
  sessionManager?: SessionManager
): CronScheduler {
  return new CronScheduler(config, sessionManager);
}

// Singleton instance for convenience
let defaultScheduler: CronScheduler | null = null;

/**
 * Get the default scheduler instance
 */
export function getDefaultScheduler(): CronScheduler {
  if (!defaultScheduler) {
    defaultScheduler = createCronScheduler();
  }
  return defaultScheduler;
}

/**
 * Reset the default scheduler (useful for testing)
 */
export function resetDefaultScheduler(): void {
  if (defaultScheduler) {
    defaultScheduler.stop();
    defaultScheduler = null;
  }
}

// Re-export retry types for convenience
export type { RetryPolicy, RetryState, RetryAttempt } from "./retry.js";
export { RetryManager, createRetryManager, DEFAULT_RETRY_POLICY, calculateBackoffDelay } from "./retry.js";

// ─── SQLite-backed initScheduler / stopScheduler ──────────────────────────────
// Spec: Pack 4 Mission Control — scheduler queries scheduled_tasks each tick,
// locks tasks, executes via runner, computes next_run via cron-parser.

type SenderFn = (chatId: string, text: string) => Promise<void>;
type RunnerFn = (prompt: string, agentId: string) => Promise<string>;

let sqliteTickInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Start the SQLite-backed scheduled task processor.
 * Call once from server.ts after bot initialization.
 *
 * @param sender  — sends a Telegram message to a chat
 * @param runner  — runs a prompt through the agent system and returns result
 */
export function initScheduler(sender: SenderFn, runner: RunnerFn): void {
  if (sqliteTickInterval) return;

  const store = getScheduledTaskStore();
  // Reset any tasks that were locked mid-run before a crash
  store.resetStuckTasks();

  // Also start the in-memory CronScheduler for programmatic jobs
  getDefaultScheduler().start();

  sqliteTickInterval = setInterval(() => {
    tickSQLiteScheduler(sender, runner).catch((err) => {
      console.error("[scheduler] SQLite tick error:", err);
    });
  }, 60_000);

  // Run first tick immediately so startup doesn't wait 60s
  tickSQLiteScheduler(sender, runner).catch(() => {});
}

/** Stop the SQLite-backed scheduler and the in-memory CronScheduler */
export function stopScheduler(): void {
  if (sqliteTickInterval) {
    clearInterval(sqliteTickInterval);
    sqliteTickInterval = null;
  }
  resetDefaultScheduler();
}

async function tickSQLiteScheduler(sender: SenderFn, runner: RunnerFn): Promise<void> {
  const store = getScheduledTaskStore();
  const now = new Date();
  const due = store.getDueTasks(now);

  for (const task of due) {
    // Lock the task so parallel ticks won't double-execute
    store.markRunning(task.id);

    const TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

    try {
      const resultPromise = runner(task.prompt, task.agentId);
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Task timed out after 10 minutes")), TIMEOUT_MS)
      );

      const result = await Promise.race([resultPromise, timeoutPromise]);

      // Compute next_run using cron-parser
      const nextRun = CronExpressionParser.parse(task.schedule).next().toISOString() ?? new Date(Date.now() + 60_000).toISOString();
      store.updateAfterRun(task.id, result.slice(0, 1000), nextRun);

      await sender(task.chatId, `✅ Scheduled job *${task.id}* completed.\n${result.slice(0, 300)}`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      store.markError(task.id, errorMsg);
      await sender(task.chatId, `❌ Scheduled job *${task.id}* failed: ${errorMsg.slice(0, 200)}`).catch(() => {});
    }
  }

  // Process one pending MissionQueue task per tick (priority order)
  await tickMissionQueue(runner);
}

async function tickMissionQueue(runner: RunnerFn): Promise<void> {
  const queue = getMissionQueue();
  const task = queue.dequeue();
  if (!task) return;

  const TIMEOUT_MS = 10 * 60 * 1000;

  try {
    const resultPromise = runner(
      task.description ? `${task.title}\n\n${task.description}` : task.title,
      task.assignee ?? "local"
    );
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Task timed out after 10 minutes")), TIMEOUT_MS)
    );
    const result = await Promise.race([resultPromise, timeoutPromise]);
    queue.complete(task.id, result.slice(0, 2000));
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    queue.fail(task.id, errorMsg);
  }
}
