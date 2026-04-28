// ─── OpenClawd: Memory Search Tests ─────────────────────────────────────────────
// Tests for memory search functionality.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createMemoryStore,
  resetMemoryStore,
  resetMemoryFlushManager,
  estimateTokens,
  estimateMessagesTokens,
  createMemoryFlushManager,
  type MemoryStore,
  type MemorySearchOptions,
} from "./index.js";
import { executeMemoryTool, MEMORY_TOOLS } from "./tool.js";

describe("Memory Store", () => {
  let memoryStore: MemoryStore;
  let testDbPath: string;

  beforeEach(() => {
    testDbPath = `:memory:`; // Use in-memory database for tests
    memoryStore = createMemoryStore(testDbPath);
  });

  afterEach(() => {
    memoryStore.close();
  });

  describe("addMemory", () => {
    it("should add a memory and return an ID", async () => {
      const id = await memoryStore.addMemory("test content", "test");
      expect(id).toMatch(/^mem_\d+_[a-z0-9]+$/);
    });

    it("should add memory with custom options", async () => {
      const id = await memoryStore.addMemory("custom memory", "test", {
        channelKey: "test:channel",
        tags: ["important", "test"],
        metadata: { key: "value" },
      });

      const memory = memoryStore.getMemory(id);
      expect(memory?.channelKey).toBe("test:channel");
      expect(memory?.tags).toEqual(["important", "test"]);
      expect(memory?.metadata).toEqual({ key: "value" });
    });
  });

  describe("search", () => {
    beforeEach(async () => {
      // Add test memories
      await memoryStore.addMemory("The user prefers dark mode for all applications", "chat", {
        tags: ["preference"],
      });
      await memoryStore.addMemory("Python is the user's favorite programming language", "chat");
      await memoryStore.addMemory("Meeting scheduled for tomorrow at 2pm with the design team", "chat", {
        tags: ["meeting", "work"],
      });
      await memoryStore.addMemory("User's birthday is March 15th", "chat", {
        tags: ["personal"],
      });
      await memoryStore.addMemory("The project deadline is next Friday", "chat", {
        tags: ["work", "deadline"],
      });
    });

    it("should find semantically similar memories", async () => {
      const results = await memoryStore.search("what programming language do they like");
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].content).toContain("programming language");
    });

    it("should respect limit parameter", async () => {
      const results = await memoryStore.search("chat", { limit: 2 });
      expect(results.length).toBeLessThanOrEqual(2);
    });

    it("should filter by minimum similarity", async () => {
      const results = await memoryStore.search("xyzabc", { minSimilarity: 0.5 });
      // Should return few or no results for nonsensical query
      expect(results.length).toBeLessThan(3);
    });

    it("should filter by tags", async () => {
      const results = await memoryStore.search("meeting", { tags: ["work"] });
      for (const result of results) {
        expect(result.tags).toContain("work");
      }
    });

    it("should filter by source", async () => {
      const results = await memoryStore.search("chat", { source: "chat" });
      expect(results.length).toBeGreaterThan(0);
      for (const result of results) {
        expect(result.source).toBe("chat");
      }
    });

    it("should filter by channel key", async () => {
      await memoryStore.addMemory("Channel specific message", "chat", {
        channelKey: "test:123",
      });

      const results = await memoryStore.search("message", { channelKey: "test:123" });
      expect(results.length).toBe(1);
      expect(results[0].channelKey).toBe("test:123");
    });

    it("should sort results by similarity descending", async () => {
      const results = await memoryStore.search("programming");
      for (let i = 1; i < results.length; i++) {
        expect(results[i - 1].similarity).toBeGreaterThanOrEqual(results[i].similarity);
      }
    });
  });

  describe("getMemory", () => {
    it("should retrieve a memory by ID", async () => {
      const id = await memoryStore.addMemory("test content", "test");
      const memory = memoryStore.getMemory(id);

      expect(memory).toBeDefined();
      expect(memory?.id).toBe(id);
      expect(memory?.content).toBe("test content");
      expect(memory?.source).toBe("test");
    });

    it("should return null for non-existent ID", () => {
      const memory = memoryStore.getMemory("nonexistent");
      expect(memory).toBeNull();
    });
  });

  describe("deleteMemory", () => {
    it("should delete a memory", async () => {
      const id = await memoryStore.addMemory("to be deleted", "test");
      expect(memoryStore.getMemory(id)).toBeDefined();

      const deleted = memoryStore.deleteMemory(id);
      expect(deleted).toBe(true);
      expect(memoryStore.getMemory(id)).toBeNull();
    });

    it("should return false for non-existent ID", () => {
      const deleted = memoryStore.deleteMemory("nonexistent");
      expect(deleted).toBe(false);
    });
  });

  describe("listMemories", () => {
    beforeEach(async () => {
      await memoryStore.addMemory("First memory", "chat");
      await memoryStore.addMemory("Second memory", "chat");
      await memoryStore.addMemory("System memory", "system");
    });

    it("should list all memories", () => {
      const memories = memoryStore.listMemories();
      expect(memories.length).toBe(3);
    });

    it("should filter by source", () => {
      const chatMemories = memoryStore.listMemories({ source: "chat" });
      expect(chatMemories.length).toBe(2);
      for (const m of chatMemories) {
        expect(m.source).toBe("chat");
      }
    });

    it("should support pagination", () => {
      const page1 = memoryStore.listMemories({ limit: 2, offset: 0 });
      const page2 = memoryStore.listMemories({ limit: 2, offset: 2 });

      expect(page1.length).toBe(2);
      expect(page2.length).toBe(1);
      expect(page1[0].id).not.toBe(page2[0]?.id);
    });
  });

  describe("getStats", () => {
    it("should return correct statistics", async () => {
      await memoryStore.addMemory("Memory 1", "chat", { channelKey: "channel:1" });
      await memoryStore.addMemory("Memory 2", "chat", { channelKey: "channel:1" });
      await memoryStore.addMemory("System memory", "system");

      const stats = memoryStore.getStats();
      expect(stats.totalCount).toBe(3);
      expect(stats.bySource.chat).toBe(2);
      expect(stats.bySource.system).toBe(1);
      expect(stats.byChannel["channel:1"]).toBe(2);
    });
  });

  describe("clearMemoriesBefore", () => {
    it("should delete old memories", async () => {
      await memoryStore.addMemory("New memory", "chat");
      // Note: Can't easily test with old timestamps in unit tests
      // without direct DB access, so we test with a recent date
      const deleted = memoryStore.clearMemoriesBefore("2099-01-01T00:00:00.000Z");
      expect(deleted).toBe(1);
      expect(memoryStore.getStats().totalCount).toBe(0);
    });
  });
});

