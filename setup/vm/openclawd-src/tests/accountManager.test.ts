// ─── Tests for AccountManager ─────────────────────────────────────────────────
// Comprehensive test coverage for multi-account credential management.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AccountManager, createAccountManager } from "../src/providers/accountManager";
import type { MultiAccountConfig, AccountConfig } from "../src/config";

function makeTestConfig(overrides?: Partial<MultiAccountConfig>): MultiAccountConfig {
  return {
    enabled: true,
    accounts: [
      { id: "acc1", apiKey: "key1", model: "gpt-4" },
      { id: "acc2", apiKey: "key2", model: "gpt-4" },
      { id: "acc3", apiKey: "key3", model: "gpt-4" },
    ],
    rotationStrategy: "round-robin",
    ...overrides,
  };
}

describe("AccountManager", () => {
  let manager: AccountManager;

  afterEach(() => {
    manager?.destroy();
  });

  describe("initialization", () => {
    it("initializes with provided accounts", () => {
      manager = createAccountManager({ config: makeTestConfig() });
      expect(manager.getAccountCount()).toBe(3);
    });

    it("starts with zero usage for all accounts", () => {
      manager = createAccountManager({ config: makeTestConfig() });
      expect(manager.getUsage("acc1")).toBe(0);
      expect(manager.getUsage("acc2")).toBe(0);
      expect(manager.getUsage("acc3")).toBe(0);
    });

    it("can be disabled", () => {
      manager = createAccountManager({ config: { ...makeTestConfig(), enabled: false } });
      expect(manager.isEnabled()).toBe(false);
      expect(manager.getNextAccount()).toBe(null);
    });
  });

  describe("round-robin rotation", () => {
    it("cycles through accounts in order", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ rotationStrategy: "round-robin" }) 
      });
      
      const acc1 = manager.getNextAccount();
      const acc2 = manager.getNextAccount();
      const acc3 = manager.getNextAccount();
      const acc4 = manager.getNextAccount(); // Should wrap around
      
      expect(acc1?.id).toBe("acc1");
      expect(acc2?.id).toBe("acc2");
      expect(acc3?.id).toBe("acc3");
      expect(acc4?.id).toBe("acc1");
    });

    it("skips accounts at daily limit", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          rotationStrategy: "round-robin",
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4", dailyLimit: 1 },
            { id: "acc3", apiKey: "key3", model: "gpt-4" },
          ]
        }) 
      });
      
      // Use acc1 up to its limit
      manager.getNextAccount();
      manager.recordUsage("acc1", 1);
      
      // Next should be acc2 (acc1 is at limit)
      const next = manager.getNextAccount();
      expect(next?.id).toBe("acc2");
    });

    it("returns null when all accounts at limit", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          rotationStrategy: "round-robin",
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4", dailyLimit: 1 },
          ]
        }) 
      });
      
      manager.getNextAccount();
      manager.recordUsage("acc1", 1);
      manager.getNextAccount();
      manager.recordUsage("acc2", 1);
      
      // All at limit
      expect(manager.getNextAccount()).toBe(null);
    });
  });

  describe("least-used rotation", () => {
    it("picks account with lowest usage", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ rotationStrategy: "least-used" }) 
      });
      
      // Use acc1 twice
      manager.recordUsage("acc1", 2);
      // Use acc3 once
      manager.recordUsage("acc3", 1);
      // acc2 has 0 usage
      
      const next = manager.getNextAccount();
      expect(next?.id).toBe("acc2");
    });

    it("picks first account when usage is equal", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ rotationStrategy: "least-used" }) 
      });
      
      const next = manager.getNextAccount();
      expect(next?.id).toBe("acc1");
    });

    it("skips accounts at limit when finding least-used", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          rotationStrategy: "least-used",
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ]
        }) 
      });
      
      // acc1 has 0 usage but limit of 1, and is already used
      manager.recordUsage("acc1", 1);
      
      // acc2 should be selected (acc1 is at limit)
      const next = manager.getNextAccount();
      expect(next?.id).toBe("acc2");
    });
  });

  describe("random rotation", () => {
    it("selects an available account", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ rotationStrategy: "random" }) 
      });
      
      const next = manager.getNextAccount();
      expect(["acc1", "acc2", "acc3"]).toContain(next?.id);
    });

    it("skips accounts at limit", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          rotationStrategy: "random",
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ]
        }) 
      });
      
      manager.recordUsage("acc1", 1);
      
      // Should always select acc2 (acc1 at limit)
      for (let i = 0; i < 10; i++) {
        const next = manager.getNextAccount();
        expect(next?.id).toBe("acc2");
      }
    });
  });

  describe("usage tracking", () => {
    it("records usage and increments counter", () => {
      manager = createAccountManager({ config: makeTestConfig() });
      
      manager.recordUsage("acc1", 5);
      expect(manager.getUsage("acc1")).toBe(5);
      
      manager.recordUsage("acc1", 3);
      expect(manager.getUsage("acc1")).toBe(8);
    });

    it("getAllUsage returns map of all usage", () => {
      manager = createAccountManager({ config: makeTestConfig() });
      
      manager.recordUsage("acc1", 5);
      manager.recordUsage("acc2", 3);
      
      const usage = manager.getAllUsage();
      expect(usage.get("acc1")).toBe(5);
      expect(usage.get("acc2")).toBe(3);
      expect(usage.get("acc3")).toBe(0);
    });
  });

  describe("daily limits", () => {
    it("enforces daily limit per account", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 5 },
          ]
        }) 
      });
      
      // Use 5 times
      for (let i = 0; i < 5; i++) {
        const acc = manager.getNextAccount();
        expect(acc).not.toBe(null);
        manager.recordUsage("acc1", 1);
      }
      
      // Should now return null
      expect(manager.getNextAccount()).toBe(null);
    });

    it("tracks limits independently per account", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4", dailyLimit: 2 },
          ]
        }) 
      });
      
      manager.recordUsage("acc1", 1);
      manager.recordUsage("acc2", 1);
      
      // acc1 at limit, acc2 has 1 more
      expect(manager.getAvailableCount()).toBe(1);
      
      manager.recordUsage("acc2", 1);
      
      // Both at limit
      expect(manager.getAvailableCount()).toBe(0);
    });

    it("emits limit_reached event when hitting daily limit", () => {
      const events: Array<string> = [];
      
      manager = createAccountManager({ 
        config: makeTestConfig({ 
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 2 },
          ]
        }),
        autoResetAtMidnight: false,
        onEvent: (e) => { events.push(e.type); }
      });
      
      manager.recordUsage("acc1", 2);
      
      expect(events).toContain("account_limit_reached");
    });
  });

  describe("counter reset", () => {
    it("resetDailyCounters resets all counters to zero", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false 
      });
      
      manager.recordUsage("acc1", 5);
      manager.recordUsage("acc2", 3);
      
      manager.resetDailyCounters();
      
      expect(manager.getUsage("acc1")).toBe(0);
      expect(manager.getUsage("acc2")).toBe(0);
    });

    it("returns number of accounts that had usage reset", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false 
      });
      
      manager.recordUsage("acc1", 5);
      manager.recordUsage("acc3", 2);
      // acc2 has 0 usage
      
      const reset = manager.resetDailyCounters();
      expect(reset).toBe(2); // Only acc1 and acc3 had usage
    });

    it("emits counters_reset event", () => {
      const events: Array<string> = [];
      
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false,
        onEvent: (e) => { events.push(e.type); }
      });
      
      manager.recordUsage("acc1", 5);
      manager.resetDailyCounters();
      
      expect(events).toContain("counters_reset");
    });
  });

  describe("hot-reload", () => {
    it("adds new accounts without restart", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
          ]
        }),
        autoResetAtMidnight: false 
      });
      
      expect(manager.getAccountCount()).toBe(1);
      
      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc2", apiKey: "key2", model: "gpt-4" },
        ],
        rotationStrategy: "round-robin"
      });
      
      expect(manager.getAccountCount()).toBe(2);
    });

    it("preserves usage for existing accounts", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4" },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ]
        }),
        autoResetAtMidnight: false 
      });
      
      manager.recordUsage("acc1", 5);
      manager.recordUsage("acc2", 3);
      
      manager.reloadConfig({
        enabled: true,
        accounts: [
          { id: "acc1", apiKey: "key1", model: "gpt-4" },
          { id: "acc3", apiKey: "key3", model: "gpt-4" }, // acc2 removed, acc3 added
        ],
        rotationStrategy: "round-robin"
      });
      
      // acc1 usage preserved
      expect(manager.getUsage("acc1")).toBe(5);
      // acc2 removed
      expect(manager.getUsage("acc2")).toBe(0);
      // acc3 is new
      expect(manager.getUsage("acc3")).toBe(0);
    });

    it("emits config_reloaded event", () => {
      const events: Array<string> = [];
      
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false,
        onEvent: (e) => { events.push(e.type); }
      });
      
      manager.reloadConfig(makeTestConfig());
      
      expect(events).toContain("config_reloaded");
    });

    it("validates new config before applying", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false 
      });
      
      expect(() => {
        manager.reloadConfig({
          enabled: true,
          accounts: [], // Invalid - no accounts
          rotationStrategy: "round-robin"
        });
      }).toThrow();
    });
  });

  describe("utility methods", () => {
    it("hasAvailableAccounts returns correct state", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
          ]
        }),
        autoResetAtMidnight: false 
      });
      
      expect(manager.hasAvailableAccounts()).toBe(true);
      
      manager.recordUsage("acc1", 1);
      
      expect(manager.hasAvailableAccounts()).toBe(false);
    });

    it("getAvailableCount returns number of available accounts", () => {
      manager = createAccountManager({ 
        config: makeTestConfig({
          accounts: [
            { id: "acc1", apiKey: "key1", model: "gpt-4", dailyLimit: 1 },
            { id: "acc2", apiKey: "key2", model: "gpt-4" },
          ]
        }),
        autoResetAtMidnight: false 
      });
      
      expect(manager.getAvailableCount()).toBe(2);
      
      manager.recordUsage("acc1", 1);
      
      expect(manager.getAvailableCount()).toBe(1);
    });

    it("getAccounts returns all accounts with usage", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false 
      });
      
      manager.recordUsage("acc1", 5);
      
      const accounts = manager.getAccounts();
      expect(accounts.length).toBe(3);
      
      const acc1 = accounts.find(a => a.id === "acc1");
      expect(acc1?.usedToday).toBe(5);
    });

    it("getConfig returns current config", () => {
      const config = makeTestConfig();
      manager = createAccountManager({ config, autoResetAtMidnight: false });
      
      const returned = manager.getConfig();
      expect(returned.enabled).toBe(true);
      expect(returned.rotationStrategy).toBe("round-robin");
    });

    it("destroy cleans up timers", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: true 
      });
      
      // Should not throw
      manager.destroy();
      
      // Can be called multiple times
      manager.destroy();
    });
  });

  describe("event system", () => {
    it("addListener and removeListener work", () => {
      manager = createAccountManager({ 
        config: makeTestConfig(),
        autoResetAtMidnight: false 
      });
      
      const events: Array<string> = [];
      const listener = (e: { type: string }) => events.push(e.type);
      
      manager.addListener(listener);
      manager.recordUsage("acc1", 1);
      expect(events.length).toBeGreaterThanOrEqual(1);
      
      events.length = 0;
      manager.removeListener(listener);
      manager.recordUsage("acc1", 1);
      expect(events.length).toBe(0); // No new events
    });
  });
});

// Helper function for tests - using proper config type
function createAccountManager(options: { 
  config: MultiAccountConfig; 
  autoResetAtMidnight?: boolean;
  onEvent?: (e: { type: string }) => void;
}): AccountManager {
  return new AccountManager({
    config: options.config,
    autoResetAtMidnight: options.autoResetAtMidnight ?? false,
    onEvent: options.onEvent,
  });
}
