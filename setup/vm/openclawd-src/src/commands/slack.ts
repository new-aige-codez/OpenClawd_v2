// ─── OpenClawd: Slack Bot Handler (Socket Mode) ─────────────────────────────────
// Handles Slack events via Socket Mode for secure connections without public endpoints.

import { App } from "@slack/bolt";
import type { KnownEventFromType } from "@slack/bolt";
import type { Block, KnownBlock } from "@slack/types";
import type { OpenClawdRunner } from "../runner.js";
import type { StreamingChunk } from "../runner.js";
import type { SlackConfig } from "../config.js";
import type { PairingManager } from "../auth/pairing.js";

/** Slack file attachment */
interface SlackFile {
  id: string;
  name: string;
  title: string;
  mimetype: string;
  filetype: string;
  size: number;
  url_private: string;
}

/** Slack user info */
interface SlackUser {
  id: string;
  name: string;
  real_name?: string;
  display_name?: string;
  is_bot: boolean;
}

/** Slack client interface for type safety */
interface SlackChatClient {
  postMessage: (params: {
    channel: string;
    text: string;
    thread_ts?: string;
    blocks?: (Block | KnownBlock)[];
  }) => Promise<{ ts: string }>;
  update: (params: {
    channel: string;
    ts: string;
    text: string;
  }) => Promise<{ ok: boolean }>;
  postEphemeral: (params: {
    channel: string;
    user: string;
    text: string;
  }) => Promise<{ ok: boolean }>;
}

/** Result of handling a message with pairing */
export interface SlackMessageResult {
  /** Whether the message was processed */
  processed: boolean;
  /** Whether the user was authorized */
  authorized: boolean;
  /** Response message if any */
  response?: string;
  /** Pairing code if generated */
  pairingCode?: string;
}

/** Default Slack streaming config */
const DEFAULT_SLACK_CONFIG = {
  enableStreaming: true,
  editThrottleMs: 1000,
  systemPrompt: "You are a helpful AI assistant integrated with Slack. Be concise and helpful in your responses.",
};

/**
 * SlackBot - Handles Socket Mode connections and event processing
 *
 * Features:
 * - Connects via Socket Mode (no public endpoint needed)
 * - Responds to @mentions in channels
 * - Responds to DMs from authorized users
 * - Downloads and processes images/files
 * - Rich message formatting with Block Kit
 * - Reaction emoji support
 */
export class SlackBot {
  private app: App;
  private runner: OpenClawdRunner;
  private config: SlackConfig & typeof DEFAULT_SLACK_CONFIG;
  private pairingManager?: PairingManager;
  private activeMessages: Map<string, { lastEdit: number; content: string; timer: ReturnType<typeof setTimeout> | null }> = new Map();
  private isRunning = false;

  constructor(runner: OpenClawdRunner, config: SlackConfig, pairingManager?: PairingManager) {
    this.runner = runner;
    this.config = {
      ...DEFAULT_SLACK_CONFIG,
      ...config,
    };
    this.pairingManager = pairingManager;

    // Initialize Bolt app with Socket Mode
    this.app = new App({
      token: config.botToken,
      appToken: config.appToken,
      socketMode: true,
    });
  }

  /**
   * Register all event handlers and start the bot
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      console.warn("[Slack] Bot is already running");
      return;
    }

    // Register event handlers
    this.registerHandlers();

    // Start the app
    await this.app.start();
    this.isRunning = true;

    console.log("[Slack] Bot started in Socket Mode");
  }

  /**
   * Stop the bot and cleanup
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    // Clear any pending timers
    for (const [, data] of this.activeMessages) {
      if (data.timer) {
        clearTimeout(data.timer);
      }
    }
    this.activeMessages.clear();

    await this.app.stop();
    this.isRunning = false;

    console.log("[Slack] Bot stopped");
  }

  /**
   * Check if bot is running
   */
  isActive(): boolean {
    return this.isRunning;
  }

  // ─── Authorization Methods ─────────────────────────────────────────────────────