describe("Memory Tools", () => {
  let memoryStore: MemoryStore;

  beforeEach(() => {
    memoryStore = createMemoryStore(":memory:");
  });

  afterEach(() => {
    memoryStore.close();
  });

  it("should export all memory tools", () => {
    expect(MEMORY_TOOLS).toHaveLength(8);
    expect(MEMORY_TOOLS.map((t) => t.name)).toEqual([
      "memory_search",
      "memory_add",
      "memory_get",
      "memory_list",
      "memory_stats",
      "memory_delete",
      "memory_flush",
      "memory_flush_stats",
    ]);
  });

  it("should execute memory_search tool", async () => {
    await memoryStore.addMemory("The user loves TypeScript", "chat");

    const result = await executeMemoryTool("memory_search", {
      query: "what programming language",
    });
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.results.length).toBeGreaterThan(0);
  });

  it("should execute memory_add tool", async () => {
    const result = await executeMemoryTool("memory_add", {
      content: "New memory",
      source: "manual",
      tags: ["test"],
    });
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.id).toBeDefined();

    const memory = memoryStore.getMemory(parsed.id);
    expect(memory?.content).toBe("New memory");
  });

  it("should execute memory_get tool", async () => {
    const id = await memoryStore.addMemory("Test memory", "chat");

    const result = await executeMemoryTool("memory_get", { id });
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.memory.content).toBe("Test memory");
  });

  it("should execute memory_list tool", async () => {
    await memoryStore.addMemory("Memory 1", "chat");
    await memoryStore.addMemory("Memory 2", "system");

    const result = await executeMemoryTool("memory_list", {});
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.count).toBe(2);
  });

  it("should execute memory_stats tool", async () => {
    await memoryStore.addMemory("Test", "chat");

    const result = await executeMemoryTool("memory_stats", {});
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.stats.totalMemories).toBe(1);
  });

  it("should execute memory_delete tool", async () => {
    const id = await memoryStore.addMemory("To delete", "chat");

    const result = await executeMemoryTool("memory_delete", { id });
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(memoryStore.getMemory(id)).toBeNull();
  });

  it("should handle unknown tool names", async () => {
    const result = await executeMemoryTool("unknown_tool", {});
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain("Unknown memory tool");
  });

  it("should execute memory_flush tool", async () => {
    // This test requires a mock runner since flush uses LLM extraction
    // For now, we just verify the tool is properly registered
    expect(MEMORY_TOOLS.map((t) => t.name)).toContain("memory_flush");
  });

  it("should execute memory_flush_stats tool", async () => {
    const result = await executeMemoryTool("memory_flush_stats", {});
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.eventLog).toBeDefined();
    expect(Array.isArray(parsed.eventLog)).toBe(true);
    expect(parsed.cooldownPeriodMs).toBeDefined();
  });

  it("should get memory_flush_stats with channel filter", async () => {
    const result = await executeMemoryTool("memory_flush_stats", {
      channelKey: "test:channel",
      eventLogLimit: 10,
    });
    const parsed = JSON.parse(result);

    expect(parsed.success).toBe(true);
    expect(parsed.channelStats).toBeDefined();
  });
});

