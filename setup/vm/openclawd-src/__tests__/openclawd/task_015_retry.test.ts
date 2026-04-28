// ─── OpenClawd: Cron Retry Policy Tests ─────────────────────────────────────────
// Tests for exponential backoff retry logic

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  RetryManager,
  RetryPolicy,
  RetryState,
  calculateBackoffDelay,
  createRetryManager,
  getRetryManager,
  resetRetryManager,
  DEFAULT_RETRY_POLICY,
} from "../../src/cron/retry.js";

describe("calculateBackoffDelay", () => {
  it("calculates exponential backoff correctly", () => {
    const policy: RetryPolicy = {
      maxAttempts: 3,
      baseDelayMs: 1000,
      maxDelayMs: 60000,
      multiplier: 2,
    };

    // Attempt 0: 1000 * 2^0 = 1000
    expect(calculateBackoffDelay(0, policy)).toBe(1000);

    // Attempt 1: 1000 * 2^1 = 2000
    expect(calculateBackoffDelay(1, policy)).toBe(2000);

    // Attempt 2: 1000 * 2^2 = 4000
    expect(calculateBackoffDelay(2, policy)).toBe(4000);

    // Attempt 3: 1000 * 2^3 = 8000
    expect(calculateBackoffDelay(3, policy)).toBe(8000);
  });

  it("respects maxDelayMs cap", () => {
    const policy: RetryPolicy = {
      maxAttempts: 10,
      baseDelayMs: 1000,
      maxDelayMs: 5000,
      multiplier: 2,
    };

    // Attempt 10 would be 1000 * 2^10 = 1024000, but capped at 5000
    expect(calculateBackoffDelay(10, policy)).toBe(5000);
  });

  it("supports custom multiplier", () => {
    const policy: RetryPolicy = {
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 10000,
      multiplier: 3,
    };

    // Attempt 0: 100 * 3^0 = 100
    expect(calculateBackoffDelay(0, policy)).toBe(100);

    // Attempt 1: 100 * 3^1 = 300
    expect(calculateBackoffDelay(1, policy)).toBe(300);

    // Attempt 2: 100 * 3^2 = 900
    expect(calculateBackoffDelay(2, policy)).toBe(900);
  });
});

