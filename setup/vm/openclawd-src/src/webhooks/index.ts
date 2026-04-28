// ─── OpenClawd: Webhook Ingress System ──────────────────────────────────────────
// Enables external systems to trigger agent actions via authenticated webhooks.

import type { OpenClawdRunner } from "../runner.js";
import type { WebhookConfig, WebhookEndpoint, WebhookDeliveryChannel } from "../config.js";
import { verifyHMACSignature, formatPayload, deliverResponse } from "./handlers.js";

/** Webhook invocation log entry */
export interface WebhookLogEntry {
  /** Unique ID for this invocation */
  id: string;
  /** Endpoint path that was called */
  endpoint: string;
  /** Timestamp of invocation */
  timestamp: string;
  /** Whether the signature was valid */
  signatureValid: boolean;
  /** HTTP status code returned */
  statusCode: number;
  /** Original payload (truncated if too large) */
  payload?: string;
  /** Agent response (if captured) */
  response?: string;
  /** Error message if failed */
  error?: string;
  /** Processing duration in ms */
  duration: number;
  /** Source IP address */
  sourceIp?: string;
}

/** Result of processing a webhook */
export interface WebhookResult {
  /** HTTP status code to return */
  statusCode: number;
  /** Response body */
  body: {
    success: boolean;
    message?: string;
    invocationId?: string;
    response?: string;
  };
}

/** Delivery targets for webhook responses */
interface DeliveryTarget {
  channel: WebhookDeliveryChannel;
  telegramChatId?: string;
  discordChannelId?: string;
}

/**
 * WebhookManager - Handles webhook ingress, validation, and agent triggering.
 */
export class WebhookManager {
  private config: WebhookConfig;
  private runner: OpenClawdRunner;
  private logs: WebhookLogEntry[] = [];
  private maxLogs = 500;
  private endpointMap: Map<string, WebhookEndpoint> = new Map();

  constructor(config: WebhookConfig, runner: OpenClawdRunner) {
    this.config = config;
    this.runner = runner;

    // Build endpoint lookup map
    for (const endpoint of config.endpoints) {
      if (endpoint.enabled !== false) {
        this.endpointMap.set(endpoint.path, endpoint);
      }
    }
  }

  /**
   * Get all registered endpoints.
   */
  getEndpoints(): WebhookEndpoint[] {
    return this.config.endpoints;
  }

  /**
   * Get endpoint by path.
   */
  getEndpoint(path: string): WebhookEndpoint | undefined {
    return this.endpointMap.get(path);
  }

