// ─── OpenClawd: WhatsApp Business API Handler ────────────────────────────────────
// Handles WhatsApp webhook verification, message sending/receiving, and media.

import type { OpenClawdRunner } from "../runner.js";
import type { StreamingChunk } from "../runner.js";
import type { WhatsAppConfig } from "../config.js";
import type { PairingManager } from "../auth/pairing.js";
import { getCommandDispatcher } from "./command-dispatcher.js";

// ─── WhatsApp API Types ─────────────────────────────────────────────────────────

/** Incoming WhatsApp message from webhook */
export interface WhatsAppMessage {
  from: string;
  id: string;
  timestamp: string;
  type: "text" | "image" | "audio" | "document" | "video" | "location" | "contacts";
  text?: { body: string };
  image?: { id: string; caption?: string; mime_type?: string };
  audio?: { id: string; mime_type?: string };
  document?: { id: string; caption?: string; mime_type?: string; filename?: string };
  video?: { id: string; caption?: string; mime_type?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: Array<{
    name?: { formatted_name?: string; first_name?: string };
    phones?: Array<{ phone?: string; type?: string }>;
  }>;
}

/** Webhook entry payload */
export interface WhatsAppWebhookEntry {
  id: string;
  changes: Array<{
    value: {
      messaging_product: string;
      metadata: {
        display_phone_number: string;
        phone_number_id: string;
      };
      contacts?: Array<{
        profile: { name?: string };
        wa_id: string;
      }>;
      messages?: WhatsAppMessage[];
      statuses?: Array<{
        id: string;
        status: "sent" | "delivered" | "read" | "failed";
        timestamp: string;
        recipient_id: string;
      }>;
    };
    field: string;
  }>;
}

/** Full webhook payload */
export interface WhatsAppWebhookPayload {
  object: string;
  entry: WhatsAppWebhookEntry[];
}

/** WhatsApp API response for sending messages */
interface WhatsAppSendResponse {
  messaging_product: string;
  contacts: Array<{ input: string; wa_id: string }>;
  messages: Array<{ id: string }>;
}

/** WhatsApp API error response */
interface WhatsAppErrorResponse {
  error?: {
    message: string;
    type: string;
    code: number;
    error_subcode?: number;
  };
}

/** Media metadata from WhatsApp API */
interface WhatsAppMediaMetadata {
  url: string;
  mime_type: string;
  file_size?: number;
  sha256?: string;
}

/** Session for tracking conversations */
interface WhatsAppSession {
  id: string;
  phoneNumber: string;
  startedAt: string;
  lastActivity: string;
  messageCount: number;
  status: "active" | "idle" | "ended";
}

/** Transcription result */
interface TranscriptionResult {
  text: string;
  duration?: number;
  language?: string;
}

/** Result of handling a message with pairing */
export interface WhatsAppMessageResult {
  /** Whether the message was processed */
  processed: boolean;
  /** Whether the user was authorized */
  authorized: boolean;
  /** Response message if any */
  response?: string;
  /** Pairing code if generated */
  pairingCode?: string;
}

// ─── Configuration Defaults ─────────────────────────────────────────────────────

const DEFAULT_WHATSAPP_CONFIG = {
  whatsappApiVersion: "v18.0",
  maxMessageLength: 4096, // WhatsApp limit
  editThrottleMs: 1000,
  streamingIndicator: "✨",
};

// ─── WhatsAppStreamer Class ─────────────────────────────────────────────────────

/**
 * WhatsApp Business API handler for bidirectional messaging.
 * Supports text, image, audio, and document messages.
 */
export class WhatsAppStreamer {
  private config: WhatsAppConfig & typeof DEFAULT_WHATSAPP_CONFIG;
  private pairingManager?: PairingManager;
  private baseUrl: string;
  private sessions: Map<string, WhatsAppSession> = new Map();
  private lastEditTime = 0;
  private pendingContent = "";
  private pendingEdit = false;
  private editTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: WhatsAppConfig, pairingManager?: PairingManager) {
    this.config = {
      ...DEFAULT_WHATSAPP_CONFIG,
      ...config,
    };
    this.pairingManager = pairingManager;
    this.baseUrl = `https://graph.facebook.com/${this.config.whatsappApiVersion}`;
  }

