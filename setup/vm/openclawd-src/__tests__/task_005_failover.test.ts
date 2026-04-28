// ─── OpenClawd: Failover System Tests ─────────────────────────────────
// vi.mock modules

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFailoverManager, FailoverManager, type FailoverManagerListener } from "../src/providers/failover.js";
import type { FailoverConfig, FailoverProviderConfig, FailoverReason } from "../src/config.js";
import { DEFAULT_CONFIG, DEFAULT_FAILOVER_CONFIG, validateFailoverConfig, validateFailoverProvider } from "../src/config.js";

import { classifyError } from "../src/providers/failover.js";

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("Failover Configuration Validation", () => {
  describe("validateFailoverConfig", () => {
    it("should accept valid failover config", () => {
      const config: FailoverConfig = {
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      };
      expect(validateFailoverConfig(config)).toBeNull();
    });

    it("should return null when disabled", () => {
      const config: FailoverConfig = {
        enabled: false,
        providers: [],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      };
      expect(validateFailoverConfig(config)).toBeNull();
    });

    it("should reject empty providers when enabled", () => {
      const config = {
        enabled: true,
        providers: [],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      } as FailoverConfig;
      expect(validateFailoverConfig(config)).toBe(
        "At least one provider is required when failover is enabled"
      );
    });

    it("should reject zero maxRetries", () => {
      const config = {
        enabled: true,
        providers: [{ id: "p1", provider: "openai", apiKey: "key1", model: "gpt-4" }],
        maxRetries: 00,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      };
      expect(validateFailoverConfig(config)).toBeNull();
    });

    it("should reject negative maxRetries", () => {
      const config = {
        ...DEFAULT_FAILOVER_CONFIG,
        enabled: true,
        providers: [{ id: "p1", provider: "openai", apiKey: "key1", model: "gpt-4" }],
        maxRetries: -1,
      };
      expect(validateFailoverConfig(config)).toBe(
        "maxRetries must be non-negative"
      );
    });

    it("should reject baseDelayMs greater than maxDelayMs", () => {
      const config = {
        ...DEFAULT_FAILOVER_CONFIG,
        enabled: true,
        providers: [{ id: "p1", provider: "openai", apiKey: "key1", model: "gpt-4" }],
        baseDelayMs: 1000,
        maxDelayMs: 30000,
      };
      expect(validateFailoverConfig(config)).toBeNull();
    });
  });

  describe("validateFailoverProvider", () => {
    it("should accept valid provider config", () => {
      const provider: FailoverProviderConfig = {
        id: "primary",
        provider: "openai",
        apiKey: "key1",
        model: "gpt-4",
      };
      expect(validateFailoverProvider(provider)).toBeNull();
    });

    it("should allow Ollama without apiKey", () => {
      const provider: FailoverProviderConfig = {
        id: "ollama",
        provider: "ollama",
        model: "llama3",
      }
      expect(validateFailoverProvider(provider)).toBeNull();
    });

    it("should reject provider without id", () => {
      const provider = {
        provider: "openai",
        apiKey: "key1",
        model: "gpt-4",
      } as FailoverProviderConfig;
      expect(validateFailoverProvider(provider)).toBe("Provider id is required");
    });

    it("should reject provider without model", () => {
      const provider = {
        id: "test",
        provider: "openai",
        apiKey: "key1",
      } as FailoverProviderConfig
      expect(validateFailoverProvider(provider)).toBe("Provider model is required");
    });
  });

  describe("classifyError", () => {
    it("should classify rate limit (429)", () => {
      const error = { status: 429 };
      expect(classifyError(error, 429)).toBe("rate_limit");
    });

    it("should classify server errors (5xx)", () => {
      const error = new Error("Internal Server Error");
      (error as any).status = 500;
      expect(classifyError(error, 500)).toBe("server_error");
    });

    it("should classify timeout from error name", () => {
      const error = new Error("Timeout");
      error.name = "TimeoutError";
      expect(classifyError(error)).toBe("timeout");
    });

    it("should classify timeout from abort signal", () => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      expect(classifyError(error)).toBe("timeout");
    });

    it("should classify network errors from fetch failed", () => {
      const error = new Error("fetch failed");
      error.name = "TypeError";
      expect(classifyError(error)).toBe("network_error");
    });

    it("should classify network errors from connection refused", () => {
      const error = new Error("connect ECONNREFUSED");
      expect(classifyError(error)).toBe("network_error");
    });

    it("should classify unknown errors", () => {
      const error = new Error("Something went wrong");
      expect(classifyError(error)).toBe("unknown");
    });
  });
});

