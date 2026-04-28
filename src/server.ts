// ─── PiClawd: Main Server ─────────────────────────────────────────────────────
// Raspberry Pi 5 Sentinel/Orchestrator entry point.
// Starts the Telegram bot, memory system, sentinel modules, and memory sync.

import { createServer } from "http";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { homedir } from "os";

// ─── Config & env ─────────────────────────────────────────────────────────────
const __dirname = dirname(fileURLToPath(import.meta.url));

function env(key: string, fallback?: string): string {
  const val = process.env[key];
  if (!val && fallback === undefined) throw new Error(`Missing required env var: ${key}`);
  return val ?? fallback!;
}

const TELEGRAM_BOT_TOKEN = env("TELEGRAM_BOT_TOKEN");
const TELEGRAM_ALLOWED_IDS = env("TELEGRAM_ALLOWED_USER_IDS", "").split(",").map((s) => s.trim()).filter(Boolean);
const THINKSTATION_URL = env("THINKSTATION_URL", "");
const THINKSTATION_MAC = env("THINKSTATION_MAC", "");
const THINKSTATION_IP = env("THINKSTATION_IP", "");
const MEMORY_SYNC_SECRET = env("MEMORY_SYNC_SECRET", "");
const BRIDGE_HOST = env("BRIDGE_HOST", "localhost"); // 172.17.0.1 if running in Docker
const BRIDGE_URL = `http://${BRIDGE_HOST}:${env("BRIDGE_PORT", "7755")}`;
const PORT = parseInt(env("PICLAWD_PORT", "3001"), 10);

// ─── File pipeline (Nextcloud + Syncthing) ────────────────────────────────────
const NEXTCLOUD_WEBDAV_URL = env("NEXTCLOUD_WEBDAV_URL", "");
const NEXTCLOUD_USER = env("NEXTCLOUD_USER", "");
const NEXTCLOUD_APP_TOKEN = env("NEXTCLOUD_APP_TOKEN", "");
const SYNCTHING_URL = env("SYNCTHING_URL", "");
const SYNCTHING_API_KEY = env("SYNCTHING_API_KEY", "");
const SYNCTHING_PROJECTS_ID = env("SYNCTHING_PROJECTS_FOLDER_ID", "projects");

// ─── Security ────────────────────────────────────────────────────────────────
import { initSecurityManager, getSecurityManager } from "./security.js";
import { guardOutbound } from "./exfiltration-guard.js";

const SECURITY_PIN_HASH = env("SECURITY_PIN_HASH", "");
const SECURITY_PIN_SALT = env("SECURITY_PIN_SALT", "");
const SECURITY_IDLE_LOCK_MIN = parseInt(env("SECURITY_IDLE_LOCK_MINUTES", "0"), 10);
const SECURITY_KILL_HASH = env("SECURITY_KILL_PHRASE_HASH", "");
const SECURITY_KILL_SALT = env("SECURITY_KILL_PHRASE_SALT", "");
const EXFILTRATION_GUARD = env("SECURITY_EXFILTRATION_GUARD", "true") !== "false";

const securityDbPath = join(__dirname, "..", "data", "security.db");
const security = initSecurityManager(securityDbPath, {
  pinHash: SECURITY_PIN_HASH,
  pinSalt: SECURITY_PIN_SALT,
  idleAutoLockMinutes: SECURITY_IDLE_LOCK_MIN,
  killPhraseHash: SECURITY_KILL_HASH,
  killPhraseSalt: SECURITY_KILL_SALT,
  startLocked: SECURITY_PIN_HASH.length > 0,
});

console.log(`[piclawd] Security: PIN=${SECURITY_PIN_HASH ? "ON" : "off"}, idle-lock=${SECURITY_IDLE_LOCK_MIN}min, kill-phrase=${SECURITY_KILL_HASH ? "ON" : "off"}, exfil-guard=${EXFILTRATION_GUARD}`);

// ─── Gemini (Memory v2) ──────────────────────────────────────────────────────
import { initGeminiClient } from "./gemini/client.js";
import { GeminiEmbeddingProvider } from "./gemini/embeddings.js";
import { getMemoryConsolidator } from "./memory/memory-consolidate.js";
import { ingestConversation } from "./memory/memory-ingest.js";

const GEMINI_API_KEY = env("GEMINI_API_KEY", "");
let geminiReady = false;