  /**
   * Process an incoming webhook request.
   */
  async handleWebhook(
    endpointPath: string,
    payload: string,
    signature: string | null,
    sourceIp?: string
  ): Promise<WebhookResult> {
    const startTime = Date.now();
    const invocationId = `wh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // Find endpoint
    const endpoint = this.endpointMap.get(endpointPath);
    if (!endpoint) {
      return this.logAndReturn({
        endpoint: endpointPath,
        timestamp: new Date().toISOString(),
        signatureValid: false,
        statusCode: 404,
        error: `Unknown endpoint: ${endpointPath}`,
        duration: Date.now() - startTime,
        sourceIp,
      }, invocationId, {
        success: false,
        message: "Endpoint not found",
      });
    }

    // Get the secret (endpoint-specific or global)
    const secret = endpoint.secret ?? this.config.secret;

    // Verify HMAC signature
    const requireSignature = this.config.requireSignature !== false;
    if (requireSignature) {
      if (!signature) {
        return this.logAndReturn({
          endpoint: endpointPath,
          timestamp: new Date().toISOString(),
          signatureValid: false,
          statusCode: 401,
          error: "Missing X-Signature header",
          duration: Date.now() - startTime,
          sourceIp,
        }, invocationId, {
          success: false,
          message: "Missing signature",
        });
      }

      const isValid = verifyHMACSignature(payload, signature, secret);
      if (!isValid) {
        return this.logAndReturn({
          endpoint: endpointPath,
          timestamp: new Date().toISOString(),
          signatureValid: false,
          statusCode: 401,
          error: "Invalid HMAC signature",
          duration: Date.now() - startTime,
          sourceIp,
        }, invocationId, {
          success: false,
          message: "Invalid signature",
        });
      }
    }

    // Parse payload
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(payload);
    } catch {
      return this.logAndReturn({
        endpoint: endpointPath,
        timestamp: new Date().toISOString(),
        signatureValid: true,
        statusCode: 400,
        payload: payload.slice(0, 500),
        error: "Invalid JSON payload",
        duration: Date.now() - startTime,
        sourceIp,
      }, invocationId, {
        success: false,
        message: "Invalid JSON payload",
      });
    }

    // Format the prompt
    const prompt = formatPayload(parsedPayload, endpoint.promptTemplate);

    // Execute agent
    let response: string;
    try {
      const result = await this.runner.request(prompt);
      response = result.content;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Agent execution failed";
      return this.logAndReturn({
        id: invocationId,
        endpoint: endpointPath,
        timestamp: new Date().toISOString(),
        signatureValid: true,
        statusCode: 500,
        payload: payload.slice(0, 500),
        error: errorMessage,
        duration: Date.now() - startTime,
        sourceIp,
      }, invocationId, {
        success: false,
        message: errorMessage,
        invocationId,
      });
    }

    // Determine delivery target
    const deliverTo = endpoint.deliverTo ?? "response";
    const deliveryTarget: DeliveryTarget = {
      channel: deliverTo,
      telegramChatId: endpoint.telegramChatId,
      discordChannelId: endpoint.discordChannelId,
    };

    // Deliver response
    let deliveryStatus: { success: boolean; message?: string } = { success: true };
    if (deliverTo !== "none") {
      deliveryStatus = await deliverResponse(
          response,
          deliveryTarget.channel,
          {
            telegramChatId: deliveryTarget.telegramChatId,
            discordChannelId: deliveryTarget.discordChannelId,
          },
          this.runner
        );
      }

    const duration = Date.now() - startTime;
    const statusCode = deliveryStatus.success ? 200 : 502;

    // Log successful invocation
    this.addLog({
      id: invocationId,
      endpoint: endpointPath,
      timestamp: new Date().toISOString(),
      signatureValid: true,
      statusCode,
      payload: payload.slice(0, 500),
      response: response.slice(0, 1000),
      duration,
      sourceIp,
    });

    // Return result
    const result: WebhookResult = {
      statusCode,
      body: {
        success: deliveryStatus.success,
        invocationId,
        message: deliveryStatus.message,
      },
    };

    // Include response in body if deliverTo is "response"
    if (deliverTo === "response") {
      result.body.response = response;
    }

    return result;
  }

  /**
   * Log an entry and return the result.
   */
  private logAndReturn(
    logEntry: Omit<WebhookLogEntry, "id"> & { id?: string },
    invocationId: string,
    body: WebhookResult["body"]
  ): WebhookResult {
    this.addLog({
      id: logEntry.id ?? invocationId,
      ...logEntry,
    } as WebhookLogEntry);

    return {
      statusCode: logEntry.statusCode,
      body: {
        ...body,
        invocationId,
      },
    };
  }

  /**
   * Add a log entry.
   */
  private addLog(entry: WebhookLogEntry): void {
    if (this.config.logInvocations !== false) {
      this.logs.push(entry);
      if (this.logs.length > this.maxLogs) {
        this.logs = this.logs.slice(-this.maxLogs);
      }
    }
  }

  /**
   * Get recent webhook logs.
   */
  getLogs(limit = 100): WebhookLogEntry[] {
    return this.logs.slice(-limit);
  }

  /**
   * Clear all logs.
   */
  clearLogs(): void {
    this.logs = [];
  }

  /**
   * Get log count.
   */
  getLogCount(): number {
    return this.logs.length;
  }

  /**
   * Reload configuration.
   */
  reloadConfig(config: WebhookConfig): void {
    this.config = config;
    this.endpointMap.clear();
    for (const endpoint of config.endpoints) {
      if (endpoint.enabled !== false) {
        this.endpointMap.set(endpoint.path, endpoint);
      }
    }
  }
}

/**
 * Factory function to create a WebhookManager.
 */
export function createWebhookManager(
  config: WebhookConfig,
  runner: OpenClawdRunner
): WebhookManager {
  return new WebhookManager(config, runner);
}
