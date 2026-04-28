// ─── OpenClawd: Pre-Compaction Memory Flush ───────────────────────────────────────
// Extracts and persists important facts before context compaction occurs.

import type { ChatMessage } from "../types.js";
import { getMemoryStore } from "./index.js";
import type { OpenClawdRunner } from "../runner.js";

/** Configuration for memory flush behavior */
export interface MemoryFlushConfig {
  /** Enable automatic memory flush */
  enabled: boolean;
  /** Token threshold to trigger flush (e.g., 0.8 = 80% of context limit) */
  thresholdRatio: number;
  /** Minimum number of messages before considering flush */
  minMessages: number;
  /** Maximum tokens to include in extraction prompt */
  maxExtractionTokens: number;
  /** Source label for stored memories */
  memorySource: string;
  /** Enable detailed logging of flush operations */
  verboseLogging: boolean;
}

/** Default configuration for memory flush */
export const DEFAULT_FLUSH_CONFIG: MemoryFlushConfig = {
  enabled: true,
  thresholdRatio: 0.75, // Trigger at 75% of context window
  minMessages: 10, // At least 10 messages before flushing
  maxExtractionTokens: 8000, // Reserve room for extraction prompt
  memorySource: "context-flush",
  verboseLogging: false,
};

/** Result of a memory flush operation */
export interface MemoryFlushResult {
  success: boolean;
  memoriesStored: number;
  tokensExtracted: number;
  messagesCompacted: number;
  error?: string;
  timestamp: string;
}

/** Event logged during flush operations */
export interface FlushEvent {
  type: "flush_triggered" | "flush_completed" | "flush_failed" | "flush_manual";
  timestamp: string;
  channelKey?: string;
  details: {
    messageCount: number;
    estimatedTokens: number;
    threshold: number;
    memoriesStored?: number;
    error?: string;
  };
}

/** Event listener for flush operations */
export type FlushEventListener = (event: FlushEvent) => void;

/**
 * Estimate token count for a text (rough approximation: 1 token ≈ 4 chars)
 * This is a simple heuristic - actual tokenization varies by model
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Estimate token count for an array of messages
 */
export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    const content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);
    total += estimateTokens(content);
    // Add overhead for role marker
    total += 5;
  }
  return total;
}

/**
 * Memory Flush Manager - handles pre-compaction fact extraction
 */
export class MemoryFlushManager {
  private config: MemoryFlushConfig;
  private runner: OpenClawdRunner | null = null;
  private eventListeners: Set<FlushEventListener> = new Set();
  private eventLog: FlushEvent[] = [];
  private lastFlushTimes: Map<string, number> = new Map();
  private flushCooldownMs = 60000; // Minimum 60 seconds between flushes per channel

  constructor(config: Partial<MemoryFlushConfig> = {}) {
    this.config = { ...DEFAULT_FLUSH_CONFIG, ...config };
  }

  /**
   * Set the runner instance for LLM-based extraction
   */
  setRunner(runner: OpenClawdRunner): void {
    this.runner = runner;
  }

