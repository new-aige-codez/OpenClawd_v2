// ─── OpenAI-Compatible Adapter ────────────────────────────────────────────────
// Translates between the OpenAI chat completions format and OpenClawd's internal
// ChatMessage[] + ChatOptions types. Formats streaming responses as OpenAI SSE.

import type { ServerResponse } from "http";
import type { ChatMessage, ChatOptions } from "../types.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { randomUUID } from "crypto";

// ─── OpenAI wire types ────────────────────────────────────────────────────────

export interface OpenAIChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OpenAIChatRequest {
  model: string;
  messages: OpenAIChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stop?: string | string[];
}

export interface OpenAIChatCompletion {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string };
    finish_reason: "stop" | "length" | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface OpenAIChatChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: { role?: string; content?: string };
    finish_reason: "stop" | null;
  }>;
}

// ─── Conversion helpers ───────────────────────────────────────────────────────

export function toInternalMessages(req: OpenAIChatRequest): {
  messages: ChatMessage[];
  options: ChatOptions;
} {
  const messages: ChatMessage[] = [];
  let system: string | undefined;

  for (const m of req.messages) {
    if (m.role === "system") {
      system = m.content;
    } else {
      messages.push({ role: m.role as "user" | "assistant", content: m.content });
    }
  }

  const options: ChatOptions = {};
  if (system) options.system = system;
  if (req.temperature !== undefined) options.temperature = req.temperature;
  if (req.max_tokens !== undefined) options.maxTokens = req.max_tokens;
  if (req.top_p !== undefined) options.topP = req.top_p;
  if (req.stop !== undefined) options.stop = typeof req.stop === "string" ? [req.stop] : req.stop;

  return { messages, options };
}

export function buildCompletion(
  id: string,
  model: string,
  content: string,
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
): OpenAIChatCompletion {
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: usage
      ? {
          prompt_tokens: usage.promptTokens ?? 0,
          completion_tokens: usage.completionTokens ?? 0,
          total_tokens: usage.totalTokens ?? 0,
        }
      : undefined,
  };
}

export function buildChunk(
  id: string,
  model: string,
  delta: { role?: string; content?: string },
  finishReason: "stop" | null = null
): OpenAIChatChunk {
  return {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

// ─── Response writers ─────────────────────────────────────────────────────────

function writeSse(res: ServerResponse, data: string): void {
  res.write(`data: ${data}\n\n`);
}

/** Stream a chat completion in OpenAI SSE format. Handles all writes + res.end(). */
export async function streamChatCompletion(
  res: ServerResponse,
  req: OpenAIChatRequest,
  registry: ProviderRegistry
): Promise<void> {
  const id = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const { messages, options } = toInternalMessages(req);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });

  // First chunk: role assignment
  writeSse(res, JSON.stringify(buildChunk(id, req.model, { role: "assistant" })));

  try {
    await registry.chatStream(
      messages,
      (chunk) => {
        if (chunk.content) {
          writeSse(res, JSON.stringify(buildChunk(id, req.model, { content: chunk.content })));
        }
        if (chunk.done) {
          writeSse(res, JSON.stringify(buildChunk(id, req.model, {}, "stop")));
          writeSse(res, "[DONE]");
        }
      },
      options
    );
  } catch (err) {
    writeSse(
      res,
      JSON.stringify({
        error: { message: (err as Error).message ?? "Inference error", type: "server_error" },
      })
    );
    writeSse(res, "[DONE]");
  }

  res.end();
}

// ─── Hermes-native SSE streaming ──────────────────────────────────────────────

function writeHermesEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Stream a chat completion using Hermes-native SSE events.
 * hermes-workspace (enhanced mode) parses these named events:
 *   run.started, assistant.delta, assistant.completed, run.completed
 * Returns the full assembled response content string.
 */
export async function streamChatHermesNative(
  res: ServerResponse,
  sessionId: string,
  messages: ChatMessage[],
  registry: ProviderRegistry,
  options: ChatOptions = {}
): Promise<string> {
  const runId = randomUUID();
  const userMessage = [...messages].reverse().find(m => m.role === "user");

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });

  writeHermesEvent(res, "run.started", {
    run_id: runId,
    session_id: sessionId,
    user_message: userMessage
      ? { id: Date.now(), role: "user", content: userMessage.content }
      : null,
  });

  let fullContent = "";
  try {
    await registry.chatStream(
      messages,
      (chunk) => {
        if (chunk.content) {
          fullContent += chunk.content;
          writeHermesEvent(res, "assistant.delta", {
            delta: chunk.content,
            session_id: sessionId,
            run_id: runId,
          });
        }
      },
      options
    );
  } catch (err) {
    const msg = (err as Error).message ?? "Inference error";
    console.error(`[hermes] streamChatHermesNative error session=${sessionId}:`, msg);
    writeHermesEvent(res, "error", { message: msg, session_id: sessionId, run_id: runId });
    res.end();
    return fullContent;
  }

  writeHermesEvent(res, "assistant.completed", {
    content: fullContent,
    session_id: sessionId,
    run_id: runId,
  });
  writeHermesEvent(res, "run.completed", { session_id: sessionId, run_id: runId });
  res.end();
  return fullContent;
}

/** Return a non-streaming chat completion as JSON. Handles all writes + res.end(). */
export async function chatCompletion(
  res: ServerResponse,
  req: OpenAIChatRequest,
  registry: ProviderRegistry
): Promise<void> {
  const id = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const { messages, options } = toInternalMessages(req);

  try {
    const result = await registry.chat(messages, options);
    const completion = buildCompletion(id, req.model, result.content, result.usage);
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify(completion));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(
      JSON.stringify({
        error: { message: (err as Error).message ?? "Inference error", type: "server_error" },
      })
    );
  }
}
