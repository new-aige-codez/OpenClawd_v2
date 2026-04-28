// ─── OpenClawd: Discord Streaming Handler ────────────────────────────────────────
// Streams responses by editing Discord messages as tokens arrive.

import type { OpenClawdRunner } from "../runner.js";
import type { StreamingChunk } from "../runner.js";
import type { ApprovalGate, PendingApproval } from "../approval/gate.js";
import type { PairingManager } from "../auth/pairing.js";

/** Discord API types */
interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  author?: DiscordUser;
}

interface DiscordUser {
  id: string;
  username: string;
  discriminator: string;
}

interface DiscordInteraction {
  id: string;
  token: string;
  type: number;
  data?: {
    custom_id: string;
    component_type: number;
  };
  member?: {
    user: DiscordUser;
  };
}

interface DiscordErrorResponse {
  message: string;
  code: number;
}

/** Type guard for Discord error response */
function isDiscordError(data: unknown): data is DiscordErrorResponse {
  return (
    typeof data === "object" &&
    data !== null &&
    "message" in data &&
    typeof (data as DiscordErrorResponse).message === "string"
  );
}

/** Result of handling a message with pairing */
export interface DiscordMessageResult {
  /** Whether the message was processed */
  processed: boolean;
  /** Whether the user was authorized */
  authorized: boolean;
  /** Response message if any */
  response?: string;
  /** Pairing code if generated */
  pairingCode?: string;
}

/** Configuration for Discord streaming */
export interface DiscordStreamConfig {
  /** Discord bot token */
  botToken: string;
  /** Channel ID to send messages to */
  channelId: string;
  /** Minimum interval between message edits (ms), default 1000 */
  editThrottleMs?: number;
  /** Streaming indicator to show while generating, default "✨" */
  streamingIndicator?: string;
  /** Maximum message length (Discord limit is 2000) */
  maxMessageLength?: number;
  /** Optional approval gate for high-risk commands */
  approvalGate?: ApprovalGate;
  /** Optional pairing manager for user authorization */
  pairingManager?: PairingManager;
  /** Optional: List of allowed user IDs (if pairing is not used) */
  allowedUsers?: string[];
}

/** Default configuration */
const DEFAULT_DISCORD_CONFIG = {
  editThrottleMs: 1000,
  streamingIndicator: "✨",
  maxMessageLength: 1950, // Leave room for indicator
};

/**
 * Discord streaming handler that edits messages as content arrives.
 * Respects Discord's rate limits by throttling edits.
 */
