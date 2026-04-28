// ─── OpenClawd: Multi-Account Authentication Tests ─────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createAccountManager, AccountManager } from "../src/providers/accountManager";
import { createRunner } from "../src/runner";
import { validateAccount, validateMultiAccountConfig } from "../src/config";
import type { AccountConfig, MultiAccountConfig } from "../src/config";

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("Account Configuration Validation", () => {
  describe("validateAccount", () => {
    it("should accept valid account config", () => {
      const account: AccountConfig = {
        id: "account-1",
        apiKey: "sk-test-key",
        model: "gpt-4",
      };
      expect(validateAccount(account)).toBeNull();
    });

    it("should accept account with daily limit", () => {
      const account: AccountConfig = {
        id: "account-1",
        apiKey: "sk-test-key",
        model: "gpt-4",
        dailyLimit: 1000,
      };
      expect(validateAccount(account)).toBeNull();
    });

    it("should reject account without id", () => {
      const account = {
        apiKey: "sk-test-key",
        model: "gpt-4",
      } as AccountConfig;
      expect(validateAccount(account)).toBe("Account id is required");
    });

    it("should reject account without apiKey", () => {
      const account = {
        id: "account-1",
        model: "gpt-4",
      } as AccountConfig;
      expect(validateAccount(account)).toBe("Account apiKey is required");
    });

    it("should reject account without model", () => {
      const account = {
        id: "account-1",
        apiKey: "sk-test-key",
      } as AccountConfig;
      expect(validateAccount(account)).toBe("Account model is required");
    });

    it("should reject negative daily limit", () => {
      const account: AccountConfig = {
        id: "account-1",
        apiKey: "sk-test-key",
        model: "gpt-4",
        dailyLimit: -1,
      };
      expect(validateAccount(account)).toBe("dailyLimit must be non-negative");
    });
  });

  describe("validateMultiAccountConfig", () => {
    it("should accept valid multi-account config", () => {
      const config: MultiAccountConfig = {
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc2", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin",
      };
      expect(validateMultiAccountConfig(config)).toBeNull();
    });

    it("should return null when disabled", () => {
      const config: MultiAccountConfig = {
        enabled: false,
        accounts: [],
        rotationStrategy: "round-robin",
      };
      expect(validateMultiAccountConfig(config)).toBeNull();
    });

    it("should reject empty accounts when enabled", () => {
      const config: MultiAccountConfig = {
        enabled: true,
        accounts: [],
        rotationStrategy: "round-robin",
      };
      expect(validateMultiAccountConfig(config)).toBe(
        "At least one account is required when multi-account is enabled"
      );
    });

    it("should reject invalid rotation strategy", () => {
      const config = {
        enabled: true,
        accounts: [{ id: "acc1", apiKey: "key1", model: "gpt-4" }],
        rotationStrategy: "invalid",
      } as MultiAccountConfig;
      expect(validateMultiAccountConfig(config)).toContain("Invalid rotation strategy");
    });

    it("should reject duplicate account ids", () => {
      const config: MultiAccountConfig = {
        enabled: true,
        accounts: [
          { id: "same-id", apiKey: "key1", model: "gpt-4" },
          { id: "same-id", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin",
      };
      expect(validateMultiAccountConfig(config)).toBe("Duplicate account id: same-id");
    });

    it("should accept all rotation strategies", () => {
      const strategies: Array<"round-robin" | "least-used" | "random"> = [
        "round-robin",
        "least-used",
        "random",
      ];

      for (const strategy of strategies) {
        const config: MultiAccountConfig = {
          enabled: true,
          accounts: [{ id: "acc1", apiKey: "key1", model: "gpt-4" }],
          rotationStrategy: strategy,
        };
        expect(validateMultiAccountConfig(config)).toBeNull();
      }
    });
  });
});

describe("AccountManager", () => {
  let manager: AccountManager;

  beforeEach(() => {
    mockFetch.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    manager?.destroy();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("Basic Functionality", () => {
    it("should create manager with accounts", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      expect(manager.isEnabled()).toBe(true);
      expect(manager.getAccountCount()).toBe(2);
    });

    it("should return null when disabled", () => {
      manager = createAccountManager({
        config: {
          enabled: false,
          accounts: [],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      expect(manager.getNextAccount()).toBeNull();
    });

    it("should track available accounts", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 2 },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      expect(manager.hasAvailableAccounts()).toBe(true);
      expect(manager.getAvailableCount()).toBe(1);
    });
  });

  describe("Round-Robin Rotation", () => {
    it("should cycle through accounts in order", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
            { id: "acc3", apiKey: "key3", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      const first = manager.getNextAccount();
      const second = manager.getNextAccount();
      const third = manager.getNextAccount();
      const fourth = manager.getNextAccount();

      expect(first?.id).toBe("acc1");
      expect(second?.id).toBe("acc2");
      expect(third?.id).toBe("acc3");
      expect(fourth?.id).toBe("acc1"); // Wraps back
    });

    it("should skip accounts at daily limit", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Use up acc1's limit
      const first = manager.getNextAccount()!;
      manager.recordUsage(first.id, 1);

      // Next should be acc2 (acc1 is at limit)
      const second = manager.getNextAccount();
      expect(second?.id).toBe("acc2");

      // Continue cycling - should stay on acc2
      const third = manager.getNextAccount();
      expect(third?.id).toBe("acc2");
    });
  });

  describe("Least-Used Strategy", () => {
    it("should pick account with lowest usage", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
            { id: "acc3", apiKey: "key3", model: "gpt-4" },
          ],
          rotationStrategy: "least-used",
        },
        autoResetAtMidnight: false,
      });

      // Manually set usage to test selection
      manager.recordUsage("acc1", 100);
      manager.recordUsage("acc2", 10);
      manager.recordUsage("acc3", 50);

      const selected = manager.getNextAccount();
      expect(selected?.id).toBe("acc2"); // Lowest usage
    });

    it("should update selection after usage changes", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "least-used",
        },
        autoResetAtMidnight: false,
      });

      // acc2 starts with more usage
      manager.recordUsage("acc2", 50);

      // Should pick acc1 (0 usage)
      let selected = manager.getNextAccount();
      expect(selected?.id).toBe("acc1");

      // Now acc1 has more usage
      manager.recordUsage("acc1", 100);

      // Should pick acc2 now (50 < 100)
      selected = manager.getNextAccount();
      expect(selected?.id).toBe("acc2");
    });
  });

  describe("Random Strategy", () => {
    it("should return a valid account", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "random",
        },
        autoResetAtMidnight: false,
      });

      // Run multiple times and verify we get valid accounts
      for (let i = 0; i < 10; i++) {
        const account = manager.getNextAccount();
        expect(account).not.toBeNull();
        expect(["acc1", "acc2"]).toContain(account!.id);
      }
    });

    it("should only pick from available accounts", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 0 },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "random",
        },
        autoResetAtMidnight: false,
      });

      // acc1 is at limit (0/0), so should always get acc2
      for (let i = 0; i < 10; i++) {
        const account = manager.getNextAccount();
        expect(account?.id).toBe("acc2");
      }
    });
  });

  describe("Daily Limits", () => {
    it("should enforce daily limits per account", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4", dailyLimit: 1 },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Get acc1 (first in round-robin)
      const acc1 = manager.getNextAccount()!;
      expect(acc1.id).toBe("acc1");
      manager.recordUsage(acc1.id, 1); // acc1 now at 1/1 limit

      // Round-robin moves to acc2
      const acc2 = manager.getNextAccount()!;
      expect(acc2.id).toBe("acc2");
      manager.recordUsage(acc2.id, 1); // acc2 now at 1/1 limit

      // Both accounts at limit - should return null
      const next = manager.getNextAccount();
      expect(next).toBeNull(); // All accounts at limit
    });

    it("should track usage correctly", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      manager.recordUsage("acc1", 100);
      expect(manager.getUsage("acc1")).toBe(100);

      manager.recordUsage("acc1", 50);
      expect(manager.getUsage("acc1")).toBe(150);
    });
  });

  describe("Midnight Reset", () => {
    it("should reset counters at midnight UTC", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 10 },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Add some usage
      manager.recordUsage("acc1", 8);
      expect(manager.getUsage("acc1")).toBe(8);

      // Manual reset (simulating midnight)
      const resetCount = manager.resetDailyCounters();
      expect(resetCount).toBe(1);
      expect(manager.getUsage("acc1")).toBe(0);
    });

    it("should allow accounts after reset", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Use up the limit
      manager.recordUsage("acc1", 1);
      expect(manager.hasAvailableAccounts()).toBe(false);

      // Reset
      manager.resetDailyCounters();

      // Should be available again
      expect(manager.hasAvailableAccounts()).toBe(true);
      expect(manager.getAvailableCount()).toBe(1);
    });
  });

  describe("Hot-Reload", () => {
    it("should add new accounts without losing usage", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Add usage
      manager.recordUsage("acc1", 50);
      expect(manager.getUsage("acc1")).toBe(50);

      // Hot-reload with new account
      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc2", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin",
      });

      // Usage preserved for acc1
      expect(manager.getUsage("acc1")).toBe(50);
      // New account added
      expect(manager.getAccountCount()).toBe(2);
      expect(manager.getUsage("acc2")).toBe(0);
    });

    it("should remove deleted accounts", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      manager.recordUsage("acc1", 10);
      manager.recordUsage("acc2", 20);

      // Remove acc2
      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin",
      });

      expect(manager.getAccountCount()).toBe(1);
      expect(manager.getUsage("acc1")).toBe(10); // Preserved
    });

    it("should reject invalid config on reload", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      expect(() => {
        manager.reloadConfig({
          enabled: true,
          accounts: [], // Invalid - empty
          rotationStrategy: "round-robin",
        });
      }).toThrow("Invalid configuration");
    });

    it("should change rotation strategy", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
      });

      // Get first with round-robin
      const first = manager.getNextAccount();
      expect(first?.id).toBe("acc1");

      // Change to least-used
      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc2", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "least-used",
      });

      // acc1 has 1 usage (from getting credentials), acc2 has 0
      // Actually we didn't record usage, so both have 0
      // First one should be picked (acc1 in the array order)
      const config = manager.getConfig();
      expect(config.rotationStrategy).toBe("least-used");
    });
  });

  describe("Events", () => {
    it("should emit account_selected event", () => {
      const events: Array<{ type: string; accountId?: string }> = [];
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
        onEvent: (event) => events.push(event),
      });

      manager.getNextAccount();

      expect(events).toContainEqual({ type: "account_selected", accountId: "acc1" });
    });

    it("should emit usage_recorded event", () => {
      const events: Array<{ type: string; accountId?: string; tokens?: number }> = [];
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
        onEvent: (event) => events.push(event),
      });

      manager.recordUsage("acc1", 42);

      expect(events).toContainEqual({
        type: "usage_recorded",
        accountId: "acc1",
        tokens: 42,
        totalUsed: 42,
      });
    });

    it("should emit counters_reset event", () => {
      const events: Array<{ type: string }> = [];
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
        onEvent: (event) => events.push(event),
      });

      manager.recordUsage("acc1", 10);
      manager.resetDailyCounters();

      expect(events.find((e) => e.type === "counters_reset")).toBeDefined();
    });

    it("should emit config_reloaded event", () => {
      const events: Array<{ type: string }> = [];
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
        onEvent: (event) => events.push(event),
      });

      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc2", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin",
      });

      expect(events.find((e) => e.type === "config_reloaded")).toBeDefined();
    });

    it("should emit account_limit_reached event", () => {
      const events: Array<{ type: string; accountId?: string; limit?: number }> = [];
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 10 },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: false,
        onEvent: (event) => events.push(event),
      });

      manager.recordUsage("acc1", 10);

      expect(events).toContainEqual({
        type: "account_limit_reached",
        accountId: "acc1",
        limit: 10,
      });
    });
  });

  describe("Cleanup", () => {
    it("should stop timers on destroy", () => {
      manager = createAccountManager({
        config: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
        autoResetAtMidnight: true,
      });

      manager.destroy();

      // Should not throw when calling destroy again
      expect(() => manager.destroy()).not.toThrow();
    });
  });
});