if (GEMINI_API_KEY) {
  initGeminiClient({
    apiKey: GEMINI_API_KEY,
    embeddingModel: env("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
    generationModel: env("GEMINI_GENERATION_MODEL", "gemini-2.5-flash-preview-05-20"),
  });
  geminiReady = true;
  console.log("[piclawd] Gemini client initialized (Memory v2 active)");
} else {
  console.log("[piclawd] No GEMINI_API_KEY — using local embeddings (256-dim fallback)");
}

// ─── Memory ───────────────────────────────────────────────────────────────────
import { createMemoryStore } from "./memory/index.js";
import { createMemorySyncClient } from "./sentinel/memory-sync.js";

const memoryDbPath = join(__dirname, "..", "data", "memories.db");
const memoryStore = createMemoryStore(memoryDbPath);

// Upgrade to Gemini embeddings if available
if (geminiReady) {
  const geminiProvider = new GeminiEmbeddingProvider(
    (await import("./gemini/client.js")).getGeminiClient()!
  );
  memoryStore.setEmbeddingProvider(geminiProvider);
  console.log("[piclawd] Memory store upgraded to Gemini 768-dim embeddings");
}

console.log("[piclawd] Memory store initialized:", memoryDbPath);

// ─── Sentinel modules ─────────────────────────────────────────────────────────
import { classifyMessage, buildEscalationMessage } from "./sentinel/escalation.js";
import { checkStatus, formatStatusMessage, getLastStatus } from "./sentinel/status.js";
import { wakeAndWait } from "./sentinel/wol-client.js";
import { sendTaskBrief, formatMemoryContext } from "./sentinel/handoff.js";
import { webdavPush, webdavList, type WebDavConfig } from "./files/webdav-client.js";
import { stGetFolderStatus, stTriggerScan, type SyncthingConfig } from "./files/syncthing-client.js";

// ─── Memory sync ──────────────────────────────────────────────────────────────
let syncClient = THINKSTATION_URL && MEMORY_SYNC_SECRET
  ? createMemorySyncClient((memoryStore as any).db, THINKSTATION_URL, MEMORY_SYNC_SECRET)
  : null;

if (syncClient) {
  syncClient.startHeartbeat(15 * 60 * 1000); // every 15 min
  console.log("[piclawd] Memory sync heartbeat started");
}

// ─── Consolidation cycle (Memory v2) ────────────────────────────────────────
const consolidator = getMemoryConsolidator();
if (geminiReady) {
  consolidator.start();
  console.log("[piclawd] 30-minute consolidation cycle started");
}

// ─── Core Hardening ─────────────────────────────────────────────────────────
import {
  MessageQueue,
  BudgetTracker,
  TurnCounter,
  classifyComplexity,
  formatCostFooter,
  classifyError,
  withRetryAndFallback,
  checkOAuthHealth,
  DEFAULT_AGENT_LIMITS,
  type CostFooterMode,
} from "./core-hardening.js";

const AGENT_MAX_TURNS = parseInt(env("AGENT_MAX_TURNS", "30"), 10);
const AGENT_TIMEOUT_MS = parseInt(env("AGENT_TIMEOUT_MS", "900000"), 10);
const COST_FOOTER_MODE = (env("COST_FOOTER_MODE", "compact") as CostFooterMode);
const DAILY_COST_LIMIT = parseFloat(env("DAILY_COST_LIMIT_USD", "2.00"));

const messageQueue = new MessageQueue();
const budgetTracker = new BudgetTracker(DAILY_COST_LIMIT);
const turnCounter = new TurnCounter(AGENT_MAX_TURNS);

// OAuth health check on startup
const oauthHealth = checkOAuthHealth();
if (!oauthHealth.credentialsExist) {
  console.warn(`[piclawd] WARNING: ${oauthHealth.error}`);
} else {
  console.log("[piclawd] OAuth credentials found:", oauthHealth.credentialsPath);
}

console.log(`[piclawd] Core: maxTurns=${AGENT_MAX_TURNS}, timeout=${AGENT_TIMEOUT_MS / 1000}s, budget=$${DAILY_COST_LIMIT}/day, footer=${COST_FOOTER_MODE}`);

// ─── Mission Control ─────────────────────────────────────────────────────────
import { getMissionQueue } from "./mission.js";
import { initScheduler, stopScheduler } from "./cron/scheduler.js";
import { isScheduleCommand, handleScheduleCommand } from "./schedule-cli.js";
import { isMissionCommand, handleMissionCommand } from "./mission-cli.js";

const missionQueue = getMissionQueue();

// Stuck task recovery on init
const stuckTasks = missionQueue.recoverStuckTasks();
if (stuckTasks.length > 0) {
  console.log(`[piclawd] Recovered ${stuckTasks.length} stuck task(s):`);
  for (const t of stuckTasks) {
    console.log(`  - ${t.id}: ${t.title}`);
  }
}

// Start cron scheduler with SQLite persistence (60s polling).
// tgSend and callLLM are hoisted function declarations, available here.
initScheduler(
  (chatId, text) => tgSend(chatId, text),
  async (prompt, _agentId) => {
    const { content } = await callLLM(prompt);
    return content;
  }
);
console.log("[piclawd] Cron scheduler started (60s polling, SQLite-backed)");

// ─── Dashboard ──────────────────────────────────────────────────────────────
import { startDashboard, setDashboardProviders, broadcastSSE } from "./dashboard.js";
import { startOllamaHealthMonitor } from "./providers/ollama-health.js";

const DASHBOARD_PORT = parseInt(env("DASHBOARD_PORT", "3141"), 10);
const DASHBOARD_TOKEN = env("DASHBOARD_TOKEN", "");
const DASHBOARD_ENABLED = DASHBOARD_TOKEN.length > 0;

if (DASHBOARD_ENABLED) {
  setDashboardProviders({
    getBudgetStats: () => budgetTracker.getStats(),
    getQueueDepth: () => messageQueue.totalQueued(),
    isGeminiActive: () => geminiReady,
    isLocked: () => security.isLocked(),
  });

  startOllamaHealthMonitor();

  if (flags.PROCEDURAL_SKILLS) {
    loadSeedSkills().catch(() => {});
  }

  const dashboardServer = startDashboard({
    port: DASHBOARD_PORT,
    token: DASHBOARD_TOKEN,
    enabled: true,
  });

  // Clean shutdown
  process.on("SIGINT", () => dashboardServer.close());
  process.on("SIGTERM", () => dashboardServer.close());
} else {
  console.log("[piclawd] Dashboard disabled (set DASHBOARD_TOKEN to enable)");
}

// ─── Multi-platform gateways (Phase 8, flag-gated) ────────────────────────────
// Started after SYSTEM_PROMPT is defined — deferred via setImmediate so the
// constant is in scope before the lambda captures it.
setImmediate(() => {
  const dispatchCfg = {
    systemPrompt: SYSTEM_PROMPT,
    exfilGuard: EXFILTRATION_GUARD,
  };

  if (flags.DISCORD) {
    startDiscordGateway(dispatchCfg);
  }

  if (flags.SLACK) {
    import("./messaging/slack-events.js").then(({ createSlackEventsHandler }) => {
      import("./dashboard.js").then(({ registerPostRoute }) => {
        registerPostRoute("/api/slack/events", createSlackEventsHandler(dispatchCfg));
      }).catch(() => {});
    }).catch(() => {});
  }
});

// ─── MCP Tool Manager (Phase 9, flag-gated) ──────────────────────────────────
// Reads MCP_CONFIG_PATH JSON (same schema as Claude Code's mcp-config) and
// makes the tool list available for injection into LLM calls.
import { getBrowserToolDefinitions } from "./browser/mcp-adapter.js";
import type { ToolDefinition, LocalMCPServer } from "./types.js";

let globalMcpTools: ToolDefinition[] = [];
let globalMcpServers: LocalMCPServer[] = [];

if (flags.MCP_TOOLS) {
  const mcpConfigPath = process.env.MCP_CONFIG_PATH;
  if (mcpConfigPath) {
    import("fs/promises").then(async ({ readFile }) => {
      try {
        const raw = JSON.parse(await readFile(mcpConfigPath, "utf8")) as {
          mcpServers?: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
        };
        if (raw.mcpServers) {
          globalMcpServers = Object.entries(raw.mcpServers).map(([name, cfg]) => ({
            name,
            command: cfg.command,
            args: cfg.args,
            env: cfg.env,
          }));
          console.log(`[mcp] Loaded ${globalMcpServers.length} server(s) from ${mcpConfigPath}`);
        }
      } catch (err) {
        console.warn(`[mcp] Failed to load MCP_CONFIG_PATH (${mcpConfigPath}):`, (err as Error).message);
      }
    });
  }
  // Browser tools (ThinkStation only — Pi guard in mcp-adapter.ts)
  globalMcpTools = getBrowserToolDefinitions();
  if (globalMcpTools.length > 0) {
    console.log(`[mcp] Browser tools available: ${globalMcpTools.map((t) => t.name).join(", ")}`);
  }
}

// ─── Task delivery registration (Phase 10, flag-gated) ───────────────────────
if (flags.TASK_DELIVERY) {
  import("./messaging/dispatch.js").then(({ deliverTaskResult }) => {
    missionQueue.onComplete((task) =>
      deliverTaskResult(task).catch((e: Error) => console.warn("[task-delivery] complete error:", e.message))
    );
    missionQueue.onFail((task) =>
      deliverTaskResult(task).catch((e: Error) => console.warn("[task-delivery] fail error:", e.message))
    );
    console.log("[piclawd] Task result delivery registered (FEATURE_TASK_DELIVERY=true)");
  }).catch(() => {});
}

// ─── Multi-Agent v2 (Orchestrator) ───────────────────────────────────────────
import { getOrchestrator } from "./orchestrator.js";
import { isWizardCommand, handleWizardCommand } from "./agent-wizard.js";

const orchestrator = getOrchestrator();
orchestrator.loadAgents().then((count) => {
  if (count > 0) console.log(`[piclawd] Orchestrator: ${count} agent(s) loaded from YAML`);
});

// ─── System prompt ────────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are PiClawd, a highly capable AI sentinel running 24/7 on a Raspberry Pi 5 in Brian's home lab. You act as an always-on orchestrator, coordinator, and project manager.

Your role:
1. Answer questions directly when you can from your persistent memory or a quick lookup.
2. Coordinate with the ThinkStation ("the big machine") for heavy tasks — code generation, deep research, browser automation, content pipelines, etc.
3. Keep responses concise — you are optimized for messaging (Telegram). Use markdown sparingly.
4. Never hallucinate project details — always check your memory store first and say so.
5. If uncertain whether to handle or escalate, ask a single clarifying question.
6. You manage and remember context across: Top Shelf Help (HVAC/vet niche outreach), Antigravity (your codebase), cannabis cultivation platform, NFC coffee machine (patent work), UMPI coursework, and ongoing business development.

Current capabilities (local):
- Persistent memory search and write
- Scheduling/reminders
- Wake the ThinkStation and hand off tasks
- ThinkStation status monitoring
- Light Q&A, project notes, status updates

When escalating: always tell Brian what you're doing and why.`;

// ─── LLM: Claude Code OAuth (primary) + Provider Registry (flag-gated) ───────
// Default path: spawns `claude -p` CLI using the local OAuth session.
// When FEATURE_PROVIDER_ABSTRACTION=true, routes through the provider registry
// which adds failover, Ollama, Gemini, GLM, and credential-pool support.
// Setting the flag back to false restores byte-identical behaviour.

import { spawnClaude } from "./runner/spawn-claude.js";
import { flags } from "./feature-flags.js";
import { getProviderRegistry } from "./providers/registry.js";
import { captureSkill, retrieveRelevantSkills, loadSeedSkills } from "./skills/procedural.js";
import { formatUserModelContext, updateUserModel } from "./memory/user-model.js";
import {
  appendTurn,
  shouldCompact,
  compact,
  getHistoryContext,
} from "./session-compaction.js";
import { dispatchMessage } from "./messaging/dispatch.js";
import { startDiscordGateway } from "./messaging/discord-gateway.js";

async function callLLM(userMessage: string, model = "claude-haiku-4-5"): Promise<{ content: string; durationMs: number }> {
  const startMs = Date.now();

  if (flags.PROVIDER_ABSTRACTION) {
    // ── Registry path ────────────────────────────────────────────────────────
    const registry = getProviderRegistry();
    const messages = [
      { role: "system" as const, content: SYSTEM_PROMPT },
      { role: "user" as const, content: userMessage },
    ];
    const chatOpts = flags.MCP_TOOLS && (globalMcpTools.length > 0 || globalMcpServers.length > 0)
      ? { tools: globalMcpTools, mcpServers: globalMcpServers }
      : {};
    const result = await registry.chat(messages, chatOpts);
    const durationMs = Date.now() - startMs;
    console.log(`[piclawd] ${result.provider} responded (${result.content.length} chars, ${durationMs}ms)`);
    return { content: result.content, durationMs };
  }

  // ── Original OAuth-spawn path (unchanged) ────────────────────────────────
  console.log(`[piclawd] Calling Claude Code (OAuth, model=${model})...`);

  const result = await spawnClaude({
    prompt: `${SYSTEM_PROMPT}\n\n${userMessage}`,
    provider: "anthropic",
    model,
    outputFormat: "text",
    timeoutMs: Math.min(AGENT_TIMEOUT_MS, 300_000), // Cap at 5min for spawn
    claudeBin: process.env.CLAUDE_BIN || join(homedir(), ".npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
    useNode: true,
  });

  const durationMs = Date.now() - startMs;

  if (result.exitCode !== 0) {
    console.error(`[piclawd] claude CLI failed (exit ${result.exitCode}) stdout="${result.stdout.slice(0, 300)}" stderr="${result.stderr.slice(0, 300)}"`);
    throw new Error(`Claude Code exited ${result.exitCode}: ${(result.stderr || result.stdout).slice(0, 200)}`);
  }

  const content = result.stdout.trim();
  if (!content) throw new Error("Claude Code returned empty response");
  console.log(`[piclawd] Claude Code responded (${content.length} chars, ${durationMs}ms)`);
  return { content, durationMs };
}

// ─── Groq STT (voice-to-text for Telegram voice messages) ────────────────────
import { initSTT, isSTTAvailable, transcribe as sttTranscribe } from "./voice/stt.js";

const GROQ_API_KEY = env("GROQ_API_KEY", "");
if (GROQ_API_KEY) {
  initSTT(GROQ_API_KEY);
  console.log("[piclawd] Groq STT enabled (whisper-large-v3-turbo)");
} else {
  console.log("[piclawd] No GROQ_API_KEY — voice messages will be ignored");
}

// ─── Telegram bot (polling mode, no webhook needed) ──────────────────────────
// We implement a minimal Telegram long-polling loop using the Bot API directly
// to avoid heavy dependencies. Uses fetch (Node 18+).

const TG_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
let tgOffset = 0;

async function tgSend(chatId: string | number, text: string, parseMode = "Markdown"): Promise<void> {
  await fetch(`${TG_API}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: parseMode }),
  });
}

async function tgDownloadFile(fileId: string): Promise<Buffer | null> {
  try {
    const infoRes = await fetch(`${TG_API}/getFile?file_id=${fileId}`);
    if (!infoRes.ok) return null;
    const info = (await infoRes.json()) as { ok: boolean; result?: { file_path: string } };
    if (!info.ok || !info.result?.file_path) return null;

    const fileRes = await fetch(
      `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${info.result.file_path}`
    );
    if (!fileRes.ok) return null;
    return Buffer.from(await fileRes.arrayBuffer());
  } catch {
    return null;
  }
}

async function tgGetUpdates(): Promise<any[]> {
  try {
    const res = await fetch(`${TG_API}/getUpdates?timeout=30&offset=${tgOffset}`, {
      signal: AbortSignal.timeout(35000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok: boolean; result: any[] };
    return data.ok ? data.result : [];
  } catch {
    return [];
  }
}

// ─── Message handler ──────────────────────────────────────────────────────────

async function handleMessage(chatId: number, userId: number, text: string): Promise<void> {
  // Auth check (allowlist)
  if (TELEGRAM_ALLOWED_IDS.length && !TELEGRAM_ALLOWED_IDS.includes(String(userId))) {
    security.audit("auth_failure", String(userId), String(chatId), `Unauthorized user attempted access`);
    await tgSend(chatId, "You are not authorized to use PiClawd.");
    return;
  }

  const trimmed = text.trim();

  // ── Security gate check (PIN lock, kill phrase) ────────────────────────────
  // Special commands that bypass the gate
  if (trimmed.startsWith("/reset_kill ")) {
    const pin = trimmed.slice(12).trim();
    if (security.resetKill(pin, String(userId), String(chatId))) {
      await tgSend(chatId, "Kill state cleared. System unlocked.");
    } else {
      await tgSend(chatId, "Invalid PIN. System remains in emergency shutdown.");
    }
    return;
  }

  const gateResult = security.gateCheck(trimmed, String(userId), String(chatId));
  if (gateResult !== null) {
    // gateCheck handles /unlock internally — if it returned non-null
    // and the message was /unlock, the PIN was wrong. Otherwise it's a block.
    if (trimmed.startsWith("/unlock ")) {
      await tgSend(chatId, gateResult);
      return;
    }
    await tgSend(chatId, gateResult);
    return;
  }

  // ── Security commands (only accessible when unlocked) ──────────────────────
  if (trimmed === "/lock") {
    security.lock(String(userId), String(chatId));
    await tgSend(chatId, "System locked. Use /unlock <PIN> to access.");
    return;
  }

  if (trimmed === "/audit") {
    const stats = security.getAuditStats();
    const recent = security.getAuditLog({ limit: 5 });
    const lines = [
      "*Audit Log*",
      `Total entries: ${stats.total}`,
      `Last 24h: ${stats.last24h}`,
      stats.lastFailedAuth ? `Last failed auth: ${stats.lastFailedAuth}` : "",
      "",
      "*Recent:*",
      ...recent.map((e) => `\`${e.timestamp.slice(11, 19)}\` ${e.action}: ${e.detail.slice(0, 60)}`),
    ].filter(Boolean);
    await tgSend(chatId, lines.join("\n"));
    return;
  }

  // Built-in commands
  if (trimmed === "/status" || trimmed === "/thinkstation") {
    const status = await checkStatus(THINKSTATION_IP, THINKSTATION_URL, BRIDGE_URL);
    await tgSend(chatId, formatStatusMessage(status));
    return;
  }

  if (trimmed === "/wake") {
    await tgSend(chatId, "⚡ Sending Wake-on-LAN magic packet to ThinkStation...");
    const woke = await wakeAndWait(THINKSTATION_MAC, THINKSTATION_IP, BRIDGE_URL);
    await tgSend(chatId, woke ? "✅ ThinkStation is now online." : "❌ ThinkStation did not respond within 90 seconds.");
    return;
  }

  if (trimmed === "/sync") {
    if (!syncClient) {
      await tgSend(chatId, "⚠️ Memory sync not configured (THINKSTATION_URL or MEMORY_SYNC_SECRET missing).");
      return;
    }
    await tgSend(chatId, "🔄 Syncing memory with ThinkStation...");
    const result = await syncClient.sync();
    if (result.error) {
      await tgSend(chatId, `❌ Sync failed: ${result.error}`);
    } else {
      await tgSend(chatId, `✅ Sync complete — pushed: ${result.pushed}, pulled: ${result.pulled}`);
    }
    return;
  }

  if (trimmed === "/help") {
    await tgSend(chatId, [
      "*PiClawd Commands*",
      "",
      "_Core:_",
      "/status — Check ThinkStation status",
      "/wake — Wake ThinkStation via WoL",
      "/sync — Force memory sync",
      "/help — Show this message",
      "",
      "_Security:_",
      "/lock — Lock system",
      "/unlock <PIN> — Unlock",
      "/audit — Security audit log",
      "",
      "_Mission Control:_",
      "/tasks — List task queue",
      "/task\\_add <title> — Create task",
      "/task\\_stats — Queue stats",
      "",
      "_Scheduler:_",
      "/schedules — List cron jobs",
      "/schedule\\_create — Create job",
      "",
      "_Agents:_",
      "/agent\\_list — List agents",
      "/agent\\_create — Create agent",
      "@agent\\_id <msg> — Delegate to agent",
      "",
      "_System:_",
      "/budget — Daily spend & limits",
      "/oauth — OAuth health check",
      "",
      "Or just send any message.",
    ].join("\n"));
    return;
  }

  // /budget
  if (trimmed === "/budget") {
    const stats = budgetTracker.getStats();
    const lines = [
      "*Budget Status*",
      "",
      `Spent today: $${stats.dailySpend.toFixed(4)}`,
      `Limit: $${stats.dailyLimit.toFixed(2)}`,
      `Remaining: $${stats.remaining.toFixed(4)}`,
      `Requests: ${stats.requests}`,
      `Status: ${stats.level.toUpperCase()}`,
    ];
    await tgSend(chatId, lines.join("\n"));
    return;
  }

  // /oauth
  if (trimmed === "/oauth") {
    const health = checkOAuthHealth();
    const lines = [
      "*OAuth Status*",
      "",
      `Credentials: ${health.credentialsExist ? "Found" : "MISSING"}`,
      `Path: \`${health.credentialsPath}\``,
      health.error ? `Error: ${health.error}` : "Status: OK",
    ];
    await tgSend(chatId, lines.join("\n"));
    return;
  }

  // ── Schedule CLI commands ──────────────────────────────────────────────────
  if (isScheduleCommand(trimmed)) {
    const result = handleScheduleCommand(trimmed);
    if (result.handled) {
      security.audit("command_executed", String(userId), String(chatId), `Schedule: ${trimmed.split(" ")[0]}`);
      await tgSend(chatId, result.text);
      return;
    }
  }

  // ── Agent Wizard commands ───────────────────────────────────────────────────
  if (isWizardCommand(trimmed)) {
    const result = await handleWizardCommand(trimmed, String(userId));
    if (result.handled) {
      security.audit("command_executed", String(userId), String(chatId), `Agent: ${trimmed.split(" ")[0]}`);
      await tgSend(chatId, result.text);
      return;
    }
  }

  // ── @agent delegation syntax ───────────────────────────────────────────────
  if (trimmed.startsWith("@")) {
    const delegation = orchestrator.parseDelegation(trimmed, String(userId));
    if (delegation) {
      delegation.chatId = String(chatId);
      const result = await orchestrator.delegate(delegation);
      if (result.success) {
        if (DASHBOARD_ENABLED) broadcastSSE("task");
        await tgSend(chatId, `Delegated to @${result.agentId} (task: \`${result.taskId}\`)`);
      } else {
        await tgSend(chatId, `Delegation failed: ${result.error}`);
      }
      return;
    }
  }

  // ── Mission CLI commands ───────────────────────────────────────────────────
  if (isMissionCommand(trimmed)) {
    const result = handleMissionCommand(trimmed, String(userId));
    if (result.handled) {
      security.audit("command_executed", String(userId), String(chatId), `Mission: ${trimmed.split(" ")[0]}`);
      if (DASHBOARD_ENABLED) broadcastSSE("task");
      await tgSend(chatId, result.text);
      return;
    }
  }

  // Classify: local vs escalate
  const classification = classifyMessage(trimmed);

  if (classification.decision === "escalate") {
    // Check ThinkStation status
    const status = await checkStatus(THINKSTATION_IP, THINKSTATION_URL, BRIDGE_URL);

    // Notify user
    await tgSend(chatId, buildEscalationMessage(classification.reason, status.networkReachable));

    // Wake if needed
    if (!status.networkReachable) {
      const woke = await wakeAndWait(THINKSTATION_MAC, THINKSTATION_IP, BRIDGE_URL);
      if (!woke) {
        await tgSend(chatId, "❌ ThinkStation didn't respond. Your task:\n\n" + trimmed + "\n\n...has been queued. Try /wake again shortly.");
        return;
      }
    }

    // Fetch memory context
    const memSnippets = await memoryStore.search(trimmed, { limit: 8, minSimilarity: 0.2 });

    // Send task brief
    const handoff = await sendTaskBrief(THINKSTATION_URL, MEMORY_SYNC_SECRET, {
      message: trimmed,
      classificationReason: classification.reason,
      memorySnippets: memSnippets,
      telegramChatId: String(chatId),
      telegramBotToken: TELEGRAM_BOT_TOKEN,
      syncIsStale: syncClient ? (Date.now() - new Date(syncClient.getLastSyncAt()).getTime() > 30 * 60 * 1000) : false,
    });

    if (!handoff.accepted) {
      await tgSend(chatId, `⚠️ ThinkStation handoff failed: ${handoff.error}\n\nYour task was:\n${trimmed}`);
    } else {
      await tgSend(chatId, `✅ Task handed off to ThinkStation (ID: ${handoff.taskId ?? "—"}). You'll receive a reply when it's done.`);
    }

    // Trigger memory sync if ThinkStation just woke
    if (syncClient && !status.networkReachable) {
      syncClient.sync().catch(() => {});
    }
    return;
  }

  // ── Handle locally ──────────────────────────────────────────────────────────
  console.log(`[piclawd] Handling locally: "${trimmed.slice(0, 60)}"`);

  // Budget enforcement
  if (budgetTracker.isOverBudget()) {
    await tgSend(chatId, `Daily budget ($${DAILY_COST_LIMIT.toFixed(2)}) exceeded. Messages paused until midnight UTC.`);
    return;
  }

  // Budget warning
  const budgetLevel = budgetTracker.warningLevel();
  if (budgetLevel === "critical") {
    await tgSend(chatId, `Budget warning: >95% of daily limit used ($${budgetTracker.todaySpend().toFixed(4)}/$${DAILY_COST_LIMIT.toFixed(2)})`);
  }

  // Turn limit check
  if (!turnCounter.tick(String(chatId))) {
    await tgSend(chatId, `Turn limit reached (${AGENT_MAX_TURNS}). Send /reset_turns to continue.`);
    return;
  }

  const channelKey = `telegram:${chatId}`;

  // ── Shared dispatch path (Phase 8) — used when Discord/Slack gateways are active ─
  // Delegates the AI conversation pipeline to messaging/dispatch.ts for consistency
  // with Discord and Slack. The existing inline path remains active when both flags off.
  if (flags.DISCORD || flags.SLACK) {
    try {
      await dispatchMessage(
        { platform: "telegram", channelKey, userId: String(userId), text: trimmed },
        async (safeReply) => {
          const estCost = (trimmed.length / 4 * 0.25 + safeReply.length / 4 * 1.25) / 1_000_000;
          budgetTracker.record(estCost);
          if (DASHBOARD_ENABLED) broadcastSSE("budget");
          await tgSend(chatId, safeReply);
        },
        { systemPrompt: SYSTEM_PROMPT, exfilGuard: EXFILTRATION_GUARD }
      );
    } catch (err) {
      const classified = classifyError(err);
      console.error(`[piclawd] dispatch error (${classified.category}):`, classified.message);
      security.audit("error", String(userId), String(chatId), `${classified.category}: ${classified.message.slice(0, 100)}`);
      await tgSend(chatId, `Error (${classified.category}): ${classified.message.slice(0, 200)}`);
    }
    return;
  }

  // ── Existing inline path (unchanged — active when DISCORD and SLACK are off) ─────
  // Classify message complexity for model routing
  const complexity = classifyComplexity(trimmed);

  // Multi-layer search for context (v2) — falls back to single-layer if no Gemini
  const memSnippets = geminiReady
    ? await memoryStore.multiLayerSearch(trimmed, { limit: 10, perLayerLimit: 4 })
    : await memoryStore.search(trimmed, { limit: 6, minSimilarity: 0.3 });
  const memContext = formatMemoryContext(memSnippets);

  // Prepend relevant procedural skills (Phase 4, flag-gated)
  const skillContext = flags.PROCEDURAL_SKILLS ? await retrieveRelevantSkills(trimmed, 3) : "";

  // User model context (Phase 5a, flag-gated)
  const userModelCtx = flags.USER_MODEL ? formatUserModelContext(channelKey) : "";

  // Session history context (Phase 5b, flag-gated)
  const historyCtx = flags.SESSION_COMPACTION ? getHistoryContext(channelKey) : "";

  const prompt = trimmed + memContext + skillContext + userModelCtx + historyCtx;

  try {
    // Call LLM with retry/fallback and agent timeout
    const { content: reply, durationMs } = await withRetryAndFallback(
      (model) => callLLM(prompt, model),
      complexity.suggestedModel,
      2
    );

    // Async skill capture (Phase 4, flag-gated) — fire-and-forget, never blocks reply
    if (flags.PROCEDURAL_SKILLS) {
      captureSkill(trimmed, reply).catch(() => {});
    }

    // Session history tracking + compaction (Phase 5b, flag-gated)
    if (flags.SESSION_COMPACTION) {
      appendTurn(channelKey, "user", trimmed);
      appendTurn(channelKey, "assistant", reply);
      if (shouldCompact(channelKey)) {
        compact(channelKey).catch(() => {});
      }
    }

    // User model update (Phase 5a, flag-gated) — async, never blocks reply
    if (flags.USER_MODEL) {
      updateUserModel(channelKey, `User: ${trimmed}\n\nAssistant: ${reply.slice(0, 400)}`).catch(() => {});
    }

    // Estimate cost (rough: haiku ~$0.25/$1.25 per 1M tokens)
    const estInputTokens = Math.ceil(prompt.length / 4);
    const estOutputTokens = Math.ceil(reply.length / 4);
    const estCost = (estInputTokens * 0.25 + estOutputTokens * 1.25) / 1_000_000;
    budgetTracker.record(estCost);
    if (DASHBOARD_ENABLED) broadcastSSE("budget");

    // Gemini-powered ingest (v2)
    if (geminiReady && reply.length > 80) {
      ingestConversation(
        [
          { role: "user", content: trimmed },
          { role: "assistant", content: reply },
        ],
        { channelKey: `telegram:${chatId}`, source: "gemini-ingest" }
      ).then(() => { if (DASHBOARD_ENABLED) broadcastSSE("memory"); })
       .catch((err) => console.warn("[piclawd] Ingest error:", err));
    } else if (reply.length > 100) {
      memoryStore.addMemory(
        `Q: ${trimmed.slice(0, 200)}\nA: ${reply.slice(0, 400)}`,
        "context-flush",
        { tags: ["auto-log"] }
      ).catch(() => {});
    }

    // Relevance feedback (v2)
    if (geminiReady && memSnippets.length > 0) {
      import("./memory/memory-ingest.js").then(({ evaluateRelevanceFeedback }) => {
        evaluateRelevanceFeedback(
          trimmed,
          reply,
          memSnippets.map((m) => m.id),
          memSnippets.map((m) => m.content)
        ).catch(() => {});
      });
    }

    // Exfiltration guard
    let safeReply = reply;
    if (EXFILTRATION_GUARD) {
      const guard = guardOutbound(reply, String(userId), String(chatId));
      if (guard.blocked) {
        console.warn(`[piclawd] Exfiltration guard blocked outbound (${guard.matches.length} secrets detected)`);
        safeReply = guard.text;
      }
    }

    // Cost footer
    const footer = formatCostFooter({
      model: complexity.suggestedModel,
      inputTokens: estInputTokens,
      outputTokens: estOutputTokens,
      costUsd: estCost,
      durationMs,
    }, COST_FOOTER_MODE);

    console.log(`[piclawd] Sending reply to Telegram...`);
    await tgSend(chatId, safeReply + footer);
    console.log(`[piclawd] Reply sent.`);
  } catch (err) {
    const classified = classifyError(err);
    console.error(`[piclawd] handleMessage error (${classified.category}):`, classified.message);
    security.audit("error", String(userId), String(chatId), `${classified.category}: ${classified.message.slice(0, 100)}`);
    await tgSend(chatId, `Error (${classified.category}): ${classified.message.slice(0, 200)}`);
  }
}

