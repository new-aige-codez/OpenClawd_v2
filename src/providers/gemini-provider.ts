// ─── Gemini Provider ──────────────────────────────────────────────────────────
// Wraps GeminiClient as an LLMProvider. Active only when GEMINI_API_KEY is set.
// Used for air-gapped alternative or cost-optimised tasks.

import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
} from "../types.js";
import { GeminiClient } from "../gemini/client.js";

const STATIC_MODELS: ModelInfo[] = [
  { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash" },
  { id: "gemini-2.0-flash-lite", name: "Gemini 2.0 Flash Lite" },
];

function buildPrompt(messages: ChatMessage[], options?: ChatOptions): string {
  const parts: string[] = [];
  if (options?.system) parts.push(options.system);
  for (const msg of messages) {
    if (msg.role === "system") parts.push(msg.content);
    else if (msg.role === "user") parts.push(`User: ${msg.content}`);
    else parts.push(`Assistant: ${msg.content}`);
  }
  return parts.join("\n\n");
}

function extractSystem(messages: ChatMessage[], options?: ChatOptions): string | undefined {
  const systemMsg = messages.find((m) => m.role === "system");
  return options?.system ?? systemMsg?.content;
}

export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";

  private client: GeminiClient;

  constructor(opts: { apiKey?: string } = {}) {
    const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY ?? "";
    this.client = new GeminiClient({ apiKey });
  }

  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const prompt = buildPrompt(messages, options);
    const systemInstruction = extractSystem(messages, options);

    const result = await this.client.generate({
      prompt,
      systemInstruction,
      temperature: options?.temperature,
      maxTokens: options?.maxTokens,
    });

    return {
      content: result.content,
      provider: this.name,
      model: "gemini-2.5-flash-preview-05-20",
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: result.tokensUsed,
      },
    };
  }

  async chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult> {
    const result = await this.chat(messages, options);
    onChunk({ content: result.content, done: false });
    onChunk({ content: "", done: true });
    return result;
  }

  async listModels(): Promise<ModelInfo[]> {
    return STATIC_MODELS;
  }

  async isAvailable(): Promise<boolean> {
    const key = process.env.GEMINI_API_KEY ?? "";
    return key.length > 0;
  }
}
