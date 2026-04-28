// ─── OpenClawd: Ollama Provider ─────────────────────────────────────────────────
// Local LLM inference via Ollama

import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
  StreamChunk,
} from "../types.js";
import type { OllamaConfig } from "../ollama-config.js";
import { DEFAULT_OLLAMA_CONFIG } from "../ollama-config.js";

/** Ollama API request format */
interface OllamaChatRequest {
  model: string;
  messages: Array<{ role: string; content: string }>;
  stream?: boolean;
  options?: {
    temperature?: number;
    num_predict?: number;
    stop?: string[];
    top_p?: number;
  };
  keep_alive?: string;
}

/** Ollama streaming response format (JSON per line) */
interface OllamaStreamResponse {
  model: string;
  created_at: string;
  message?: {
    role: string;
    content: string;
  };
  done: boolean;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
}

/** Ollama models list response */
interface OllamaModelsResponse {
  models: Array<{
    name: string;
    modified_at: string;
    size: number;
    digest: string;
  }>;
}

/** Ollama pull response for auto-pull feature */
interface OllamaPullResponse {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
}

/**
 * Error thrown when Ollama is not running or unreachable
 */
export class OllamaConnectionError extends Error {
  constructor(
    message: string,
    public readonly cause?: Error
  ) {
    super(message);
    this.name = "OllamaConnectionError";
  }
}

/**
 * Error thrown when a model is not found and can't be pulled
 */
export class OllamaModelError extends Error {
  constructor(
    message: string,
    public readonly model: string
  ) {
    super(message);
    this.name = "OllamaModelError";
  }
}

/**
 * Ollama provider for local LLM inference
 */
export class OllamaProvider implements LLMProvider {
  readonly name = "ollama";
  private config: OllamaConfig;

  constructor(config: Partial<OllamaConfig> & { model: string }) {
    this.config = {
      ...DEFAULT_OLLAMA_CONFIG,
      ...config,
    };
  }

  /**
   * Get the base URL for API calls
   */
  private get baseUrl(): string {
    return this.config.baseUrl.replace(/\/+$/, ""); // Remove trailing slashes
  }