  // ─── Webhook Verification ─────────────────────────────────────────────────────

  /**
   * Verify webhook for Meta's validation.
   * Call this from a GET /webhook/whatsapp endpoint.
   */
  verifyWebhook(mode: string, token: string, challenge: string): { verified: boolean; challenge?: string } {
    if (mode === "subscribe" && token === this.config.verifyToken) {
      return { verified: true, challenge };
    }
    return { verified: false };
  }

  // ─── Message Sending ──────────────────────────────────────────────────────────

  /**
   * Send a text message to a WhatsApp number.
   */
  async sendTextMessage(to: string, text: string): Promise<string> {
    // Check if phone number is authorized
    if (!this.isAuthorized(to)) {
      console.warn(`[WhatsApp] Unauthorized phone number: ${to}`);
      throw new Error("Unauthorized phone number");
    }

    const url = `${this.baseUrl}/${this.config.phoneNumberId}/messages`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to,
        type: "text",
        text: { body: text },
      }),
    });

    const data = (await response.json()) as WhatsAppSendResponse & WhatsAppErrorResponse;

    if (data.error) {
      throw new Error(`WhatsApp API error: ${data.error.message} (code: ${data.error.code})`);
    }

    return data.messages?.[0]?.id ?? "";
  }

  /**
   * Send a reply to a specific message.
   */
  async sendReply(to: string, text: string, replyToMessageId: string): Promise<string> {
    if (!this.isAuthorized(to)) {
      throw new Error("Unauthorized phone number");
    }

    const url = `${this.baseUrl}/${this.config.phoneNumberId}/messages`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to,
        context: { message_id: replyToMessageId },
        type: "text",
        text: { body: text },
      }),
    });

    const data = (await response.json()) as WhatsAppSendResponse & WhatsAppErrorResponse;

    if (data.error) {
      throw new Error(`WhatsApp API error: ${data.error.message}`);
    }

    return data.messages?.[0]?.id ?? "";
  }

  // ─── Streaming Response ───────────────────────────────────────────────────────

  /**
   * Stream a response from the runner, sending updates as content arrives.
   * WhatsApp doesn't support editing messages, so we send typing indicators
   * and then the final message.
   */
  async streamResponse(
    runner: OpenClawdRunner,
    to: string,
    prompt: string,
    options?: {
      temperature?: number;
      maxTokens?: number;
      replyToMessageId?: string;
    }
  ): Promise<{ messageId: string; content: string }> {
    if (!this.isAuthorized(to)) {
      throw new Error("Unauthorized phone number");
    }

    let fullContent = "";
    let hasError = false;
    let errorMessage = "";

    try {
      // Start streaming
      await runner.requestStream(
        prompt,
        (chunk: StreamingChunk) => {
          if (chunk.error) {
            hasError = true;
            errorMessage = chunk.error;
            return;
          }
          fullContent = chunk.accumulated;
        },
        {
          throttleMs: 100,
          temperature: options?.temperature,
          maxTokens: options?.maxTokens,
        }
      );

      // Send final message
      const finalContent = hasError
        ? `❌ Error: ${errorMessage}`
        : fullContent;

      // Truncate if too long
      const truncated = finalContent.length > this.config.maxMessageLength
        ? finalContent.slice(0, this.config.maxMessageLength - 3) + "..."
        : finalContent;

      // Update session
      this.updateSession(to, truncated.length);

      const messageId = options?.replyToMessageId
        ? await this.sendReply(to, truncated, options.replyToMessageId)
        : await this.sendTextMessage(to, truncated);

      return { messageId, content: fullContent };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      await this.sendTextMessage(to, `❌ Streaming failed: ${errorMsg}`).catch(() => {});
      throw error;
    }
  }

  // ─── Media Handling ───────────────────────────────────────────────────────────

  /**
   * Download media (image, audio, document) from WhatsApp.
   */
  async downloadMedia(mediaId: string): Promise<{ data: ArrayBuffer; mimeType: string }> {
    // First get the media URL
    const metadataUrl = `${this.baseUrl}/${mediaId}`;
    const metadataResponse = await fetch(metadataUrl, {
      headers: { "Authorization": `Bearer ${this.config.token}` },
    });

    const metadata = (await metadataResponse.json()) as WhatsAppMediaMetadata & WhatsAppErrorResponse;

    if (metadata.error) {
      throw new Error(`Failed to get media metadata: ${metadata.error.message}`);
    }

    // Then download the actual media
    const mediaResponse = await fetch(metadata.url, {
      headers: { "Authorization": `Bearer ${this.config.token}` },
    });

    if (!mediaResponse.ok) {
      throw new Error(`Failed to download media: ${mediaResponse.statusText}`);
    }

    return {
      data: await mediaResponse.arrayBuffer(),
      mimeType: metadata.mime_type,
    };
  }

  /**
   * Get media metadata without downloading.
   */
  async getMediaMetadata(mediaId: string): Promise<WhatsAppMediaMetadata> {
    const url = `${this.baseUrl}/${mediaId}`;
    const response = await fetch(url, {
      headers: { "Authorization": `Bearer ${this.config.token}` },
    });

    const data = (await response.json()) as WhatsAppMediaMetadata & WhatsAppErrorResponse;

    if (data.error) {
      throw new Error(`Failed to get media metadata: ${data.error.message}`);
    }

    return data;
  }

  // ─── Voice Transcription ──────────────────────────────────────────────────────

  /**
   * Transcribe audio using Whisper API.
   * Requires whisperApiKey to be configured.
   */
  async transcribeAudio(mediaId: string): Promise<TranscriptionResult> {
    if (!this.config.whisperApiKey) {
      throw new Error("Whisper API key not configured");
    }

    // Download the audio first
    const { data, mimeType } = await this.downloadMedia(mediaId);

    // Convert ArrayBuffer to File-like object
    const blob = new Blob([data], { type: mimeType });
    const file = new File([blob], "audio.ogg", { type: mimeType });

    // Call Whisper API
    const whisperUrl = this.config.whisperBaseUrl ?? "https://api.openai.com/v1/audio/transcriptions";

    const formData = new FormData();
    formData.append("file", file);
    formData.append("model", "whisper-1");

    const response = await fetch(whisperUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.config.whisperApiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Whisper API error: ${errorText}`);
    }

    const result = (await response.json()) as { text: string; duration?: number; language?: string };

    return {
      text: result.text,
      duration: result.duration,
      language: result.language,
    };
  }

  // ─── Session Management ───────────────────────────────────────────────────────

  /**
   * Get or create a session for a phone number.
   */
  getSession(phoneNumber: string): WhatsAppSession {
    let session = this.sessions.get(phoneNumber);

    if (!session) {
      session = {
        id: `wa_${phoneNumber}_${Date.now()}`,
        phoneNumber,
        startedAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        messageCount: 0,
        status: "active",
      };
      this.sessions.set(phoneNumber, session);
    }

    return session;
  }

  /**
   * Update session activity.
   */
  private updateSession(phoneNumber: string, messageLength: number): void {
    const session = this.getSession(phoneNumber);
    session.lastActivity = new Date().toISOString();
    session.messageCount++;
  }

  /**
   * Get all active sessions.
   */
  getActiveSessions(): WhatsAppSession[] {
    return Array.from(this.sessions.values()).filter((s) => s.status === "active");
  }

  /**
   * End a session.
   */
  endSession(phoneNumber: string): void {
    const session = this.sessions.get(phoneNumber);
    if (session) {
      session.status = "ended";
    }
  }

  // ─── Authorization ────────────────────────────────────────────────────────────

  /**
   * Check if a phone number is authorized to use the bot.
   * First checks allowedPhoneNumbers, then pairing manager if configured.
   */
  isAuthorized(phoneNumber: string): boolean {
    // Check allowed phone numbers first
    if (this.config.allowedPhoneNumbers.length > 0) {
      const normalized = phoneNumber.replace(/^\+/, "");
      const isAllowed = this.config.allowedPhoneNumbers.some((allowed) => {
        const normalizedAllowed = allowed.replace(/^\+/, "");
        return normalized === normalizedAllowed || normalized.endsWith(normalizedAllowed);
      });
      if (isAllowed) {
        return true;
      }
    }

    // Check pairing manager if configured
    if (this.pairingManager) {
      return this.pairingManager.isAuthorized(phoneNumber, "whatsapp");
    }

    // If no restrictions configured, allow all
    return this.config.allowedPhoneNumbers.length === 0;
  }

  /**
   * Check authorization with pairing support and generate code if needed.
   */
  async checkAuthorization(
    phoneNumber: string,
    contactName?: string
  ): Promise<WhatsAppMessageResult> {
    // Check allowed phone numbers first
    if (this.config.allowedPhoneNumbers.length > 0) {
      const normalized = phoneNumber.replace(/^\+/, "");
      const isAllowed = this.config.allowedPhoneNumbers.some((allowed) => {
        const normalizedAllowed = allowed.replace(/^\+/, "");
        return normalized === normalizedAllowed || normalized.endsWith(normalizedAllowed);
      });
      if (isAllowed) {
        return { processed: true, authorized: true };
      }
    }

    // Check pairing manager if configured
    if (!this.pairingManager) {
      // No pairing manager - allow if in allowed list or no restrictions
      return {
        processed: true,
        authorized: this.config.allowedPhoneNumbers.length === 0,
      };
    }

    // Check if already authorized
    if (this.pairingManager.isAuthorized(phoneNumber, "whatsapp")) {
      return { processed: true, authorized: true };
    }

    // Generate new pairing code for unauthorized user
    const authResult = await this.pairingManager.checkAuthorization(
      phoneNumber,
      "whatsapp",
      phoneNumber, // Use phone number as chat ID for WhatsApp
      contactName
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
   */
  async submitPairingCode(code: string, phoneNumber: string): Promise<WhatsAppMessageResult> {
    if (!this.pairingManager) {
      return {
        processed: true,
        authorized: true,
        response: "Pairing is not enabled.",
      };
    }

    const result = await this.pairingManager.submitCode(code, phoneNumber, "whatsapp");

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

  // ─── Webhook Processing ───────────────────────────────────────────────────────

  /**
   * Process incoming webhook payload.
   * Returns extracted message data for further processing.
   */
  processWebhook(payload: WhatsAppWebhookPayload): Array<{
    phoneNumber: string;
    message: WhatsAppMessage;
    contactName?: string;
  }> {
    const results: Array<{
      phoneNumber: string;
      message: WhatsAppMessage;
      contactName?: string;
    }> = [];

    if (payload.object !== "whatsapp_business_account") {
      return results;
    }

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== "messages") continue;

        const { contacts, messages } = change.value;

        if (!messages) continue;

        // Build a map of phone numbers to contact names
        const contactMap = new Map<string, string>();
        for (const contact of contacts ?? []) {
          contactMap.set(contact.wa_id, contact.profile?.name ?? "");
        }

        for (const message of messages) {
          results.push({
            phoneNumber: message.from,
            message,
            contactName: contactMap.get(message.from),
          });
        }
      }
    }

    return results;
  }

  /**
   * Handle an incoming message and generate a response.
   */
  async handleMessage(
    runner: OpenClawdRunner,
    phoneNumber: string,
    message: WhatsAppMessage,
    contactName?: string
  ): Promise<{ messageId: string; content: string } | null> {
    // For text messages, check if it's a pairing code
    if (message.type === "text" && this.pairingManager) {
      const text = message.text?.body?.trim() ?? "";
      const codeMatch = text.match(/^(\d{6})$/);
      if (codeMatch) {
        const result = await this.submitPairingCode(codeMatch[1], phoneNumber);
        await this.sendTextMessage(phoneNumber, result.response ?? "Pairing processed.");
        return null;
      }
    }

    // Check authorization with pairing support
    const authResult = await this.checkAuthorization(phoneNumber, contactName);
    if (!authResult.authorized) {
      if (authResult.response) {
        await this.sendTextMessage(phoneNumber, authResult.response);
      }
      return null;
    }

    // Get/create session
    const session = this.getSession(phoneNumber);

    // Check for slash commands before sending to LLM
    if (message.type === "text") {
      const rawText = message.text?.body?.trim() ?? "";
      const handled = await getCommandDispatcher().dispatch(rawText, {
        channelKey: `whatsapp:${phoneNumber}`,
        sendReply: (text) => this.sendTextMessage(phoneNumber, text).then(() => {}),
      });
      if (handled) return null;
    }

    let prompt: string;

    switch (message.type) {
      case "text":
        prompt = message.text?.body ?? "";
        break;

      case "image":
        // For images, include caption if present
        const imageCaption = message.image?.caption ?? "[Image]";
        prompt = `[User sent an image] ${imageCaption}`;
        // TODO: Could download and analyze image with vision model
        break;

      case "audio":
        // Transcribe audio if Whisper is configured
        if (this.config.whisperApiKey && message.audio?.id) {
          try {
            const transcription = await this.transcribeAudio(message.audio.id);
            prompt = `[Voice message: "${transcription.text}"]`;
          } catch (error) {
            console.error("[WhatsApp] Transcription failed:", error);
            prompt = "[Voice message - transcription failed]";
          }
        } else {
          prompt = "[Voice message - transcription not available]";
        }
        break;

      case "document":
        const docCaption = message.document?.caption ?? message.document?.filename ?? "[Document]";
        prompt = `[User sent a document: ${docCaption}]`;
        break;

      case "video":
        const videoCaption = message.video?.caption ?? "[Video]";
        prompt = `[User sent a video] ${videoCaption}`;
        break;

      case "location":
        const locName = message.location?.name ?? message.location?.address ?? "";
        prompt = `[User shared location: ${locName} (${message.location?.latitude}, ${message.location?.longitude})]`;
        break;

      case "contacts":
        const contactInfo = message.contacts?.map((c) =>
          `${c.name?.formatted_name ?? c.name?.first_name ?? "Unknown"}: ${c.phones?.map((p) => p.phone).join(", ")}`
        ).join("; ") ?? "[Contact]";
        prompt = `[User shared contact: ${contactInfo}]`;
        break;

      default:
        prompt = `[User sent a ${message.type} message]`;
    }

    if (!prompt.trim()) {
      return null;
    }

    // Add context prefix with contact name if available
    const contextPrefix = contactName ? `Contact name: ${contactName}\n\n` : "";

    return this.streamResponse(runner, phoneNumber, contextPrefix + prompt, {
      replyToMessageId: message.id,
    });
  }

  // ─── Cleanup ──────────────────────────────────────────────────────────────────

  /**
   * Cancel any pending operations.
   */
  cancel(): void {
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    this.pendingEdit = false;
  }

  /**
   * Clear all sessions.
   */
  clearSessions(): void {
    this.sessions.clear();
  }
}

// ─── Factory Function ───────────────────────────────────────────────────────────

/**
 * Create a WhatsApp streamer instance.
 */
export function createWhatsAppStreamer(config: WhatsAppConfig, pairingManager?: PairingManager): WhatsAppStreamer {
  return new WhatsAppStreamer(config, pairingManager);
}

// ─── Webhook Handler Helper ─────────────────────────────────────────────────────

/**
 * Create webhook handlers for Express-like servers.
 * Returns GET and POST handler functions.
 */
export function createWhatsAppWebhookHandlers(
  streamer: WhatsAppStreamer,
  runner: OpenClawdRunner
): {
  handleGet: (query: { "hub.mode": string; "hub.verify_token": string; "hub.challenge": string }) => {
    status: number;
    body: string;
  };
  handlePost: (payload: WhatsAppWebhookPayload) => Promise<{
    status: number;
    body: { success: boolean; processed: number };
  }>;
} {
  return {
    handleGet(query) {
      const { verified, challenge } = streamer.verifyWebhook(
        query["hub.mode"],
        query["hub.verify_token"],
        query["hub.challenge"]
      );

      if (verified) {
        return { status: 200, body: challenge ?? "" };
      }
      return { status: 403, body: "Verification failed" };
    },

    async handlePost(payload) {
      try {
        const messages = streamer.processWebhook(payload);

        // Process each message (could be parallelized)
        for (const { phoneNumber, message, contactName } of messages) {
          await streamer.handleMessage(runner, phoneNumber, message, contactName).catch((error) => {
            console.error(`[WhatsApp] Failed to handle message from ${phoneNumber}:`, error);
          });
        }

        return { status: 200, body: { success: true, processed: messages.length } };
      } catch (error) {
        console.error("[WhatsApp] Webhook processing error:", error);
        return { status: 500, body: { success: false, processed: 0 } };
      }
    },
  };
}
