// ─── ClaudeClaw OS: Dashboard Server ─────────────────────────────────────────
// HTTP server on port 3141 with token-based auth, JSON API endpoints,
// and Server-Sent Events for real-time updates.

import { createServer, type IncomingMessage, type ServerResponse } from "http";
import { getMemoryStore } from "./memory/index.js";
import { getSecurityManager } from "./security.js";
import { getMissionQueue, type TaskPriority } from "./mission.js";
import { getAgentManager } from "./agents/manager.js";
import { getDefaultScheduler } from "./cron/scheduler.js";
import { getUsageTracker } from "./usage/tracker.js";
import { getDashboardHTML, getDashboardJS } from "./dashboard-html.js";
import { getOllamaHealth } from "./providers/ollama-health.js";
import { flags } from "./feature-flags.js";
import { registerHermesRoutes } from "./hermes/routes.js";
import { getPrefixHandler } from "./hermes/session-routes.js";
import { getHermesTasksPrefixHandler } from "./hermes/hermes-tasks.js";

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

/** Pending POST registrations made before postRoutes is initialised (should not happen in practice). */
const pendingPostRoutes: Array<[string, (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => Promise<void>]> = [];

/** Register a custom POST handler into the dashboard server's route map at runtime. */
export function registerPostRoute(
  path: string,
  handler: (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => Promise<void>
): void {
  // postRoutes is module-level and initialised synchronously; pendingPostRoutes
  // is only consumed after module load, so this is always safe.
  pendingPostRoutes.push([path, handler]);
}

// ─── Auth Middleware ──────────────────────────────────────────────────────────

function authenticate(req: IncomingMessage, query: URLSearchParams, token: string): boolean {
  const authHeader = req.headers.authorization;
  const queryToken = query.get("token");

  // Accept dashboard token
  if (token && (authHeader === `Bearer ${token}` || queryToken === token)) return true;

  // Accept HERMES_API_TOKEN when set (allows hermes-workspace clients)
  const hermesToken = process.env.HERMES_API_TOKEN;
  if (hermesToken && (authHeader === `Bearer ${hermesToken}` || queryToken === hermesToken)) return true;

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

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

type PostHandler = (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => Promise<void>;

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

  // Cron job list
  "/api/dashboard/cron": async (_req, res) => {
    try {
      const scheduler = getDefaultScheduler();
      const jobs = scheduler.getAllJobs().map((j) => ({
        name: j.name,
        schedule: j.schedule,
        enabled: j.enabled,
        description: j.description,
        tags: j.tags,
        runCount: j.state.runCount,
        lastRun: j.state.lastRun?.toISOString() ?? null,
        nextRun: j.state.nextRun?.toISOString() ?? null,
      }));
      sendJson(res, { jobs });
    } catch {
      sendJson(res, { jobs: [] });
    }
  },

  // Agent health / roster
  "/api/dashboard/agents": async (_req, res) => {
    try {
      const mgr = getAgentManager();
      const agents = Array.from(
        (mgr as any).agents?.values?.() ?? []
      ).map((runtime: any) => ({
        id: runtime.config.id,
        name: runtime.config.name,
        status: runtime.config.status,
        personality: runtime.config.personality,
        model: runtime.config.model,
        lastActivity: runtime.lastActivity,
        sessionCount: runtime.sessions?.size ?? 0,
        messageCount: runtime.messageHistory?.length ?? 0,
        tokenUsage: runtime.tokenUsage,
      }));
      sendJson(res, { agents });
    } catch {
      sendJson(res, { agents: [] });
    }
  },

  // Hive mind cross-agent feed
  "/api/dashboard/hive": async (_req, res, query) => {
    try {
      const limit = parseInt(query.get("limit") ?? "50", 10);
      const store = getMemoryStore();
      const entries = store.getHiveActivity(limit);
      sendJson(res, { entries });
    } catch {
      sendJson(res, { entries: [] });
    }
  },

  // Token usage history (last 7 days for line chart + current month for bar chart)
  "/api/dashboard/tokens": async (_req, res) => {
    try {
      const tracker = getUsageTracker();
      const today = new Date();
      const days: Array<{ date: string; tokens: number; cost: number; requests: number }> = [];

      for (let i = 6; i >= 0; i--) {
        const d = new Date(today);
        d.setUTCDate(d.getUTCDate() - i);
        const date = d.toISOString().slice(0, 10);
        const usage = await tracker.getDayUsage(date);
        days.push({ date, tokens: usage.totalTokens, cost: usage.totalCostUsd, requests: usage.requestCount });
      }

      const yearMonth = today.toISOString().slice(0, 7);
      const monthly = await tracker.getMonthUsage(yearMonth);
      const byModel = monthly.byModel;

      sendJson(res, { days, byModel, monthly: { tokens: monthly.totalTokens, cost: monthly.totalCostUsd, requests: monthly.requestCount } });
    } catch {
      sendJson(res, { days: [], byModel: {}, monthly: { tokens: 0, cost: 0, requests: 0 } });
    }
  },

  // Conversation history across all agents
  "/api/dashboard/conversation": async (_req, res, query) => {
    try {
      const mgr = getAgentManager();
      const agentId = query.get("agent") ?? undefined;
      const limit = parseInt(query.get("limit") ?? "50", 10);

      if (agentId) {
        const messages = mgr.getAgentHistory(agentId, undefined, limit);
        sendJson(res, { messages });
      } else {
        const allAgents = mgr.getAgents();
        const allMessages = allAgents
          .flatMap((a) => mgr.getAgentHistory(a.id, undefined, 20))
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
          .slice(0, limit);
        sendJson(res, { messages: allMessages });
      }
    } catch {
      sendJson(res, { messages: [] });
    }
  },

  // Ollama health + loaded models
  "/api/dashboard/ollama": async (_req, res) => {
    sendJson(res, getOllamaHealth());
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

// ─── POST Route Handlers (task management) ───────────────────────────────────

const postRoutes: Record<string, PostHandler> = {
  "/api/dashboard/tasks": async (req, res) => {
    const body = await readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { return sendError(res, "Invalid JSON"); }
    const { title, description, priority, assignee } = data as {
      title?: string; description?: string; priority?: string; assignee?: string;
    };
    if (!title) return sendError(res, "title is required");
    const validPriorities = ["critical", "high", "normal", "low"];
    const p = (priority && validPriorities.includes(priority) ? priority : "normal") as TaskPriority;
    const queue = getMissionQueue();
    const task = queue.create({ title, description, priority: p, assignee });
    broadcastSSE("task");
    sendJson(res, { task }, 201);
  },

  "/api/dashboard/tasks/start": async (req, res) => {
    const body = await readBody(req);
    const { id } = JSON.parse(body) as { id?: string };
    if (!id) return sendError(res, "id is required");
    const ok = getMissionQueue().start(id);
    if (ok) broadcastSSE("task");
    sendJson(res, { ok }, ok ? 200 : 404);
  },

  "/api/dashboard/tasks/complete": async (req, res) => {
    const body = await readBody(req);
    const { id, result } = JSON.parse(body) as { id?: string; result?: string };
    if (!id) return sendError(res, "id is required");
    const ok = getMissionQueue().complete(id, result);
    if (ok) broadcastSSE("task");
    sendJson(res, { ok }, ok ? 200 : 404);
  },

  "/api/dashboard/tasks/fail": async (req, res) => {
    const body = await readBody(req);
    const { id, error } = JSON.parse(body) as { id?: string; error?: string };
    if (!id) return sendError(res, "id is required");
    const ok = getMissionQueue().fail(id, error ?? "Manual fail via dashboard");
    if (ok) broadcastSSE("task");
    sendJson(res, { ok }, ok ? 200 : 404);
  },

  "/api/dashboard/tasks/cancel": async (req, res) => {
    const body = await readBody(req);
    const { id } = JSON.parse(body) as { id?: string };
    if (!id) return sendError(res, "id is required");
    const ok = getMissionQueue().cancel(id);
    if (ok) broadcastSSE("task");
    sendJson(res, { ok }, ok ? 200 : 404);
  },

  "/api/dashboard/tasks/assign": async (req, res) => {
    const body = await readBody(req);
    const { id, assignee } = JSON.parse(body) as { id?: string; assignee?: string };
    if (!id || !assignee) return sendError(res, "id and assignee are required");
    const ok = getMissionQueue().assign(id, assignee);
    if (ok) broadcastSSE("task");
    sendJson(res, { ok }, ok ? 200 : 404);
  },
};

// ─── Dashboard Server ────────────────────────────────────────────────────────

export function startDashboard(config: DashboardConfig): ReturnType<typeof createServer> {
  if (!config.enabled) {
    console.log("[dashboard] Disabled");
    return createServer();
  }

  if (flags.HERMES_API) {
    registerHermesRoutes(routes, postRoutes);
  }

  // Drain any routes registered before startDashboard was called (e.g. Slack events)
  for (const [path, handler] of pendingPostRoutes) {
    postRoutes[path] = handler;
  }
  pendingPostRoutes.length = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = url.pathname;
    const query = url.searchParams;

    // CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Max-Age": "86400",
      });
      res.end();
      return;
    }

    // Serve dashboard HTML at root
    if (pathname === "/" || pathname === "/dashboard") {
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
      res.end(getDashboardHTML(config.token));
      return;
    }

    // Serve dashboard JS (same-origin, no CDN, no auth needed)
    if (pathname === "/dashboard.js") {
      res.writeHead(200, { "Content-Type": "application/javascript", "Cache-Control": "no-store" });
      res.end(getDashboardJS());
      return;
    }

    // Auth check for API + Hermes routes
    if (pathname.startsWith("/api/") || pathname.startsWith("/v1/") || pathname === "/health") {
      if (!authenticate(req, query, config.token)) {
        sendError(res, "Unauthorized", 401);
        return;
      }

      if (req.method === "POST") {
        const postHandler = postRoutes[pathname];
        if (postHandler) {
          try {
            await postHandler(req, res, query);
          } catch (err) {
            sendError(res, err instanceof Error ? err.message : "Internal error", 500);
          }
          return;
        }
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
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

      // Dynamic prefix routing for /api/sessions/{id}/* and /api/hermes-tasks/{id} paths
      if (flags.HERMES_API) {
        try {
          const handled =
            await getPrefixHandler(pathname, req.method ?? "GET", req, res, query) ||
            await getHermesTasksPrefixHandler(pathname, req.method ?? "GET", req, res);
          if (handled) return;
        } catch (err) {
          sendError(res, err instanceof Error ? err.message : "Internal error", 500);
          return;
        }
      }
    }

    sendError(res, "Not found", 404);
  });

  // Prevent Chrome fetch-hang due to Node.js keepAlive/Chrome mismatch
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(config.port, () => {
    console.log(`[dashboard] Listening on port ${config.port}`);
  });

  return server;
}