  /**
   * Update configuration
   */
  updateConfig(config: Partial<MemoryFlushConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /**
   * Get current configuration
   */
  getConfig(): MemoryFlushConfig {
    return { ...this.config };
  }

  /**
   * Check if a flush should be triggered based on message count and token estimate
   */
  shouldFlush(
    messages: ChatMessage[],
    contextLimit: number,
    channelKey?: string
  ): boolean {
    if (!this.config.enabled) return false;
    if (messages.length < this.config.minMessages) return false;

    // Check cooldown for this channel
    if (channelKey) {
      const lastFlush = this.lastFlushTimes.get(channelKey) || 0;
      const now = Date.now();
      if (now - lastFlush < this.flushCooldownMs) {
        return false;
      }
    }

    const estimatedTokens = estimateMessagesTokens(messages);
    const threshold = contextLimit * this.config.thresholdRatio;

    return estimatedTokens >= threshold;
  }

  /**
   * Perform a memory flush operation
   * Extracts important facts from messages and stores them in persistent memory
   */
  async flush(
    messages: ChatMessage[],
    channelKey?: string,
    options?: {
      force?: boolean; // Bypass cooldown
      maxMessages?: number; // Limit messages to process
    }
  ): Promise<MemoryFlushResult> {
    const startTime = Date.now();
    const timestamp = new Date().toISOString();

    if (!this.runner) {
      const result: MemoryFlushResult = {
        success: false,
        memoriesStored: 0,
        tokensExtracted: 0,
        messagesCompacted: 0,
        error: "Runner not configured - cannot perform LLM extraction",
        timestamp,
      };
      this.logEvent({
        type: "flush_failed",
        timestamp,
        channelKey,
        details: {
          messageCount: messages.length,
          estimatedTokens: estimateMessagesTokens(messages),
          threshold: 0,
          error: result.error,
        },
      });
      return result;
    }

    // Check cooldown unless forced
    if (channelKey && !options?.force) {
      const lastFlush = this.lastFlushTimes.get(channelKey) || 0;
      const now = Date.now();
      if (now - lastFlush < this.flushCooldownMs) {
        return {
          success: false,
          memoriesStored: 0,
          tokensExtracted: 0,
          messagesCompacted: 0,
          error: "Flush cooldown active",
          timestamp,
        };
      }
    }

    try {
      this.logEvent({
        type: options?.force ? "flush_manual" : "flush_triggered",
        timestamp,
        channelKey,
        details: {
          messageCount: messages.length,
          estimatedTokens: estimateMessagesTokens(messages),
          threshold: this.config.thresholdRatio,
        },
      });

      // Limit messages if specified
      const messagesToProcess = options?.maxMessages
        ? messages.slice(-options.maxMessages)
        : messages;

      // Extract facts using LLM
      const extractedFacts = await this.extractFacts(messagesToProcess, channelKey);

      // Store facts in memory
      const memoryStore = getMemoryStore();
      const memoryIds: string[] = [];

      for (const fact of extractedFacts.facts) {
        const id = await memoryStore.addMemory(fact, this.config.memorySource, {
          channelKey,
          tags: extractedFacts.tags,
          metadata: {
            extractedAt: timestamp,
            messageCount: messagesToProcess.length,
            channelKey,
          },
        });
        memoryIds.push(id);
      }

      // Update last flush time
      if (channelKey) {
        this.lastFlushTimes.set(channelKey, Date.now());
      }

      const result: MemoryFlushResult = {
        success: true,
        memoriesStored: memoryIds.length,
        tokensExtracted: extractedFacts.tokensUsed,
        messagesCompacted: messagesToProcess.length,
        timestamp,
      };

      this.logEvent({
        type: "flush_completed",
        timestamp: new Date().toISOString(),
        channelKey,
        details: {
          messageCount: messagesToProcess.length,
          estimatedTokens: estimateMessagesTokens(messagesToProcess),
          threshold: this.config.thresholdRatio,
          memoriesStored: memoryIds.length,
        },
      });

      if (this.config.verboseLogging) {
        console.log(
          `[MemoryFlush] Stored ${memoryIds.length} facts from ${messagesToProcess.length} messages` +
            (channelKey ? ` for channel ${channelKey}` : "")
        );
      }

      return result;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      const result: MemoryFlushResult = {
        success: false,
        memoriesStored: 0,
        tokensExtracted: 0,
        messagesCompacted: 0,
        error: errorMsg,
        timestamp,
      };

      this.logEvent({
        type: "flush_failed",
        timestamp: new Date().toISOString(),
        channelKey,
        details: {
          messageCount: messages.length,
          estimatedTokens: estimateMessagesTokens(messages),
          threshold: this.config.thresholdRatio,
          error: errorMsg,
        },
      });

      return result;
    }
  }

  /**
   * Extract important facts from messages using the LLM
   */
  private async extractFacts(
    messages: ChatMessage[],
    channelKey?: string
  ): Promise<{ facts: string[]; tags: string[]; tokensUsed: number }> {
    if (!this.runner) {
      throw new Error("Runner not configured");
    }

    // Build context from messages (limit to avoid token overflow)
    const contextText = this.buildContextText(messages);

    const extractionPrompt = this.buildExtractionPrompt(contextText, channelKey);

    try {
      const response = await this.runner.request(extractionPrompt, {
        temperature: 0.3, // Lower temperature for more focused extraction
        maxTokens: 2048,
      });

      // Parse the response to extract individual facts
      const facts = this.parseExtractedFacts(response.content);

      // Extract tags from the conversation context
      const tags = this.extractTags(messages, channelKey);

      return {
        facts,
        tags,
        tokensUsed: response.tokensUsed || estimateTokens(extractionPrompt) + estimateTokens(response.content),
      };
    } catch (error) {
      throw new Error(`Fact extraction failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Build a condensed text representation of messages for extraction
   */
  private buildContextText(messages: ChatMessage[]): string {
    const lines: string[] = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);

      // Truncate very long messages
      const truncated = content.length > 500 ? content.slice(0, 500) + "..." : content;

      lines.push(`[${msg.role.toUpperCase()}] ${truncated}`);
    }

    return lines.join("\n\n");
  }

  /**
   * Build the prompt for fact extraction
   */
  private buildExtractionPrompt(contextText: string, channelKey?: string): string {
    return `You are a memory extraction assistant. Your task is to identify and extract important facts from a conversation that should be preserved for future reference.

<conversation-context>
${contextText}
</conversation-context>

${channelKey ? `This conversation is from channel: ${channelKey}\n\n` : ""}

Extract the most important facts, decisions, preferences, and contextual information that would be valuable to recall in future conversations. Focus on:

1. **User preferences and requirements** - What the user likes, wants, or needs
2. **Important decisions made** - Choices or agreements reached
3. **Contextual information** - Relevant background about projects, tasks, or situations
4. **Technical details** - Code patterns, configurations, or technical decisions
5. **Relationships and connections** - People, projects, or resources mentioned

Return your response as a JSON array of strings, where each string is a distinct fact that should be stored in memory. Make each fact:
- Specific and actionable
- Self-contained (can be understood without the full conversation)
- Concise but complete

Format your response as:
\`\`\`json
["fact 1", "fact 2", "fact 3", ...]
\`\`\`

Only extract facts that are truly important and likely to be useful in the future. Ignore trivial greetings, acknowledgments, or temporary information that won't be relevant later.`;
  }

  /**
   * Parse extracted facts from LLM response
   */
  private parseExtractedFacts(response: string): string[] {
    const facts: string[] = [];

    // Try to extract JSON array from response
    const jsonMatch = response.match(/```json\s*([\s\S]*?)\s*```/) ||
                      response.match(/\[[\s\S]*\]/);

    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[1] || jsonMatch[0]);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === "string" && item.trim()) {
              facts.push(item.trim());
            }
          }
        }
      } catch {
        // JSON parse failed, fall through to text extraction
      }
    }

    // Fallback: extract individual lines as facts
    if (facts.length === 0) {
      const lines = response.split("\n")
        .map(line => line.trim())
        .filter(line => line && !line.startsWith("```") && !line.startsWith("//"));

      for (const line of lines) {
        // Remove list markers and quotes
        const cleaned = line.replace(/^[-*•]\s*/, "").replace(/^["']|["']$/g, "").trim();
        if (cleaned && cleaned.length > 10) {
          facts.push(cleaned);
        }
      }
    }

    return facts;
  }

  /**
   * Extract relevant tags from messages
   */
  private extractTags(messages: ChatMessage[], channelKey?: string): string[] {
    const tags = new Set<string>();

    // Add channel-based tags
    if (channelKey) {
      const [channelType] = channelKey.split(":");
      tags.add(channelType);
    }

    // Extract potential tags from message content
    const tagPatterns = [
      /#\w+/g, // Hashtags
      /@\w+/g, // Mentions
    ];

    for (const msg of messages) {
      const content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);

      for (const pattern of tagPatterns) {
        const matches = content.match(pattern);
        if (matches) {
          for (const match of matches) {
            tags.add(match.slice(1)); // Remove # or @
          }
        }
      }
    }

    return Array.from(tags);
  }

  /**
   * Add an event listener for flush operations
   */
  addEventListener(listener: FlushEventListener): void {
    this.eventListeners.add(listener);
  }

  /**
   * Remove an event listener
   */
  removeEventListener(listener: FlushEventListener): void {
    this.eventListeners.delete(listener);
  }

  /**
   * Log an event and notify listeners
   */
  private logEvent(event: FlushEvent): void {
    this.eventLog.push(event);

    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("[MemoryFlush] Event listener error:", error);
      }
    }
  }

  /**
   * Get the event log
   */
  getEventLog(limit?: number): FlushEvent[] {
    if (limit) {
      return this.eventLog.slice(-limit);
    }
    return [...this.eventLog];
  }

  /**
   * Clear the event log
   */
  clearEventLog(): void {
    this.eventLog = [];
  }

  /**
   * Get flush statistics for a channel
   */
  getChannelStats(channelKey: string): {
    lastFlushTime: number | null;
    flushCount: number;
    lastFlushAge: number;
  } {
    const lastFlush = this.lastFlushTimes.get(channelKey) || null;
    const flushCount = this.eventLog.filter(
      e => e.channelKey === channelKey && e.type === "flush_completed"
    ).length;

    return {
      lastFlushTime: lastFlush,
      flushCount,
      lastFlushAge: lastFlush ? Date.now() - lastFlush : Infinity,
    };
  }

  /**
   * Reset the cooldown for a specific channel (useful for testing)
   */
  resetCooldown(channelKey?: string): void {
    if (channelKey) {
      this.lastFlushTimes.delete(channelKey);
    } else {
      this.lastFlushTimes.clear();
    }
  }

  /**
   * Set the flush cooldown period
   */
  setFlushCooldown(ms: number): void {
    this.flushCooldownMs = Math.max(0, ms);
  }

  /**
   * Get the current flush cooldown period
   */
  getFlushCooldown(): number {
    return this.flushCooldownMs;
  }
}

// Singleton instance
let defaultFlushManager: MemoryFlushManager | null = null;

/**
 * Get the default memory flush manager instance
 */
export function getMemoryFlushManager(): MemoryFlushManager {
  if (!defaultFlushManager) {
    defaultFlushManager = new MemoryFlushManager();
  }
  return defaultFlushManager;
}

/**
 * Create a new memory flush manager with custom config
 */
export function createMemoryFlushManager(
  config?: Partial<MemoryFlushConfig>
): MemoryFlushManager {
  return new MemoryFlushManager(config);
}

/**
 * Reset the default flush manager (useful for testing)
 */
export function resetMemoryFlushManager(): void {
  if (defaultFlushManager) {
    defaultFlushManager = null;
  }
}