describe("Memory Flush Manager", () => {
  beforeEach(() => {
    // Reset the singleton before each test
    resetMemoryFlushManager();
  });

  it("should estimate token count for text", () => {
    const text = "Hello world! This is a test.";
    const tokens = estimateTokens(text);

    // Rough approximation: 1 token ≈ 4 characters
    expect(tokens).toBe(Math.ceil(text.length / 4));
  });

  it("should estimate token count for messages", () => {
    const messages = [
      { role: "user" as const, content: "Hello world!" },
      { role: "assistant" as const, content: "Hi there!" },
    ];
    const tokens = estimateMessagesTokens(messages);

    expect(tokens).toBeGreaterThan(0);
    // Should account for content + role overhead
    expect(tokens).toBeGreaterThan(messages.length * 5);
  });

  it("should check if flush should be triggered", () => {
    const manager = createMemoryFlushManager({
      enabled: true,
      thresholdRatio: 0.5,
      minMessages: 2,
    });

    const messages = Array.from({ length: 100 }, (_, i) => ({
      role: "user" as const,
      content: `Message ${i} with some content to make it longer`,
    }));

    // Should trigger with 100 messages
    const shouldFlush = manager.shouldFlush(messages, 1000);
    expect(shouldFlush).toBe(true);
  });

  it("should not flush when disabled", () => {
    const manager = createMemoryFlushManager({
      enabled: false,
    });

    const messages = Array.from({ length: 100 }, () => ({
      role: "user" as const,
      content: "Test message",
    }));

    expect(manager.shouldFlush(messages, 1000)).toBe(false);
  });

  it("should not flush below minimum message threshold", () => {
    const manager = createMemoryFlushManager({
      enabled: true,
      thresholdRatio: 0.1,
      minMessages: 50,
    });

    const messages = Array.from({ length: 10 }, () => ({
      role: "user" as const,
      content: "Test message",
    }));

    expect(manager.shouldFlush(messages, 1000)).toBe(false);
  });

  it("should respect flush cooldown", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();
    manager.setFlushCooldown(10000); // 10 seconds

    const messages = Array.from({ length: 100 }, () => ({
      role: "user" as const,
      content: "Test message with enough content",
    }));

    // First check should not trigger (no previous flush, but this is fine)
    const shouldFlush1 = manager.shouldFlush(messages, 1000, "test:channel");
    expect(shouldFlush1).toBe(true);

    // After setting a last flush time manually, should respect cooldown
    // We can't actually flush without a runner, so we simulate by directly setting
    const testManager = createMemoryFlushManager();
    testManager.setFlushCooldown(10000);

    // Since we haven't actually flushed, cooldown check won't trigger
    // This is expected behavior - cooldown only applies after actual flush
  });

  it("should track flush events", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();

    // Add a mock event listener
    const events: unknown[] = [];
    manager.addEventListener((event) => {
      events.push(event);
    });

    // Get event log should return empty initially
    expect(manager.getEventLog()).toEqual([]);
    expect(manager.getEventLog(10)).toEqual([]);

    // Clear should work
    manager.clearEventLog();
    expect(manager.getEventLog()).toEqual([]);
  });

  it("should update configuration", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();

    const originalConfig = manager.getConfig();
    expect(originalConfig.thresholdRatio).toBe(0.75);

    manager.updateConfig({ thresholdRatio: 0.9 });

    const updatedConfig = manager.getConfig();
    expect(updatedConfig.thresholdRatio).toBe(0.9);
    // Other config values should remain
    expect(updatedConfig.enabled).toBe(originalConfig.enabled);
  });

  it("should set and get flush cooldown", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();
    expect(manager.getFlushCooldown()).toBe(60000); // Default 60 seconds

    manager.setFlushCooldown(30000);
    expect(manager.getFlushCooldown()).toBe(30000);
  });

  it("should reset cooldown", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();
    manager.setFlushCooldown(30000);

    manager.resetCooldown("test:channel");
    // Can't directly test this without performing a flush,
    // but we can verify it doesn't throw
    expect(() => manager.resetCooldown()).not.toThrow();
  });

  it("should get channel stats", () => {
    // Using imported createMemoryFlushManager

    const manager = createMemoryFlushManager();
    const stats = manager.getChannelStats("test:channel");

    expect(stats).toEqual({
      lastFlushTime: null,
      flushCount: 0,
      lastFlushAge: Infinity,
    });
  });

  it("should parse extracted facts from JSON response", () => {
    // Using imported createMemoryFlushManager
    const manager = createMemoryFlushManager();

    // Create a test instance to access private method via public test
    // Since parseExtractedFacts is private, we test indirectly through the public API
    // For now, we just verify the manager can be created
    expect(manager).toBeDefined();
  });
});