  /**
   * Check if a user is authorized to use the bot.
   * First checks allowedUsers list, then pairing manager if configured.
   */
  async isUserAuthorized(userId: string): Promise<boolean> {
    // Check allowed users list first (if configured)
    if (this.config.allowedUsers && this.config.allowedUsers.length > 0) {
      if (this.config.allowedUsers.includes(userId)) {
        return true;
      }
    }

    // Check pairing manager if configured
    if (this.pairingManager) {
      return this.pairingManager.isAuthorized(userId, "slack");
    }

    // If no restrictions configured, allow all
    return true;
  }

  /**
   * Check authorization and generate pairing code if needed.
   * Returns result with authorization status and any pairing code.
   */
  async checkUserAuthorization(
    userId: string,
    channelId: string,
    displayName?: string
  ): Promise<SlackMessageResult> {
    // Check allowed users list first
    if (this.config.allowedUsers && this.config.allowedUsers.length > 0) {
      if (this.config.allowedUsers.includes(userId)) {
        return { processed: true, authorized: true };
      }
    }

    // Check pairing manager if configured
    if (!this.pairingManager) {
      // No pairing manager, allow if in allowed list or no restrictions
      return { processed: true, authorized: true };
    }

    // Check if already authorized
    if (await this.isUserAuthorized(userId)) {
      return { processed: true, authorized: true };
    }

    // Generate new pairing code for unauthorized user
    const authResult = await this.pairingManager.checkAuthorization(
      userId,
      "slack",
      channelId,
      displayName
    );

    if (!authResult.authorized && authResult.code) {
      return {
        processed: true,
        authorized: false,
        response: authResult.message ?? `You are not authorized. Your pairing code is: \`${authResult.code}\``,
        pairingCode: authResult.code,
      };
    }

    return {
      processed: true,
      authorized: false,
      response: authResult.message ?? "You are not authorized to use this bot.",
    };
  }

  /**
   * Handle pairing code submission.
   * Call this when a user enters a 6-digit code.
   */
  async submitPairingCode(code: string, userId: string): Promise<SlackMessageResult> {
    if (!this.pairingManager) {
      return {
        processed: true,
        authorized: true,
        response: "Pairing is not enabled.",
      };
    }

    const result = await this.pairingManager.submitCode(code, userId, "slack");

    return {
      processed: true,
      authorized: result.success,
      response: result.success ? result.message : (result.error ?? result.message),
    };
  }

  /**
   * Get the pairing manager instance
   */
  getPairingManager(): PairingManager | undefined {
    return this.pairingManager;
  }

  /**
   * Register all Slack event handlers
   */
  private registerHandlers(): void {
    // Handle @mentions in channels
    this.app.event("app_mention", async ({ event, say, client }) => {
      // Skip if no user (shouldn't happen but satisfies TS)
      if (!event.user) {
        return;
      }
      await this.handleMention(
        {
          user: event.user,
          channel: event.channel,
          text: event.text,
          ts: event.ts,
          thread_ts: event.thread_ts,
        },
        say,
        client.chat as SlackChatClient
      );
    });

    // Handle direct messages (DMs)
    this.app.message(async ({ message, say, client }) => {
      // Only handle DM channel messages (channel_type === 'im')
      // Type guard to ensure we have the right message type
      const msg = message as KnownEventFromType<"message"> & { channel_type?: string };
      if (msg.channel_type !== "im") {
        return;
      }
      if ("channel" in msg && "user" in msg && msg.user) {
        await this.handleMessage(
          {
            channel: msg.channel,
            user: msg.user,
            text: "text" in msg ? String(msg.text) : "",
            ts: msg.ts,
            thread_ts: "thread_ts" in msg ? msg.thread_ts : undefined,
            subtype: msg.subtype,
            channel_type: msg.channel_type,
          },
          say,
          client.chat as SlackChatClient
        );
      }
    });
  }