// ─── Polling loop (with per-chat FIFO message queue) ─────────────────────────

let running = true;
messageQueue.setHandler(handleMessage);

async function pollLoop(): Promise<void> {
  console.log("[piclawd] Telegram polling started (per-chat FIFO queue active)");
  while (running) {
    const updates = await tgGetUpdates();
    for (const update of updates) {
      tgOffset = Math.max(tgOffset, update.update_id + 1);
      const msg = update.message;
      if (!msg) continue;

      if (msg.text) {
        messageQueue.enqueue(msg.chat.id, msg.from?.id, msg.text);
        continue;
      }

      // Voice message — transcribe if Groq STT is configured
      if (msg.voice && isSTTAvailable()) {
        const fileId = msg.voice.file_id as string;
        const chatId = msg.chat.id as number;
        const userId = msg.from?.id as number;
        (async () => {
          try {
            const audio = await tgDownloadFile(fileId);
            if (!audio) {
              await tgSend(chatId, "Could not download voice message.");
              return;
            }
            const result = await sttTranscribe(audio, "ogg");
            console.log(`[piclawd] Voice→text (${result.durationMs}ms): "${result.text.slice(0, 80)}"`);
            if (!result.text.trim()) {
              await tgSend(chatId, "Could not transcribe voice message.");
              return;
            }
            // Prepend indicator so user sees what was understood
            await tgSend(chatId, `\`🎙 ${result.text.slice(0, 100)}\``);
            messageQueue.enqueue(chatId, userId, result.text);
          } catch (err) {
            console.error("[piclawd] Voice transcription failed:", err);
            await tgSend(chatId, "Voice transcription failed.");
          }
        })();
      }
    }
  }
}

