/** Content block from an Anthropic API response */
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

// ─── Anthropic HTTP Client ────────────────────────────────────────────────────

const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2023-06-01";
const MCP_BETA_HEADER = "mcp-client-2025-04-04";

export async function anthropicRequest(
  apiKey: string,
  model: string,
  messages: AnthropicMessage[],
  options: AnthropicRequestOptions = {}
): Promise<AnthropicResponse> {
  const { system, maxTokens = 1024, temperature, tools, mcpServers, timeout = 60000, headers: extraHeaders = {} } = options;
  const body: Record<string, unknown> = { model, max_tokens: maxTokens, messages };
  if (system) body.system = system;
  if (temperature !== undefined) body.temperature = temperature;
  if (tools && tools.length > 0) body.tools = tools;
  if (mcpServers && mcpServers.length > 0) body.mcp_servers = mcpServers;
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION, ...extraHeaders };
  if (mcpServers && mcpServers.length > 0) headers["anthropic-beta"] = MCP_BETA_HEADER;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`${ANTHROPIC_BASE_URL}/messages`, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    if (!response.ok) { const errorText = await response.text().catch(() => ""); throw new Error(`Anthropic API error ${response.status}: ${errorText}`); }
    return (await response.json()) as AnthropicResponse;
  } finally { clearTimeout(timeoutId); }
}

export function extractTextContent(response: AnthropicResponse): string {
  return response.content
    .filter((block): block is AnthropicContentBlock & { type: "text"; text: string } => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text).join("");
}
