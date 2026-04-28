// ─── In-Memory Session Store + Dynamic Route Handler ─────────────────────────
// Handles /api/sessions/* paths with dynamic IDs for hermes-workspace
// Enhanced mode compatibility. Sessions are in-memory only (reset on restart).

import type { IncomingMessage, ServerResponse } from "http";
import type { OpenAIChatRequest } from "./openai-adapter.js";
import type { ChatOptions } from "../types.js";
import { streamChatCompletion, streamChatHermesNative, chatCompletion, toInternalMessages } from "./openai-adapter.js";
import { getProviderRegistry } from "../providers/registry.js";
import { randomUUID } from "crypto";

export interface HermesSession {
  id: string;
  // key is the hermes-workspace-visible identifier (defaults to id, overridden by Conductor)
  key: string;
  title: string | null;
  model: string | null;
  source: string | null;
  status: string | null;
  started_at: number;
  ended_at: number | null;
  last_active: number | null;
  message_count: number;
  preview: string | null;
}

export interface HermesMessage {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  content: string | null;
  timestamp: number;
}

const sessionStore = new Map<string, HermesSession>();
const messageStore = new Map<string, HermesMessage[]>();
let messageIdCounter = 0;

// ─── Chat request diagnostic log (last 20) ────────────────────────────────────
interface ChatRequestLogEntry {
  ts: string;
  sessionId: string;
  format: "hermes" | "openai" | "unknown";
  model: string;
  messageCount: number;
  error?: string;
}
const chatRequestLog: ChatRequestLogEntry[] = [];

export function getChatRequestLog(): ChatRequestLogEntry[] {
  return chatRequestLog;
}

function logChatRequest(entry: ChatRequestLogEntry): void {
  chatRequestLog.push(entry);
  if (chatRequestLog.length > 20) chatRequestLog.shift();
  console.log(`[hermes:chat] session=${entry.sessionId} format=${entry.format} model=${entry.model} msgs=${entry.messageCount}${entry.error ? ` error=${entry.error}` : ""}`);
}

export function listSessions(): HermesSession[] {
  return Array.from(sessionStore.values()).sort(
    (a, b) => (b.last_active ?? b.started_at) - (a.last_active ?? a.started_at)
  );
}

function createSession(opts: { model?: string; title?: string; source?: string; key?: string }): HermesSession {
  const id = randomUUID();
  const session: HermesSession = {
    id,
    key: opts.key ?? id,
    title: opts.title ?? null,
    model: opts.model ?? null,
    source: opts.source ?? "hermes-workspace",
    status: "active",
    started_at: Math.floor(Date.now() / 1000),
    ended_at: null,
    last_active: Math.floor(Date.now() / 1000),
    message_count: 0,
    preview: null,
  };
  sessionStore.set(session.id, session);
  return session;
}

/** Create a session with an explicit conductor-style key (e.g. "cron_abc_pending"). */
export function createSessionWithKey(key: string, opts: { model?: string; title?: string; source?: string } = {}): HermesSession {
  return createSession({ ...opts, key, source: opts.source ?? "conductor" });
}

/** Update a session's status and preview by key. */
export function updateSessionByKey(key: string, patch: { status?: string; preview?: string; ended_at?: number }): boolean {
  for (const s of sessionStore.values()) {
    if (s.key === key) {
      if (patch.status !== undefined) s.status = patch.status;
      if (patch.preview !== undefined) s.preview = patch.preview;
      if (patch.ended_at !== undefined) s.ended_at = patch.ended_at;
      s.last_active = Math.floor(Date.now() / 1000);
      return true;
    }
  }
  return false;
}

/** Delete all sessions whose key starts with the given prefix. */
export function deleteSessionsByKeyPrefix(prefix: string): number {
  let count = 0;
  for (const [id, s] of sessionStore.entries()) {
    if (s.key.startsWith(prefix)) {
      sessionStore.delete(id);
      count++;
    }
  }
  return count;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    Allow: allow,
  });
  res.end(JSON.stringify({ error: { message: "Method Not Allowed", type: "invalid_request_error", code: null, param: null } }));
}

/**
 * Handle dynamic /api/sessions/* routes.
 * Returns true if the path was handled (caller should return), false otherwise.
 */
