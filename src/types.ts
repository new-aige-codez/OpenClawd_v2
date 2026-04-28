/**
 * Shared type definitions for OpenClawd
 */

/** A single chat message */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Streaming chunk from any provider */
export interface StreamChunk {
  /** The delta text content */
  content: string;
  /** Whether this is the final chunk */
  done: boolean;
}

/** Result of a chat completion */
export interface ChatResult {
  /** The full response text */
  content: string;
  /** Which provider handled the request */
  provider: string;
  /** Model that was used */
  model: string;
  /** Usage statistics (if available) */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/** Information about an available model */
export interface ModelInfo {
  /** Model identifier */
  id: string;
  /** Display name */
  name: string;
  /** Model size in bytes (if available) */
  size?: number;
  /** When the model was modified */
  modifiedAt?: string;
  /** Model digest/hash */
  digest?: string;
}

/** Callback for streaming responses */
export type StreamCallback = (chunk: StreamChunk) => void;

/** Provider interface that all providers must implement */
export interface LLMProvider {
  /** Provider name */
  readonly name: string;

  /** Send a chat completion request */
  chat(
    messages: ChatMessage[],
    options?: ChatOptions
  ): Promise<ChatResult>;

  /** Send a streaming chat completion request */
  chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult>;

  /** List available models */
  listModels(): Promise<ModelInfo[]>;

  /** Check if the provider is available */
  isAvailable(): Promise<boolean>;
}

/** Anthropic-compatible tool definition (passed as tools[] to the API) */
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/** Local stdio MCP server config for use with the OAuth CLI */
export interface LocalMCPServer {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** Optional chat parameters */
export interface ChatOptions {
  /** Temperature for sampling (0-2) */
  temperature?: number;
  /** Maximum tokens to generate */
  maxTokens?: number;
  /** Stop sequences */
  stop?: string[];
  /** Top-p sampling */
  topP?: number;
  /** System prompt override */
  system?: string;
  /** Tool definitions to pass to the LLM (Anthropic/Ollama tool-use format) */
  tools?: ToolDefinition[];
  /** Local stdio MCP server configs — OAuth provider writes temp --mcp-config file */
  mcpServers?: LocalMCPServer[];
}
