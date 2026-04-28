// ─── Slack Events API Handler ─────────────────────────────────────────────────
// Receives Slack event payloads posted to POST /api/slack/events.
// Mounts on the existing dashboard HTTP server — no second process.
// Gated by FEATURE_SLACK. Requires SLACK_BOT_TOKEN + SLACK_SIGNING_SECRET.
//
// Supports:
//   - url_verification challenge (Slack handshake)
//   - event_callback / message events (bot excluded)
// Outbound: REST chat.postMessage via fetch (no @slack/web-api dep).

import { createHmac } from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import { flags } from "../feature-flags.js";
import { dispatchMessage, type DispatchConfig } from "./dispatch.js";
import { getSecurityManager } from "../security.js";

const SLACK_API = "https://slack.com/api";

// ─── Slack send ───────────────────────────────────────────────────────────────

export async function slackSend(
  channelId: string,
  text: string,
  botToken: string
): Promise<void> {
  // Slack blocks have a 3001-char limit per text block — split if needed
  const chunks = text.length > 3000 ? splitText(text, 3000) : [text];
  for (const chunk of chunks) {
    const res = await fetch(`${SLACK_API}/chat.postMessage`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ channel: channelId, text: chunk }),
    });
    if (!res.ok) {
      console.warn(`[slack] postMessage failed: ${res.status}`);
    } else {
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (!json.ok) console.warn(`[slack] postMessage error: ${json.error}`);
    }
  }
}

function splitText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    const cut = remaining.lastIndexOf("\n", limit);
    const at = cut > 0 ? cut : limit;
    chunks.push(remaining.slice(0, at));
    remaining = remaining.slice(at).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

// ─── Signature verification ───────────────────────────────────────────────────

function verifySlackSignature(
  signingSecret: string,
  timestamp: string,
  body: string,
  signature: string
): boolean {
  // Reject requests older than 5 minutes
  if (Math.abs(Date.now() / 1000 - parseInt(timestamp, 10)) > 300) return false;
  const baseString = `v0:${timestamp}:${body}`;
  const expected = `v0=${createHmac("sha256", signingSecret).update(baseString).digest("hex")}`;
  return expected === signature;
}

// ─── Route handler ────────────────────────────────────────────────────────────

/**
 * HTTP handler for POST /api/slack/events.
 * Reads body, verifies signature, dispatches message or answers url_verification.
 */
export async function handleSlackEvents(
  req: IncomingMessage,
  res: ServerResponse,
  body: string,
  config: DispatchConfig
): Promise<void> {
  const signingSecret = process.env.SLACK_SIGNING_SECRET ?? "";
  const botToken = process.env.SLACK_BOT_TOKEN ?? "";
  const allowedTeamIds = (process.env.SLACK_ALLOWED_TEAM_IDS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const allowedUserIds = (process.env.SLACK_ALLOWED_USER_IDS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);

  // Signature verification
  if (signingSecret) {
    const timestamp = req.headers["x-slack-request-timestamp"] as string ?? "";
    const signature = req.headers["x-slack-signature"] as string ?? "";
    if (!verifySlackSignature(signingSecret, timestamp, body, signature)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid signature" }));
      return;
    }
  }

  let payload: SlackEventPayload;
  try {
    payload = JSON.parse(body) as SlackEventPayload;
  } catch {
    res.writeHead(400);
    res.end("Bad JSON");
    return;
  }

  // Slack URL verification handshake
  if (payload.type === "url_verification") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ challenge: payload.challenge }));
    return;
  }

  // Acknowledge immediately (Slack requires <3s response)
  res.writeHead(200);
  res.end();

  if (payload.type !== "event_callback") return;

  const event = payload.event;
  if (!event || event.type !== "message") return;

  // Ignore bot messages and message edits/deletes
  if (event.bot_id || event.subtype) return;

  const teamId = payload.team_id ?? "";
  const channelId = event.channel ?? "";
  const userId = event.user ?? "";
  const text = (event.text ?? "").trim();

  if (!text) return;

  // Team allowlist
  if (allowedTeamIds.length > 0 && !allowedTeamIds.includes(teamId)) return;

  // User allowlist
  if (allowedUserIds.length > 0 && !allowedUserIds.includes(userId)) {
    getSecurityManager()?.audit("auth_failure", userId, channelId, "Slack: unauthorized user");
    return;
  }

  const channelKey = `slack:${teamId}:${channelId}`;

  await dispatchMessage(
    { platform: "slack", channelKey, userId, text },
    (reply) => slackSend(channelId, reply, botToken),
    config
  ).catch((err) => console.error("[slack] Dispatch error:", err));
}

// ─── Registration helper ──────────────────────────────────────────────────────

/**
 * Returns a route handler factory for /api/slack/events.
 * Pass the returned handler to the dashboard's POST route map.
 */
export function createSlackEventsHandler(config: DispatchConfig) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!flags.SLACK) {
      res.writeHead(404);
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    await new Promise<void>((resolve, reject) => {
      req.on("end", resolve);
      req.on("error", reject);
    });
    const body = Buffer.concat(chunks).toString("utf8");

    await handleSlackEvents(req, res, body, config);
  };
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface SlackEventPayload {
  type: string;
  challenge?: string;
  team_id?: string;
  event?: {
    type: string;
    channel?: string;
    user?: string;
    text?: string;
    bot_id?: string;
    subtype?: string;
  };
}
