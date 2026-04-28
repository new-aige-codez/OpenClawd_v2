// ─── Discord Gateway (API v10) ────────────────────────────────────────────────
// Connects to the Discord WebSocket Gateway, maintains heartbeat + reconnect,
// and dispatches MESSAGE_CREATE events to the shared message pipeline.
//
// Uses the `ws` package (existing dep). Does NOT use discord.js.
// Gated by FEATURE_DISCORD. Requires DISCORD_BOT_TOKEN + DISCORD_ALLOWED_GUILD_IDS.

import WebSocket from "ws";
import { flags } from "../feature-flags.js";
import { dispatchMessage, type DispatchConfig } from "./dispatch.js";
import { getSecurityManager } from "../security.js";

// ─── Discord Gateway constants ────────────────────────────────────────────────

const GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
const DISCORD_API = "https://discord.com/api/v10";

// Intents: GUILDS(1) | GUILD_MESSAGES(512) | MESSAGE_CONTENT(32768) = 33281
const INTENTS = 1 | 512 | 32768;

const OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const;

// ─── Discord send helper ──────────────────────────────────────────────────────

export async function discordSend(
  channelId: string,
  content: string,
  botToken: string
): Promise<void> {
  // Discord has a 2000-char message limit — split if needed
  const chunks = splitMessage(content, 1900);
  for (const chunk of chunks) {
    const res = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: chunk }),
    });
    if (!res.ok) {
      const body = await res.text();
      console.warn(`[discord] Send failed (${res.status}): ${body.slice(0, 200)}`);
    }
  }
}

