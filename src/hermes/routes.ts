// ─── Hermes-Workspace Compatibility Routes ────────────────────────────────────
// Registers OpenAI-compatible /v1/* and Hermes-specific /api/*, /health routes
// on the existing dashboard HTTP server. No second HTTP server is added.
// Called from dashboard.ts when FEATURE_HERMES_API=true.

import type { IncomingMessage, ServerResponse } from "http";
import type { OpenAIChatRequest } from "./openai-adapter.js";
import { streamChatCompletion, chatCompletion } from "./openai-adapter.js";
import { getProviderRegistry } from "../providers/registry.js";
import { getMemoryStore } from "../memory/index.js";
import { getDefaultScheduler } from "../cron/scheduler.js";
import { getOllamaHealth } from "../providers/ollama-health.js";
import { getProceduralSkillCount } from "../skills/procedural.js";
import { parseSkillMd } from "../skills/skill-md-parser.js";
import { readVirtualFile, writeVirtualFile } from "./file-view.js";
import { listSessions, getChatRequestLog } from "./session-routes.js";
import { handleGetSettings, handlePostSettings, isHermesModeEnabled } from "./settings.js";
import { handleConductorSpawn, handleConductorStop } from "./conductor.js";
import { handleProfilesList, handleProfilesCreate, handleProfilesUpdate, handleProfilesDelete } from "./profiles.js";
import { handleHermesTasksList, handleHermesTasksCreate, handleHermesTasksAssignees } from "./hermes-tasks.js";
import { handleFilesGet, handleFilesPost } from "./files.js";
import { handleTerminalStream, handleTerminalInput, handleTerminalResize, handleTerminalClose } from "./terminal.js";

type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams
) => Promise<void>;

type PostHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams
) => Promise<void>;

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

function errJson(res: ServerResponse, message: string, status = 400): void {
  json(res, { error: message }, status);
}

// ─── GET handlers ─────────────────────────────────────────────────────────────