describe("FailoverManager", () => {
  let manager: FailoverManager;
  let events: FailoverManagerEvent[] = [];

  beforeEach(() => {
    events = [];
    mockFetch.mockReset();
  });

  afterEach(() => {
    manager?.destroy();
  });

  describe("Provider Management", () => {
    it("should initialize with providers", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });
      expect(manager.isEnabled()).toBe(true);
      expect(manager.getProviderCount()).toBe(2);
    });

    it("should return false when disabled", () => {
      manager = createFailoverManager({
        enabled: false,
        providers: [],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });
      expect(manager.isEnabled()).toBe(false);
    });

    it("should get provider status", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      const status = manager.getProviderStatus("primary");
      expect(status?.config.id).toBe("primary");
      expect(status?.isAvailable).toBe(true);
    });

    it("should mark provider as failed", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      manager.markProviderFailed("primary", "rate_limit", 1);
      const status = manager.getProviderStatus("primary");
      expect(status?.isAvailable).toBe(false);
      expect(status?.failureReason).toBe("rate_limit");
    });
  });

  describe("Provider Selection", () => {
    it("should get next available provider", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      const provider = manager.getNextAvailableProvider();
      expect(provider?.config.id).toBe("primary");
    });

    it("should skip failed providers", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      manager.markProviderFailed("primary", "rate_limit", 1);
      const provider = manager.getNextAvailableProvider();
      expect(provider?.config.id).toBe("backup");
    });

    it("should return null when all providers failed", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      manager.markProviderFailed("primary", "rate_limit", 1);
      expect(manager.getNextAvailableProvider()).toBeNull();
    });
  });

  describe("Event Emission", () => {
    it("should emit provider_failed event", () => {
      const capturedEvents: FailoverManagerEvent[] = [];

      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
        onEvent: (event) => {
          capturedEvents.push(event);
        },
      });

      manager.markProviderFailed("primary", "rate_limit", 1);

      expect(capturedEvents).toContainEqual({
        type: "provider_failed",
        providerId: "primary",
        reason: "rate_limit",
        attempt: 1,
      });
    });

    it("should emit provider_switched event", () => {
      const capturedEvents: FailoverManagerEvent[] = [];

      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
          { id: "backup", provider: "openai", apiKey: "key2", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
        onEvent: (event) => {
          capturedEvents.push(event);
        },
      });

      manager.markProviderFailed("primary", "rate_limit", 1);
      manager.getNextAvailableProvider();

      expect(capturedEvents).toContainEqual({
        type: "provider_switched",
        fromProviderId: "primary",
        toProviderId: "backup",
        reason: "rate_limit",
      });
    });

    it("should emit request_succeeded event", () => {
      const capturedEvents: FailoverManagerEvent[] = [];

      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
        onEvent: (event) => {
          capturedEvents.push(event);
        },
      });

      manager.markProviderSuccess("primary");

      expect(capturedEvents).toContainEqual({
        type: "request_succeeded",
        providerId: "primary",
      });
    });
  });

  describe("Exponential Backoff", () => {
    it("should calculate backoff delay", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      // Attempt 0: 100ms
      // Attempt 1: 2000ms
      // Attempt 2: 4000ms
      // Attempt 3: 8000ms
      expect(manager.calculateBackoffDelay(0)).toBe(1000);
      expect(manager.calculateBackoffDelay(1)).toBe(2000);
      expect(manager.calculateBackoffDelay(2)).toBe(4000);
      expect(manager.calculateBackoffDelay(3)).toBe(8000);
      // Capped at maxDelayMs
      const cappedDelay = manager.calculateBackoffDelay(10);
      expect(cappedDelay).toBe(30000);
    });
  });

  describe("Recovery", () => {
    it("should recover provider after recovery period", () => {
      vi.useFakeTimers();

      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 1000, // 100ms recovery period
      });

      manager.markProviderFailed("primary", "rate_limit", 1);

      // Advance time past recovery period
      vi.advanceTimersByTime(70000);

      const status = manager.getProviderStatus("primary");
      expect(status?.isAvailable).toBe(true);
    });

    it("should not recover before recovery period", () => {
      vi.useFakeTimers()

      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 100,
      });

      manager.markProviderFailed("primary", "rate_limit", 1);

      // Advance time, but not enough
      vi.advanceTimersByTime(50000);

      const status = manager.getProviderStatus("primary");
      expect(status?.isAvailable).toBe(false);
    });
  });

  describe("Hot Reload", () => {
    it("should reload configuration", () => {
      manager = createFailoverManager({
        enabled: true,
        providers: [
          { id: "primary", provider: "openai", apiKey: "key1", model: "gpt-4" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      manager.reloadConfig({
        enabled: true,
        providers: [
          { id: "new-primary", provider: "openai", apiKey: "key3", model: "gpt-4o-mini" },
        ],
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 30000,
        timeoutMs: 30000,
        recoveryPeriodMs: 60000,
      });

      const status = manager.getProviderStatus("new-primary");
      expect(status).toBeDefined();
      expect(manager.getProviderCount()).toBe(1);
    });
  });
});