function splitMessage(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    // Split at last newline within limit
    const cut = remaining.lastIndexOf("\n", limit);
    const at = cut > 0 ? cut : limit;
    chunks.push(remaining.slice(0, at));
    remaining = remaining.slice(at).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

// ─── Gateway connection manager ───────────────────────────────────────────────

export class DiscordGateway {
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatAckPending = false;
  private reconnectDelay = 1000;
  private sequence: number | null = null;
  private sessionId: string | null = null;
  private resumeGatewayUrl: string | null = null;
  private running = false;

  private botToken: string;
  private allowedGuildIds: Set<string>;
  private allowedUserIds: Set<string>;
  private dispatchConfig: DispatchConfig;

  constructor(opts: {
    botToken: string;
    allowedGuildIds?: string[];
    allowedUserIds?: string[];
    dispatchConfig: DispatchConfig;
  }) {
    this.botToken = opts.botToken;
    this.allowedGuildIds = new Set(opts.allowedGuildIds ?? []);
    this.allowedUserIds = new Set(opts.allowedUserIds ?? []);
    this.dispatchConfig = opts.dispatchConfig;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.clearHeartbeat();
    this.ws?.close();
    this.ws = null;
  }

  private connect(resumeUrl?: string): void {
    const url = resumeUrl ?? GATEWAY_URL;
    console.log(`[discord] Connecting to ${url}`);
    this.ws = new WebSocket(url);

    this.ws.on("open", () => {
      this.reconnectDelay = 1000;
      console.log("[discord] WebSocket open");
    });

    this.ws.on("message", (data: WebSocket.RawData) => {
      this.handlePayload(JSON.parse(data.toString()) as GatewayPayload);
    });

    this.ws.on("close", (code, reason) => {
      console.warn(`[discord] Closed (${code}): ${reason.toString().slice(0, 80)}`);
      this.clearHeartbeat();
      if (this.running) this.scheduleReconnect();
    });

    this.ws.on("error", (err) => {
      console.error("[discord] WebSocket error:", err.message);
    });
  }

  private scheduleReconnect(): void {
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60_000);
    console.log(`[discord] Reconnecting in ${delay}ms...`);
    setTimeout(() => {
      if (!this.running) return;
      // Use resume URL if we have a valid session
      if (this.sessionId && this.resumeGatewayUrl) {
        this.connect(this.resumeGatewayUrl);
      } else {
        this.connect();
      }
    }, delay);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private send(payload: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private startHeartbeat(intervalMs: number): void {
    this.clearHeartbeat();
    // Send immediately then on interval
    this.sendHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.heartbeatAckPending) {
        console.warn("[discord] Heartbeat ACK missed — reconnecting");
        this.ws?.terminate();
        return;
      }
      this.sendHeartbeat();
    }, intervalMs);
  }

  private sendHeartbeat(): void {
    this.heartbeatAckPending = true;
    this.send({ op: OP.HEARTBEAT, d: this.sequence });
  }

  private identify(): void {
    this.send({
      op: OP.IDENTIFY,
      d: {
        token: this.botToken,
        intents: INTENTS,
        properties: { os: "linux", browser: "openclawd", device: "openclawd" },
      },
    });
  }

  private resume(): void {
    this.send({
      op: 6, // RESUME
      d: { token: this.botToken, session_id: this.sessionId, seq: this.sequence },
    });
  }

  private handlePayload(payload: GatewayPayload): void {
    if (payload.s !== null && payload.s !== undefined) {
      this.sequence = payload.s;
    }

    switch (payload.op) {
      case OP.HELLO: {
        const interval = (payload.d as { heartbeat_interval: number }).heartbeat_interval;
        this.startHeartbeat(interval);
        if (this.sessionId) { this.resume(); } else { this.identify(); }
        break;
      }
      case OP.HEARTBEAT_ACK:
        this.heartbeatAckPending = false;
        break;
      case OP.HEARTBEAT:
        this.sendHeartbeat();
        break;
      case OP.RECONNECT:
        console.log("[discord] Server requested reconnect");
        this.ws?.close();
        break;
      case OP.INVALID_SESSION: {
        const resumable = payload.d as boolean;
        if (!resumable) { this.sessionId = null; this.sequence = null; }
        setTimeout(() => this.identify(), 1000 + Math.random() * 4000);
        break;
      }
      case OP.DISPATCH:
        this.handleEvent(payload.t as string, payload.d as Record<string, unknown>);
        break;
    }
  }

  private handleEvent(type: string, data: Record<string, unknown>): void {
    if (type === "READY") {
      this.sessionId = (data.session_id as string) ?? null;
      this.resumeGatewayUrl = (data.resume_gateway_url as string) ?? null;
      console.log(`[discord] Ready (session: ${this.sessionId?.slice(0, 8)}...)`);
      return;
    }

    if (type === "MESSAGE_CREATE") {
      this.handleMessageCreate(data).catch((err) =>
        console.error("[discord] Message handler error:", err)
      );
    }
  }

  private async handleMessageCreate(data: Record<string, unknown>): Promise<void> {
    const author = data.author as Record<string, unknown> | undefined;
    const guildId = (data.guild_id as string | undefined) ?? "";
    const channelId = (data.channel_id as string) ?? "";
    const content = ((data.content as string) ?? "").trim();
    const userId = (author?.id as string) ?? "";
    const isBot = (author?.bot as boolean) ?? false;

    // Ignore bots (including self)
    if (isBot) return;

    // Guild allowlist
    if (this.allowedGuildIds.size > 0 && !this.allowedGuildIds.has(guildId)) return;

    // User allowlist
    if (this.allowedUserIds.size > 0 && !this.allowedUserIds.has(userId)) {
      getSecurityManager()?.audit("auth_failure", userId, channelId, "Discord: unauthorized user");
      return;
    }

    if (!content) return;

    const channelKey = `discord:${guildId}:${channelId}`;
    const token = this.botToken;

    await dispatchMessage(
      { platform: "discord", channelKey, userId, text: content },
      (reply) => discordSend(channelId, reply, token),
      this.dispatchConfig
    );
  }
}

interface GatewayPayload {
  op: number;
  d: unknown;
  s: number | null;
  t: string | null;
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let gateway: DiscordGateway | null = null;

export function startDiscordGateway(config: DispatchConfig): void {
  if (!flags.DISCORD) return;

  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) {
    console.warn("[discord] DISCORD_BOT_TOKEN not set — gateway disabled");
    return;
  }

  const guildIds = (process.env.DISCORD_ALLOWED_GUILD_IDS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const userIds = (process.env.DISCORD_ALLOWED_USER_IDS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);

  gateway = new DiscordGateway({
    botToken: token,
    allowedGuildIds: guildIds,
    allowedUserIds: userIds,
    dispatchConfig: config,
  });
  gateway.start();
  console.log(`[discord] Gateway started (guilds: ${guildIds.length > 0 ? guildIds.join(",") : "any"})`);
}

export function stopDiscordGateway(): void {
  gateway?.stop();
  gateway = null;
}
