// ─── GLM Direct API Client ────────────────────────────────────────────────────
// Calls Z.AI's OpenAI-compatible endpoint directly, bypassing the claude -p
// subprocess. This is the only path that supports GLM-native tool calling
// (web_search, web_reader executed on Zhipu's servers).
//
// Endpoint: https://api.z.ai/api/openai/v1/chat/completions
// Protocol: OpenAI Chat Completions API with function calling

import type { GLMTool } from "./native-tools.js";

// ── Types ─────────────────────────────────────────────────────────────────────

export type GLMMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: GLMToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type GLMToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

type GLMUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

type GLMResponse = {
  id: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls?: GLMToolCall[];
    };
    finish_reason: "stop" | "tool_calls" | "length" | string;
  }>;
  usage?: GLMUsage;
};

const DEFAULT_GLM_OPENAI_BASE_URL = "https://api.z.ai/api/openai/v1";
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_MAX_ITERATIONS = 10;
const DEFAULT_TIMEOUT_MS = 120_000;

// ── Core API Call ─────────────────────────────────────────────────────────────

async function glmAPICall(opts: {
  baseUrl: string;
  apiKey: string;
  payload: unknown;
  timeoutMs: number;
}): Promise<GLMResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  try {
    const response = await fetch(`${opts.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify(opts.payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "(empty)");
      throw new Error(`GLM API HTTP ${response.status}: ${body}`);
    }

    return (await response.json()) as GLMResponse;
  } finally {
    clearTimeout(timer);
  }
}

// ── Tool-Use Loop ─────────────────────────────────────────────────────────────

/**
 * Run a multi-turn agentic tool loop against Z.AI's OpenAI-compatible API.
 *
 * Automatically injects GLM native tools (web_search, web_reader) alongside
 * any caller-provided tools. When GLM returns tool_calls, each handler is
 * executed and results are fed back — repeating until finish_reason is "stop".
 *
 * @param opts.apiKey         GLM API key (from claudeRunner.glm.authToken)
 * @param opts.model          Model name (e.g. "glm-4.7")
 * @param opts.messages       Initial conversation messages
 * @param opts.tools          Tool definitions to send (GLM native + caller tools)
 * @param opts.toolHandlers   Handler map for all tools (native pass-throughs + caller handlers)
 * @param opts.openAiBaseUrl  Override base URL (default: https://api.z.ai/api/openai/v1)
 * @param opts.system         Optional system prompt
 * @param opts.maxIterations  Max tool loop iterations (default: 10)
 * @param opts.maxTokens      Max tokens per response (default: 4096)
 * @param opts.timeoutMs      Per-request timeout (default: 120000)
 */
export async function glmRequestWithTools(opts: {
  apiKey: string;
  model: string;
  messages: GLMMessage[];
  tools: GLMTool[];
  toolHandlers: Record<string, (input: unknown) => Promise<string>>;
  openAiBaseUrl?: string;
  system?: string;
  maxIterations?: number;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<{ content: string; tokensUsed: number }> {
  const baseUrl = opts.openAiBaseUrl ?? DEFAULT_GLM_OPENAI_BASE_URL;
  const maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Build initial messages list
  const messages: GLMMessage[] = [];
  if (opts.system) {
    messages.push({ role: "system", content: opts.system });
  }
  messages.push(...opts.messages);

  let totalTokens = 0;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const payload = {
      model: opts.model,
      messages,
      tools: opts.tools.length > 0 ? opts.tools : undefined,
      tool_choice: opts.tools.length > 0 ? "auto" : undefined,
      max_tokens: maxTokens,
    };

    const response = await glmAPICall({ baseUrl, apiKey: opts.apiKey, payload, timeoutMs });

    totalTokens += response.usage?.total_tokens ?? 0;

    const choice = response.choices[0];
    if (!choice) {
      throw new Error("GLM API returned no choices");
    }

    const { message, finish_reason } = choice;

    // Append assistant turn to history
    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: message.tool_calls,
    });

    // If no tool calls, we're done
    if (finish_reason === "stop" || !message.tool_calls?.length) {
      return {
        content: message.content ?? "",
        tokensUsed: totalTokens,
      };
    }

    // Execute tool calls and collect results
    for (const toolCall of message.tool_calls) {
      const { name, arguments: argsStr } = toolCall.function;
      let result: string;

      const handler = opts.toolHandlers[name];
      if (!handler) {
        result = `Error: no handler registered for tool "${name}"`;
      } else {
        try {
          let parsedArgs: unknown;
          try {
            parsedArgs = JSON.parse(argsStr);
          } catch {
            parsedArgs = argsStr;
          }
          result = await handler(parsedArgs);
        } catch (err) {
          result = `Error executing ${name}: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: result,
      });
    }
  }

  throw new Error(`glmRequestWithTools: max iterations (${maxIterations}) reached without stop`);
}

/**
 * Simple one-shot GLM request (no tool loop). Used for routing detection.
 */
export async function glmSimpleRequest(opts: {
  apiKey: string;
  model: string;
  prompt: string;
  system?: string;
  openAiBaseUrl?: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<{ content: string; tokensUsed: number }> {
  return glmRequestWithTools({
    apiKey: opts.apiKey,
    model: opts.model,
    messages: [{ role: "user", content: opts.prompt }],
    tools: [],
    toolHandlers: {},
    openAiBaseUrl: opts.openAiBaseUrl,
    system: opts.system,
    maxTokens: opts.maxTokens,
    timeoutMs: opts.timeoutMs,
  });
}
