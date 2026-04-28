/**
 * Tests for OpenClawd Cron Webhook Delivery
 * Tests webhook delivery for cron job results
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  CronScheduler,
  createCronScheduler,
  resetDefaultScheduler,
  deliverJobWebhook,
  type JobResult,
  type JobWebhookPayload,
  type WebhookDeliveryResult,
} from "../../src/cron/scheduler.js";

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("Webhook Delivery Function", () => {
  let logs: Array<{ message: string; level: string }>;

  const mockLog = (message: string, level: "debug" | "info" | "warn" | "error") => {
    logs.push({ message, level });
  };

  beforeEach(() => {
    logs = [];
    mockFetch.mockReset();
  });

  describe("deliverJobWebhook", () => {
    const basePayload: JobWebhookPayload = {
      jobName: "test-job",
      timestamp: "2026-03-15T12:00:00.000Z",
      sessionId: "cron:test-job:2026-03-15:abc123",
      sessionReused: false,
      success: true,
      data: { result: "done" },
      durationMs: 1500,
      metadata: {
        description: "Test job",
        tags: ["test"],
        runNumber: 1,
        schedule: "0 * * * *",
      },
    };

    it("should deliver webhook successfully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          maxRetries: 3,
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(true);
      expect(result.url).toBe("https://example.com/webhook");
      expect(result.statusCode).toBe(200);
      expect(result.attempts).toBe(1);

      // Verify fetch was called with correct headers
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://example.com/webhook");
      expect(options.method).toBe("POST");
      expect(options.headers["Content-Type"]).toBe("application/json");
      expect(options.headers["X-Job-Name"]).toBe("test-job");
      expect(options.headers["X-Job-Success"]).toBe("true");
    });

    it("should include HMAC signature when secret is provided", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          secret: "my-secret-key",
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(true);

      const options = mockFetch.mock.calls[0][1];
      expect(options.headers["X-Signature"]).toMatch(/^sha256=/);
    });

    it("should include custom headers", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          headers: {
            "X-Custom-Header": "custom-value",
            Authorization: "Bearer token123",
          },
        },
        basePayload,
        mockLog
      );

      const options = mockFetch.mock.calls[0][1];
      expect(options.headers["X-Custom-Header"]).toBe("custom-value");
      expect(options.headers["Authorization"]).toBe("Bearer token123");
    });

    it("should retry on transient failures", async () => {
      // First attempt: network error
      mockFetch.mockRejectedValueOnce(new Error("Network error"));
      // Second attempt: success
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          maxRetries: 3,
          retryDelayMs: 10, // Fast retry for testing
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(true);
      expect(result.attempts).toBe(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Check retry was logged
      expect(logs.some((l) => l.message.includes("Retrying webhook"))).toBe(true);
    });

    it("should fail after max retries exceeded", async () => {
      mockFetch.mockRejectedValue(new Error("Network error"));

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          maxRetries: 3,
          retryDelayMs: 10,
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(false);
      expect(result.attempts).toBe(3);
      expect(result.error).toContain("Network error");
    });

    it("should not retry on 4xx client errors (except 429)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => "Bad Request",
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          maxRetries: 3,
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(false);
      expect(result.attempts).toBe(1); // No retry
      expect(result.error).toContain("HTTP 400");
    });

    it("should retry on 429 rate limit", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => "Rate limited",
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          maxRetries: 3,
          retryDelayMs: 10,
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(true);
      expect(result.attempts).toBe(2);
    });

    it("should timeout long requests", async () => {
      // Simulate a timeout by aborting
      mockFetch.mockImplementation(async (_url, options) => {
        // Simulate AbortError
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        throw error;
      });

      const result = await deliverJobWebhook(
        {
          url: "https://example.com/webhook",
          timeoutMs: 10,
          maxRetries: 1,
        },
        basePayload,
        mockLog
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("timed out");
    });

    it("should redact URL for security logging", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await deliverJobWebhook(
        {
          url: "https://user:pass@example.com/webhook?token=secret",
        },
        basePayload,
        mockLog
      );

      // Check that logs don't contain credentials
      const logMessages = logs.map((l) => l.message).join(" ");
      expect(logMessages).not.toContain("user:pass");
      expect(logMessages).not.toContain("token=secret");
    });
  });
});

describe("Scheduler Webhook Integration", () => {
  let scheduler: CronScheduler;

  beforeEach(() => {
    scheduler = createCronScheduler({ enabled: false });
    mockFetch.mockReset();
  });

  afterEach(() => {
    scheduler.stop();
  });

  it("should deliver webhook after successful job execution", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "webhook-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => ({ result: "success" }),
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    const result = await scheduler.runJobNow("webhook-job");

    expect(result.success).toBe(true);
    expect(result.webhookDelivery).toBeDefined();
    expect(result.webhookDelivery?.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("should deliver webhook after failed job execution", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "failing-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => {
        throw new Error("Job failed!");
      },
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    const result = await scheduler.runJobNow("failing-job");

    expect(result.success).toBe(false);
    expect(result.webhookDelivery).toBeDefined();
    expect(result.webhookDelivery?.success).toBe(true);

    // Verify the payload contains the error
    const callArgs = mockFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1].body);
    expect(body.success).toBe(false);
    expect(body.error).toBe("Job failed!");
  });

  it("should respect deliverOn: success setting", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "success-only-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => {
        throw new Error("Job failed!");
      },
      webhook: {
        url: "https://example.com/webhook",
        deliverOn: "success",
      },
    });

    const result = await scheduler.runJobNow("success-only-job");

    expect(result.success).toBe(false);
    expect(result.webhookDelivery).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should respect deliverOn: failure setting", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "failure-only-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => ({ result: "success" }),
      webhook: {
        url: "https://example.com/webhook",
        deliverOn: "failure",
      },
    });

    const result = await scheduler.runJobNow("failure-only-job");

    expect(result.success).toBe(true);
    expect(result.webhookDelivery).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should not affect job result when webhook delivery fails", async () => {
    mockFetch.mockRejectedValue(new Error("Network error"));

    scheduler.registerJob({
      name: "job-with-failing-webhook",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => ({ result: "success" }),
      webhook: {
        url: "https://example.com/webhook",
        maxRetries: 1,
      },
    });

    const result = await scheduler.runJobNow("job-with-failing-webhook");

    // Job should still be successful
    expect(result.success).toBe(true);
    // Webhook delivery should be recorded as failed
    expect(result.webhookDelivery).toBeDefined();
    expect(result.webhookDelivery?.success).toBe(false);
  });

  it("should include job metadata in webhook payload", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "metadata-job",
      schedule: "*/5 * * * *",
      enabled: true,
      description: "A test job with metadata",
      tags: ["test", "webhook"],
      handler: async () => ({ count: 42 }),
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    await scheduler.runJobNow("metadata-job");

    const callArgs = mockFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1].body);

    expect(body.metadata.description).toBe("A test job with metadata");
    expect(body.metadata.tags).toEqual(["test", "webhook"]);
    expect(body.metadata.schedule).toBe("*/5 * * * *");
    expect(body.metadata.runNumber).toBe(1);
  });

  it("should log webhook delivery events", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
    });

    scheduler.registerJob({
      name: "logged-webhook-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => "done",
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    await scheduler.runJobNow("logged-webhook-job");

    const logs = scheduler.getLogs();
    const webhookLogs = logs.filter((l) => l.message.includes("webhook") || l.message.includes("Webhook"));

    expect(webhookLogs.length).toBeGreaterThan(0);
  });
});

