// ─── OpenClawd: Telegram Streaming Handler ──────────────────────────────────────
// Streams responses by editing Telegram messages as tokens arrive.

import type { OpenClawdRunner } from "../runner.js";
import type { StreamingChunk } from "../runner.js";
import type { ApprovalGate, PendingApproval } from "../approval/gate.js";
import type { PairingManager } from "../auth/pairing.js";
import { getCommandDispatcher } from "./command-dispatcher.js";

/** Telegram API types */
export interface TelegramMessage {
  message_id: number;
  chat: { id: number };
  text?: string;
  from?: TelegramUser;
}

export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface TelegramResponse {
  ok: boolean;
  result?: TelegramMessage;
  description?: string;
}

/** Result of handling a message with pairing */
export interface TelegramMessageResult {
  /** Whether the message was processed */
  processed: boolean;
  /** Whether the user was authorized */
  authorized: boolean;
  /** Response message if any */
  response?: string;
  /** Pairing code if generated */
  pairingCode?: string;
}

/** Configuration for Telegram streaming */
export interface TelegramStreamConfig {
  /** Telegram bot token */
  botToken: string;
  /** Default chat ID for streaming sends. Not required in polling mode — sentinel
   *  mode replies to the chat ID of each incoming update instead. */
  chatId?: number;
  /** Minimum interval between message edits (ms), default 1000 */
  editThrottleMs?: number;
  /** Streaming indicator to show while generating, default "✨" */
  streamingIndicator?: string;
  /** Maximum message length (Telegram limit is 4096) */
  maxMessageLength?: number;
  /** Optional approval gate for high-risk commands */
  approvalGate?: ApprovalGate;
  /** Optional pairing manager for user authorization */
  pairingManager?: PairingManager;
  /** Optional: List of allowed user IDs (if pairing is not used) */
  allowedUsers?: number[];
}

/** Default configuration */
const DEFAULT_TELEGRAM_CONFIG = {
  editThrottleMs: 1000,
  streamingIndicator: "✨",
  maxMessageLength: 4000, // Leave room for indicator
};

/**
 * Telegram streaming handler that edits messages as content arrives.
 * Respects Telegram's rate limits by throttling edits.
 */
export class TelegramStreamer {
  private config: TelegramStreamConfig & typeof DEFAULT_TELEGRAM_CONFIG;
  private baseUrl: string;
  private lastEditTime = 0;
  private pendingContent = "";
  private pendingEdit = false;
  private editTimer: ReturnType<typeof setTimeout> | null = null;

  /** Long-polling state (sentinel mode) */
  private pollingActive = false;
  private pollOffset = 0;
  private pollAbortController: AbortController | null = null;

  constructor(config: TelegramStreamConfig) {
    this.config = {
      ...DEFAULT_TELEGRAM_CONFIG,
      ...config,
    };
    this.baseUrl = `https://api.telegram.org/bot${this.config.botToken}`;
  }

  /**
   * Get the Telegram API URL for a method
   */
  private apiUrl(method: string): string {
    return `${this.baseUrl}/${method}`;
  }