export async function getPrefixHandler(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  _query: URLSearchParams
): Promise<boolean> {
  if (!pathname.startsWith("/api/sessions")) return false;

  // POST /api/sessions — create session
  if (pathname === "/api/sessions" && method === "POST") {
    let opts: { model?: string; title?: string; source?: string } = {};
    try {
      const body = await readBody(req);
      if (body.trim()) opts = JSON.parse(body) as typeof opts;
    } catch { /* ignore parse errors */ }
    const session = createSession(opts);
    json(res, { session }, 201);
    return true;
  }

  // GET /api/sessions/search
  if (pathname === "/api/sessions/search") {
    json(res, { sessions: [] });
    return true;
  }

  // /api/sessions/{id}[/...]
  const parts = pathname.split("/").filter(Boolean); // ["api","sessions","{id}",...]
  if (parts.length < 3) return false;

  const sessionId = parts[2];
  const sub = parts.slice(3).join("/"); // "chat/stream", "messages", etc.

  // /api/sessions/{id}/messages
  if (sub === "messages") {
    if (method === "GET") {
      const msgs = messageStore.get(sessionId) ?? [];
      json(res, { items: msgs, total: msgs.length });
      return true;
    }
    methodNotAllowed(res, "GET");
    return true;
  }

  // /api/sessions/{id}/chat/stream
  if (sub === "chat/stream" || sub === "chat") {
    if (method === "GET") {
      methodNotAllowed(res, "POST");
      return true;
    }
    if (method === "POST") {
      let body: string;
      try { body = await readBody(req); } catch {
        console.error(`[hermes:chat] failed to read body session=${sessionId}`);
        json(res, { error: "Failed to read body" }, 400);
        return true;
      }

      let raw: Record<string, unknown>;
      try { raw = JSON.parse(body) as Record<string, unknown>; } catch {
        const err = `invalid JSON (first 200 chars): ${body.slice(0, 200)}`;
        logChatRequest({ ts: new Date().toISOString(), sessionId, format: "unknown", model: "?", messageCount: 0, error: err });
        json(res, { error: "Invalid JSON" }, 400);
        return true;
      }

      const model = (typeof raw.model === "string" && raw.model.trim())
        ? raw.model.trim()
        : (process.env.DEFAULT_MODEL ?? "claude-sonnet-4-6");

      // Accept Hermes format { message, model?, system_message? }
      // OR OpenAI format { messages: [...], model }
      let internalMessages: { role: "user" | "assistant"; content: string }[] = [];
      let systemContent: string | undefined;
      let format: "hermes" | "openai" = "hermes";

      if (typeof raw.message === "string") {
        format = "hermes";
        systemContent = typeof raw.system_message === "string" ? raw.system_message : undefined;
        // Prepend stored conversation history for multi-turn support
        const history = (messageStore.get(sessionId) ?? []).map(m => ({
          role: m.role,
          content: m.content ?? "",
        }));
        internalMessages = [...history, { role: "user", content: raw.message }];
      } else if (Array.isArray(raw.messages)) {
        format = "openai";
        const parsed = toInternalMessages({ messages: raw.messages as OpenAIChatRequest["messages"], model });
        internalMessages = parsed.messages as typeof internalMessages;
        systemContent = parsed.options.system;
      } else {
        const err = `no message or messages field. body keys: ${Object.keys(raw).join(",")}`;
        logChatRequest({ ts: new Date().toISOString(), sessionId, format: "unknown", model, messageCount: 0, error: err });
        json(res, { error: "message or messages is required" }, 400);
        return true;
      }

      logChatRequest({ ts: new Date().toISOString(), sessionId, format, model, messageCount: internalMessages.length });

      // Update session metadata
      const session = sessionStore.get(sessionId);
      if (session) {
        session.last_active = Math.floor(Date.now() / 1000);
        session.message_count += 1;
        if (!session.model) session.model = model;
      }

      const registry = getProviderRegistry();

      if (format === "hermes" || sub === "chat/stream") {
        // Store user message before streaming
        const userText = format === "hermes" ? (raw.message as string) : (internalMessages.findLast(m => m.role === "user")?.content ?? "");
        const userMsg: HermesMessage = {
          id: ++messageIdCounter,
          session_id: sessionId,
          role: "user",
          content: userText,
          timestamp: Math.floor(Date.now() / 1000),
        };
        if (!messageStore.has(sessionId)) messageStore.set(sessionId, []);
        messageStore.get(sessionId)!.push(userMsg);
        if (session) {
          session.preview = userText.slice(0, 100);
        }

        // Stream with Hermes-native SSE events
        const DEFAULT_SYSTEM = process.env.HERMES_SYSTEM_PROMPT
          ?? "You are a helpful AI assistant. Answer questions directly and concisely.";
        const chatOptions: ChatOptions = systemContent
          ? { system: systemContent }
          : { system: DEFAULT_SYSTEM };
        const fullContent = await streamChatHermesNative(
          res,
          sessionId,
          internalMessages,
          registry,
          chatOptions
        );

        // Store assistant reply
        if (fullContent) {
          const assistantMsg: HermesMessage = {
            id: ++messageIdCounter,
            session_id: sessionId,
            role: "assistant",
            content: fullContent,
            timestamp: Math.floor(Date.now() / 1000),
          };
          messageStore.get(sessionId)!.push(assistantMsg);
          if (session) session.preview = fullContent.slice(0, 100);
        }
      } else {
        // OpenAI format non-streaming path
        const chatReq: OpenAIChatRequest = { messages: raw.messages as OpenAIChatRequest["messages"], model };
        await chatCompletion(res, chatReq, registry);
      }
      return true;
    }
    methodNotAllowed(res, "POST");
    return true;
  }

  // /api/sessions/{id} — GET, PATCH, DELETE
  if (sub === "") {
    const session = sessionStore.get(sessionId);

    if (method === "GET") {
      if (!session) {
        json(res, { error: "Session not found" }, 404);
      } else {
        json(res, { session });
      }
      return true;
    }

    if (method === "PATCH") {
      let patch: { title?: string; model?: string } = {};
      try {
        const body = await readBody(req);
        if (body.trim()) patch = JSON.parse(body) as typeof patch;
      } catch { /* ignore */ }
      if (!session) {
        json(res, { error: "Session not found" }, 404);
      } else {
        if (patch.title !== undefined) session.title = patch.title;
        if (patch.model !== undefined) session.model = patch.model;
        json(res, { session });
      }
      return true;
    }

    if (method === "DELETE") {
      sessionStore.delete(sessionId);
      json(res, { ok: true });
      return true;
    }
  }

  return false;
}
