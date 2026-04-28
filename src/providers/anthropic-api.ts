// ─── Anthropic API Provider ───────────────────────────────────────────────────
// Wraps the direct Anthropic Messages API (anthropicRequest) as an LLMProvider.
// Active only when ANTHROPIC_API_KEY is set. Used as a fallback when OAuth
// is rate-limited or as the primary provider when explicitly configured.

import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
} from "../types.js";
import {
  anthropicRequest,
  type AnthropicMessage,
} from "./anthropic.js";
import { getRateLimitCoordinator, RateLimitCoordinator } from "./rate-limits.js";
import { flags } from "../feature-flags.js";

const STATIC_MODELS: ModelInfo[] = [
  { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5" },
  { id: "claude-sonnet-4-5-20251001", name: "Claude Sonnet 4.5" },
  { id: "claude-opus-4-7-20251001", name: "Claude Opus 4.7" },
];

const DEFAULT_MODEL = "claude-haiku-4-5-20251001";
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 60_000;

function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  return messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));
}

function extractSystem(messages: ChatMessage[], options?: ChatOptions): string | undefined {
  const systemMsg = messages.find((m) => m.role === "system");
  return options?.system ?? systemMsg?.content;
}

export class AnthropicApiProvider implements LLMProvider {
  readonly name = "anthropic-api";

  private apiKey: string;
  private defaultModel: string;
  private timeoutMs: number;

  constructor(opts: { apiKey?: string; defaultModel?: string; timeoutMs?: number } = {}) {
    this.apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY ?? "";
    this.defaultModel = opts.defaultModel ?? DEFAULT_MODEL;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const apiMessages = toAnthropicMessages(messages);
    const system = extractSystem(messages, options);

    // Use multi-key rotation when CREDENTIAL_POOLS is on
    const activeKey = flags.CREDENTIAL_POOLS
      ? (getRateLimitCoordinator().getNextAnthropicApiKey() ?? this.apiKey)
      : this.apiKey;

    let response;
    try {
      response = await anthropicRequest(
        activeKey,
        this.defaultModel,
        apiMessages,
        {
          system,
          maxTokens: options?.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: options?.temperature,
          timeout: this.timeoutMs,
          tools: options?.tools as import("../providers/anthropic.js").AnthropicTool[] | undefined,
        }
      );
    } catch (err) {
      if (flags.CREDENTIAL_POOLS && RateLimitCoordinator.is429(err)) {
        getRateLimitCoordinator().suppress429ForKey(activeKey);
      }
      throw err;
    }

    const content = response.content
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");

    return {
      content,
      provider: this.name,
      model: response.model,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
    };
  }

  async chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult> {
    // Phase 1: collect full response, emit as single chunk.
    // Phase 3 will wire true SSE streaming for the Hermes API path.
    const result = await this.chat(messages, options);
    onChunk({ content: result.content, done: false });
    onChunk({ content: "", done: true });
    return result;
  }

  async listModels(): Promise<ModelInfo[]> {
    return STATIC_MODELS;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.apiKey);
  }
}