  /**
   * Send a message to Telegram
   */
  private async sendMessage(text: string): Promise<TelegramMessage> {
    const response = await fetch(this.apiUrl("sendMessage"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: this.config.chatId,
        text,
        parse_mode: "Markdown",
      }),
    });

    const data = (await response.json()) as TelegramResponse;

    if (!data.ok || !data.result) {
      throw new Error(`Telegram sendMessage failed: ${data.description ?? "Unknown error"}`);
    }

    return data.result;
  }

  /**
   * Edit an existing message
   */
  private async editMessage(messageId: number, text: string): Promise<void> {
    const response = await fetch(this.apiUrl("editMessageText"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: this.config.chatId,
        message_id: messageId,
        text,
        parse_mode: "Markdown",
      }),
    });

    const data = (await response.json()) as TelegramResponse;

    // Ignore "message is not modified" errors
    if (!data.ok && !data.description?.includes("message is not modified")) {
      console.warn("Telegram editMessage failed:", data.description);
    }
  }

  /**
   * Throttled edit - only sends edits at most once per editThrottleMs
   */
  private scheduleEdit(messageId: number, content: string): void {
    this.pendingContent = content;
    this.pendingEdit = true;

    const now = Date.now();
    const timeSinceLastEdit = now - this.lastEditTime;
    const delay = Math.max(0, this.config.editThrottleMs - timeSinceLastEdit);

    // Clear any existing timer
    if (this.editTimer) {
      clearTimeout(this.editTimer);
    }

    // If we can edit immediately, do so
    if (delay === 0) {
      this.flushEdit(messageId);
    } else {
      // Otherwise schedule for later
      this.editTimer = setTimeout(() => {
        this.flushEdit(messageId);
      }, delay);
    }
  }

  /**
   * Flush pending edit to Telegram
   */
  private flushEdit(messageId: number): void {
    if (!this.pendingEdit) return;

    this.pendingEdit = false;
    this.lastEditTime = Date.now();

    // Escape markdown special characters
    const escaped = this.escapeMarkdown(this.pendingContent);

    // Truncate if too long
    const truncated = escaped.length > this.config.maxMessageLength
      ? escaped.slice(0, this.config.maxMessageLength) + "..."
      : escaped;

    // Add streaming indicator
    const text = truncated + this.config.streamingIndicator;

    this.editMessage(messageId, text).catch((error) => {
      console.error("Failed to edit Telegram message:", error);
    });
  }

  /**
   * Escape Markdown special characters for Telegram
   */
  private escapeMarkdown(text: string): string {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
  }

  /**
   * Stream a response from the runner, editing the message as content arrives.
   * Returns the final message ID for potential follow-up edits.
   */
  async streamResponse(
    runner: OpenClawdRunner,
    prompt: string,
    options?: { temperature?: number; maxTokens?: number }
  ): Promise<{ messageId: number; content: string }> {
    // Send initial message with streaming indicator
    const initialMessage = await this.sendMessage(this.config.streamingIndicator + " Thinking...");
    const messageId = initialMessage.message_id;

    let fullContent = "";
    let hasError = false;

    try {
      // Start streaming
      const response = await runner.requestStream(
        prompt,
        (chunk: StreamingChunk) => {
          if (chunk.error) {
            hasError = true;
            fullContent = `❌ Error: ${chunk.error}`;
            this.flushEdit(messageId);
            // Edit with error message
            this.editMessage(messageId, fullContent).catch(() => {});
            return;
          }

          fullContent = chunk.accumulated;

          // Schedule throttled edit
          if (!chunk.done && !hasError) {
            this.scheduleEdit(messageId, fullContent);
          }
        },
        {
          throttleMs: Math.min(100, this.config.editThrottleMs / 2), // Throttle incoming chunks more than edits
          temperature: options?.temperature,
          maxTokens: options?.maxTokens,
        }
      );

      // Clear any pending timer
      if (this.editTimer) {
        clearTimeout(this.editTimer);
        this.editTimer = null;
      }

      // Final edit without streaming indicator
      const finalContent = this.escapeMarkdown(response.content);
      const truncated = finalContent.length > this.config.maxMessageLength
        ? finalContent.slice(0, this.config.maxMessageLength) + "..."
        : finalContent;

      await this.editMessage(messageId, truncated);

      return { messageId, content: response.content };
    } catch (error) {
      // Clear timer on error
      if (this.editTimer) {
        clearTimeout(this.editTimer);
        this.editTimer = null;
      }

      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      await this.editMessage(
        messageId,
        `❌ Streaming failed: ${this.escapeMarkdown(errorMessage)}`
      ).catch(() => {});

      throw error;
    }
  }

  /**
   * Cancel any pending edits
   */
  cancel(): void {
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    this.pendingEdit = false;
  }

  // ─── Authorization Methods ─────────────────────────────────────────────────────

  /**
   * Check if a user is authorized to use the bot.
   * First checks allowedUsers list, then pairing manager if configured.
   */
  async isUserAuthorized(userId: number, displayName?: string): Promise<boolean> {
    // Check allowed users list first (if configured)
    if (this.config.allowedUsers && this.config.allowedUsers.length > 0) {
      if (this.config.allowedUsers.includes(userId)) {
        return true;
      }
    }

    // Check pairing manager if configured
    if (this.config.pairingManager) {
      return this.config.pairingManager.isAuthorized(
        userId.toString(),
        "telegram"
      );
    }

    // If no restrictions configured, allow all
    return true;
  }

  /**
   * Handle an incoming message with authorization check.
   * Returns whether to process the message and any response to send.
   */
  async handleIncomingMessage(
    message: TelegramMessage,
    runner: OpenClawdRunner
  ): Promise<TelegramMessageResult> {
    const userId = message.from?.id;
    const text = message.text?.trim() ?? "";
    const displayName = message.from?.username ?? message.from?.first_name;

    // No user info - can't authorize
    if (!userId) {
      return { processed: false, authorized: false };
    }

    // Check for slash commands before authorization/LLM routing
    if (text.startsWith("/")) {
      const handled = await getCommandDispatcher().dispatch(text, {
        channelKey: `telegram:${message.chat.id}`,
        sendReply: (reply) => this.sendMessage(reply).then(() => {}),
      });
      if (handled) return { processed: true, authorized: true };
    }

    // Check if pairing manager is configured
    if (!this.config.pairingManager) {
      // Check allowed users list
      if (this.config.allowedUsers && this.config.allowedUsers.length > 0) {
        if (!this.config.allowedUsers.includes(userId)) {
          return {
            processed: true,
            authorized: false,
            response: "You are not authorized to use this bot.",
          };
        }
      }
      return { processed: true, authorized: true };
    }

    // Check if already authorized
    if (await this.isUserAuthorized(userId, displayName)) {
      return { processed: true, authorized: true };
    }

    // Check if message is a 6-digit code (pairing code entry)
    const codeMatch = text.match(/^(\d{6})$/);
    if (codeMatch) {
      const result = await this.config.pairingManager.submitCode(
        codeMatch[1],
        userId.toString(),
        "telegram"
      );

      if (result.success) {
        return {
          processed: true,
          authorized: true,
          response: result.message,
        };
      } else {
        return {
          processed: true,
          authorized: false,
          response: result.error ?? result.message,
        };
      }
    }

    // Generate new pairing code for unauthorized user
    const authResult = await this.config.pairingManager.checkAuthorization(
      userId.toString(),
      "telegram",
      message.chat.id.toString(),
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
   * Handle admin approval action for a pending pairing.
   */
  async handlePairingApproval(
    code: string,
    adminUserId: number,
    approve: boolean
  ): Promise<{ success: boolean; message: string }> {
    if (!this.config.pairingManager) {
      return { success: false, message: "Pairing is not enabled." };
    }

    if (!this.config.pairingManager.isAdmin(adminUserId.toString())) {
      return { success: false, message: "You are not authorized to approve pairings." };
    }

    const result = approve
      ? await this.config.pairingManager.approvePairing(code, adminUserId.toString())
      : await this.config.pairingManager.rejectPairing(code);

    return result;
  }

  /**
   * Get the pairing manager instance
   */
  getPairingManager(): PairingManager | undefined {
    return this.config.pairingManager;
  }

  // ─── Button Methods ────────────────────────────────────────────────────────────

  /**
   * Send a message with inline keyboard buttons
   */
  private async sendMessageWithButtons(
    text: string,
    buttons: Array<{ text: string; callbackData: string }>
  ): Promise<TelegramMessage> {
    const response = await fetch(this.apiUrl("sendMessage"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: this.config.chatId,
        text,
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            buttons.map((btn) => ({
              text: btn.text,
              callback_data: btn.callbackData,
            })),
          ],
        },
      }),
    });

    const data = (await response.json()) as TelegramResponse;

    if (!data.ok || !data.result) {
      throw new Error(`Telegram sendMessageWithButtons failed: ${data.description ?? "Unknown error"}`);
    }

    return data.result;
  }

  /**
   * Answer a callback query (removes the loading state from the button)
   */
  private async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    await fetch(this.apiUrl("answerCallbackQuery"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text,
      }),
    });
  }

  /**
   * Send an approval request with Approve/Deny buttons.
   * Returns the message ID for tracking.
   */
  async sendApprovalRequest(approval: PendingApproval): Promise<number> {
    const timeoutSeconds = this.config.approvalGate?.getTimeout() ?? 60000;
    const timeoutText = Math.floor(timeoutSeconds / 1000);

    const message = [
      "⚠️ *Approval Required*",
      "",
      "The following command requires your confirmation:",
      "",
      `\`${this.escapeMarkdown(approval.command)}\``,
      "",
      `⏱️ Timeout: ${timeoutText}s`,
    ].join("\n");

    const buttons = [
      { text: "✅ Approve", callbackData: `approve:${approval.id}` },
      { text: "❌ Deny", callbackData: `deny:${approval.id}` },
    ];

    const result = await this.sendMessageWithButtons(message, buttons);
    return result.message_id;
  }

  /**
   * Update an approval message after decision.
   */
  async updateApprovalMessage(
    messageId: number,
    approval: PendingApproval,
    action: "approved" | "denied" | "timeout"
  ): Promise<void> {
    let statusText: string;
    let emoji: string;

    switch (action) {
      case "approved":
        emoji = "✅";
        statusText = "Approved";
        break;
      case "denied":
        emoji = "❌";
        statusText = "Denied";
        break;
      case "timeout":
        emoji = "⏱️";
        statusText = "Timed Out";
        break;
    }

    const message = [
      `${emoji} *Command ${statusText}*`,
      "",
      `\`${this.escapeMarkdown(approval.command)}\``,
      "",
      action === "approved"
        ? "✓ Command will execute now."
        : action === "denied"
        ? "✗ Command was cancelled."
        : "⏰ No response received, command cancelled.",
    ].join("\n");

    await this.editMessage(messageId, message);
  }

  /**
   * Handle a callback query from inline button press.
   * Returns the approval ID and action if it was an approval callback.
   */
  handleCallbackQuery(
    query: TelegramCallbackQuery,
    approvalGate: ApprovalGate
  ): { approvalId: string; action: "approved" | "denied" } | null {
    if (!query.data) return null;

    // Parse callback data
    const match = query.data.match(/^(approve|deny):(.+)$/);
    if (!match) return null;

    const [, action, approvalId] = match;
    const user = query.from;

    // Process the approval action
    if (action === "approve") {
      approvalGate.approve(approvalId, user.id.toString());
    } else if (action === "deny") {
      approvalGate.deny(approvalId, user.id.toString());
    }

    // Answer the callback to remove loading state
    this.answerCallbackQuery(
      query.id,
      action === "approve" ? "Command approved" : "Command denied"
    ).catch(() => {});

    return { approvalId, action: action === "approve" ? "approved" : "denied" };
  }

  /**
   * Get the approval gate instance
   */
  getApprovalGate(): ApprovalGate | undefined {
    return this.config.approvalGate;
  }

  // ── Polling mode (sentinel) ─────────────────────────────────────────────────
  // Webhook mode above is unchanged. Polling mode is an alternative entry point
  // that long-polls getUpdates and fires a handler for each incoming message.

  /**
   * Send a message to an arbitrary chat id. Use this in polling mode where the
   * chat id comes from the incoming update, not from the streamer config.
   */
  async sendMessageTo(
    chatId: number | string,
    text: string,
    parseMode: "Markdown" | "HTML" | undefined = "Markdown"
  ): Promise<TelegramMessage> {
    const response = await fetch(this.apiUrl("sendMessage"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(parseMode ? { parse_mode: parseMode } : {}),
      }),
    });

    const data = (await response.json()) as TelegramResponse;
    if (!data.ok || !data.result) {
      throw new Error(`Telegram sendMessage failed: ${data.description ?? "Unknown error"}`);
    }
    return data.result;
  }

  /**
   * Check whether a Telegram user id is in the allowed list. Empty list = allow all.
   */
  static isAllowedUser(userId: number | undefined, allowedIds: number[]): boolean {
    if (!userId) return false;
    if (allowedIds.length === 0) return true;
    return allowedIds.includes(userId);
  }

  /**
   * Start the long-polling loop. Runs until `stopPolling()` is called.
   * Each incoming message is passed to `handler`. Errors in the handler are
   * caught and logged so one bad message doesn't kill the loop.
   */
  startPolling(handler: (msg: TelegramMessage) => Promise<void>): void {
    if (this.pollingActive) {
      console.warn("[telegram] startPolling called but polling is already active");
      return;
    }
    this.pollingActive = true;
    this.pollAbortController = new AbortController();
    console.log("[telegram] Long-polling started");

    const loop = async (): Promise<void> => {
      let backoffMs = 1000;
      while (this.pollingActive) {
        try {
          const res = await fetch(
            this.apiUrl(`getUpdates?timeout=30&offset=${this.pollOffset}`),
            { signal: this.pollAbortController?.signal ?? undefined }
          );
          if (!res.ok) {
            console.warn(`[telegram] getUpdates HTTP ${res.status}, backing off ${backoffMs}ms`);
            await this.sleep(backoffMs);
            backoffMs = Math.min(backoffMs * 2, 30_000);
            continue;
          }
          const data = (await res.json()) as { ok: boolean; result: TelegramUpdate[] };
          backoffMs = 1000;
          if (!data.ok) continue;

          for (const update of data.result) {
            this.pollOffset = Math.max(this.pollOffset, update.update_id + 1);
            const msg = update.message;
            if (!msg?.text) continue;
            handler(msg).catch((err) => {
              console.error("[telegram] message handler error:", err);
            });
          }
        } catch (err) {
          if ((err as Error).name === "AbortError") {
            // Clean stop — break out of the loop
            break;
          }
          console.error("[telegram] poll loop error:", err);
          await this.sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, 30_000);
        }
      }
      console.log("[telegram] Long-polling stopped");
    };

    loop().catch((err) => {
      console.error("[telegram] fatal poll loop error:", err);
      this.pollingActive = false;
    });
  }

  /**
   * Stop the long-polling loop. Safe to call even if polling isn't active.
   */
  stopPolling(): void {
    if (!this.pollingActive) return;
    this.pollingActive = false;
    this.pollAbortController?.abort();
    this.pollAbortController = null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Create a Telegram streamer instance
 */
export function createTelegramStreamer(config: TelegramStreamConfig): TelegramStreamer {
  return new TelegramStreamer(config);
}