  /**
   * Handle @mention events in channels
   */
  private async handleMention(
    event: { user: string; channel: string; text: string; ts: string; thread_ts?: string },
    say: (text: string) => Promise<unknown>,
    client: SlackChatClient
  ): Promise<void> {
    try {
      const userId = event.user;
      const channelId = event.channel;
      const text = event.text.replace(/<@[^>]+>/g, "").trim();

      // Check if channel is allowed
      if (this.config.allowedChannels && this.config.allowedChannels.length > 0) {
        if (!this.config.allowedChannels.includes(channelId)) {
          console.log(`[Slack] Channel ${channelId} not in allowed list, ignoring`);
          return;
        }
      }

      // Check if message is a 6-digit pairing code
      const codeMatch = text.match(/^(\d{6})$/);
      if (codeMatch && this.pairingManager) {
        const result = await this.submitPairingCode(codeMatch[1], userId);
        await say(result.response ?? "Pairing processed.");
        return;
      }

      // Check authorization with pairing support
      const authResult = await this.checkUserAuthorization(userId, channelId);
      if (!authResult.authorized) {
        if (authResult.response) {
          await say(authResult.response);
        }
        return;
      }

      if (!text) {
        await say("Hello! How can I help you?");
        return;
      }

      // Process with LLM
      await this.streamResponse(text, channelId, event.ts, event.thread_ts, say, client);
    } catch (error) {
      console.error("[Slack] Error handling mention:", error);
      await say(`Sorry, an error occurred: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  /**
   * Handle direct messages
   */
  private async handleMessage(
    message: { channel: string; user: string; text?: string; ts: string; thread_ts?: string; subtype?: string; channel_type?: string },
    say: (text: string) => Promise<unknown>,
    client: SlackChatClient
  ): Promise<void> {
    try {
      // Skip messages from bots and non-DM channels
      if (message.subtype === "bot_message" || message.channel_type !== "im") {
        return;
      }

      const userId = message.user;
      const text = (message.text || "").trim();

      // Check if message is a 6-digit pairing code
      const codeMatch = text.match(/^(\d{6})$/);
      if (codeMatch && this.pairingManager) {
        const result = await this.submitPairingCode(codeMatch[1], userId);
        await say(result.response ?? "Pairing processed.");
        return;
      }

      // Check authorization with pairing support
      const authResult = await this.checkUserAuthorization(userId, message.channel);
      if (!authResult.authorized) {
        if (authResult.response) {
          await say(authResult.response);
        }
        return;
      }

      if (!text) {
        await say("Hello! Send me a message and I'll help you out.");
        return;
      }

      // Process with LLM
      await this.streamResponse(text, message.channel, message.ts, message.thread_ts, say, client);
    } catch (error) {
      console.error("[Slack] Error handling DM:", error);
    }
  }

  /**
   * Stream a response from the LLM, editing the message as tokens arrive
   */
  private async streamResponse(
    prompt: string,
    channelId: string,
    messageTs: string,
    threadTs: string | undefined,
    say: (text: string) => Promise<unknown>,
    client: SlackChatClient
  ): Promise<void> {
    // Send initial thinking message
    const initialMessage = await client.postMessage({
      channel: channelId,
      text: ":thinking_face: Thinking...",
      thread_ts: threadTs,
    });

    const responseTs = initialMessage.ts;
    const messageKey = `${channelId}:${responseTs}`;

    let fullContent = "";
    let lastEditTime = 0;
    let editTimer: ReturnType<typeof setTimeout> | null = null;

    // Helper to edit message with throttling
    const editMessage = async (content: string, done: boolean): Promise<void> => {
      const now = Date.now();
      const timeSinceLastEdit = now - lastEditTime;

      // Only edit if enough time has passed or this is the final edit
      if (timeSinceLastEdit < this.config.editThrottleMs && !done) {
        // Schedule a delayed edit
        if (editTimer) {
          clearTimeout(editTimer);
        }
        editTimer = setTimeout(async () => {
          try {
            await client.update({
              channel: channelId,
              ts: responseTs,
              text: content + " :writing_hand:",
            });
          } catch {
            // Ignore edit errors (message might have been deleted)
          }
        }, this.config.editThrottleMs - timeSinceLastEdit);
        return;
      }

      lastEditTime = now;
      if (editTimer) {
        clearTimeout(editTimer);
        editTimer = null;
      }
      try {
        await client.update({
          channel: channelId,
          ts: responseTs,
          text: done ? content : content + " :writing_hand:",
        });
      } catch {
        // Ignore edit errors
      }
    };

    try {
      const systemPrompt = this.config.systemPrompt;

      // Stream from the LLM
      await this.runner.requestStream(
        `${systemPrompt}\n\nUser message: ${prompt}`,
        (chunk: StreamingChunk) => {
          if (chunk.error) {
            fullContent = `:x: Error: ${chunk.error}`;
            editMessage(fullContent, true);
            return;
          }

          fullContent = chunk.accumulated;

          // Update message if streaming is enabled
          if (this.config.enableStreaming && !chunk.done) {
            editMessage(fullContent, false);
          }

          // Final message
          if (chunk.done) {
            editMessage(fullContent, true);
          }
        },
        {
          temperature: 0.7,
        }
      );

      // Add success reaction
      await this.addReaction(channelId, responseTs, "white_check_mark");
    } catch (error) {
      console.error("[Slack] Error streaming response:", error);
      const errorMessage = `:x: Sorry, an error occurred: ${error instanceof Error ? error.message : "Unknown error"}`;
      await editMessage(errorMessage, true);
      await this.addReaction(channelId, responseTs, "x");
    } finally {
      // Cleanup timer
      if (editTimer) {
        clearTimeout(editTimer);
      }
      this.activeMessages.delete(messageKey);
    }
  }

  /**
   * Add a reaction emoji to a message
   */
  async addReaction(channel: string, timestamp: string, emoji: string): Promise<void> {
    try {
      await this.app.client.reactions.add({
        channel,
        name: emoji,
        timestamp,
      });
    } catch (error) {
      // Reactions may fail due to permissions, ignore silently
      console.debug("[Slack] Could not add reaction:", error);
    }
  }

  /**
   * Download a file from Slack
   */
  async downloadFile(fileId: string): Promise<Buffer | null> {
    try {
      const fileInfo = await this.app.client.files.info({
        file: fileId,
      }) as { file: { url_private_download: string } };

      const response = await fetch(fileInfo.file.url_private_download, {
        headers: {
          Authorization: `Bearer ${this.config.botToken}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to download file: ${response.status}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    } catch (error) {
      console.error(`[Slack] Failed to download file ${fileId}:`, error);
      return null;
    }
  }

  /**
   * Post a message with Block Kit formatting
   */
  async postRichMessage(
    channelId: string,
    text: string,
    blocks?: (Block | KnownBlock)[],
    threadTs?: string
  ): Promise<string | null> {
    try {
      const response = await this.app.client.chat.postMessage({
        channel: channelId,
        text,
        blocks,
        thread_ts: threadTs,
      }) as { ts: string };
      return response.ts;
    } catch (error) {
      console.error("[Slack] Failed to post rich message:", error);
      return null;
    }
  }

  /**
   * Post an ephemeral message (visible only to user)
   */
  async postEphemeral(
    channelId: string,
    userId: string,
    text: string
  ): Promise<void> {
    try {
      await this.app.client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text,
      });
    } catch (error) {
      console.error("[Slack] Failed to post ephemeral message:", error);
    }
  }

  /**
   * Get user info
   */
  async getUserInfo(userId: string): Promise<SlackUser | null> {
    try {
      const response = await this.app.client.users.info({
        user: userId,
      }) as { user: SlackUser };
      return response.user;
    } catch (error) {
      console.error(`[Slack] Failed to get user info for ${userId}:`, error);
      return null;
    }
  }

  /**
   * Send a typing indicator
   */
  async sendTypingIndicator(channelId: string): Promise<void> {
    try {
      // Note: This requires the conversations history scope
      // In Socket Mode, this may not be available
      console.debug(`[Slack] Typing indicator for channel ${channelId}`);
    } catch {
      // Ignore typing indicator errors
    }
  }
}

/**
 * Create a Slack bot instance
 */
export function createSlackBot(
  runner: OpenClawdRunner,
  config: SlackConfig,
  pairingManager?: PairingManager
): SlackBot {
  return new SlackBot(runner, config, pairingManager);
}