const hermesGetRoutes: Record<string, RouteHandler> = {
  // Hermes-workspace health probe
  "/health": async (_req, res) => {
    const registry = getProviderRegistry();
    const primary = await registry.getPrimaryProvider();
    json(res, {
      status: primary ? "ok" : "degraded",
      provider: primary?.name ?? null,
      ollama: getOllamaHealth(),
      uptime: process.uptime(),
    });
  },

  // OpenAI-compat model list
  "/v1/models": async (_req, res) => {
    const registry = getProviderRegistry();
    const models = await registry.listAllModels();
    const data = models.map((m) => ({
      id: m.id,
      object: "model",
      created: Math.floor(Date.now() / 1000),
      owned_by: "openclawd",
    }));
    json(res, { object: "list", data });
  },

  // Session list — backed by in-memory session store
  // Shape must be { items, total } — that's what hermes-workspace's hermes-api.ts expects
  "/api/sessions": async (_req, res) => {
    const items = listSessions();
    json(res, { items, total: items.length });
  },

  // Probe: GET /v1/chat/completions → 405 so hermes-workspace detects the endpoint as available
  "/v1/chat/completions": async (_req, res) => {
    res.writeHead(405, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      Allow: "POST",
    });
    res.end(JSON.stringify({ error: { message: "Use POST for chat completions.", type: "invalid_request_error", code: null, param: null } }));
  },

  // MCP skills + procedural skills (Phase 4)
  "/api/skills": async (_req, res) => {
    try {
      const store = getMemoryStore();
      const skillRows = store.listMemories({ source: "procedural-skill", limit: 100 });
      const procedural = skillRows.map((m) => {
        const { frontmatter } = parseSkillMd(m.content);
        return {
          id: m.id,
          name: frontmatter.name ?? "Unnamed",
          description: frontmatter.description ?? "",
          tags: frontmatter.tags ?? m.tags ?? [],
          quality: frontmatter.quality ?? m.importance,
          createdAt: m.createdAt,
        };
      });
      json(res, { skills: [], procedural, count: getProceduralSkillCount() });
    } catch {
      json(res, { skills: [], procedural: [], count: 0 });
    }
  },

  // Memory file-view — returns virtual markdown files from SQLite
  "/api/memory": async (_req, res, query) => {
    const path = query.get("path");
    if (!path) {
      // Legacy JSON list fallback
      try {
        const store = getMemoryStore();
        const limit = Math.min(parseInt(query.get("limit") ?? "50", 10), 200);
        const memories = store.listMemories({ limit });
        return json(res, { memories });
      } catch {
        return json(res, { memories: [] });
      }
    }
    try {
      const channelKey = query.get("channelKey") ?? undefined;
      const content = await readVirtualFile(path, channelKey);
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(content);
    } catch (e) {
      errJson(res, (e as Error).message ?? "Not found", 404);
    }
  },

  // Sanitised runtime config (no secrets)
  "/api/config": async (_req, res) => {
    const boolEnv = (k: string) =>
      process.env[k] === "true" || process.env[k] === "1";
    json(res, {
      version: "2.0.0",
      deploymentMode: process.env.DEPLOYMENT_MODE ?? "hybrid",
      features: {
        providerAbstraction: boolEnv("FEATURE_PROVIDER_ABSTRACTION"),
        hermesApi: true,
        proceduralSkills: boolEnv("FEATURE_PROCEDURAL_SKILLS"),
        parallelOrchestration: boolEnv("FEATURE_PARALLEL_ORCHESTRATION"),
        discord: boolEnv("FEATURE_DISCORD"),
        slack: boolEnv("FEATURE_SLACK"),
        userModel: boolEnv("FEATURE_USER_MODEL"),
        sessionCompaction: boolEnv("FEATURE_SESSION_COMPACTION"),
        hermesMode: isHermesModeEnabled(),
      },
    });
  },

  // Cron job list
  "/api/jobs": async (_req, res) => {
    try {
      const scheduler = getDefaultScheduler();
      const jobs = scheduler.getAllJobs().map((j) => ({
        name: j.name,
        schedule: j.schedule,
        enabled: j.enabled,
        description: j.description,
        runCount: j.state.runCount,
        lastRun: j.state.lastRun?.toISOString() ?? null,
        nextRun: j.state.nextRun?.toISOString() ?? null,
      }));
      json(res, { jobs });
    } catch {
      json(res, { jobs: [] });
    }
  },

  // ── hermes-workspace Enhanced Mode aliases ──────────────────────────────

  // /api/hermes-jobs — alias of /api/jobs (workspace panel expects this path)
  "/api/hermes-jobs": async (_req, res) => {
    try {
      const scheduler = getDefaultScheduler();
      const jobs = scheduler.getAllJobs().map((j) => ({
        name: j.name,
        schedule: j.schedule,
        enabled: j.enabled,
        description: j.description,
        runCount: j.state.runCount,
        lastRun: j.state.lastRun?.toISOString() ?? null,
        nextRun: j.state.nextRun?.toISOString() ?? null,
      }));
      json(res, { jobs });
    } catch {
      json(res, { jobs: [] });
    }
  },

  // /api/hermes-config — provider status shape expected by workspace settings panel
  "/api/hermes-config": async (_req, res) => {
    const registry = getProviderRegistry();
    const primary = await registry.getPrimaryProvider().catch(() => null);
    const boolEnv = (k: string) => process.env[k] === "true" || process.env[k] === "1";
    json(res, {
      config: {
        version: "2.0.0",
        deploymentMode: process.env.DEPLOYMENT_MODE ?? "hybrid",
        features: {
          providerAbstraction: boolEnv("FEATURE_PROVIDER_ABSTRACTION"),
          hermesApi: true,
          proceduralSkills: boolEnv("FEATURE_PROCEDURAL_SKILLS"),
          parallelOrchestration: boolEnv("FEATURE_PARALLEL_ORCHESTRATION"),
          discord: boolEnv("FEATURE_DISCORD"),
          slack: boolEnv("FEATURE_SLACK"),
          userModel: boolEnv("FEATURE_USER_MODEL"),
          sessionCompaction: boolEnv("FEATURE_SESSION_COMPACTION"),
          taskDelivery: boolEnv("FEATURE_TASK_DELIVERY"),
          mcpTools: boolEnv("FEATURE_MCP_TOOLS"),
          hermesMode: isHermesModeEnabled(),
        },
      },
      provider_status: {
        active: primary?.name ?? null,
        available: primary !== null,
        ollama: getOllamaHealth(),
      },
      active_provider: primary?.name ?? null,
      active_model: process.env.DEFAULT_MODEL ?? null,
    });
  },

  // /api/memory/list — list available virtual memory files
  "/api/memory/list": async (_req, res) => {
    try {
      const store = getMemoryStore();
      const skillRows = store.listMemories({ source: "procedural-skill", limit: 200 });
      const files = [
        { name: "MEMORY.md", path: "MEMORY.md" },
        { name: "USER.md", path: "USER.md" },
        ...skillRows.map((m) => ({
          name: `SKILLS/${m.id}.md`,
          path: `SKILLS/${m.id}.md`,
        })),
      ];
      json(res, { files });
    } catch {
      json(res, { files: [{ name: "MEMORY.md", path: "MEMORY.md" }] });
    }
  },

  // /api/memory/read?path=X — read a virtual memory file as markdown
  "/api/memory/read": async (_req, res, query) => {
    const path = query.get("path");
    if (!path) return errJson(res, "path is required", 400);
    try {
      const channelKey = query.get("channelKey") ?? undefined;
      const content = await readVirtualFile(path, channelKey);
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(content);
    } catch (e) {
      errJson(res, (e as Error).message ?? "Not found", 404);
    }
  },

  // /api/memory/search?q=X — full-text search across memories
  "/api/memory/search": async (_req, res, query) => {
    const q = query.get("q") ?? "";
    if (!q.trim()) return json(res, { results: [] });
    try {
      const store = getMemoryStore();
      const snippets = await store.search(q, { limit: 20, minSimilarity: 0.15 });
      const results = snippets.map((s) => ({
        id: s.id,
        content: s.content,
        source: s.source,
        importance: s.importance,
        tags: s.tags,
        similarity: s.similarity,
      }));
      json(res, { results });
    } catch {
      json(res, { results: [] });
    }
  },

  // ── Diagnostics: last 20 chat requests (no auth, always available) ──────────
  "/api/debug/chat": async (_req, res) => {
    json(res, { requests: getChatRequestLog() });
  },

  // ── Runtime settings ────────────────────────────────────────────────────────
  "/api/settings": async (req, res) => handleGetSettings(req, res),

  // ── Hermes Mode: Operations (profiles) ─────────────────────────────────────
  "/api/profiles/list": async (req, res) => handleProfilesList(req, res),

  // ── Hermes Mode: Tasks (kanban) ─────────────────────────────────────────────
  "/api/hermes-tasks": async (req, res, query) => handleHermesTasksList(req, res, query),
  "/api/hermes-tasks-assignees": async (req, res) => handleHermesTasksAssignees(req, res),

  // ── Hermes Mode: Files ──────────────────────────────────────────────────────
  "/api/files": async (req, res, query) => handleFilesGet(req, res, query),
};

