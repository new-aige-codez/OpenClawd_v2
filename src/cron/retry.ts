// ─── OpenClawd: Cron Job Retry Policy ───────────────────────────────────────────
// Provides configurable retry logic with exponential backoff for failed cron jobs.

/** Retry policy configuration */
export interface RetryPolicy {
  /** Maximum number of retry attempts (default: 3) */
  maxAttempts: number;
  /** Base delay in milliseconds for exponential backoff (default: 1000) */
  baseDelayMs: number;
  /** Maximum delay cap in milliseconds (default: 60000) */
  maxDelayMs: number;
  /** Multiplier for exponential backoff (default: 2) */
  multiplier: number;
}

/** Default retry policy */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 60000,
  multiplier: 2,
};

/** Retry state tracked per job */
export interface RetryState {
  /** Current attempt number (0 = initial attempt, 1+ = retries) */
  attempt: number;
  /** Timestamp of last attempt */
  lastAttemptAt: string;
  /** Timestamp of next scheduled retry (if pending) */
  nextRetryAt?: string;
  /** Error message from last failure */
  lastError?: string;
  /** Whether retry is currently scheduled */
  isScheduled: boolean;
  /** History of retry attempts */
  history: RetryAttempt[];
}

/** Record of a single retry attempt */
export interface RetryAttempt {
  /** Attempt number (1 = first retry after initial failure) */
  attempt: number;
  /** When the attempt was made */
  timestamp: string;
  /** Delay before this attempt in ms */
  delayMs: number;
  /** Whether this attempt succeeded */
  success: boolean;
  /** Error message if failed */
  error?: string;
}

/** Pending retry entry */
interface PendingRetry {
  jobName: string;
  scheduledAt: string;
  delayMs: number;
  timerId?: ReturnType<typeof setTimeout>;
}

/** Callback for executing a retry */
export type RetryCallback = (jobName: string) => Promise<void>;

/** Logger function type */
export type RetryLogger = (
  message: string,
  level: "debug" | "info" | "warn" | "error"
) => void;

/**
 * Calculate exponential backoff delay
 * Formula: delay = min(baseDelay * multiplier^attempt, maxDelay)
 */
export function calculateBackoffDelay(
  attempt: number,
  policy: RetryPolicy
): number {
  const delay = policy.baseDelayMs * Math.pow(policy.multiplier, attempt);
  return Math.min(delay, policy.maxDelayMs);
}

/**
 * Retry Manager - handles retry scheduling and state tracking
 */
export class RetryManager {
  private retryStates: Map<string, RetryState> = new Map();
  private pendingRetries: Map<string, PendingRetry> = new Map();
  private policy: RetryPolicy;
  private log: RetryLogger;
  private onRetry: RetryCallback | null = null;

  constructor(
    policy: Partial<RetryPolicy> = {},
    logger?: RetryLogger
  ) {
    this.policy = { ...DEFAULT_RETRY_POLICY, ...policy };
    this.log = logger ?? (() => {});
  }

  /**
   * Set the callback for executing retries
   */
  setRetryCallback(callback: RetryCallback): void {
    this.onRetry = callback;
  }

  /**
   * Get the current retry policy
   */
  getPolicy(): RetryPolicy {
    return { ...this.policy };
  }

  /**
   * Update the retry policy
   */
  setPolicy(policy: Partial<RetryPolicy>): void {
    this.policy = { ...this.policy, ...policy };
  }

  /**
   * Get retry state for a job
   */
  getRetryState(jobName: string): RetryState | undefined {
    return this.retryStates.get(jobName);
  }

  /**
   * Check if a job has pending retries
   */
  hasPendingRetry(jobName: string): boolean {
    return this.pendingRetries.has(jobName);
  }

  /**
   * Check if a job can be retried (hasn't exceeded max attempts)
   */
  canRetry(jobName: string): boolean {
    const state = this.retryStates.get(jobName);
    if (!state) return true;
    return state.attempt < this.policy.maxAttempts;
  }

  /**
   * Record a successful execution - reset retry state
   */
  recordSuccess(jobName: string): void {
    const state = this.retryStates.get(jobName);

    // Cancel any pending retry
    this.cancelPendingRetry(jobName);

    // Reset retry state on success
    if (state && state.attempt > 0) {
      this.log(
        `Job ${jobName} succeeded after ${state.attempt} retry attempt(s)`,
        "info"
      );
    }

    // Clear retry state on success
    this.retryStates.delete(jobName);
  }

  /**
   * Record a failed execution - schedule retry if possible
   */
  recordFailure(
    jobName: string,
    error: string,
    immediateCallback?: RetryCallback
  ): boolean {
    let state = this.retryStates.get(jobName);

    if (!state) {
      // Initialize retry state on first failure
      state = {
        attempt: 0,
        lastAttemptAt: new Date().toISOString(),
        lastError: error,
        isScheduled: false,
        history: [],
      };
      this.retryStates.set(jobName, state);
    } else {
      state.lastError = error;
      state.lastAttemptAt = new Date().toISOString();
    }

    // Check if we've exceeded max attempts
    if (state.attempt >= this.policy.maxAttempts) {
      this.log(
        `Job ${jobName} exceeded max retry attempts (${this.policy.maxAttempts}). Last error: ${error}`,
        "error"
      );
      this.cancelPendingRetry(jobName);
      return false;
    }

    // Calculate backoff delay
    const delayMs = calculateBackoffDelay(state.attempt, this.policy);
    const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

    // Schedule the retry
    state.attempt++;
    state.nextRetryAt = nextRetryAt;
    state.isScheduled = true;

    // Record attempt in history
    state.history.push({
      attempt: state.attempt,
      timestamp: new Date().toISOString(),
      delayMs,
      success: false,
      error,
    });

    this.log(
      `Scheduling retry ${state.attempt}/${this.policy.maxAttempts} for job ${jobName} in ${delayMs}ms (backoff: ${this.policy.multiplier}x)`,
      "warn"
    );

    // Schedule the retry timer
    this.scheduleRetry(jobName, delayMs, immediateCallback);

    return true;
  }