export class DiscordStreamer {
  private config: DiscordStreamConfig & typeof DEFAULT_DISCORD_CONFIG;
  private baseUrl = "https://discord.com/api/v10";
  private lastEditTime = 0;
  private pendingContent = "";
  private pendingEdit = false;
  private editTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: DiscordStreamConfig) {
    this.config = {
      ...DEFAULT_DISCORD_CONFIG,
      ...config,
    };
  }

  /**
   * Get authorization headers for Discord API
   */
  private get headers(): Record<string, string> {
    return {
      "Authorization": `Bot ${this.config.botToken}`,
      "Content-Type": "application/json",
    };
  }

  /**
   * Send a message to Discord
   */
  private async sendMessage(text: string): Promise<DiscordMessage> {
    const response = await fetch(
      `https://discord.com/api/v10/channels/${this.config.channelId}/messages`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ content: text }),
      }
    );

    const data = await response.json();

    if (isDiscordError(data)) {
      throw new Error(`Discord sendMessage failed: ${data.message} (code: ${data.code})`);
    }

    return data as DiscordMessage;
  }

  /**
   * Edit an existing message
   */
  private async editMessage(messageId: string, text: string): Promise<void> {
    const response = await fetch(
      `https://discord.com/api/v10/channels/${this.config.channelId}/messages/${messageId}`,
      {
        method: "PATCH",
        headers: this.headers,
        body: JSON.stringify({ content: text }),
      }
    );

    if (!response.ok) {
      const error = (await response.json()) as { message?: string };
      console.warn("Discord editMessage failed:", error.message ?? response.statusText);
    }
  }

  /**
   * Throttled edit - only sends edits at most once per editThrottleMs
   */
  private scheduleEdit(messageId: string, content: string): void {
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
   * Flush pending edit to Discord
   */
  private flushEdit(messageId: string): void {
    if (!this.pendingEdit) return;

    this.pendingEdit = false;
    this.lastEditTime = Date.now();

    // Truncate if too long
    const truncated = this.pendingContent.length > this.config.maxMessageLength
      ? this.pendingContent.slice(0, this.config.maxMessageLength) + "..."
      : this.pendingContent;

    // Add streaming indicator
    const text = truncated + this.config.streamingIndicator;

    this.editMessage(messageId, text).catch((error) => {
      console.error("Failed to edit Discord message:", error);
    });
  }

  /**
   * Stream a response from the runner, editing the message as content arrives.
   * Returns the final message ID for potential follow-up edits.
   */
  async streamResponse(
    runner: OpenClawdRunner,
    prompt: string,
    options?: { temperature?: number; maxTokens?: number }
  ): Promise<{ messageId: string; content: string }> {
    // Send initial message with streaming indicator
    const initialMessage = await this.sendMessage(
      this.config.streamingIndicator + " Thinking..."
    );
    const messageId = initialMessage.id;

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
      const truncated = response.content.length > this.config.maxMessageLength
        ? response.content.slice(0, this.config.maxMessageLength) + "..."
        : response.content;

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
        `❌ Streaming failed: ${errorMessage}`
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
  async isUserAuthorized(userId: string, displayName?: string): Promise<boolean> {
    // Check allowed users list first (if configured)
    if (this.config.allowedUsers && this.config.allowedUsers.length > 0) {
      if (this.config.allowedUsers.includes(userId)) {
        return true;
      }
    }

    // Check pairing manager if configured
    if (this.config.pairingManager) {
      return this.config.pairingManager.isAuthorized(userId, "discord");
    }

    // If no restrictions configured, allow all
    return true;
  }

  /**
   * Handle an incoming message with authorization check.
   * Returns whether to process the message and any response to send.
   */
  async handleIncomingMessage(
    message: DiscordMessage,
    runner: OpenClawdRunner
  ): Promise<DiscordMessageResult> {
    const userId = message.author?.id;
    const text = message.content.trim();
    const displayName = message.author?.username;

    // No user info - can't authorize
    if (!userId) {
      return { processed: false, authorized: false };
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
        userId,
        "discord"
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
      userId,
      "discord",
      message.channel_id,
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
    adminUserId: string,
    approve: boolean
  ): Promise<{ success: boolean; message: string }> {
    if (!this.config.pairingManager) {
      return { success: false, message: "Pairing is not enabled." };
    }

    if (!this.config.pairingManager.isAdmin(adminUserId)) {
      return { success: false, message: "You are not authorized to approve pairings." };
    }

    const result = approve
      ? await this.config.pairingManager.approvePairing(code, adminUserId)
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
   * Send a message with action row buttons
   */
  private async sendMessageWithButtons(
    text: string,
    buttons: Array<{ label: string; customId: string; style?: "PRIMARY" | "DANGER" }>
  ): Promise<DiscordMessage> {
    const components = [
      {
        type: 1, // ACTION_ROW
        components: buttons.map((btn) => ({
          type: 2, // BUTTON
          style: btn.style === "DANGER" ? 4 : btn.style === "PRIMARY" ? 1 : 2,
          label: btn.label,
          custom_id: btn.customId,
        })),
      },
    ];

    const response = await fetch(
      `https://discord.com/api/v10/channels/${this.config.channelId}/messages`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({
          content: text,
          components,
        }),
      }
    );

    const data = await response.json();

    if (isDiscordError(data)) {
      throw new Error(`Discord sendMessageWithButtons failed: ${data.message} (code: ${data.code})`);
    }

    return data as DiscordMessage;
  }

  /**
   * Edit a message to remove buttons
   */
  private async editMessageRemoveButtons(messageId: string, text: string): Promise<void> {
    const response = await fetch(
      `https://discord.com/api/v10/channels/${this.config.channelId}/messages/${messageId}`,
      {
        method: "PATCH",
        headers: this.headers,
        body: JSON.stringify({
          content: text,
          components: [], // Remove all buttons
        }),
      }
    );

    if (!response.ok) {
      const error = (await response.json()) as { message?: string };
      console.warn("Discord editMessageRemoveButtons failed:", error.message ?? response.statusText);
    }
  }

  /**
   * Send an approval request with Approve/Deny buttons.
   * Returns the message ID for tracking.
   */
  async sendApprovalRequest(approval: PendingApproval): Promise<string> {
    const timeoutSeconds = (this.config.approvalGate?.getTimeout() ?? 60000) / 1000;

    const message = [
      "⚠️ **Approval Required**",
      "",
      "The following command requires your confirmation:",
      "",
      `\`\`\`${approval.command}\`\`\``,
      "",
      `⏱️ Timeout: ${timeoutSeconds}s`,
    ].join("\n");

    const buttons = [
      { label: "✅ Approve", customId: `approve:${approval.id}`, style: "PRIMARY" as const },
      { label: "❌ Deny", customId: `deny:${approval.id}`, style: "DANGER" as const },
    ];

    const result = await this.sendMessageWithButtons(message, buttons);
    return result.id;
  }

  /**
   * Update an approval message after decision.
   */
  async updateApprovalMessage(
    messageId: string,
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
      `${emoji} **Command ${statusText}**`,
      "",
      `\`\`\`${approval.command}\`\`\``,
      "",
      action === "approved"
        ? "✓ Command will execute now."
        : action === "denied"
        ? "✗ Command was cancelled."
        : "⏰ No response received, command cancelled.",
    ].join("\n");

    await this.editMessageRemoveButtons(messageId, message);
  }

  /**
   * Handle an interaction from button press.
   * Returns the approval ID and action if it was an approval interaction.
   */
  handleInteraction(
    interaction: DiscordInteraction,
    approvalGate: ApprovalGate
  ): { approvalId: string; action: "approved" | "denied" } | null {
    if (!interaction.data?.custom_id) return null;

    // Parse custom ID
    const match = interaction.data.custom_id.match(/^(approve|deny):(.+)$/);
    if (!match) return null;

    const [, action, approvalId] = match;
    const user = interaction.member?.user;

    // Process the approval action
    if (action === "approve") {
      approvalGate.approve(approvalId, user?.id);
    } else if (action === "deny") {
      approvalGate.deny(approvalId, user?.id);
    }

    return { approvalId, action: action === "approve" ? "approved" : "denied" };
  }

  /**
   * Respond to an interaction (acknowledge button press)
   */
  async respondToInteraction(interaction: DiscordInteraction, content: string): Promise<void> {
    await fetch(
      `https://discord.com/api/v10/interactions/${interaction.id}/${interaction.token}/callback`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({
          type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
          data: {
            content,
            flags: 64, // EPHEMERAL - only visible to the user who clicked
          },
        }),
      }
    );
  }

  /**
   * Get the approval gate instance
   */
  getApprovalGate(): ApprovalGate | undefined {
    return this.config.approvalGate;
  }
}

/**
 * Create a Discord streamer instance
 */
export function createDiscordStreamer(config: DiscordStreamConfig): DiscordStreamer {
  return new DiscordStreamer(config);
}