describe("RetryManager", () => {
  let manager: RetryManager;
  let logs: Array<{ message: string; level: string }>;

  beforeEach(() => {
    logs = [];
    manager = createRetryManager(undefined, (message, level) => {
      logs.push({ message, level });
    });
  });

  afterEach(() => {
    manager.cleanup();
    resetRetryManager();
  });

  describe("constructor", () => {
    it("uses default policy when none provided", () => {
      const defaultManager = createRetryManager();
      expect(defaultManager.getPolicy()).toEqual(DEFAULT_RETRY_POLICY);
      defaultManager.cleanup();
    });

    it("merges custom policy with defaults", () => {
      const customManager = createRetryManager({ maxAttempts: 5 });
      const policy = customManager.getPolicy();
      expect(policy.maxAttempts).toBe(5);
      expect(policy.baseDelayMs).toBe(DEFAULT_RETRY_POLICY.baseDelayMs);
      customManager.cleanup();
    });
  });

  describe("recordSuccess", () => {
    it("clears retry state on success", () => {
      manager.recordFailure("test-job", "Error 1");
      expect(manager.getRetryState("test-job")).toBeDefined();

      manager.recordSuccess("test-job");
      expect(manager.getRetryState("test-job")).toBeUndefined();
    });

    it("cancels pending retries on success", () => {
      manager.recordFailure("test-job", "Error 1");
      expect(manager.hasPendingRetry("test-job")).toBe(true);

      manager.recordSuccess("test-job");
      expect(manager.hasPendingRetry("test-job")).toBe(false);
    });

    it("logs when job succeeds after retries", () => {
      manager.recordFailure("test-job", "Error 1");
      manager.recordFailure("test-job", "Error 2");
      manager.recordSuccess("test-job");

      const successLog = logs.find(
        (l) => l.message.includes("succeeded after") && l.level === "info"
      );
      expect(successLog).toBeDefined();
    });
  });

  describe("recordFailure", () => {
    it("initializes retry state on first failure", () => {
      const scheduled = manager.recordFailure("test-job", "First error");

      expect(scheduled).toBe(true);
      const state = manager.getRetryState("test-job");
      expect(state).toBeDefined();
      expect(state?.attempt).toBe(1);
      expect(state?.lastError).toBe("First error");
      expect(state?.isScheduled).toBe(true);
    });

    it("increments attempt on subsequent failures", async () => {
      manager.recordFailure("test-job", "Error 1");
      const state1 = manager.getRetryState("test-job");
      expect(state1?.attempt).toBe(1);

      // Cancel pending retry and simulate another failure
      manager.cancelPendingRetry("test-job");
      manager.recordFailure("test-job", "Error 2");

      const state2 = manager.getRetryState("test-job");
      expect(state2?.attempt).toBe(2);
    });

    it("returns false when max attempts exceeded", () => {
      const smallManager = createRetryManager({ maxAttempts: 2 });

      // First failure - attempt 1
      smallManager.recordFailure("test-job", "Error 1");
      smallManager.cancelPendingRetry("test-job");

      // Second failure - attempt 2
      smallManager.recordFailure("test-job", "Error 2");
      smallManager.cancelPendingRetry("test-job");

      // Third failure - should be rejected (max 2 attempts)
      const scheduled = smallManager.recordFailure("test-job", "Error 3");
      expect(scheduled).toBe(false);

      smallManager.cleanup();
    });

    it("calculates correct backoff delay", async () => {
      const before = Date.now();
      manager.recordFailure("test-job", "Error");

      const state = manager.getRetryState("test-job");
      expect(state?.history).toHaveLength(1);
      expect(state?.history[0].delayMs).toBeGreaterThan(0);
    });

    it("logs retry scheduling", () => {
      manager.recordFailure("test-job", "Test error");

      const warnLog = logs.find(
        (l) => l.message.includes("Scheduling retry") && l.level === "warn"
      );
      expect(warnLog).toBeDefined();
      expect(warnLog?.message).toContain("1/3"); // attempt 1 of 3
    });

    it("logs when max attempts exceeded", () => {
      const smallManager = createRetryManager({ maxAttempts: 1 }, (message, level) => {
        logs.push({ message, level });
      });

      smallManager.recordFailure("test-job", "Error 1");
      smallManager.cancelPendingRetry("test-job");
      smallManager.recordFailure("test-job", "Error 2");

      const errorLog = logs.find(
        (l) => l.message.includes("exceeded max retry attempts") && l.level === "error"
      );
      expect(errorLog).toBeDefined();

      smallManager.cleanup();
    });
  });

  describe("retry execution", () => {
    it("executes retry callback after delay", async () => {
      const executions: string[] = [];
      manager.setRetryCallback(async (jobName) => {
        executions.push(jobName);
      });

      manager.recordFailure("test-job", "Error");

      // Wait for the retry to execute (with small buffer)
      await new Promise((resolve) => setTimeout(resolve, 1100));

      expect(executions).toContain("test-job");
    });

    it("records attempt history", () => {
      manager.recordFailure("test-job", "Error 1");
      manager.cancelPendingRetry("test-job");
      manager.recordFailure("test-job", "Error 2");

      const state = manager.getRetryState("test-job");
      expect(state?.history).toHaveLength(2);
      expect(state?.history[0].error).toBe("Error 1");
      expect(state?.history[1].error).toBe("Error 2");
    });
  });

  describe("cancelPendingRetry", () => {
    it("returns false when no pending retry exists", () => {
      expect(manager.cancelPendingRetry("nonexistent")).toBe(false);
    });

    it("cancels pending retry and returns true", () => {
      manager.recordFailure("test-job", "Error");
      expect(manager.hasPendingRetry("test-job")).toBe(true);

      const cancelled = manager.cancelPendingRetry("test-job");
      expect(cancelled).toBe(true);
      expect(manager.hasPendingRetry("test-job")).toBe(false);
    });

    it("clears timer to prevent execution", async () => {
      const executions: string[] = [];
      manager.setRetryCallback(async (jobName) => {
        executions.push(jobName);
      });

      manager.recordFailure("test-job", "Error");
      manager.cancelPendingRetry("test-job");

      // Wait longer than the retry delay
      await new Promise((resolve) => setTimeout(resolve, 1200));

      expect(executions).not.toContain("test-job");
    });
  });

  describe("canRetry", () => {
    it("returns true when no retry state exists", () => {
      expect(manager.canRetry("new-job")).toBe(true);
    });

    it("returns true when under max attempts", () => {
      manager.recordFailure("test-job", "Error");
      expect(manager.canRetry("test-job")).toBe(true);
    });

    it("returns false when at max attempts", () => {
      const smallManager = createRetryManager({ maxAttempts: 1 });
      smallManager.recordFailure("test-job", "Error");
      smallManager.cancelPendingRetry("test-job");
      smallManager.recordFailure("test-job", "Error");

      expect(smallManager.canRetry("test-job")).toBe(false);
      smallManager.cleanup();
    });
  });

  describe("persistence", () => {
    it("exports retry states", () => {
      manager.recordFailure("job1", "Error 1");
      manager.recordFailure("job2", "Error 2");

      const exported = manager.exportRetryStates();
      expect(exported).toHaveLength(2);
      expect(exported.find((e) => e.jobName === "job1")).toBeDefined();
      expect(exported.find((e) => e.jobName === "job2")).toBeDefined();
    });

    it("imports retry states", () => {
      manager.recordFailure("job1", "Error");
      const exported = manager.exportRetryStates();
      manager.cleanup();

      const newManager = createRetryManager();
      newManager.importRetryStates(exported);

      const state = newManager.getRetryState("job1");
      expect(state).toBeDefined();
      expect(state?.lastError).toBe("Error");

      newManager.cleanup();
    });

    it("does not import states at max attempts", () => {
      const smallManager = createRetryManager({ maxAttempts: 1 });
      smallManager.recordFailure("job1", "Error");
      smallManager.cancelPendingRetry("job1");
      smallManager.recordFailure("job1", "Error 2");

      const exported = smallManager.exportRetryStates();
      smallManager.cleanup();

      const newManager = createRetryManager({ maxAttempts: 1 });
      newManager.importRetryStates(exported);

      // State should not be imported since it's at max attempts
      expect(newManager.getRetryState("job1")).toBeUndefined();

      newManager.cleanup();
    });
  });

  describe("getStats", () => {
    it("returns correct statistics", () => {
      manager.recordFailure("job1", "Error");
      manager.recordFailure("job2", "Error");

      const stats = manager.getStats();
      expect(stats.totalJobs).toBe(2);
      expect(stats.pendingRetries).toBe(2);
      expect(stats.maxAttempts).toBe(DEFAULT_RETRY_POLICY.maxAttempts);
    });
  });

  describe("cleanup", () => {
    it("clears all state", () => {
      manager.recordFailure("job1", "Error");
      manager.recordFailure("job2", "Error");

      manager.cleanup();

      expect(manager.getRetryState("job1")).toBeUndefined();
      expect(manager.getRetryState("job2")).toBeUndefined();
      expect(manager.getPendingRetryJobs()).toHaveLength(0);
    });
  });
});

describe("Singleton instance", () => {
  afterEach(() => {
    resetRetryManager();
  });

  it("returns same instance", () => {
    const instance1 = getRetryManager();
    const instance2 = getRetryManager();
    expect(instance1).toBe(instance2);
  });

  it("resetRetryManager clears instance", () => {
    const instance1 = getRetryManager();
    resetRetryManager();
    const instance2 = getRetryManager();
    expect(instance1).not.toBe(instance2);
  });
});

describe("Retry policy enforcement", () => {
  it("enforces max attempts across retries", async () => {
    const logs: Array<{ message: string; level: string }> = [];
    const manager = createRetryManager(
      { maxAttempts: 2, baseDelayMs: 10 },
      (message, level) => logs.push({ message, level })
    );

    // Simulate multiple failures
    for (let i = 0; i < 5; i++) {
      manager.recordFailure("test-job", `Error ${i}`);
      manager.cancelPendingRetry("test-job"); // Prevent actual execution
    }

    // Should only have recorded up to maxAttempts
    const state = manager.getRetryState("test-job");
    expect(state?.attempt).toBe(2);

    manager.cleanup();
  });
});
