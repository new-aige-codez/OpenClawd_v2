// ─── GLM Provider ─────────────────────────────────────────────────────────────
// Wraps the Z.AI GLM API (OpenAI-compatible) as an LLMProvider.
// Active only when GLM_API_KEY is set.

import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
} from "../types.js";
import { glmRequestWithTools, type GLMMessage } from "../glm/client.js";

const STATIC_MODELS: ModelInfo[] = [
  { id: "glm-4.7", name: "GLM 4.7" },
  { id: "glm-4-flash", name: "GLM 4 Flash" },
];

const DEFAULT_MODEL = "glm-4.7";

function toGLMMessages(messages: ChatMessage[]): GLMMessage[] {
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

export class GlmProvider implements LLMProvider {
  readonly name = "glm";

  private apiKey: string;
  private model: string;

  constructor(opts: { apiKey?: string; model?: string } = {}) {
    this.apiKey = opts.apiKey ?? process.env.GLM_API_KEY ?? "";
    this.model = opts.model ?? process.env.GLM_MODEL ?? DEFAULT_MODEL;
  }

  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const glmMessages = toGLMMessages(messages);
    const system = extractSystem(messages, options);

    const result = await glmRequestWithTools({
      apiKey: this.apiKey,
      model: this.model,
      messages: glmMessages,
      tools: [],
      toolHandlers: {},
      system,
      maxTokens: options?.maxTokens,
    });

    return {
      content: result.content,
      provider: this.name,
      model: this.model,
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
    return Boolean(this.apiKey);
  }
}
