// ─── ClaudeClaw OS: Dashboard Server ─────────────────────────────────────────
// HTTP server on port 3141 with token-based auth, JSON API endpoints,
// and Server-Sent Events for real-time updates.

import { createServer, type IncomingMessage, type ServerResponse } from "http";
import { getMemoryStore } from "./memory/index.js";
import { getSecurityManager } from "./security.js";
import { getMissionQueue } from "./mission.js";
import { getDashboardHTML } from "./dashboard-html.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DashboardConfig {
  port: number;
  token: string;
  enabled: boolean;
}

type RouteHandler = (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => Promise<void>;

// ─── SSE Client Management ───────────────────────────────────────────────────

const sseClients = new Set<ServerResponse>();

/** Send an SSE event to all connected clients */
export function broadcastSSE(type: string, data?: Record<string, unknown>): void {
  const payload = JSON.stringify({ type, ...data, timestamp: new Date().toISOString() });
  const msg = `data: ${payload}\n\n`;

  for (const client of sseClients) {
    try {
      client.write(msg);
    } catch {
      sseClients.delete(client);
    }
  }
}

// ─── External data providers (set by server.ts) ─────────────────────────────

interface DashboardProviders {
  getBudgetStats: () => { dailySpend: number; dailyLimit: number; remaining: number; requests: number; level: string };
  getQueueDepth: () => number;
  isGeminiActive: () => boolean;
  isLocked: () => boolean;
}

let providers: DashboardProviders | null = null;

export function setDashboardProviders(p: DashboardProviders): void {
  providers = p;
}

// ─── Auth Middleware ──────────────────────────────────────────────────────────

function authenticate(req: IncomingMessage, query: URLSearchParams, token: string): boolean {
  // Check Authorization header
  const authHeader = req.headers.authorization;
  if (authHeader === `Bearer ${token}`) return true;

  // Check query param (for SSE which can't set headers)
  if (query.get("token") === token) return true;

  return false;
}

function sendJson(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

function sendError(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, { error: message }, status);
}

// ─── Route Handlers ──────────────────────────────────────────────────────────

const routes: Record<string, RouteHandler> = {
  // System overview
  "/api/dashboard/system": async (_req, res) => {
    const uptime = process.uptime();
    const mem = process.memoryUsage();
    sendJson(res, {
      uptime: uptime > 3600
        ? `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`
        : `${Math.floor(uptime / 60)}m ${Math.floor(uptime % 60)}s`,
      uptimeSeconds: uptime,
      memoryUsage: `${Math.round(mem.rss / 1024 / 1024)}MB`,
      heapUsed: `${Math.round(mem.heapUsed / 1024 / 1024)}MB`,
      nodeVersion: process.version,
      geminiActive: providers?.isGeminiActive() ?? false,
      locked: providers?.isLocked() ?? false,
      queueDepth: providers?.getQueueDepth() ?? 0,
      pid: process.pid,
    });
  },

  // Budget stats
  "/api/dashboard/budget": async (_req, res) => {
    const stats = providers?.getBudgetStats() ?? {
      dailySpend: 0, dailyLimit: 0, remaining: 0, requests: 0, level: "ok",
    };
    sendJson(res, stats);
  },

  // Memory stats
  "/api/dashboard/memory": async (_req, res) => {
    try {
      const store = getMemoryStore();
      sendJson(res, store.getStats());
    } catch {
      sendJson(res, { totalCount: 0, pinnedCount: 0, avgImportance: 0, embeddingModels: {} });
    }
  },

  // Memory timeline (recent)
  "/api/dashboard/memory/timeline": async (_req, res) => {
    try {
      const store = getMemoryStore();
      const memories = store.listMemories({ limit: 30 });
      sendJson(res, {
        memories: memories.map((m) => ({
          id: m.id,
          content: m.content.slice(0, 120),
          source: m.source,
          importance: m.importance,
          salience: m.salience,
          pinned: m.pinned,
          createdAt: m.createdAt,
          tags: m.tags,
        })),
      });
    } catch {
      sendJson(res, { memories: [] });
    }
  },

  // Memory search
  "/api/dashboard/memory/search": async (_req, res, query) => {
    const q = query.get("q") ?? "";
    if (!q) {
      sendJson(res, { results: [] });
      return;
    }
    try {
      const store = getMemoryStore();
      const results = await store.search(q, { limit: 20 });
      sendJson(res, {
        results: results.map((m) => ({
          id: m.id,
          content: m.content.slice(0, 120),
          source: m.source,
          importance: m.importance,
          similarity: m.similarity,
          createdAt: m.createdAt,
          tags: m.tags,
        })),
      });
    } catch {
      sendJson(res, { results: [] });
    }
  },

  // Security / audit stats
  "/api/dashboard/security": async (_req, res) => {
    const sec = getSecurityManager();
    if (!sec) {
      sendJson(res, { total: 0, last24h: 0, byAction: {}, lastFailedAuth: null });
      return;
    }
    sendJson(res, sec.getAuditStats());
  },

  // Audit log entries
  "/api/dashboard/audit": async (_req, res, query) => {
    const sec = getSecurityManager();
    if (!sec) {
      sendJson(res, { entries: [] });
      return;
    }
    const limit = parseInt(query.get("limit") ?? "30", 10);
    const entries = sec.getAuditLog({ limit });
    sendJson(res, { entries });
  },

  // Mission task list
  "/api/dashboard/tasks": async (_req, res, query) => {
    try {
      const queue = getMissionQueue();
      const status = query.get("status") as any;
      const tasks = queue.list({ status, limit: 50 });
      const stats = queue.getStats();
      sendJson(res, { tasks, stats });
    } catch {
      sendJson(res, { tasks: [], stats: {} });
    }
  },

  // War Room status + management
  "/api/dashboard/warroom": async (_req, res) => {
    try {
      const { getWarRoomManager } = await import("./warroom/index.js");
      const warRoom = getWarRoomManager();
      if (!warRoom) {
        sendJson(res, { enabled: false });
        return;
      }
      const session = warRoom.getSession();
      const pinState = warRoom.getPinState();
      const personas = warRoom.getPersonas().map((p) => ({
        id: p.id, title: p.title, name: p.name, expertise: p.expertise,
      }));
      const pipecatHealthy = await warRoom.checkPipecatHealth();
      sendJson(res, {
        enabled: true,
        session,
        pinState,
        personas,
        pipecatHealthy,
      });
    } catch {
      sendJson(res, { enabled: false });
    }
  },

  // War Room HTML UI
  "/api/dashboard/warroom/ui": async (_req, res) => {
    try {
      const { getWarRoomHTML } = await import("./warroom-html.js");
      const token = providers?.getBudgetStats ? "embedded" : "";
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(getWarRoomHTML(token, "ws://localhost:8765"));
    } catch {
      res.writeHead(500);
      res.end("War Room UI not available");
    }
  },

  // SSE event stream
  "/api/dashboard/events": async (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);

    sseClients.add(res);

    // Keep-alive ping every 30s
    const pingInterval = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {
        clearInterval(pingInterval);
        sseClients.delete(res);
      }
    }, 30_000);

    req.on("close", () => {
      clearInterval(pingInterval);
      sseClients.delete(res);
    });
  },
};

// ─── Dashboard Server ────────────────────────────────────────────────────────

export function startDashboard(config: DashboardConfig): ReturnType<typeof createServer> {
  if (!config.enabled) {
    console.log("[dashboard] Disabled");
    return createServer();
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = url.pathname;
    const query = url.searchParams;

    // CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    // Serve dashboard HTML at root (no auth needed — token is embedded)
    if (pathname === "/" || pathname === "/dashboard") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(getDashboardHTML(config.token));
      return;
    }

    // Auth check for API routes
    if (pathname.startsWith("/api/")) {
      if (!authenticate(req, query, config.token)) {
        sendError(res, "Unauthorized", 401);
        return;
      }

      const handler = routes[pathname];
      if (handler) {
        try {
          await handler(req, res, query);
        } catch (err) {
          sendError(res, err instanceof Error ? err.message : "Internal error", 500);
        }
        return;
      }
    }

    sendError(res, "Not found", 404);
  });

  server.listen(config.port, () => {
    console.log(`[dashboard] Listening on port ${config.port}`);
  });

  return server;
}