describe("Webhook Payload Structure", () => {
  it("should have correct payload structure for successful job", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
    });
    vi.stubGlobal("fetch", mockFetch);

    const scheduler = createCronScheduler({ enabled: false });

    scheduler.registerJob({
      name: "payload-test-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => ({ items: [1, 2, 3], count: 3 }),
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    await scheduler.runJobNow("payload-test-job");

    const callArgs = mockFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1].body);

    // Verify payload structure
    expect(body.jobName).toBe("payload-test-job");
    expect(body.timestamp).toBeDefined();
    expect(body.sessionId).toBeDefined();
    expect(body.sessionReused).toBe(false);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ items: [1, 2, 3], count: 3 });
    expect(body.error).toBeUndefined();
    expect(body.durationMs).toBeGreaterThanOrEqual(0);
    expect(body.metadata).toBeDefined();

    scheduler.stop();
  });

  it("should have correct payload structure for failed job", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
    });
    vi.stubGlobal("fetch", mockFetch);

    const scheduler = createCronScheduler({ enabled: false });

    scheduler.registerJob({
      name: "failed-payload-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async () => {
        throw new Error("Something went wrong");
      },
      webhook: {
        url: "https://example.com/webhook",
      },
    });

    await scheduler.runJobNow("failed-payload-job");

    const callArgs = mockFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1].body);

    // Verify payload structure for failure
    expect(body.success).toBe(false);
    expect(body.error).toBe("Something went wrong");
    expect(body.data).toBeUndefined();

    scheduler.stop();
  });
});