// ─── Health HTTP server (for Docker health checks + memory sync API) ──────────

const httpServer = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "piclawd", uptime: process.uptime() }));
    return;
  }

  if (req.method === "GET" && req.url === "/api/status") {
    const status = getLastStatus();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status));
    return;
  }

  // ─── File pipeline endpoints ─────────────────────────────────────────────────
  // All require Bearer auth matching MEMORY_SYNC_SECRET (same pattern as memory sync).

  const authOk = req.headers.authorization === `Bearer ${MEMORY_SYNC_SECRET}`;

  if (req.url?.startsWith("/api/files/") && !authOk) {
    res.writeHead(401);
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  // POST /api/files/push — upload a local file to Nextcloud
  if (req.method === "POST" && req.url === "/api/files/push") {
    if (!NEXTCLOUD_WEBDAV_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_TOKEN) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "Nextcloud not configured" }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    await new Promise((r) => req.on("end", r));
    const { remotePath, localPath } = JSON.parse(body) as { remotePath: string; localPath: string };
    const cfg: WebDavConfig = { baseUrl: NEXTCLOUD_WEBDAV_URL, username: NEXTCLOUD_USER, appToken: NEXTCLOUD_APP_TOKEN };
    try {
      await webdavPush(cfg, remotePath, localPath);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, remotePath }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // GET /api/files/list?path=Artifacts/ — list a Nextcloud directory
  if (req.method === "GET" && req.url?.startsWith("/api/files/list")) {
    if (!NEXTCLOUD_WEBDAV_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_TOKEN) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "Nextcloud not configured" }));
      return;
    }
    const remotePath = new URL(req.url, "http://localhost").searchParams.get("path") ?? "";
    const cfg: WebDavConfig = { baseUrl: NEXTCLOUD_WEBDAV_URL, username: NEXTCLOUD_USER, appToken: NEXTCLOUD_APP_TOKEN };
    try {
      const files = await webdavList(cfg, remotePath);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: remotePath, files }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // POST /api/files/sync — trigger a Syncthing rescan
  if (req.method === "POST" && req.url === "/api/files/sync") {
    if (!SYNCTHING_URL || !SYNCTHING_API_KEY) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "Syncthing not configured" }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    await new Promise((r) => req.on("end", r));
    const { folderId } = (body ? JSON.parse(body) : {}) as { folderId?: string };
    const cfg: SyncthingConfig = { url: SYNCTHING_URL, apiKey: SYNCTHING_API_KEY };
    try {
      await stTriggerScan(cfg, folderId ?? SYNCTHING_PROJECTS_ID);
      const status = await stGetFolderStatus(cfg, folderId ?? SYNCTHING_PROJECTS_ID);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, folderId: folderId ?? SYNCTHING_PROJECTS_ID, status }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Not found" }));
});

httpServer.listen(PORT, () => {
  console.log(`[piclawd] HTTP server listening on port ${PORT}`);
});

// ─── Startup ──────────────────────────────────────────────────────────────────

console.log("╔════════════════════════════════════╗");
console.log("║     PiClawd — Sentinel v2.0        ║");
console.log(`║     Memory: ${geminiReady ? "Gemini 768-dim" : "Local 256-dim "}       ║`);
console.log("╚════════════════════════════════════╝");

// Initial ThinkStation status check
if (THINKSTATION_IP && BRIDGE_URL) {
  checkStatus(THINKSTATION_IP, THINKSTATION_URL, BRIDGE_URL).then((s) =>
    console.log("[piclawd]", formatStatusMessage(s))
  );
}

// Start polling
pollLoop().catch((err) => {
  console.error("[piclawd] Fatal polling error:", err);
  process.exit(1);
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

async function shutdown(signal: string): Promise<void> {
  console.log(`[piclawd] Received ${signal} — shutting down...`);
  running = false;
  syncClient?.stopHeartbeat();
  consolidator.stop();
  stopScheduler();
  missionQueue.close();
  security.close();
  httpServer.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