// ─── POST handlers ────────────────────────────────────────────────────────────

const hermesPostRoutes: Record<string, PostHandler> = {
  // OpenAI-compatible chat completions (streaming and non-streaming)
  "/v1/chat/completions": async (req, res) => {
    let body: string;
    try {
      body = await readBody(req);
    } catch {
      return errJson(res, "Failed to read request body", 400);
    }

    let chatReq: OpenAIChatRequest;
    try {
      chatReq = JSON.parse(body) as OpenAIChatRequest;
    } catch {
      return errJson(res, "Invalid JSON", 400);
    }

    if (!chatReq.messages || !Array.isArray(chatReq.messages)) {
      return errJson(res, "messages array is required", 400);
    }
    if (!chatReq.model) {
      return errJson(res, "model is required", 400);
    }

    const registry = getProviderRegistry();
    if (chatReq.stream) {
      await streamChatCompletion(res, chatReq, registry);
    } else {
      await chatCompletion(res, chatReq, registry);
    }
  },

  // Memory write — PUT /api/memory?path=MEMORY.md with markdown body (file-view)
  // or POST without path for legacy JSON add
  "/api/memory": async (req, res, query) => {
    let body: string;
    try {
      body = await readBody(req);
    } catch {
      return errJson(res, "Failed to read body", 400);
    }

    const path = query.get("path");
    if (path) {
      // File-view write path
      try {
        const channelKey = query.get("channelKey") ?? undefined;
        const result = await writeVirtualFile(path, body, channelKey);
        return json(res, result, 200);
      } catch (e) {
        return errJson(res, (e as Error).message ?? "Write failed", 400);
      }
    }

    // Legacy JSON add
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(body) as Record<string, unknown>;
    } catch {
      return errJson(res, "Invalid JSON", 400);
    }

    const { content, source, importance, tags } = data as {
      content?: string;
      source?: string;
      importance?: number;
      tags?: string[];
    };
    if (!content) return errJson(res, "content is required", 400);

    try {
      const store = getMemoryStore();
      const id = await store.addMemory(
        String(content),
        source ? String(source) : "hermes-api",
        {
          importance: typeof importance === "number" ? importance : 0.5,
          tags: Array.isArray(tags) ? tags.map(String) : [],
        }
      );
      json(res, { id }, 201);
    } catch (e) {
      errJson(res, (e as Error).message ?? "Failed to add memory", 500);
    }
  },

  // /api/memory/write — write a virtual memory file (body: { path, content })
  "/api/memory/write": async (req, res, _query) => {
    let body: string;
    try {
      body = await readBody(req);
    } catch {
      return errJson(res, "Failed to read body", 400);
    }
    let data: { path?: string; content?: string };
    try {
      data = JSON.parse(body) as { path?: string; content?: string };
    } catch {
      return errJson(res, "Invalid JSON", 400);
    }
    if (!data.path || typeof data.content !== "string") {
      return errJson(res, "path and content are required", 400);
    }
    try {
      const result = await writeVirtualFile(data.path, data.content);
      json(res, { ok: true, ...result });
    } catch (e) {
      errJson(res, (e as Error).message ?? "Write failed", 400);
    }
  },

  // ── Runtime settings ────────────────────────────────────────────────────────
  "/api/settings": async (req, res) => handlePostSettings(req, res),

  // ── Hermes Mode: Conductor ──────────────────────────────────────────────────
  "/api/conductor-spawn": async (req, res) => handleConductorSpawn(req, res),
  "/api/conductor-stop": async (req, res) => handleConductorStop(req, res),

  // ── Hermes Mode: Operations (profiles) ─────────────────────────────────────
  "/api/profiles/create": async (req, res) => handleProfilesCreate(req, res),
  "/api/profiles/update": async (req, res) => handleProfilesUpdate(req, res),
  "/api/profiles/delete": async (req, res) => handleProfilesDelete(req, res),

  // ── Hermes Mode: Tasks (kanban) ─────────────────────────────────────────────
  "/api/hermes-tasks": async (req, res) => handleHermesTasksCreate(req, res),

  // ── Hermes Mode: Files ──────────────────────────────────────────────────────
  "/api/files": async (req, res) => handleFilesPost(req, res),

  // ── Hermes Mode: Terminal ───────────────────────────────────────────────────
  "/api/terminal-stream": async (req, res) => handleTerminalStream(req, res),
  "/api/terminal-input": async (req, res) => handleTerminalInput(req, res),
  "/api/terminal-resize": async (req, res) => handleTerminalResize(req, res),
  "/api/terminal-close": async (req, res) => handleTerminalClose(req, res),
};

// ─── Registration ─────────────────────────────────────────────────────────────

/**
 * Push all Hermes routes into the dashboard's route maps.
 * Call once from startDashboard() when FEATURE_HERMES_API=true.
 */
export function registerHermesRoutes(
  routeMap: Record<string, RouteHandler>,
  postRouteMap: Record<string, PostHandler>
): void {
  Object.assign(routeMap, hermesGetRoutes);
  Object.assign(postRouteMap, hermesPostRoutes);
  const paths = Object.keys(hermesGetRoutes).concat(Object.keys(hermesPostRoutes));
  console.log(`[hermes] Registered ${paths.length} routes: ${paths.join(", ")}`);
}
