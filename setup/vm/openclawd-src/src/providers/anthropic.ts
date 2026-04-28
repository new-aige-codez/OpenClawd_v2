// ─── OpenClawd: Anthropic Native Provider ─────────────────────────────────────
// Calls the Anthropic Messages API (/v1/messages) directly.
// Supports blocking, streaming, and tool-use request modes.

/** Content block from an Anthropic response */
export interface AnthropicContentBlock {
  type: "text" | "tool_use";
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

/** Tool definition for the Anthropic API */
export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/** Tool result content block (for follow-up messages) */
export interface AnthropicToolResult {
  type: "tool_result";
  tool_use_id: string;
  content: string;
}

/** A single message in the Anthropic Messages API format */
export interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | Array<AnthropicContentBlock | AnthropicToolResult>;
}

/** Configuration for a remote MCP server */
export interface AnthropicMCPServer {
  type: "url";
  url: string;
  name: string;
  authorization_token?: string;
}

/** Raw Anthropic API response */
export interface AnthropicResponse {
  id: string;
  type: "message";
  role: "assistant";
  content: AnthropicContentBlock[];
  model: string;
  stop_reason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
}

/** Options for an Anthropic API request */
export interface AnthropicRequestOptions {
  model?: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  tools?: AnthropicTool[];
  mcpServers?: AnthropicMCPServer[];
  timeout?: number;
  headers?: Record<string, string>;
}

const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2023-06-01";
const MCP_BETA_HEADER = "mcp-client-2025-04-04";

/**
 * Call the Anthropic Messages API (blocking).
 * Returns the full response including stop_reason and content blocks.
 */
export async function anthropicRequest(
  apiKey: string,
  model: string,
  messages: AnthropicMessage[],
  options: AnthropicRequestOptions = {}
): Promise<AnthropicResponse> {
  const {
    system,
    maxTokens = 1024,
    temperature,
    tools,
    mcpServers,
    timeout = 60000,
    headers: extraHeaders = {},
  } = options;

  const body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    messages,
  };

  if (system) body.system = system;
  if (temperature !== undefined) body.temperature = temperature;
  if (tools && tools.length > 0) body.tools = tools;
  if (mcpServers && mcpServers.length > 0) body.mcp_servers = mcpServers;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
    ...extraHeaders,
  };

  // Add MCP beta header if MCP servers are present
  if (mcpServers && mcpServers.length > 0) {
    headers["anthropic-beta"] = MCP_BETA_HEADER;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(`${ANTHROPIC_BASE_URL}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Anthropic API error ${response.status}: ${errorText}`);
    }

    return (await response.json()) as AnthropicResponse;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * @deprecated — streaming via direct API key removed. Use spawnClaude (OAuth) instead.
 * Kept as dead code to avoid breaking any external imports.
 * @internal
 */
export async function anthropicRequestStream(
  apiKey: string,
  model: string,
  messages: AnthropicMessage[],
  onDelta: (delta: string, accumulated: string) => void,
  options: AnthropicRequestOptions = {}
): Promise<{ content: string; stopReason: string; inputTokens: number; outputTokens: number }> {
  const {
    system,
    maxTokens = 1024,
    temperature,
    tools,
    mcpServers,
    timeout = 120000,
    headers: extraHeaders = {},
  } = options;

  const body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    messages,
    stream: true,
  };

  if (system) body.system = system;
  if (temperature !== undefined) body.temperature = temperature;
  if (tools && tools.length > 0) body.tools = tools;
  if (mcpServers && mcpServers.length > 0) body.mcp_servers = mcpServers;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
    "Accept": "text/event-stream",
    ...extraHeaders,
  };

  if (mcpServers && mcpServers.length > 0) {
    headers["anthropic-beta"] = MCP_BETA_HEADER;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  let fullContent = "";
  let stopReason = "end_turn";
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    const response = await fetch(`${ANTHROPIC_BASE_URL}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Anthropic streaming error ${response.status}: ${errorText}`);
    }

    if (!response.body) throw new Error("Response body is null");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(":")) continue;

        if (trimmed.startsWith("data: ")) {
          const data = trimmed.slice(6);
          if (data === "[DONE]") continue;

          try {
            const parsed = JSON.parse(data) as {
              type: string;
              delta?: { type: string; text?: string };
              message?: { stop_reason?: string; usage?: { input_tokens: number; output_tokens: number } };
              usage?: { input_tokens: number; output_tokens: number };
            };

            // Text delta
            if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta") {
              const text = parsed.delta.text ?? "";
              fullContent += text;
              onDelta(text, fullContent);
            }

            // Stop reason
            if (parsed.type === "message_delta" && parsed.message?.stop_reason) {
              stopReason = parsed.message.stop_reason;
            }

            // Token usage
            if (parsed.usage) {
              inputTokens = parsed.usage.input_tokens;
              outputTokens = parsed.usage.output_tokens;
            }
            if (parsed.message?.usage) {
              inputTokens = parsed.message.usage.input_tokens;
              outputTokens = parsed.message.usage.output_tokens;
            }
          } catch {
            // Skip malformed SSE lines
          }
        }
      }
    }

    return { content: fullContent, stopReason, inputTokens, outputTokens };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Extract plain text from an Anthropic response's content blocks.
 * Returns an empty string if the response contains only tool_use blocks.
 */
export function extractTextContent(response: AnthropicResponse): string {
  return response.content
    .filter((block): block is AnthropicContentBlock & { type: "text"; text: string } =>
      block.type === "text" && typeof block.text === "string"
    )
    .map((block) => block.text)
    .join("");
}

/**
 * Extract tool_use blocks from an Anthropic response.
 */
export function extractToolUseBlocks(
  response: AnthropicResponse
): Array<{ id: string; name: string; input: unknown }> {
  return response.content
    .filter((block): block is Required<AnthropicContentBlock> =>
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    )
    .map((block) => ({ id: block.id!, name: block.name!, input: block.input }));
}
