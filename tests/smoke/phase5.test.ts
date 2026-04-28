import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  appendTurn,
  shouldCompact,
  getHistoryContext,
  getTurnCount,
  clearHistory,
} from "../../src/session-compaction.js";
import {
  getRateLimitCoordinator,
  resetRateLimitCoordinator,
  RateLimitCoordinator,
} from "../../src/providers/rate-limits.js";

describe("session-compaction", () => {
  it("appendTurn increments turn count", () => {
    clearHistory("test:ch1");
    appendTurn("test:ch1", "user", "hello");
    assert.equal(getTurnCount("test:ch1"), 1);
    appendTurn("test:ch1", "assistant", "hi");
    assert.equal(getTurnCount("test:ch1"), 2);
    clearHistory("test:ch1");
  });

  it("shouldCompact returns false below threshold", () => {
    clearHistory("test:ch2");
    appendTurn("test:ch2", "user", "short");
    assert.equal(shouldCompact("test:ch2"), false);
    clearHistory("test:ch2");
  });

  it("getHistoryContext returns empty string for unknown channel", () => {
    assert.equal(getHistoryContext("test:nobody"), "");
  });

  it("getHistoryContext includes turn content", () => {
    clearHistory("test:ch3");
    appendTurn("test:ch3", "user", "what is 2+2");
    appendTurn("test:ch3", "assistant", "4");
    const ctx = getHistoryContext("test:ch3");
    assert.ok(ctx.includes("2+2"));
    assert.ok(ctx.includes("4"));
    clearHistory("test:ch3");
  });
});

describe("rate-limit-coordinator", () => {
  it("suppress and isSuppressed work", () => {
    resetRateLimitCoordinator();
    const rl = getRateLimitCoordinator();
    assert.equal(rl.isSuppressed("provider-a"), false);
    rl.suppress("provider-a", 5000);
    assert.equal(rl.isSuppressed("provider-a"), true);
    rl.clearAll();
  });

  it("clear removes suppression", () => {
    resetRateLimitCoordinator();
    const rl = getRateLimitCoordinator();
    rl.suppress("provider-b", 5000);
    rl.clear("provider-b");
    assert.equal(rl.isSuppressed("provider-b"), false);
    rl.clearAll();
  });

  it("is429 detects rate limit errors", () => {
    assert.equal(RateLimitCoordinator.is429(new Error("HTTP 429 Too Many Requests")), true);
    assert.equal(RateLimitCoordinator.is429(new Error("rate limit exceeded")), true);
    assert.equal(RateLimitCoordinator.is429(new Error("Server error 500")), false);
    assert.equal(RateLimitCoordinator.is429("string error"), false);
  });

  it("getNextAnthropicApiKey returns null when no keys set", () => {
    resetRateLimitCoordinator();
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const rl = getRateLimitCoordinator();
    assert.equal(rl.getNextAnthropicApiKey(), null);
    if (saved) process.env.ANTHROPIC_API_KEY = saved;
    rl.clearAll();
  });
});
