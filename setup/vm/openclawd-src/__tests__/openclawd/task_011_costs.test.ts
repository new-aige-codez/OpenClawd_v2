/**
 * Tests for OpenClawd Usage & Cost Tracking
 * Tests token counting, cost calculation, and aggregation
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import {
  UsageTracker,
  createUsageTracker,
  getModelPricing,
  calculateCost,
  MODEL_PRICING,
  type UsageRecord,
  type UsageSummary,
} from "../../src/usage/tracker.js";

describe("Usage Tracker", () => {
  let tempDir: string;
  let tracker: UsageTracker;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "usage-test-"));
    tracker = createUsageTracker({ dataDir: tempDir });
  });

  afterEach(async () => {
    tracker.destroy();
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("Token Counting", () => {
    it("should record token counts per request", () => {
      tracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 100,
        outputTokens: 50,
        channel: "api",
      });

      const records = tracker.getTodayRecords();
      expect(records.length).toBe(1);
      expect(records[0].inputTokens).toBe(100);
      expect(records[0].outputTokens).toBe(50);
      expect(records[0].totalTokens).toBe(150);
    });

    it("should include timestamp and ISO timestamp in records", () => {
      tracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 100,
        outputTokens: 50,
        channel: "api",
      });

      const records = tracker.getTodayRecords();
      expect(records[0].timestamp).toBeDefined();
      expect(records[0].isoTimestamp).toBeDefined();
      expect(new Date(records[0].isoTimestamp).getTime()).toBe(records[0].timestamp);
    });

    it("should track multiple requests", () => {
      tracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 100,
        outputTokens: 50,
        channel: "api",
      });

      tracker.record({
        model: "gpt-4o-mini",
        provider: "openai",
        inputTokens: 200,
        outputTokens: 100,
        channel: "stream",
      });

      const records = tracker.getTodayRecords();
      expect(records.length).toBe(2);
      expect(records[0].totalTokens + records[1].totalTokens).toBe(450);
    });

    it("should not record when tracking is disabled", () => {
      const disabledTracker = createUsageTracker({
        dataDir: tempDir,
        enabled: false,
      });

      disabledTracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 100,
        outputTokens: 50,
        channel: "api",
      });

      expect(disabledTracker.getTodayRecords().length).toBe(0);
      disabledTracker.destroy();
    });

    it("should include optional fields in records", () => {
      tracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 100,
        outputTokens: 50,
        channel: "api",
        sessionId: "sess_123",
        accountId: "acc_456",
      });

      const records = tracker.getTodayRecords();
      expect(records[0].sessionId).toBe("sess_123");
      expect(records[0].accountId).toBe("acc_456");
    });
  });

  describe("Cost Calculation", () => {
    it("should calculate cost for GPT-4", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "gpt-4");
      // $30/1M input + $60/1M output = $90
      expect(cost).toBe(90);
    });

    it("should calculate cost for GPT-4o", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "gpt-4o");
      // $5/1M input + $15/1M output = $20
      expect(cost).toBe(20);
    });

    it("should calculate cost for GPT-4o-mini", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "gpt-4o-mini");
      // $0.15/1M input + $0.60/1M output = $0.75
      expect(cost).toBe(0.75);
    });

    it("should calculate cost for Claude 3 Opus", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "claude-3-opus");
      // $15/1M input + $75/1M output = $90
      expect(cost).toBe(90);
    });

    it("should calculate cost for Claude 3.5 Sonnet", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "claude-3-5-sonnet");
      // $3/1M input + $15/1M output = $18
      expect(cost).toBe(18);
    });

    it("should calculate cost for Ollama models (free)", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "llama3.2");
      expect(cost).toBe(0);
    });

    it("should use default pricing for unknown models", () => {
      const cost = calculateCost(1_000_000, 1_000_000, "unknown-model-xyz");
      // Default: $1/1M input + $3/1M output = $4
      expect(cost).toBe(4);
    });

    it("should handle partial token counts", () => {
      const cost = calculateCost(500, 250, "gpt-4o");
      // (500/1M * $5) + (250/1M * $15) = $0.0025 + $0.00375 = $0.00625
      expect(cost).toBeCloseTo(0.00625, 6);
    });

    it("should include cost in recorded usage", () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        channel: "api",
      });

      const records = tracker.getTodayRecords();
      expect(records[0].costUsd).toBe(20);
    });
  });

  describe("Model Pricing Lookup", () => {
    it("should find exact model match", () => {
      const pricing = getModelPricing("gpt-4o");
      expect(pricing.model).toBe("gpt-4o");
      expect(pricing.inputPerMillion).toBe(5);
      expect(pricing.outputPerMillion).toBe(15);
    });

    it("should find prefix match for model variants", () => {
      const pricing = getModelPricing("gpt-4-0125-preview");
      expect(pricing.inputPerMillion).toBe(30); // gpt-4 pricing
    });

    it("should handle case-insensitive match", () => {
      const pricing = getModelPricing("GPT-4O");
      // Should match gpt-4o (longer prefix match) not gpt-4
      expect(pricing.model.toLowerCase()).toBe("gpt-4o");
      expect(pricing.inputPerMillion).toBe(5); // gpt-4o pricing
      expect(pricing.outputPerMillion).toBe(15);
    });

    it("should return default for truly unknown models", () => {
      const pricing = getModelPricing("xyz-unknown-model");
      expect(pricing.provider).toBe("other");
    });
  });

  describe("Daily Aggregation", () => {
    it("should aggregate usage for today", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
      });

      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 2000,
        outputTokens: 1000,
        channel: "api",
      });

      const summary = await tracker.getTodayUsage();
      expect(summary.requestCount).toBe(2);
      expect(summary.totalInputTokens).toBe(3000);
      expect(summary.totalOutputTokens).toBe(1500);
      expect(summary.totalTokens).toBe(4500);
    });

    it("should group by model", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
      });

      tracker.record({
        model: "gpt-4",
        provider: "openai",
        inputTokens: 500,
        outputTokens: 250,
        channel: "api",
      });

      const summary = await tracker.getTodayUsage();
      expect(summary.byModel["gpt-4o"]).toBeDefined();
      expect(summary.byModel["gpt-4"]).toBeDefined();
      expect(summary.byModel["gpt-4o"].requests).toBe(1);
      expect(summary.byModel["gpt-4"].requests).toBe(1);
    });

    it("should group by provider", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
      });

      tracker.record({
        model: "llama3.2",
        provider: "ollama",
        inputTokens: 2000,
        outputTokens: 1000,
        channel: "api",
      });

      const summary = await tracker.getTodayUsage();
      expect(summary.byProvider["openai"]).toBeDefined();
      expect(summary.byProvider["ollama"]).toBeDefined();
    });
  });

  describe("Period Queries", () => {
    it("should get usage for a specific day", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const summary = await tracker.getDayUsage(today);
      expect(summary.requestCount).toBe(1);
      expect(summary.totalTokens).toBe(1500);
    });

    it("should get usage for a specific month", async () => {
      const now = new Date();
      const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      const today = now.toISOString().slice(0, 10);

      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const summary = await tracker.getMonthUsage(yearMonth);
      expect(summary.period).toBe("month");
    });

    it("should get all-time usage", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
      });

      const summary = await tracker.getAllTimeUsage();
      expect(summary.period).toBe("all");
      expect(summary.requestCount).toBe(1);
    });

    it("should get usage for a date range", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const summary = await tracker.getRangeUsage(today, today);
      expect(summary.requestCount).toBe(1);
    });
  });

  describe("CSV Export", () => {
    it("should export usage to CSV format", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
        sessionId: "sess_123",
        accountId: "acc_456",
      });

      // Wait for flush
      await new Promise((resolve) => setTimeout(resolve, 100));

      const csv = await tracker.exportToCsv();
      expect(csv).toContain("timestamp");
      expect(csv).toContain("model");
      expect(csv).toContain("provider");
      expect(csv).toContain("input_tokens");
      expect(csv).toContain("output_tokens");
      expect(csv).toContain("total_tokens");
      expect(csv).toContain("cost_usd");
      expect(csv).toContain("gpt-4o");
      expect(csv).toContain("sess_123");
      expect(csv).toContain("acc_456");
    });

    it("should export with date range filter", async () => {
      const today = new Date().toISOString().slice(0, 10);

      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const csv = await tracker.exportToCsv(today, today);
      expect(csv).toContain("gpt-4o");
    });
  });

  describe("Available Dates", () => {
    it("should list available dates", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const dates = await tracker.getAvailableDates();
      expect(dates).toContain(today);
    });

    it("should list available months", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      const months = await tracker.getAvailableMonths();
      expect(months.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Persistence", () => {
    it("should persist records to JSONL files", async () => {
      tracker.record({
        model: "gpt-4o",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 500,
        channel: "api",
      });

      // Wait for flush
      await new Promise((resolve) => setTimeout(resolve, 100));

      const today = new Date().toISOString().slice(0, 10);
      const content = await readFile(join(tempDir, `${today}.jsonl`), "utf-8");
      expect(content).toContain("gpt-4o");
      expect(content).toContain("1000");
    });

    it("should load persisted records on day query", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await writeFile(
        join(tempDir, `${today}.jsonl`),
        JSON.stringify({
          timestamp: Date.now(),
          isoTimestamp: new Date().toISOString(),
          model: "gpt-4o",
          provider: "openai",
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          costUsd: 0.0125,
          channel: "api",
        }) + "\n"
      );

      // Create new tracker to test loading
      const newTracker = createUsageTracker({ dataDir: tempDir });
      const summary = await newTracker.getDayUsage(today);
      expect(summary.requestCount).toBe(1);
      newTracker.destroy();
    });
  });
});

describe("Model Pricing Data", () => {
  it("should have pricing for common OpenAI models", () => {
    const openaiModels = MODEL_PRICING.filter((p) => p.provider === "openai");
    expect(openaiModels.length).toBeGreaterThan(0);
    expect(openaiModels.some((p) => p.model === "gpt-4")).toBe(true);
    expect(openaiModels.some((p) => p.model === "gpt-4o")).toBe(true);
    expect(openaiModels.some((p) => p.model === "gpt-4o-mini")).toBe(true);
  });

  it("should have pricing for common Anthropic models", () => {
    const anthropicModels = MODEL_PRICING.filter((p) => p.provider === "anthropic");
    expect(anthropicModels.length).toBeGreaterThan(0);
    expect(anthropicModels.some((p) => p.model === "claude-3-opus")).toBe(true);
    expect(anthropicModels.some((p) => p.model === "claude-3-5-sonnet")).toBe(true);
  });

  it("should have zero pricing for Ollama models", () => {
    const ollamaModels = MODEL_PRICING.filter((p) => p.provider === "ollama");
    expect(ollamaModels.length).toBeGreaterThan(0);
    ollamaModels.forEach((p) => {
      expect(p.inputPerMillion).toBe(0);
      expect(p.outputPerMillion).toBe(0);
    });
  });
});
