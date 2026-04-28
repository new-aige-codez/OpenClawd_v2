// ─── Hermes Terminal Routes ────────────────────────────────────────────────────
// SSE-based PTY terminal for hermes-workspace's Terminal panel.
// Requires node-pty (native module — must be compiled on the target OS).
// Falls back gracefully with a 503 if node-pty is unavailable.
//
// Routes:
//   POST /api/terminal-stream  — spawn PTY, stream output as SSE
//   POST /api/terminal-input   — send keystrokes to a running session
//   POST /api/terminal-resize  — resize terminal dimensions
//   POST /api/terminal-close   — kill a terminal session

import type { IncomingMessage, ServerResponse } from "http";
import { randomUUID } from "crypto";
import { isHermesModeEnabled } from "./settings.js";

// Lazy-load node-pty so the server still starts if it's not compiled yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pty: any = null;
try {
  // Dynamic import to avoid crashing on missing native module at startup
  // @ts-expect-error — node-pty is optional; install + rebuild on target OS before use
  const m = await import("node-pty").catch(() => null);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any
  pty = (m as any)?.default ?? m ?? null;
} catch { /* node-pty not available */ }

interface PtySession {
  id: string;
  process: {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
    onData(cb: (data: string) => void): void;
    onExit(cb: (e: { exitCode: number; signal?: number }) => void): void;
  };
  res: ServerResponse | null;
}

const sessions = new Map<string, PtySession>();

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(data));
}

function sseWrite(res: ServerResponse, event: string, data: unknown): void {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`event: ${event}\ndata: ${payload}\n\n`);
}

export async function handleTerminalStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) { json(res, { error: "Hermes Mode is disabled" }, 503); return; }
  if (!pty) {
    json(res, { error: "node-pty is not available. Run: npm install node-pty && npm rebuild node-pty" }, 503);
    return;
  }

  let body: string;
  try { body = await readBody(req); } catch { json(res, { error: "Failed to read body" }, 400); return; }
  let opts: { cwd?: string; cols?: number; rows?: number; command?: string[] } = {};
  try { if (body.trim()) opts = JSON.parse(body) as typeof opts; } catch { /* defaults */ }

  const sessionId = randomUUID();
  const shell = opts.command?.[0] ?? (process.platform === "win32" ? "cmd.exe" : process.env.SHELL ?? "bash");
  const shellArgs = opts.command?.slice(1) ?? [];
  const cols = opts.cols ?? 80;
  const rows = opts.rows ?? 24;
  const cwd = opts.cwd ?? process.env.HOME ?? process.cwd();

  // Start SSE stream
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });

  // Send session ID first
  sseWrite(res, "session", { sessionId });

  let proc: PtySession["process"];
  try {
    proc = pty.spawn(shell, shellArgs, { name: "xterm-256color", cols, rows, cwd, env: process.env }) as PtySession["process"];
  } catch (e) {
    sseWrite(res, "exit", { code: 1, signal: null, error: (e as Error).message });
    res.end();
    return;
  }

  const session: PtySession = { id: sessionId, process: proc, res };
  sessions.set(sessionId, session);

  proc.onData((data: string) => {
    if (!res.writableEnded) sseWrite(res, "data", { data });
  });

  proc.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
    if (!res.writableEnded) {
      sseWrite(res, "exit", { code: exitCode, signal: signal ?? null });
      res.end();
    }
    sessions.delete(sessionId);
  });

  // Keep-alive pings every 8s
  const pingInterval = setInterval(() => {
    if (res.writableEnded) { clearInterval(pingInterval); return; }
    sseWrite(res, "ping", { t: Date.now() });
  }, 8000);

  req.on("close", () => {
    clearInterval(pingInterval);
    sessions.delete(sessionId);
    try { proc.kill(); } catch { /* already gone */ }
  });
}

export async function handleTerminalInput(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) { json(res, { error: "Hermes Mode is disabled" }, 503); return; }
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { sessionId?: string; data?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.sessionId || data.data === undefined) return json(res, { error: "sessionId and data are required" }, 400);
  const s = sessions.get(data.sessionId);
  if (!s) return json(res, { error: "Session not found" }, 404);
  s.process.write(data.data);
  json(res, { ok: true });
}

export async function handleTerminalResize(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) { json(res, { error: "Hermes Mode is disabled" }, 503); return; }
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { sessionId?: string; cols?: number; rows?: number };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.sessionId) return json(res, { error: "sessionId is required" }, 400);
  const s = sessions.get(data.sessionId);
  if (!s) return json(res, { error: "Session not found" }, 404);
  s.process.resize(data.cols ?? 80, data.rows ?? 24);
  json(res, { ok: true });
}

export async function handleTerminalClose(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) { json(res, { error: "Hermes Mode is disabled" }, 503); return; }
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { sessionId?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.sessionId) return json(res, { error: "sessionId is required" }, 400);
  const s = sessions.get(data.sessionId);
  if (s) {
    try { s.process.kill(); } catch { /* already gone */ }
    sessions.delete(data.sessionId);
  }
  json(res, { ok: true });
}