  /**
   * Check if Ollama is available and running
   */
  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * List available models from Ollama
   */
  async listModels(): Promise<ModelInfo[]> {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: "GET",
        signal: AbortSignal.timeout(this.config.timeout || 30000),
      });

      if (!response.ok) {
        throw new OllamaConnectionError(
          `Failed to list models: ${response.status} ${response.statusText}`
        );
      }

      const data = (await response.json()) as OllamaModelsResponse;

      return data.models.map((model) => ({
        id: model.name,
        name: model.name,
        size: model.size,
        modifiedAt: model.modified_at,
        digest: model.digest,
      }));
    } catch (error) {
      if (error instanceof OllamaConnectionError) {
        throw error;
      }
      throw new OllamaConnectionError(
        "Failed to connect to Ollama. Is Ollama running?",
        error instanceof Error ? error : undefined
      );
    }
  }

  /**
   * Check if a specific model is available
   */
  async isModelAvailable(modelName: string): Promise<boolean> {
    const models = await this.listModels();
    return models.some(
      (m) => m.id === modelName || m.id.startsWith(`${modelName}:`)
    );
  }

  /**
   * Pull a model from Ollama registry
   */
  async pullModel(modelName: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/api/pull`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: modelName, stream: false }),
      signal: AbortSignal.timeout(600000), // 10 minutes for large models
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new OllamaModelError(
        `Failed to pull model ${modelName}: ${errorText}`,
        modelName
      );
    }
  }

  /**
   * Ensure model is available, pulling if necessary
   */
  private async ensureModel(): Promise<void> {
    const available = await this.isModelAvailable(this.config.model);
    if (!available) {
      if (this.config.autoPull) {
        console.log(`Model ${this.config.model} not found, pulling...`);
        await this.pullModel(this.config.model);
      } else {
        throw new OllamaModelError(
          `Model ${this.config.model} is not available. Set autoPull: true to automatically download.`,
          this.config.model
        );
      }
    }
  }

  /**
   * Build the request body for Ollama chat API
   */
  private buildRequestBody(
    messages: ChatMessage[],
    options?: ChatOptions
  ): OllamaChatRequest {
    // Filter and format messages
    const formattedMessages = messages.map((msg) => ({
      role: msg.role,
      content: msg.content,
    }));

    // Add system prompt if provided in options
    if (options?.system) {
      formattedMessages.unshift({
        role: "system",
        content: options.system,
      });
    }

    const request: OllamaChatRequest = {
      model: this.config.model,
      messages: formattedMessages,
      stream: false,
      keep_alive: this.config.keepAlive,
    };

    // Add optional parameters
    if (options) {
      request.options = {};
      if (options.temperature !== undefined) {
        request.options.temperature = options.temperature;
      }
      if (options.maxTokens !== undefined) {
        request.options.num_predict = options.maxTokens;
      }
      if (options.stop !== undefined) {
        request.options.stop = options.stop;
      }
      if (options.topP !== undefined) {
        request.options.top_p = options.topP;
      }
    }

    return request;
  }

  /**
   * Send a non-streaming chat completion request
   */
  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    // Ensure Ollama is running
    const available = await this.isAvailable();
    if (!available) {
      throw new OllamaConnectionError(
        "Ollama is not running. Start Ollama with: ollama serve"
      );
    }

    // Ensure model is available
    await this.ensureModel();

    const requestBody = this.buildRequestBody(messages, options);

    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.config.timeout || 120000),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Ollama chat failed: ${response.status} - ${errorText}`);
      }

      const data = (await response.json()) as OllamaStreamResponse;

      return {
        content: data.message?.content || "",
        provider: this.name,
        model: data.model || this.config.model,
        usage: data.prompt_eval_count
          ? {
              promptTokens: data.prompt_eval_count,
              completionTokens: data.eval_count || 0,
              totalTokens: (data.prompt_eval_count || 0) + (data.eval_count || 0),
            }
          : undefined,
      };
    } catch (error) {
      if (error instanceof OllamaConnectionError || error instanceof OllamaModelError) {
        throw error;
      }
      throw new OllamaConnectionError(
        "Failed to communicate with Ollama",
        error instanceof Error ? error : undefined
      );
    }
  }

  /**
   * Send a streaming chat completion request
   * Ollama returns JSON objects separated by newlines
   */
  async chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult> {
    // Ensure Ollama is running
    const available = await this.isAvailable();
    if (!available) {
      throw new OllamaConnectionError(
        "Ollama is not running. Start Ollama with: ollama serve"
      );
    }

    // Ensure model is available
    await this.ensureModel();

    const requestBody = this.buildRequestBody(messages, options);
    requestBody.stream = true; // Enable streaming

    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.config.timeout || 120000),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Ollama chat failed: ${response.status} - ${errorText}`);
      }

      if (!response.body) {
        throw new Error("Response body is null");
      }

      // Parse JSON-per-line streaming format
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullContent = "";
      let promptTokens = 0;
      let completionTokens = 0;

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        // Decode chunk and add to buffer
        buffer += decoder.decode(value, { stream: true });

        // Process complete lines
        const lines = buffer.split("\n");
        buffer = lines.pop() || ""; // Keep incomplete line in buffer

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          try {
            const data = JSON.parse(trimmed) as OllamaStreamResponse;

            // Extract content delta
            const content = data.message?.content || "";
            if (content) {
              fullContent += content;
              onChunk({
                content,
                done: data.done,
              });
            }

            // Capture token counts on final chunk
            if (data.done) {
              promptTokens = data.prompt_eval_count || 0;
              completionTokens = data.eval_count || 0;

              // Send final done chunk
              onChunk({
                content: "",
                done: true,
              });
            }
          } catch (parseError) {
            // Skip malformed JSON lines
            console.warn("Failed to parse Ollama stream line:", trimmed);
          }
        }
      }

      // Process any remaining buffer
      if (buffer.trim()) {
        try {
          const data = JSON.parse(buffer.trim()) as OllamaStreamResponse;
          const content = data.message?.content || "";
          if (content) {
            fullContent += content;
            onChunk({
              content,
              done: data.done,
            });
          }
        } catch {
          // Ignore final parse errors
        }
      }

      return {
        content: fullContent,
        provider: this.name,
        model: this.config.model,
        usage:
          promptTokens > 0
            ? {
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
              }
            : undefined,
      };
    } catch (error) {
      if (error instanceof OllamaConnectionError || error instanceof OllamaModelError) {
        throw error;
      }
      throw new OllamaConnectionError(
        "Failed to communicate with Ollama during streaming",
        error instanceof Error ? error : undefined
      );
    }
  }
}

/**
 * Create an Ollama provider instance
 */
export function createOllamaProvider(
  config: Partial<OllamaConfig> & { model: string }
): OllamaProvider {
  return new OllamaProvider(config);
}