  /**
   * Schedule a retry after the calculated delay
   */
  private scheduleRetry(
    jobName: string,
    delayMs: number,
    immediateCallback?: RetryCallback
  ): void {
    // Cancel any existing pending retry
    this.cancelPendingRetry(jobName);

    const scheduledAt = new Date().toISOString();

    const pending: PendingRetry = {
      jobName,
      scheduledAt,
      delayMs,
    };

    pending.timerId = setTimeout(async () => {
      this.pendingRetries.delete(jobName);

      // Update state to indicate retry is being executed
      const state = this.retryStates.get(jobName);
      if (state) {
        state.isScheduled = false;
        state.nextRetryAt = undefined;
      }

      // Execute the retry
      const callback = immediateCallback ?? this.onRetry;
      if (callback) {
        try {
          this.log(`Executing retry for job ${jobName}`, "info");
          await callback(jobName);
        } catch (err) {
          // The callback will record the failure through recordFailure
          // But if it throws synchronously, log it
          this.log(
            `Retry callback error for ${jobName}: ${err instanceof Error ? err.message : String(err)}`,
            "error"
          );
        }
      }
    }, delayMs);

    this.pendingRetries.set(jobName, pending);
  }

  /**
   * Cancel a pending retry
   */
  cancelPendingRetry(jobName: string): boolean {
    const pending = this.pendingRetries.get(jobName);
    if (pending) {
      if (pending.timerId) {
        clearTimeout(pending.timerId);
      }
      this.pendingRetries.delete(jobName);

      const state = this.retryStates.get(jobName);
      if (state) {
        state.isScheduled = false;
        state.nextRetryAt = undefined;
      }

      this.log(`Cancelled pending retry for job ${jobName}`, "info");
      return true;
    }
    return false;
  }

  /**
   * Clear retry state for a job
   */
  clearRetryState(jobName: string): boolean {
    this.cancelPendingRetry(jobName);
    return this.retryStates.delete(jobName);
  }

  /**
   * Get all jobs with pending retries
   */
  getPendingRetryJobs(): string[] {
    return Array.from(this.pendingRetries.keys());
  }

  /**
   * Get all retry states
   */
  getAllRetryStates(): Map<string, RetryState> {
    return new Map(this.retryStates);
  }

  /**
   * Export retry states for persistence
   */
  exportRetryStates(): Array<{ jobName: string; state: RetryState }> {
    return Array.from(this.retryStates.entries()).map(([jobName, state]) => ({
      jobName,
      state,
    }));
  }

  /**
   * Import retry states from persistence
   * Note: Does not reschedule timers - call reschedulePendingRetries() after import
   */
  importRetryStates(
    states: Array<{ jobName: string; state: RetryState }>
  ): void {
    for (const { jobName, state } of states) {
      // Don't import states that are already at max attempts
      if (state.attempt < this.policy.maxAttempts) {
        this.retryStates.set(jobName, state);
      }
    }
  }

  /**
   * Reschedule any pending retries after import
   */
  reschedulePendingRetries(callback?: RetryCallback): number {
    let rescheduled = 0;

    for (const [jobName, state] of this.retryStates) {
      // Skip if not scheduled or already has a pending timer
      if (!state.isScheduled || this.pendingRetries.has(jobName)) {
        continue;
      }

      // Calculate remaining delay from nextRetryAt
      if (state.nextRetryAt) {
        const nextRetryTime = new Date(state.nextRetryAt).getTime();
        const remainingDelay = Math.max(0, nextRetryTime - Date.now());

        if (remainingDelay > 0 && state.attempt < this.policy.maxAttempts) {
          this.scheduleRetry(jobName, remainingDelay, callback);
          rescheduled++;
        }
      }
    }

    if (rescheduled > 0) {
      this.log(`Rescheduled ${rescheduled} pending retry(es)`, "info");
    }

    return rescheduled;
  }

  /**
   * Clean up all retry timers
   */
  cleanup(): void {
    for (const [jobName] of this.pendingRetries) {
      this.cancelPendingRetry(jobName);
    }
    this.retryStates.clear();
  }

  /**
   * Get statistics about retry state
   */
  getStats(): {
    totalJobs: number;
    pendingRetries: number;
    maxAttempts: number;
    currentPolicy: RetryPolicy;
  } {
    return {
      totalJobs: this.retryStates.size,
      pendingRetries: this.pendingRetries.size,
      maxAttempts: this.policy.maxAttempts,
      currentPolicy: this.policy,
    };
  }
}

/**
 * Create a new retry manager
 */
export function createRetryManager(
  policy?: Partial<RetryPolicy>,
  logger?: RetryLogger
): RetryManager {
  return new RetryManager(policy, logger);
}

// Singleton instance for convenience
let defaultManager: RetryManager | null = null;

/**
 * Get the default retry manager instance
 */
export function getRetryManager(): RetryManager {
  if (!defaultManager) {
    defaultManager = createRetryManager();
  }
  return defaultManager;
}

/**
 * Reset the default retry manager (useful for testing)
 */
export function resetRetryManager(): void {
  if (defaultManager) {
    defaultManager.cleanup();
    defaultManager = null;
  }
}