describe("OpenClawdRunner with Multi-Account", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("Multi-Account Integration", () => {
    it("should create runner with multi-account config", () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        multiAccount: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
      });

      expect(runner.hasCredentials()).toBe(true);
      expect(runner.getAvailableAccountCount()).toBe(2);
      runner.destroy();
    });

    it("should rotate credentials across requests", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "Response" } }],
          usage: { total_tokens: 10 },
        }),
      });

      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        multiAccount: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
      });

      const response1 = await runner.request("Test 1");
      const response2 = await runner.request("Test 2");

      expect(response1.accountId).toBe("acc1");
      expect(response2.accountId).toBe("acc2");

      runner.destroy();
    });

    it("should use single API key when multi-account disabled", () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "single-key",
        multiAccount: {
          enabled: false,
          accounts: [],
          rotationStrategy: "round-robin",
        },
      });

      expect(runner.hasCredentials()).toBe(true);
      expect(runner.getAvailableAccountCount()).toBe(1);

      runner.destroy();
    });

    it("should get usage stats", () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        multiAccount: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ],
          rotationStrategy: "round-robin",
        },
      });

      const stats = runner.getUsageStats();
      expect(stats).toBeInstanceOf(Map);
      expect(stats?.get("acc1")).toBe(0);

      runner.destroy();
    });

    it("should hot-reload multi-account config", () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "single-key",
      });

      expect(runner.getAvailableAccountCount()).toBe(1);

      runner.reloadConfig({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        multiAccount: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ],
          rotationStrategy: "least-used",
        },
      });

      expect(runner.getAvailableAccountCount()).toBe(2);

      runner.destroy();
    });

    it("should return null credentials when all accounts at limit", async () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        multiAccount: {
          enabled: true,
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 0 },
          ],
          rotationStrategy: "round-robin",
        },
      });

      expect(runner.hasCredentials()).toBe(false);

      await expect(runner.request("Test")).rejects.toThrow("No API credentials available");

      runner.destroy();
    });
  });
});
