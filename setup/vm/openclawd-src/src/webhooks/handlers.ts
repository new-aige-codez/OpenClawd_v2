// ─── OpenClawd: Webhook Handlers ───────────────────────────────────────────────────
// HMAC verification, payload formatting, and response delivery.

import { createHmac, timingSafeEqual as cryptoTimingSafeEqual } from "crypto";
import type { OpenClawdRunner } from "../runner.js";
import type { WebhookDeliveryChannel } from "../config.js";

/** Result of a delivery attempt */
export interface DeliveryResult {
  success: boolean;
  message: string;
}

// ─── HMAC Signature Verification ────────────────────────────────────────────────

/**
 * Verify an HMAC signature for a webhook payload.
 * Uses SHA-256 with the provided secret.
 *
 * @param payload - Raw payload string
 * @param signature - Signature from X-Signature header (hex-encoded)
 * @param secret - Shared secret for HMAC
 * @returns true if signature is valid
 */
export function verifyHMACSignature(
  payload: string,
  signature: string,
  secret: string
): boolean {
  // Support both "sha256=" prefix and raw hex
  const expectedSignature = signature.startsWith("sha256=")
    ? signature.slice(7)
    : signature;

  // Compute HMAC-SHA256
  const hmac = createHmac("sha256", secret);
  hmac.update(payload);
  const computedSignature = hmac.digest("hex");

  // Use timing-safe comparison
  return timingSafeEqual(expectedSignature, computedSignature);
}

/**
 * Timing-safe string comparison to prevent timing attacks.
 * Uses Node.js's native crypto.timingSafeEqual for guaranteed constant-time comparison.
 */
function timingSafeEqual(a: string, b: string): boolean {
  // Early exit for different lengths is acceptable - the length itself is not secret
  if (a.length !== b.length) {
    return false;
  }

  // Convert to buffers and use native timing-safe comparison
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");

  return cryptoTimingSafeEqual(bufA, bufB);
}

// ─── Payload Formatting ─────────────────────────────────────────────────────────

/**
 * Format a webhook payload into a prompt for the agent.
 *
 * @param payload - Parsed JSON payload
 * @param template - Optional template string ({{payload}} is replaced)
 * @returns Formatted prompt string
 */
export function formatPayload(payload: unknown, template?: string): string {
  // Default template
  const defaultTemplate = `You received a webhook event with the following payload. Analyze it and provide a helpful response.

\`\`\`json
{{payload}}
\`\`\`

Respond concisely and helpfully.`;

  const activeTemplate = template || defaultTemplate;

  // Pretty-print the payload
  const payloadStr = JSON.stringify(payload, null, 2);

  // Replace placeholder
  return activeTemplate.replace(/\{\{payload\}\}/g, payloadStr);
}

// ─── Response Delivery ───────────────────────────────────────────────────────────

/**
 * Deliver a response to the specified channel.
 *
 * @param response - Agent response text
 * @param channel - Delivery channel
 * @param options - Channel-specific options
 * @param runner - OpenClawdRunner (for context, not used for delivery)
 * @returns Delivery result
 */
export async function deliverResponse(
  response: string,
  channel: WebhookDeliveryChannel,
  options: {
    telegramChatId?: string;
    discordChannelId?: string;
    telegramBotToken?: string;
    discordBotToken?: string;
  },
  _runner?: OpenClawdRunner
): Promise<DeliveryResult> {
  switch (channel) {
    case "none":
      // No delivery - just log
      return {
        success: true,
        message: "Response captured (no delivery)",
      };

    case "response":
      // Return in HTTP response (handled by caller)
      return {
        success: true,
        message: "Response will be returned in HTTP response",
      };

    case "telegram":
      return deliverToTelegram(response, options);

    case "discord":
      return deliverToDiscord(response, options);

    default:
      return {
        success: false,
        message: `Unknown delivery channel: ${channel}`,
      };
  }
}

/**
 * Deliver response to Telegram.
 */
async function deliverToTelegram(
  response: string,
  options: { telegramChatId?: string; telegramBotToken?: string }
): Promise<DeliveryResult> {
  const { telegramChatId, telegramBotToken } = options;

  if (!telegramChatId || !telegramBotToken) {
    return {
      success: false,
      message: "Telegram delivery requires telegramChatId and telegramBotToken",
    };
  }

  try {
    // Telegram message limit is 4096 chars
    const truncatedResponse = response.length > 4000
      ? response.slice(0, 3997) + "..."
      : response;

    const url = `https://api.telegram.org/bot${telegramBotToken}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: telegramChatId,
        text: truncatedResponse,
        parse_mode: "Markdown",
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      return {
        success: false,
        message: `Telegram API error: ${res.status} - ${errorText}`,
      };
    }

    return {
      success: true,
      message: "Response delivered to Telegram",
    };
  } catch (error) {
    return {
      success: false,
      message: `Telegram delivery failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Deliver response to Discord.
 */
async function deliverToDiscord(
  response: string,
  options: { discordChannelId?: string; discordBotToken?: string }
): Promise<DeliveryResult> {
  const { discordChannelId, discordBotToken } = options;

  if (!discordChannelId || !discordBotToken) {
    return {
      success: false,
      message: "Discord delivery requires discordChannelId and discordBotToken",
    };
  }

  try {
    // Discord message limit is 2000 chars
    const truncatedResponse = response.length > 1997
      ? response.slice(0, 1994) + "..."
      : response;

    const url = `https://discord.com/api/v10/channels/${discordChannelId}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bot ${discordBotToken}`,
      },
      body: JSON.stringify({
        content: truncatedResponse,
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      return {
        success: false,
        message: `Discord API error: ${res.status} - ${errorText}`,
      };
    }

    return {
      success: true,
      message: "Response delivered to Discord",
    };
  } catch (error) {
    return {
      success: false,
      message: `Discord delivery failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

// ─── Webhook Route Helper ───────────────────────────────────────────────────────

/**
 * Extract client IP from request headers.
 */
export function extractClientIp(headers: Record<string, string | undefined>): string | undefined {
  // Check common proxy headers
  const forwardedFor = headers["x-forwarded-for"];
  if (forwardedFor) {
    // Take first IP if multiple
    return forwardedFor.split(",")[0].trim();
  }

  const realIp = headers["x-real-ip"];
  if (realIp) {
    return realIp;
  }

  return undefined;
}

/**
 * Sanitize a string for logging (remove sensitive patterns).
 */
export function sanitizeForLog(str: string): string {
  // Truncate long strings
  if (str.length > 1000) {
    str = str.slice(0, 1000) + "... (truncated)";
  }

  // Redact common sensitive patterns
  return str
    .replace(/(?:api[_-]?key|token|secret|password|auth)["\s:=]+[^"\s,}&\]]+/gi, (match) => {
      const prefix = match.match(/^(?:api[_-]?key|token|secret|password|auth)["\s:=]+/i)?.[0] || "";
      return prefix + "[REDACTED]";
    })
    .replace(/Bearer\s+[A-Za-z0-9_-]+/gi, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9]{20,}/gi, "sk-[REDACTED]")
    .replace(/xox[bap]-[A-Za-z0-9-]+/gi, "[REDACTED]");
}
