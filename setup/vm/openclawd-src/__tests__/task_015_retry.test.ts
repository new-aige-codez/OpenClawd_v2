// ─── Test: Cron Retry Policy ────────────────────────────────────────────────────
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  RetryManager,
  RetryPolicy,
  RetryState,
  createRetryManager,
  DEFAULT_RETRY_POLICY,
  calculateBackoffDelay,
  resetRetryManager,
} from "../src/cron/retry.js";

describe("RetryManager", () => {
  let retryManager: RetryManager;
  let mockLogger: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockLogger = vi.fn();
    retryManager = createRetryManager(undefined, mockLogger);
  });

  afterEach(() => {
    retryManager.cleanup();
    resetRetryManager();
  });

  describe("calculateBackoffDelay", () => {
    it("should calculate exponential backoff correctly", () => {
      const policy: RetryPolicy = {
        maxAttempts: 3,
        baseDelayMs: 1000,
        maxDelayMs: 60000,
        multiplier: 2,
      };

      // First attempt (attempt = 0): 1000 * 2^0 = 1000
      expect(calculateBackoffDelay(0, policy)).toBe(1000);

      // Second attempt (attempt = 1): 1000 * 2^1 = 2000
      expect(calculateBackoffDelay(1, policy)).toBe(2000);

      // Third attempt (attempt = 2): 1000 * 2^2 = 4000
      expect(calculateBackoffDelay(2, policy)).toBe(4000);
    });

    it("should cap delay at maxDelayMs", () => {
      const policy: RetryPolicy = {
        maxAttempts: 5,
        baseDelayMs: 1000,
        maxDelayMs: 5000,
        multiplier: 2,
      };

      // Attempt 10 would be 1000 * 2^10 = 1024000, but capped at 5000
      expect(calculateBackoffDelay(10, policy)).toBe(5000);
    });

    it("should use default policy values when not specified", () => {
      const delay = calculateBackoffDelay(0, DEFAULT_RETRY_POLICY);
      expect(delay).toBe(DEFAULT_RETRY_POLICY.baseDelayMs);
    });
  });

  describe("recordSuccess", () => {
    it("should clear retry state on success", () => {
      retryManager.recordFailure("test-job", "Error 1");
      expect(retryManager.getRetryState("test-job")).toBeDefined();

      retryManager.recordSuccess("test-job");
      expect(retryManager.getRetryState("test-job")).toBeUndefined();
    });

    it("should cancel pending retries on success", () => {
      retryManager.recordFailure("test-job", "Error 1");
      expect(retryManager.hasPendingRetry("test-job")).toBe(true);

      retryManager.recordSuccess("test-job");
      expect(retryManager.hasPendingRetry("test-job")).toBe(false);
    });
  });

  describe("recordFailure", () => {
    it("should initialize retry state on first failure", () => {
      const retryScheduled = retryManager.recordFailure("test-job", "First error");

      expect(retryScheduled).toBe(true);
      const state = retryManager.getRetryState("test-job");
      expect(state).toBeDefined();
      expect(state?.attempt).toBe(1);
      expect(state?.lastError).toBe("First error");
      expect(state?.isScheduled).toBe(true);
    });

    it("should increment attempt counter on subsequent failures", () => {
      retryManager.recordFailure("test-job", "Error 1");
      retryManager.cancelPendingRetry("test-job"); // Simulate retry executed

      retryManager.recordFailure("test-job", "Error 2");

      const state = retryManager.getRetryState("test-job");
      expect(state?.attempt).toBe(2);
      expect(state?.history.length).toBe(2);
    });

    it("should not schedule retry when max attempts exceeded", () => {
      const shortPolicy: Partial<RetryPolicy> = { maxAttempts: 2 };
      retryManager.setPolicy({ ...DEFAULT_RETRY_POLICY, ...shortPolicy });

      // First failure
      retryManager.recordFailure("test-job", "Error 1");

      // Second failure (simulating retry)
      retryManager.cancelPendingRetry("test-job");
      retryManager.recordFailure("test-job", "Error 2");

      // Third failure should not schedule retry (max attempts = 2)
      retryManager.cancelPendingRetry("test-job");
      const retryScheduled = retryManager.recordFailure("test-job", "Error 3");

      expect(retryScheduled).toBe(false);
      const state = retryManager.getRetryState("test-job");
      expect(state?.attempt).toBe(2); // Should stay at max
    });

    it("should record retry history", () => {
      retryManager.recordFailure("test-job", "Error 1");

      const state = retryManager.getRetryState("test-job");
      expect(state?.history.length).toBe(1);
      expect(state?.history[0].attempt).toBe(1);
      expect(state?.history[0].success).toBe(false);
      expect(state?.history[0].error).toBe("Error 1");
    });
  });

  describe("canRetry", () => {
    it("should return true for jobs with no retry state", () => {
      expect(retryManager.canRetry("new-job")).toBe(true);
    });

    it("should return true when attempts remaining", () => {
      retryManager.recordFailure("test-job", "Error");
      expect(retryManager.canRetry("test-job")).toBe(true);
    });

    it("should return false when max attempts exceeded", () => {
      const shortPolicy: Partial<RetryPolicy> = { maxAttempts: 1 };
      retryManager.setPolicy({ ...DEFAULT_RETRY_POLICY, ...shortPolicy });

      retryManager.recordFailure("test-job", "Error");

      expect(retryManager.canRetry("test-job")).toBe(false);
    });
  });

  describe("cancelPendingRetry", () => {
    it("should cancel a pending retry", () => {
      retryManager.recordFailure("test-job", "Error");

      const cancelled = retryManager.cancelPendingRetry("test-job");

      expect(cancelled).toBe(true);
      expect(retryManager.hasPendingRetry("test-job")).toBe(false);
    });

    it("should return false if no pending retry exists", () => {
      const cancelled = retryManager.cancelPendingRetry("non-existent");
      expect(cancelled).toBe(false);
    });

    it("should update state when retry is cancelled", () => {
      retryManager.recordFailure("test-job", "Error");
      retryManager.cancelPendingRetry("test-job");

      const state = retryManager.getRetryState("test-job");
      expect(state?.isScheduled).toBe(false);
      expect(state?.nextRetryAt).toBeUndefined();
    });
  });

  describe("getStats", () => {
    it("should return correct statistics", () => {
      retryManager.recordFailure("job1", "Error");
      retryManager.recordFailure("job2", "Error");

      const stats = retryManager.getStats();

      expect(stats.totalJobs).toBe(2);
      expect(stats.pendingRetries).toBe(2);
      expect(stats.maxAttempts).toBe(DEFAULT_RETRY_POLICY.maxAttempts);
    });
  });

  describe("export and import retry states", () => {
    it("should export retry states", () => {
      retryManager.recordFailure("job1", "Error 1");
      retryManager.recordFailure("job2", "Error 2");

      const exported = retryManager.exportRetryStates();

      expect(exported.length).toBe(2);
      expect(exported.find((e) => e.jobName === "job1")).toBeDefined();
      expect(exported.find((e) => e.jobName === "job2")).toBeDefined();
    });

    it("should import retry states", () => {
      retryManager.recordFailure("job1", "Error");
      const exported = retryManager.exportRetryStates();

      const newManager = createRetryManager();
      newManager.importRetryStates(exported);

      expect(newManager.getRetryState("job1")).toBeDefined();
      newManager.cleanup();
    });

    it("should not import states that have exceeded max attempts", () => {
      const shortPolicy: Partial<RetryPolicy> = { maxAttempts: 1 };
      retryManager.setPolicy({ ...DEFAULT_RETRY_POLICY, ...shortPolicy });
      retryManager.recordFailure("job1", "Error");
      retryManager.cancelPendingRetry("job1");

      // Now exceed max attempts
      retryManager.recordFailure("job1", "Error 2");

      const exported = retryManager.exportRetryStates();

      const newManager = createRetryManager({ maxAttempts: 1 });
      newManager.importRetryStates(exported);

      // Should not import since it's at max attempts
      expect(newManager.getRetryState("job1")).toBeUndefined();
      newManager.cleanup();
    });
  });

  describe("retry callback", () => {
    it("should execute retry callback after delay", async () => {
      vi.useFakeTimers();

      const mockCallback = vi.fn();
      retryManager.setRetryCallback(mockCallback);

      retryManager.recordFailure("test-job", "Error");

      // Fast-forward time by the delay
      const state = retryManager.getRetryState("test-job");
      const delay = state?.history[0].delayMs ?? 1000;

      await vi.advanceTimersByTimeAsync(delay);

      expect(mockCallback).toHaveBeenCalledWith("test-job");

      vi.useRealTimers();
    });
  });

  describe("logging", () => {
    it("should log retry scheduling", () => {
      retryManager.recordFailure("test-job", "Test error");

      expect(mockLogger).toHaveBeenCalledWith(
        expect.stringContaining("Scheduling retry"),
        "warn"
      );
    });

    it("should log max attempts exceeded", () => {
      const shortPolicy: Partial<RetryPolicy> = { maxAttempts: 1 };
      retryManager.setPolicy({ ...DEFAULT_RETRY_POLICY, ...shortPolicy });

      // First failure schedules a retry (attempt 1/1)
      retryManager.recordFailure("test-job", "Test error");
      retryManager.cancelPendingRetry("test-job");

      // Second failure exceeds max attempts
      retryManager.recordFailure("test-job", "Test error 2");

      expect(mockLogger).toHaveBeenCalledWith(
        expect.stringContaining("exceeded max retry attempts"),
        "error"
      );
    });

    it("should log retry cancellation", () => {
      retryManager.recordFailure("test-job", "Error");
      mockLogger.mockClear();

      retryManager.cancelPendingRetry("test-job");

      expect(mockLogger).toHaveBeenCalledWith(
        expect.stringContaining("Cancelled pending retry"),
        "info"
      );
    });
  });
});

describe("RetryPolicy validation", () => {
  it("should use default values for unspecified policy fields", () => {
    const manager = createRetryManager({ maxAttempts: 5 });
    const policy = manager.getPolicy();

    expect(policy.maxAttempts).toBe(5);
    expect(policy.baseDelayMs).toBe(DEFAULT_RETRY_POLICY.baseDelayMs);
    expect(policy.maxDelayMs).toBe(DEFAULT_RETRY_POLICY.maxDelayMs);
    expect(policy.multiplier).toBe(DEFAULT_RETRY_POLICY.multiplier);

    manager.cleanup();
  });

  it("should allow custom policy values", () => {
    const customPolicy: Partial<RetryPolicy> = {
      maxAttempts: 10,
      baseDelayMs: 500,
      maxDelayMs: 30000,
      multiplier: 3,
    };

    const manager = createRetryManager(customPolicy);
    const policy = manager.getPolicy();

    expect(policy.maxAttempts).toBe(10);
    expect(policy.baseDelayMs).toBe(500);
    expect(policy.maxDelayMs).toBe(30000);
    expect(policy.multiplier).toBe(3);

    manager.cleanup();
  });
});
