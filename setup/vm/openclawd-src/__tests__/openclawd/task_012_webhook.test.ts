/**
 * Tests for OpenClawd Webhook Ingress System
 * Tests webhook endpoints, HMAC authentication, payload processing, and response handling.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHmac } from "crypto";
import {
  WebhookManager,
  createWebhookManager,
} from "../../src/webhooks/index.js";
import {
  verifyHMACSignature,
  formatPayload,
  extractClientIp,
  sanitizeForLog,
} from "../../src/webhooks/handlers.js";
import type { OpenClawdRunner } from "../../src/runner.js";
import type { WebhookConfig } from "../../src/config.js";

// Mock runner
const mockRunner = {
  request: vi.fn(),
  requestStream: vi.fn(),
} as unknown as OpenClawdRunner;

// Helper to generate valid HMAC signature
function generateSignature(payload: string, secret: string): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(payload);
  return `sha256=${hmac.digest("hex")}`;
}

describe("HMAC Signature Verification", () => {
  const secret = "test-secret-key";
  const payload = JSON.stringify({ event: "test", data: "hello" });

  it("should verify a valid HMAC signature", () => {
    const signature = generateSignature(payload, secret);
    expect(verifyHMACSignature(payload, signature, secret)).toBe(true);
  });

  it("should verify a valid HMAC signature without sha256= prefix", () => {
    const hmac = createHmac("sha256", secret);
    hmac.update(payload);
    const rawSignature = hmac.digest("hex");

    expect(verifyHMACSignature(payload, rawSignature, secret)).toBe(true);
  });

  it("should reject an invalid HMAC signature", () => {
    const invalidSignature = "sha256=invalid123456";
    expect(verifyHMACSignature(payload, invalidSignature, secret)).toBe(false);
  });

  it("should reject signature with wrong secret", () => {
    const signature = generateSignature(payload, secret);
    expect(verifyHMACSignature(payload, signature, "wrong-secret")).toBe(false);
  });

  it("should reject signature for modified payload", () => {
    const signature = generateSignature(payload, secret);
    const modifiedPayload = JSON.stringify({ event: "test", data: "modified" });
    expect(verifyHMACSignature(modifiedPayload, signature, secret)).toBe(false);
  });

  it("should handle signatures of different lengths gracefully", () => {
    const shortSignature = "abc";
    expect(verifyHMACSignature(payload, shortSignature, secret)).toBe(false);
  });
});

describe("Payload Formatting", () => {
  it("should format payload with default template", () => {
    const payload = { event: "push", repository: "test-repo" };
    const result = formatPayload(payload);

    expect(result).toContain("webhook event");
    expect(result).toContain('"event": "push"');
    expect(result).toContain('"repository": "test-repo"');
  });

  it("should format payload with custom template", () => {
    const payload = { message: "Hello", user: "Alice" };
    const template = "You received: {{payload}} - Please respond.";

    const result = formatPayload(payload, template);

    expect(result).toBe("You received: {\n  \"message\": \"Hello\",\n  \"user\": \"Alice\"\n} - Please respond.");
  });

  it("should handle nested JSON payloads", () => {
    const payload = {
      event: "deployment",
      data: {
        status: "success",
        metrics: { duration: 123, cpu: 45 },
      },
    };

    const result = formatPayload(payload);

    expect(result).toContain('"status": "success"');
    expect(result).toContain('"duration": 123');
  });

  it("should handle array payloads", () => {
    const payload = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const result = formatPayload(payload);

    expect(result).toContain('"id": 1');
    expect(result).toContain('"id": 2');
    expect(result).toContain('"id": 3');
  });
});

describe("Client IP Extraction", () => {
  it("should extract IP from X-Forwarded-For header", () => {
    const headers = { "x-forwarded-for": "192.168.1.1, 10.0.0.1" };
    expect(extractClientIp(headers)).toBe("192.168.1.1");
  });

  it("should extract IP from X-Real-IP header", () => {
    const headers = { "x-real-ip": "192.168.1.2" };
    expect(extractClientIp(headers)).toBe("192.168.1.2");
  });

  it("should return undefined when no IP headers present", () => {
    const headers = { "content-type": "application/json" };
    expect(extractClientIp(headers)).toBeUndefined();
  });

  it("should prioritize X-Forwarded-For over X-Real-IP", () => {
    const headers = {
      "x-forwarded-for": "192.168.1.3",
      "x-real-ip": "192.168.1.4",
    };
    expect(extractClientIp(headers)).toBe("192.168.1.3");
  });
});

describe("Log Sanitization", () => {
  it("should redact API keys", () => {
    const log = 'Request with api_key=sk-1234567890abcdef';
    const sanitized = sanitizeForLog(log);

    expect(sanitized).not.toContain("sk-1234567890abcdef");
    expect(sanitized).toContain("[REDACTED]");
  });

  it("should redact Bearer tokens", () => {
    const log = 'Authorization: Bearer abc123token456';
    const sanitized = sanitizeForLog(log);

    expect(sanitized).not.toContain("abc123token456");
    expect(sanitized).toContain("[REDACTED]");
  });

  it("should redact secret patterns", () => {
    const log = '{"secret": "supersecret"}';
    const sanitized = sanitizeForLog(log);

    expect(sanitized).not.toContain("supersecret");
    expect(sanitized).toContain("[REDACTED]");
  });

  it("should truncate long strings", () => {
    const longLog = "x".repeat(1500);
    const sanitized = sanitizeForLog(longLog);

    expect(sanitized.length).toBeLessThan(1100);
    expect(sanitized).toContain("truncated");
  });

  it("should redact Slack tokens", () => {
    const log = "Token: xoxb-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx";
    const sanitized = sanitizeForLog(log);

    expect(sanitized).not.toContain("xoxb-");
    expect(sanitized).toContain("[REDACTED]");
  });
});

describe("WebhookManager", () => {
  let manager: WebhookManager;
  const config: WebhookConfig = {
    secret: "test-webhook-secret",
    endpoints: [
      {
        path: "github",
        name: "GitHub Webhook",
        deliverTo: "response",
      },
      {
        path: "stripe",
        name: "Stripe Webhook",
        deliverTo: "none",
        secret: "stripe-specific-secret",
      },
      {
        path: "alerts",
        name: "Alert Webhook",
        deliverTo: "telegram",
        telegramChatId: "123456",
      },
      {
        path: "disabled",
        name: "Disabled Webhook",
        enabled: false,
      },
    ],
  };

  beforeEach(() => {
    vi.mocked(mockRunner.request).mockReset();
    vi.mocked(mockRunner.request).mockResolvedValue({
      accountId: "test",
      model: "gpt-4",
      content: "AI response to webhook",
    });
    manager = createWebhookManager(config, mockRunner);
  });

  describe("Endpoint Management", () => {
    it("should list all endpoints", () => {
      const endpoints = manager.getEndpoints();
      expect(endpoints).toHaveLength(4);
    });

    it("should only return enabled endpoints via getEndpoint", () => {
      const endpoint = manager.getEndpoint("disabled");
      expect(endpoint).toBeUndefined();
    });

    it("should get specific endpoint by path", () => {
      const endpoint = manager.getEndpoint("github");
      expect(endpoint).toBeDefined();
      expect(endpoint?.name).toBe("GitHub Webhook");
    });

    it("should return undefined for unknown endpoint", () => {
      const endpoint = manager.getEndpoint("unknown");
      expect(endpoint).toBeUndefined();
    });
  });

  describe("Webhook Processing", () => {
    it("should accept valid webhook with signature", async () => {
      const payload = JSON.stringify({ action: "push", ref: "main" });
      const signature = generateSignature(payload, config.secret);

      const result = await manager.handleWebhook("github", payload, signature);

      expect(result.statusCode).toBe(200);
      expect(result.body.success).toBe(true);
      expect(result.body.response).toContain("AI response");
    });

    it("should reject webhook without signature when required", async () => {
      const payload = JSON.stringify({ action: "push" });

      const result = await manager.handleWebhook("github", payload, null);

      expect(result.statusCode).toBe(401);
      expect(result.body.success).toBe(false);
      expect(result.body.message).toContain("signature");
    });

    it("should reject webhook with invalid signature", async () => {
      const payload = JSON.stringify({ action: "push" });
      const invalidSignature = "sha256=invalid";

      const result = await manager.handleWebhook("github", payload, invalidSignature);

      expect(result.statusCode).toBe(401);
      expect(result.body.message).toContain("Invalid");
    });

    it("should use endpoint-specific secret", async () => {
      const payload = JSON.stringify({ event: "payment" });
      const signature = generateSignature(payload, "stripe-specific-secret");

      const result = await manager.handleWebhook("stripe", payload, signature);

      expect(result.statusCode).toBe(200);
      expect(result.body.success).toBe(true);
    });

    it("should reject unknown endpoint", async () => {
      const payload = JSON.stringify({ event: "test" });
      const signature = generateSignature(payload, config.secret);

      const result = await manager.handleWebhook("unknown", payload, signature);

      expect(result.statusCode).toBe(404);
      expect(result.body.message).toContain("not found");
    });

    it("should reject invalid JSON payload", async () => {
      const invalidPayload = "not valid json {{{";
      const signature = generateSignature(invalidPayload, config.secret);

      const result = await manager.handleWebhook("github", invalidPayload, signature);

      expect(result.statusCode).toBe(400);
      expect(result.body.message).toContain("Invalid JSON");
    });

    it("should handle agent execution errors gracefully", async () => {
      vi.mocked(mockRunner.request).mockRejectedValueOnce(new Error("Model unavailable"));

      const payload = JSON.stringify({ event: "test" });
      const signature = generateSignature(payload, config.secret);

      const result = await manager.handleWebhook("github", payload, signature);

      expect(result.statusCode).toBe(500);
      expect(result.body.success).toBe(false);
      expect(result.body.message).toContain("Model unavailable");
    });

    it("should apply custom prompt template", async () => {
      const customConfig: WebhookConfig = {
        secret: "test",
        endpoints: [
          {
            path: "custom",
            promptTemplate: "Custom prompt: {{payload}}",
          },
        ],
      };
      const customManager = createWebhookManager(customConfig, mockRunner);

      const payload = JSON.stringify({ value: 42 });
      const signature = generateSignature(payload, "test");

      await customManager.handleWebhook("custom", payload, signature);

      expect(mockRunner.request).toHaveBeenCalledWith(
        expect.stringContaining("Custom prompt:")
      );
    });
  });

  describe("Logging", () => {
    it("should log successful webhook invocations", async () => {
      const payload = JSON.stringify({ event: "test" });
      const signature = generateSignature(payload, config.secret);

      await manager.handleWebhook("github", payload, signature);

      const logs = manager.getLogs();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs[logs.length - 1].signatureValid).toBe(true);
      expect(logs[logs.length - 1].statusCode).toBe(200);
    });

    it("should log failed signature verifications", async () => {
      const payload = JSON.stringify({ event: "test" });
      const invalidSignature = "sha256=wrong";

      await manager.handleWebhook("github", payload, invalidSignature);

      const logs = manager.getLogs();
      expect(logs[logs.length - 1].signatureValid).toBe(false);
      expect(logs[logs.length - 1].statusCode).toBe(401);
    });

    it("should include source IP in logs when available", async () => {
      const payload = JSON.stringify({ event: "test" });
      const signature = generateSignature(payload, config.secret);

      await manager.handleWebhook("github", payload, signature, "192.168.1.1");

      const logs = manager.getLogs();
      expect(logs[logs.length - 1].sourceIp).toBe("192.168.1.1");
    });

    it("should clear logs", async () => {
      const payload = JSON.stringify({ event: "test" });
      const signature = generateSignature(payload, config.secret);
      await manager.handleWebhook("github", payload, signature);

      expect(manager.getLogCount()).toBeGreaterThan(0);

      manager.clearLogs();
      expect(manager.getLogCount()).toBe(0);
    });
  });

  describe("Configuration Reload", () => {
    it("should reload configuration", () => {
      const newConfig: WebhookConfig = {
        secret: "new-secret",
        endpoints: [
          { path: "new-endpoint", name: "New" },
        ],
      };

      manager.reloadConfig(newConfig);

      expect(manager.getEndpoints()).toHaveLength(1);
      expect(manager.getEndpoint("new-endpoint")).toBeDefined();
      expect(manager.getEndpoint("github")).toBeUndefined();
    });
  });
});

describe("Webhook Integration Scenarios", () => {
  beforeEach(() => {
    vi.mocked(mockRunner.request).mockReset();
  });

  it("should handle GitHub push webhook end-to-end", async () => {
    vi.mocked(mockRunner.request).mockResolvedValueOnce({
      accountId: "test",
      model: "gpt-4",
      content: "Deployment triggered successfully",
    });

    const config: WebhookConfig = {
      secret: "github-secret",
      endpoints: [
        {
          path: "github",
          name: "GitHub",
          deliverTo: "response",
          promptTemplate: `A GitHub event occurred:
{{payload}}

Summarize this event briefly.`,
        },
      ],
    };

    const manager = createWebhookManager(config, mockRunner);

    const payload = JSON.stringify({
      ref: "refs/heads/main",
      before: "abc123",
      after: "def456",
      repository: { name: "my-app", full_name: "org/my-app" },
      pusher: { name: "alice" },
    });

    const signature = generateSignature(payload, "github-secret");

    const result = await manager.handleWebhook("github", payload, signature);

    expect(result.statusCode).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.response).toContain("Deployment");
  });

  it("should handle multiple concurrent webhooks", async () => {
    vi.mocked(mockRunner.request).mockImplementation(async () => ({
      accountId: "test",
      model: "gpt-4",
      content: "Response",
    }));

    const config: WebhookConfig = {
      secret: "test",
      endpoints: [
        { path: "endpoint1" },
        { path: "endpoint2" },
        { path: "endpoint3" },
      ],
    };

    const manager = createWebhookManager(config, mockRunner);

    const promises = ["endpoint1", "endpoint2", "endpoint3"].map(async (path) => {
      const payload = JSON.stringify({ path });
      const signature = generateSignature(payload, "test");
      return manager.handleWebhook(path, payload, signature);
    });

    const results = await Promise.all(promises);

    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(manager.getLogCount()).toBe(3);
  });

  it("should return invocation ID with each request", async () => {
    vi.mocked(mockRunner.request).mockResolvedValueOnce({
      accountId: "test",
      model: "gpt-4",
      content: "Response",
    });

    const config: WebhookConfig = {
      secret: "test",
      endpoints: [{ path: "test" }],
    };

    const manager = createWebhookManager(config, mockRunner);

    const payload = JSON.stringify({ test: true });
    const signature = generateSignature(payload, "test");

    const result = await manager.handleWebhook("test", payload, signature);

    expect(result.body.invocationId).toBeDefined();
    expect(result.body.invocationId).toMatch(/^wh_\d+_[a-z0-9]+$/);
  });
});

describe("Signature Verification Security", () => {
  it("should use timing-safe comparison", () => {
    const secret = "test-secret";
    const payload = '{"test": true}';
    const validSignature = generateSignature(payload, secret);

    // Multiple calls should all take roughly the same time
    // This is a basic sanity check that timing-safe comparison is used
    const times: number[] = [];

    for (let i = 0; i < 10; i++) {
      const start = process.hrtime.bigint();
      verifyHMACSignature(payload, validSignature, secret);
      const end = process.hrtime.bigint();
      times.push(Number(end - start));
    }

    // Check that variance is not too high (would indicate timing attacks possible)
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const variance = times.reduce((sum, t) => sum + (t - avg) ** 2, 0) / times.length;
    const stdDev = Math.sqrt(variance);

    // Standard deviation should be less than 50% of average
    expect(stdDev).toBeLessThan(avg * 0.5);
  });

  it("should reject signatures of wrong length", () => {
    const secret = "test-secret";
    const payload = '{"test": true}';

    // Too short
    expect(verifyHMACSignature(payload, "sha256=abc", secret)).toBe(false);

    // Too long
    expect(verifyHMACSignature(payload, "sha256=" + "a".repeat(100), secret)).toBe(false);
  });
});
