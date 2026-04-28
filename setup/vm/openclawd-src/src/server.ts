// ─── OpenClawd: Standalone HTTP Server ─────────────────────────────────────────
// Provides an HTTP server mode for running OpenClawd as a service.

import { createServer, IncomingMessage, ServerResponse } from "http";
import { readFile, access } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import WebSocket, { WebSocketServer } from "ws";
import type { Duplex } from "stream";
import { createRunner, OpenClawdRunner } from "./runner.js";
import { createWebStreamer } from "./commands/web.js";
import {
  createWhatsAppStreamer,
  type WhatsAppStreamer,
  type WhatsAppWebhookPayload,
} from "./commands/whatsapp.js";
import { createTTSManager, TTSManager } from "./tts/index.js";
import type { OpenClawdConfig, WhatsAppConfig, TTSConfig, TTSProviderType, OpenAITTSConfig, ElevenLabsTTSConfig, WebhookConfig, OpenClawdMode, SentinelConfig } from "./config.js";
import { DEFAULT_CONFIG, validateTTSConfig, validateWebhookConfig } from "./config.js";
import { createWebhookManager, WebhookManager } from "./webhooks/index.js";
import { extractClientIp, sanitizeForLog } from "./webhooks/handlers.js";
import { TalkModeManager, createTalkModeManager, type TalkModeConfig } from "./voice/talkMode.js";
import { getCommandDispatcher } from "./commands/command-dispatcher.js";
import { registerProviderCommand, handleProviderIntentIfMatched } from "./commands/provider-command.js";

/** Server configuration from environment variables */
interface ServerConfig {
  port: number;
  host: string;
  model: string;
  timeout: number;
  maxRetries: number;
  /** Deployment mode — controls which modules initialize */
  mode: OpenClawdMode;
  /** TTS configuration */
  tts?: TTSConfig;
  /** Webhook configuration */
  webhooks?: WebhookConfig;
  /** Talk mode configuration */
  talkMode?: TalkModeConfig;
  /** Browser automation */
  browserEnabled?: boolean;
  browserCdpUrl?: string;
  /** Sentinel configuration (only used when mode === 'sentinel') */
  sentinel?: SentinelConfig;
}

/** Active session tracking */
interface Session {
  id: string;
  startedAt: string;
  model: string;
  status: "active" | "completed" | "error";
  tokensUsed?: number;
  lastActivity: string;
}

/** Log entry for streaming */
interface LogEntry {
  timestamp: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

/** Scheduled job definition */
interface ScheduledJob {
  name: string;
  schedule: string;
  enabled: boolean;
  nextRun?: string;
  lastRun?: string;
}

/** Chat message structure stored in session */
interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  images?: string[];
}

/** Chat session structure */
interface ChatSession {
  id: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

/** Chat request from client */
interface ChatRequest {
  message?: string;
  sessionId?: string;
  images?: string[];
}

/** Speak directive extracted from content */
interface SpeakDirective {
  /** Text to speak */
  text: string;
  /** Start index in original content */
  startIndex: number;
  /** End index in original content */
  endIndex: number;
}

/** Regex pattern for [speak:...] directive */
const SPEAK_DIRECTIVE_REGEX = /\[speak:\s*([^\]]+)\]/g;

/**
 * Extract speak directives from content
 * @param content Text content to parse
 * @returns Array of speak directives found
 */
function extractSpeakDirectives(content: string): SpeakDirective[] {
  const directives: SpeakDirective[] = [];
  let match;

  while ((match = SPEAK_DIRECTIVE_REGEX.exec(content)) !== null) {
    directives.push({
      text: match[1].trim(),
      startIndex: match.index,
      endIndex: match.index + match[0].length,
    });
  }

  return directives;
}

/**
 * Remove speak directives from content (for display)
 * @param content Text content with directives
 * @returns Content with directives removed
 */
function stripSpeakDirectives(content: string): string {
  return content.replace(SPEAK_DIRECTIVE_REGEX, "").trim();
}

/** Default system prompt — tells the LLM who it is and what it can do */
const DEFAULT_SYSTEM_PROMPT = `You are OpenClawd, a self-hosted, open-source AI assistant built by the user who is running you.
You are warm, direct, and concise. You remember everything discussed earlier in this conversation.

Your actual, real capabilities (beyond normal chatbot abilities) include:

CHAT & MEMORY
- Multi-room chat: users can create separate conversation rooms organized by topic, and you remember context within each room
- Persistent session history stored server-side

COMMUNICATION INTEGRATIONS (if configured by the user)
- WhatsApp: respond to messages sent to a WhatsApp Business number
- Slack: respond in Slack channels and DMs
- Telegram: respond to Telegram bot messages
- Discord: respond in Discord servers

VOICE & AUDIO
- Voice/Talk mode: real-time streaming voice conversation via WebSocket (requires mic)
- Text-to-Speech (TTS): can speak responses aloud via OpenAI TTS, ElevenLabs, or Piper (local, no-cost)

MULTI-PROVIDER & FAILOVER
- Supports OpenAI-compatible endpoints, Ollama (local offline models), Anthropic, and custom endpoints
- Multi-account API key rotation to spread usage across accounts
- Automatic failover to backup providers if the primary fails

WEBHOOKS & AUTOMATION
- Webhook ingress: external services (GitHub, Stripe, etc.) can POST events, and you respond to them automatically
- Scheduled cron jobs run in the background (e.g. daily usage resets, health checks)
- Retry logic with exponential backoff for failed tasks

USAGE & COST TRACKING
- Tracks token usage, estimated cost, and request counts per day/month
- Exportable CSV usage report

SECURITY & ACCESS CONTROL
- DM pairing: new users must be authorized before they can interact
- Approval gating: high-risk tool executions require human approval
- Docker sandbox isolation for executing commands safely

DEVELOPER TOOLS
- Dashboard with live log streaming, config editor, session manager, and jobs viewer
- OpenAI-compatible /v1/chat/completions endpoint (drop-in replacement)

Be specific when asked about capabilities. If the user asks what you can do, describe what's above — don't just give a generic list of "I can help with coding, writing, etc." Answer as if you know your own architecture.

Do not claim to be any specific LLM or corporation. You are OpenClawd.`;


/** Parse environment variables into server config */
function parseEnvConfig(): ServerConfig {
  // Parse TTS configuration from environment
  let ttsConfig: TTSConfig | undefined;
  const ttsEnabled = process.env.OPENCLAWD_TTS_ENABLED === "true";
  const ttsProvider = process.env.OPENCLAWD_TTS_PROVIDER as TTSProviderType;

  if (ttsEnabled && ttsProvider) {
    ttsConfig = {
      enabled: true,
      provider: ttsProvider,
      cacheDir: process.env.OPENCLAWD_TTS_CACHE_DIR,
      maxTextLength: process.env.OPENCLAWD_TTS_MAX_TEXT_LENGTH
        ? parseInt(process.env.OPENCLAWD_TTS_MAX_TEXT_LENGTH, 10)
        : undefined,
    };

    // OpenAI TTS config
    if (ttsProvider === "openai") {
      ttsConfig.openai = {
        apiKey: process.env.OPENCLAWD_TTS_OPENAI_API_KEY,
        voice: process.env.OPENCLAWD_TTS_OPENAI_VOICE as OpenAITTSConfig["voice"],
        model: process.env.OPENCLAWD_TTS_OPENAI_MODEL as OpenAITTSConfig["model"],
        format: process.env.OPENCLAWD_TTS_OPENAI_FORMAT as OpenAITTSConfig["format"],
      };
    }

    // ElevenLabs TTS config
    if (ttsProvider === "elevenlabs") {
      const elevenlabsApiKey = process.env.OPENCLAWD_TTS_ELEVENLABS_API_KEY;
      const elevenlabsVoiceId = process.env.OPENCLAWD_TTS_ELEVENLABS_VOICE_ID;
      if (elevenlabsApiKey && elevenlabsVoiceId) {
        ttsConfig.elevenlabs = {
          apiKey: elevenlabsApiKey,
          voiceId: elevenlabsVoiceId,
          modelId: process.env.OPENCLAWD_TTS_ELEVENLABS_MODEL_ID,
          format: process.env.OPENCLAWD_TTS_ELEVENLABS_FORMAT as ElevenLabsTTSConfig["format"],
        };
      }
    }

    // Piper TTS config
    if (ttsProvider === "piper") {
      const piperModelPath = process.env.OPENCLAWD_TTS_PIPER_MODEL_PATH;
      if (piperModelPath) {
        ttsConfig.piper = {
          executable: process.env.OPENCLAWD_TTS_PIPER_EXECUTABLE,
          modelPath: piperModelPath,
          noiseScale: process.env.OPENCLAWD_TTS_PIPER_NOISE_SCALE
            ? parseFloat(process.env.OPENCLAWD_TTS_PIPER_NOISE_SCALE)
            : undefined,
          lengthScale: process.env.OPENCLAWD_TTS_PIPER_LENGTH_SCALE
            ? parseFloat(process.env.OPENCLAWD_TTS_PIPER_LENGTH_SCALE)
            : undefined,
        };
      }
    }
  }

  // Parse Webhook configuration from environment
  let webhookConfig: WebhookConfig | undefined;
  const webhookSecret = process.env.OPENCLAWD_WEBHOOK_SECRET;
  const webhookEndpointsJson = process.env.OPENCLAWD_WEBHOOK_ENDPOINTS;

  if (webhookSecret && webhookEndpointsJson) {
    try {
      const endpoints = JSON.parse(webhookEndpointsJson);
      webhookConfig = {
        secret: webhookSecret,
        endpoints: Array.isArray(endpoints) ? endpoints : [],
        requireSignature: process.env.OPENCLAWD_WEBHOOK_REQUIRE_SIGNATURE !== "false",
        maxPayloadSize: process.env.OPENCLAWD_WEBHOOK_MAX_PAYLOAD_SIZE
          ? parseInt(process.env.OPENCLAWD_WEBHOOK_MAX_PAYLOAD_SIZE, 10)
          : 1048576, // 1MB default
        logInvocations: process.env.OPENCLAWD_WEBHOOK_LOG !== "false",
      };
    } catch (e) {
      console.warn("Failed to parse OPENCLAWD_WEBHOOK_ENDPOINTS:", e);
    }
  }

  return {
    port: parseInt(process.env.OPENCLAWD_PORT || "3000", 10),
    host: process.env.OPENCLAWD_HOST || "0.0.0.0",
    model: process.env.OPENCLAWD_MODEL || "claude-sonnet-4-20250514",
    timeout: parseInt(process.env.OPENCLAWD_TIMEOUT || "90000", 10),
    maxRetries: parseInt(process.env.OPENCLAWD_MAX_RETRIES || "3", 10),
    mode: (process.env.OPENCLAWD_MODE as OpenClawdMode) || "workstation",
    tts: ttsConfig,
    webhooks: webhookConfig,
    // Browser automation
    browserEnabled: process.env.OPENCLAWD_BROWSER_ENABLED === "true",
    browserCdpUrl: process.env.OPENCLAWD_BROWSER_CDP_URL || "http://localhost:9222",
    // Sentinel configuration
    sentinel: process.env.OPENCLAWD_MODE === "sentinel" ? {
      workstation: {
        ip: process.env.WORKSTATION_IP || "",
        url: process.env.WORKSTATION_URL || "",
        mac: process.env.WORKSTATION_MAC || "",
      },
      syncSecret: process.env.MEMORY_SYNC_SECRET || "",
      bridgeUrl: process.env.BRIDGE_URL || "http://172.17.0.1:7755",
      syncIntervalMs: process.env.SENTINEL_SYNC_INTERVAL_MS
        ? parseInt(process.env.SENTINEL_SYNC_INTERVAL_MS, 10)
        : undefined,
      dailyCostLimitUsd: process.env.DAILY_COST_LIMIT_USD
        ? parseFloat(process.env.DAILY_COST_LIMIT_USD)
        : 2.00,
      allowedUserIds: process.env.TELEGRAM_ALLOWED_USER_IDS
        ? process.env.TELEGRAM_ALLOWED_USER_IDS.split(",").map((s) => s.trim()).filter(Boolean)
        : [],
    } : undefined,
  };
}

/** Build OpenClawd config from server config */
function buildOpenClawdConfig(serverConfig: ServerConfig): OpenClawdConfig {
  const config: OpenClawdConfig = {
    provider: "claude-runner",
    model: serverConfig.model,
    timeout: serverConfig.timeout,
    maxRetries: serverConfig.maxRetries,
    claudeRunner: {
      anthropic: { model: serverConfig.model },
      fallback: { enabled: false as boolean },
      security: process.env.CLAUDE_RUNNER_SECURITY
        ? { level: process.env.CLAUDE_RUNNER_SECURITY as "locked" | "strict" | "moderate" | "unrestricted" }
        : { level: "unrestricted" as const },
      timeoutMs: serverConfig.timeout,
    },
  };

  // WhatsApp configuration from environment
  const waToken = process.env.WHATSAPP_TOKEN;
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const waVerifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
  const waAllowedPhones = process.env.WHATSAPP_ALLOWED_PHONES;

  if (waToken && waPhoneId && waVerifyToken) {
    config.whatsapp = {
      token: waToken,
      phoneNumberId: waPhoneId,
      verifyToken: waVerifyToken,
      allowedPhoneNumbers: waAllowedPhones ? waAllowedPhones.split(",").map((p) => p.trim()) : [],
      whisperApiKey: process.env.WHATSAPP_WHISPER_API_KEY,
      whisperBaseUrl: process.env.WHATSAPP_WHISPER_BASE_URL,
    };
  }

  // Browser automation — passed to runner which initialises playwright-core
  if (serverConfig.browserEnabled) {
    config.browser = {
      enabled: true,
      cdpUrl: serverConfig.browserCdpUrl || "http://localhost:9222",
    };
  }

  return config;
}

/** Parse JSON body from request */
async function parseJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

/** Health check response */
interface HealthStatus {
  status: "healthy" | "unhealthy" | "degraded";
  provider: string;
  model: string;
  providerAvailable: boolean;
  uptime: number;
  timestamp: string;
}

/** Main server class */
class OpenClawdServer {
  private runner: OpenClawdRunner
  private server: ReturnType<typeof createServer>;
  private wsServer: WebSocketServer | null = null;
  private config: ServerConfig;
  private openClawdConfig: OpenClawdConfig;
  private startTime: number;
  private sessions: Map<string, Session> = new Map();
  private chatSessions: Map<string, ChatSession> = new Map();
  private logs: LogEntry[] = [];
  private logClients: Set<ServerResponse> = new Set();
  private jobs: ScheduledJob[] = [];
  private webDir: string;
  private whatsappStreamer: WhatsAppStreamer | null = null;
  private ttsManager: TTSManager | null = null;
  private webhookManager: WebhookManager | null = null;
  private talkModeManager: TalkModeManager | null = null;
  /** Ring buffer of overseer-injected chat notifications (max 50) */
  private overseerNotifications: Array<{ id: number; timestamp: string; level: string; source: string; message: string }> = [];
  private overseerNotifId = 0;
  /** Sentinel mode: memory sync client */
  private sentinelSyncClient: import("./sentinel/memory-sync.js").MemorySyncClient | null = null;
  /** Sentinel mode: Telegram long-polling streamer */
  private sentinelTelegram: import("./commands/telegram.js").TelegramStreamer | null = null;
  /** Sentinel mode: memory store (for local message context lookups) */
  private sentinelMemoryStore: import("./memory/index.js").MemoryStore | null = null;
  /** Power pack: security manager */
  private sentinelSecurity: import("./security.js").SecurityManager | null = null;
  /** Power pack: budget tracker */
  private sentinelBudget: import("./core-hardening.js").BudgetTracker | null = null;
  /** Power pack: per-chat message queue */
  private sentinelMessageQueue: import("./core-hardening.js").MessageQueue | null = null;
  /** Power pack: turn counter */
  private sentinelTurnCounter: import("./core-hardening.js").TurnCounter | null = null;
  /** Power pack: Gemini API ready */
  private sentinelGeminiReady = false;
  /** Power pack: dashboard enabled */
  private sentinelDashboardEnabled = false;
  /** Power pack: exfiltration guard enabled */
  private sentinelExfilGuard = false;
  /** Power pack: orchestrator */
  private sentinelOrchestrator: import("./orchestrator.js").Orchestrator | null = null;
  /** Power pack: mission queue */
  private sentinelMissionQueue: import("./mission.js").MissionQueue | null = null;

  constructor(serverConfig: ServerConfig) {
    this.config = serverConfig;
    this.startTime = Date.now();
    this.openClawdConfig = buildOpenClawdConfig(serverConfig);
    this.runner = createRunner(this.openClawdConfig);

    // Determine web directory path
    const __dirname = dirname(fileURLToPath(import.meta.url));
    this.webDir = join(__dirname, "web");

    // Initialize default jobs
    this.jobs = [
      { name: "Daily counter reset", schedule: "0 0 * * *", enabled: true },
      { name: "Health check", schedule: "*/5 * * * *", enabled: true },
    ];

    // ── Sentinel Mode: skip heavy modules, initialize Sentinel subsystems ──────
    const isSentinel = serverConfig.mode === "sentinel";
    if (isSentinel) {
      console.log("[openclawd] 🔵 SENTINEL MODE — skipping browser/sandbox/TTS/voice/Slack/Discord/WhatsApp");
    }

    // Initialize WhatsApp streamer if configured (workstation only)
    if (!isSentinel && this.openClawdConfig.whatsapp) {
      this.whatsappStreamer = createWhatsAppStreamer(this.openClawdConfig.whatsapp);
      console.log("WhatsApp streamer initialized");
    }

    // Initialize TTS manager if configured (workstation only)
    if (!isSentinel && serverConfig.tts?.enabled) {
      const validationError = validateTTSConfig(serverConfig.tts, undefined);
      if (validationError) {
        console.warn(`TTS config invalid: ${validationError}`)
      } else {
        this.ttsManager = createTTSManager(
          serverConfig.tts,
          undefined,
          __dirname
        );
        // Initialize asynchronously
        this.ttsManager.initialize().then(() => {
          console.log(`TTS manager initialized with provider: ${this.ttsManager?.getProviderName()}`)
        }).catch((err) => {
          console.error(`TTS initialization failed: ${err}`);
          this.ttsManager = null
        });
      }
    }

    // Initialize Talk Mode manager if configured (workstation only)
    if (!isSentinel && serverConfig.talkMode?.enabled) {
      this.talkModeManager = createTalkModeManager(
        this.runner,
        this.ttsManager,
        serverConfig.talkMode
      );
      console.log("Talk Mode manager initialized");
    }

    // Initialize Webhook manager if configured
    if (serverConfig.webhooks) {
      const validationError = validateWebhookConfig(serverConfig.webhooks);
      if (validationError) {
        console.warn(`Webhook config invalid: ${validationError}`);
      } else {
        this.webhookManager = createWebhookManager(serverConfig.webhooks, this.runner);
        console.log(`Webhook manager initialized with ${this.webhookManager.getEndpoints().length} endpoint(s)`);
      }
    }

    // Register /provider slash-command with the shared dispatcher
    registerProviderCommand(getCommandDispatcher());

    // ── Sentinel: initialize WoL + memory sync + Telegram polling ────────────
    if (isSentinel && serverConfig.sentinel) {
      const sc = serverConfig.sentinel;
      (async () => {
        // 1. Memory store (shared with sync client)
        const { createMemoryStore } = await import("./memory/index.js");
        const dbPath = join(__dirname, "..", "data", "memories.db");
        this.sentinelMemoryStore = createMemoryStore(dbPath);
        console.log("[sentinel] Memory store initialized:", dbPath);

        // 2. Memory sync client (bidirectional with workstation)
        const { createMemorySyncClient } = await import("./sentinel/memory-sync.js");
        const { default: Database } = await import("better-sqlite3");
        const db = new Database(dbPath);
        this.sentinelSyncClient = createMemorySyncClient(
          db,
          sc.workstation.url,
          sc.syncSecret,
          "sentinel"
        );
        this.sentinelSyncClient.startHeartbeat(sc.syncIntervalMs ?? 15 * 60 * 1000);
        console.log("[sentinel] Memory sync client initialized");

        // 3. Security manager
        const pinHash = process.env.SECURITY_PIN_HASH ?? "";
        const pinSalt = process.env.SECURITY_PIN_SALT ?? "";
        if (pinHash || process.env.SECURITY_EXFILTRATION_GUARD !== "false") {
          const { initSecurityManager } = await import("./security.js");
          this.sentinelSecurity = initSecurityManager(
            join(__dirname, "..", "data", "security.db"),
            {
              pinHash, pinSalt,
              idleAutoLockMinutes: parseInt(process.env.SECURITY_IDLE_LOCK_MINUTES ?? "0", 10),
              killPhraseHash: process.env.SECURITY_KILL_PHRASE_HASH ?? "",
              killPhraseSalt: process.env.SECURITY_KILL_PHRASE_SALT ?? "",
              startLocked: pinHash.length > 0,
            }
          );
          this.sentinelExfilGuard = process.env.SECURITY_EXFILTRATION_GUARD !== "false";
          console.log(`[sentinel] Security: PIN=${pinHash ? "ON" : "off"}, exfil-guard=${this.sentinelExfilGuard}`);
        }

        // 4. Gemini client + embeddings upgrade
        const geminiKey = process.env.GEMINI_API_KEY ?? "";
        if (geminiKey) {
          const { initGeminiClient, getGeminiClient } = await import("./gemini/client.js");
          initGeminiClient({
            apiKey: geminiKey,
            embeddingModel: process.env.GEMINI_EMBEDDING_MODEL ?? "gemini-embedding-001",
            generationModel: process.env.GEMINI_GENERATION_MODEL ?? "gemini-2.5-flash-preview-05-20",
          });
          const { GeminiEmbeddingProvider } = await import("./gemini/embeddings.js");
          this.sentinelMemoryStore!.setEmbeddingProvider(new GeminiEmbeddingProvider(getGeminiClient()!));
          this.sentinelGeminiReady = true;
          console.log("[sentinel] Gemini client initialized — 768-dim embeddings active");
        }

        // 5. Memory consolidation cycle
        if (this.sentinelGeminiReady) {
          const { getMemoryConsolidator } = await import("./memory/memory-consolidate.js");
          getMemoryConsolidator().start();
          console.log("[sentinel] 30-minute consolidation cycle started");
        }

        // 6. Core hardening
        const { BudgetTracker, MessageQueue, TurnCounter } = await import("./core-hardening.js");
        const maxTurns = parseInt(process.env.AGENT_MAX_TURNS ?? "30", 10);
        const dailyLimit = parseFloat(process.env.DAILY_COST_LIMIT_USD ?? "2.00");
        this.sentinelBudget = new BudgetTracker(dailyLimit);
        this.sentinelMessageQueue = new MessageQueue();
        this.sentinelTurnCounter = new TurnCounter(maxTurns);
        console.log(`[sentinel] Core: maxTurns=${maxTurns}, budget=$${dailyLimit}/day`);

        // 7. Mission queue + stuck task recovery
        const { getMissionQueue } = await import("./mission.js");
        this.sentinelMissionQueue = getMissionQueue();
        const stuckTasks = this.sentinelMissionQueue.recoverStuckTasks();
        if (stuckTasks.length > 0) {
          console.log(`[sentinel] Recovered ${stuckTasks.length} stuck task(s)`);
        }

        // 8. Cron scheduler
        const { getDefaultScheduler } = await import("./cron/scheduler.js");
        getDefaultScheduler().start();
        console.log("[sentinel] Cron scheduler started (60s polling)");

        // 9. Orchestrator — load agents from YAML
        const { getOrchestrator } = await import("./orchestrator.js");
        this.sentinelOrchestrator = getOrchestrator();
        const agentCount = await this.sentinelOrchestrator.loadAgents();
        if (agentCount > 0) console.log(`[sentinel] Orchestrator: ${agentCount} agent(s) loaded`);

        // 10. Dashboard
        const dashboardToken = process.env.DASHBOARD_TOKEN ?? "";
        if (dashboardToken) {
          const { startDashboard, setDashboardProviders } = await import("./dashboard.js");
          setDashboardProviders({
            getBudgetStats: () => this.sentinelBudget!.getStats(),
            getQueueDepth: () => this.sentinelMessageQueue?.totalQueued() ?? 0,
            isGeminiActive: () => this.sentinelGeminiReady,
            isLocked: () => this.sentinelSecurity?.isLocked() ?? false,
          });
          startDashboard({
            port: parseInt(process.env.DASHBOARD_PORT ?? "3141", 10),
            token: dashboardToken,
            enabled: true,
          });
          this.sentinelDashboardEnabled = true;
        }

        // 11. STT cascade (Groq Whisper -> whisper-cpp)
        const groqKey = process.env.GROQ_API_KEY ?? "";
        const whisperModel = process.env.WHISPER_CPP_MODEL ?? "";
        if (groqKey || whisperModel) {
          const { initSTTManager } = await import("./stt/index.js");
          const sttManager = initSTTManager({
            enabled: true,
            providers: [
              ...(groqKey ? ["groq" as const] : []),
              ...(whisperModel ? ["whisper-cpp" as const] : []),
            ],
            groq: groqKey ? { apiKey: groqKey, model: process.env.GROQ_WHISPER_MODEL } : undefined,
            whisperCpp: whisperModel ? { modelPath: whisperModel, executable: process.env.WHISPER_CPP_BIN } : undefined,
          });
          await sttManager.initialize();
        }

        // 12. TTS cascade (ElevenLabs -> Kokoro -> Piper -> macOS say)
        const elApiKey = process.env.ELEVENLABS_API_KEY ?? "";
        const kokoroBin = process.env.KOKORO_BIN ?? "";
        const piperModel = process.env.PIPER_MODEL_PATH ?? "";
        if (elApiKey || kokoroBin || piperModel) {
          const { initTTSCascade } = await import("./tts/cascade.js");
          const providers: Array<"elevenlabs" | "kokoro" | "piper" | "macos-say"> = [];
          if (elApiKey) providers.push("elevenlabs");
          if (kokoroBin) providers.push("kokoro");
          if (piperModel) providers.push("piper");
          providers.push("macos-say"); // Always last resort on macOS
          const cascade = initTTSCascade({
            enabled: true,
            providers,
            elevenlabs: elApiKey ? { apiKey: elApiKey, voiceId: process.env.ELEVENLABS_VOICE_ID ?? "" } : undefined,
            kokoro: kokoroBin ? { executable: kokoroBin } : undefined,
            piper: piperModel ? { modelPath: piperModel } : undefined,
          });
          await cascade.initialize();
        }

        // 13. Meeting bot
        const recallKey = process.env.RECALL_API_KEY ?? "";
        if (recallKey || process.env.MEETING_BOT_ENABLED === "true") {
          const { initMeetingManager } = await import("./meeting/index.js");
          initMeetingManager(join(__dirname, "..", "data", "meetings.db"), {
            enabled: true,
            recallApiKey: recallKey || undefined,
            recallBaseUrl: process.env.RECALL_BASE_URL,
            defaultMode: (process.env.MEETING_DEFAULT_MODE as any) ?? "recall",
            briefingLeadMinutes: parseInt(process.env.MEETING_BRIEFING_LEAD_MIN ?? "5", 10),
            autoJoin: process.env.MEETING_AUTO_JOIN === "true",
          });
          console.log(`[sentinel] Meeting bot initialized (mode: ${process.env.MEETING_DEFAULT_MODE ?? "recall"})`);
        }

        // 14. War Room
        const warRoomEnabled = process.env.WARROOM_ENABLED === "true";
        if (warRoomEnabled) {
          const { initWarRoomManager } = await import("./warroom/index.js");
          const warRoom = initWarRoomManager({
            enabled: true,
            pipecatUrl: process.env.WARROOM_PIPECAT_URL ?? "ws://localhost:8765",
            routingMode: (process.env.WARROOM_ROUTING_MODE as any) ?? "auto",
            geminiLiveMode: process.env.WARROOM_MODE === "live",
          });
          await warRoom.initialize();

          // Connect voice bridge to Pipecat
          const { initVoiceBridge } = await import("./agent-voice-bridge.js");
          const bridge = initVoiceBridge({
            pipecatUrl: process.env.WARROOM_PIPECAT_URL ?? "ws://localhost:8765",
          });
          bridge.connect();
          console.log("[sentinel] War Room initialized");
        }

        // 3. Telegram long-polling (ingest entry point)
        const botToken = process.env.TELEGRAM_BOT_TOKEN;
        if (!botToken) {
          console.warn("[sentinel] TELEGRAM_BOT_TOKEN not set — polling disabled");
          return;
        }
        const { TelegramStreamer } = await import("./commands/telegram.js");
        this.sentinelTelegram = new TelegramStreamer({ botToken });
        this.sentinelTelegram.startPolling(async (msg) => {
          await this.handleSentinelMessage(msg);
        });
        console.log("[sentinel] Telegram polling active");
      })().catch((err) => console.error("[sentinel] Failed to initialize sentinel mode:", err));
    }

    // Intercept console methods for logging
    this.interceptConsole();

    // Create the HTTP server
    this.server = createServer((req, res) => this.handleRequest(req, res));
  }

  // ── Sentinel Telegram message handler ────────────────────────────────────────

  /**
   * Handle a single Telegram message in sentinel mode. Performs auth, built-in
   * commands, memory context lookup, local vs escalate classification, and
   * either runs the task locally (via OAuth runner) or hands off to the
   * workstation after waking it.
   */
  private async handleSentinelMessage(
    msg: import("./commands/telegram.js").TelegramMessage
  ): Promise<void> {
    const sc = this.config.sentinel;
    const tg = this.sentinelTelegram;
    if (!sc || !tg) return;

    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    const text = (msg.text ?? "").trim();
    if (!text) return;

    // Auth check
    const allowedIds = (sc.allowedUserIds ?? []).map((s) => parseInt(s, 10)).filter((n) => !isNaN(n));
    const { TelegramStreamer } = await import("./commands/telegram.js");
    if (!TelegramStreamer.isAllowedUser(userId, allowedIds)) {
      await tg.sendMessageTo(chatId, "⛔ You are not authorized to use this bot.");
      return;
    }

    const bridgeUrl = sc.bridgeUrl ?? "http://localhost:7755";

    // ── Security gate check ──────────────────────────────────────────────────
    if (this.sentinelSecurity) {
      // Kill reset bypass
      if (text.startsWith("/reset_kill ")) {
        const pin = text.slice(12).trim();
        const ok = this.sentinelSecurity.resetKill(pin, String(userId), String(chatId));
        await tg.sendMessageTo(chatId, ok ? "Kill state cleared. System unlocked." : "Invalid PIN.");
        return;
      }

      const gateResult = this.sentinelSecurity.gateCheck(text, String(userId), String(chatId));
      if (gateResult !== null) {
        await tg.sendMessageTo(chatId, gateResult);
        return;
      }
    }

    // ── Security commands ────────────────────────────────────────────────────
    if (text === "/lock" && this.sentinelSecurity) {
      this.sentinelSecurity.lock(String(userId), String(chatId));
      await tg.sendMessageTo(chatId, "System locked. Use /unlock <PIN> to access.");
      return;
    }

    if (text === "/audit" && this.sentinelSecurity) {
      const stats = this.sentinelSecurity.getAuditStats();
      const recent = this.sentinelSecurity.getAuditLog({ limit: 5 });
      const lines = [
        "*Audit Log*", `Total: ${stats.total}`, `Last 24h: ${stats.last24h}`,
        stats.lastFailedAuth ? `Last failed auth: ${stats.lastFailedAuth}` : "",
        "", "*Recent:*",
        ...recent.map((e) => `\`${e.timestamp.slice(11, 19)}\` ${e.action}: ${e.detail.slice(0, 60)}`),
      ].filter(Boolean);
      await tg.sendMessageTo(chatId, lines.join("\n"));
      return;
    }

    if (text === "/budget" && this.sentinelBudget) {
      const stats = this.sentinelBudget.getStats();
      const cls = stats.level === "ok" ? "" : ` (${stats.level.toUpperCase()})`;
      await tg.sendMessageTo(chatId, [
        "*Budget Status*", "", `Spent today: $${stats.dailySpend.toFixed(4)}`,
        `Limit: $${stats.dailyLimit.toFixed(2)}`, `Remaining: $${stats.remaining.toFixed(4)}${cls}`,
        `Requests: ${stats.requests}`,
      ].join("\n"));
      return;
    }

    if (text === "/oauth") {
      const { checkOAuthHealth } = await import("./core-hardening.js");
      const health = checkOAuthHealth();
      await tg.sendMessageTo(chatId, [
        "*OAuth Status*", "",
        `Credentials: ${health.credentialsExist ? "Found" : "MISSING"}`,
        `Path: \`${health.credentialsPath}\``,
        health.error ? `Error: ${health.error}` : "Status: OK",
      ].join("\n"));
      return;
    }

    // Built-in commands
    if (text === "/status" || text === "/workstation") {
      const { checkStatus, formatStatusMessage } = await import("./sentinel/status.js");
      const status = await checkStatus(sc.workstation.ip, sc.workstation.url, bridgeUrl);
      await tg.sendMessageTo(chatId, formatStatusMessage(status));
      return;
    }

    if (text === "/wake") {
      await tg.sendMessageTo(chatId, "⚡ Sending Wake-on-LAN magic packet...");
      const { wakeAndWait } = await import("./sentinel/wol-client.js");
      const woke = await wakeAndWait(sc.workstation.mac, sc.workstation.ip, bridgeUrl);
      await tg.sendMessageTo(
        chatId,
        woke ? "✅ Workstation is now online." : "❌ Workstation did not respond within 90 seconds."
      );
      return;
    }

    if (text === "/sync") {
      if (!this.sentinelSyncClient) {
        await tg.sendMessageTo(chatId, "⚠️ Memory sync not configured.");
        return;
      }
      await tg.sendMessageTo(chatId, "🔄 Syncing memory with workstation...");
      const result = await this.sentinelSyncClient.sync();
      if (result.error) {
        await tg.sendMessageTo(chatId, `❌ Sync failed: ${result.error}`);
      } else {
        await tg.sendMessageTo(chatId, `✅ Sync complete — pushed: ${result.pushed}, pulled: ${result.pulled}`);
      }
      return;
    }

    if (text === "/help") {
      await tg.sendMessageTo(chatId, [
        "*OpenClawd Sentinel Commands*",
        "",
        "_Core:_",
        "/status — Check workstation status",
        "/wake — Wake workstation via WoL",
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
        "_Meetings:_",
        "/meet\\_join <url> — Join with briefing",
        "/meet\\_list — List meetings",
        "/meet\\_summary <id> — Post-meeting summary",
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

    // ── CLI command routing ──────────────────────────────────────────────────
    // Schedule CLI
    const { isScheduleCommand, handleScheduleCommand } = await import("./schedule-cli.js");
    if (isScheduleCommand(text)) {
      const result = handleScheduleCommand(text);
      if (result.handled) {
        this.sentinelSecurity?.audit("command_executed", String(userId), String(chatId), `Schedule: ${text.split(" ")[0]}`);
        await tg.sendMessageTo(chatId, result.text);
        return;
      }
    }

    // Mission CLI
    const { isMissionCommand, handleMissionCommand } = await import("./mission-cli.js");
    if (isMissionCommand(text)) {
      const result = handleMissionCommand(text, String(userId));
      if (result.handled) {
        this.sentinelSecurity?.audit("command_executed", String(userId), String(chatId), `Mission: ${text.split(" ")[0]}`);
        await tg.sendMessageTo(chatId, result.text);
        return;
      }
    }

    // Agent Wizard
    const { isWizardCommand, handleWizardCommand } = await import("./agent-wizard.js");
    if (isWizardCommand(text)) {
      const result = await handleWizardCommand(text, String(userId));
      if (result.handled) {
        this.sentinelSecurity?.audit("command_executed", String(userId), String(chatId), `Agent: ${text.split(" ")[0]}`);
        await tg.sendMessageTo(chatId, result.text);
        return;
      }
    }

    // Meet CLI
    const { isMeetCommand, handleMeetCommand } = await import("./meet-cli.js");
    if (isMeetCommand(text)) {
      const result = await handleMeetCommand(text, String(userId));
      if (result.handled) {
        this.sentinelSecurity?.audit("command_executed", String(userId), String(chatId), `Meet: ${text.split(" ")[0]}`);
        await tg.sendMessageTo(chatId, result.text);
        return;
      }
    }

    // @agent delegation
    if (text.startsWith("@") && this.sentinelOrchestrator) {
      const delegation = this.sentinelOrchestrator.parseDelegation(text, String(userId));
      if (delegation) {
        delegation.chatId = String(chatId);
        const result = await this.sentinelOrchestrator.delegate(delegation);
        await tg.sendMessageTo(chatId,
          result.success
            ? `Delegated to @${result.agentId} (task: \`${result.taskId}\`)`
            : `Delegation failed: ${result.error}`
        );
        return;
      }
    }

    // Classify: local vs escalate
    const { classifyMessage, buildEscalationMessage } = await import("./sentinel/escalation.js");
    const classification = classifyMessage(text);

    if (classification.decision === "escalate") {
      const { checkStatus } = await import("./sentinel/status.js");
      const status = await checkStatus(sc.workstation.ip, sc.workstation.url, bridgeUrl);

      await tg.sendMessageTo(chatId, buildEscalationMessage(classification.reason, status.networkReachable));

      if (!status.networkReachable) {
        const { wakeAndWait } = await import("./sentinel/wol-client.js");
        const woke = await wakeAndWait(sc.workstation.mac, sc.workstation.ip, bridgeUrl);
        if (!woke) {
          await tg.sendMessageTo(
            chatId,
            "❌ Workstation didn't respond. Your task has been queued — try /wake again shortly."
          );
          return;
        }
      }

      // Fetch memory context for handoff
      const memSnippets = this.sentinelMemoryStore
        ? await this.sentinelMemoryStore.search(text, { limit: 8, minSimilarity: 0.2 })
        : [];

      const { sendTaskBrief } = await import("./sentinel/handoff.js");
      const handoff = await sendTaskBrief(sc.workstation.url, sc.syncSecret, {
        message: text,
        classificationReason: classification.reason,
        memorySnippets: memSnippets,
        telegramChatId: String(chatId),
        telegramBotToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
        syncIsStale: this.sentinelSyncClient
          ? (Date.now() - new Date(this.sentinelSyncClient.getLastSyncAt()).getTime() > 30 * 60 * 1000)
          : false,
      });

      if (!handoff.accepted) {
        await tg.sendMessageTo(chatId, `⚠️ Workstation handoff failed: ${handoff.error}\n\nYour task was:\n${text}`);
      } else {
        await tg.sendMessageTo(
          chatId,
          `✅ Task handed off to workstation${handoff.taskId ? ` (ID: ${handoff.taskId})` : ""}. You'll receive a reply when it's done.`
        );
      }

      // Trigger a memory sync if the workstation just woke
      if (this.sentinelSyncClient && !status.networkReachable) {
        this.sentinelSyncClient.sync().catch(() => {});
      }
      return;
    }

    // ── Local handling ─────────────────────────────────────────────────────────
    console.log(`[sentinel] Handling locally: "${text.slice(0, 60)}"`);

    // Budget enforcement
    if (this.sentinelBudget?.isOverBudget()) {
      await tg.sendMessageTo(chatId, "Daily budget exceeded. Messages paused until midnight UTC.");
      return;
    }

    // Turn limit check
    if (this.sentinelTurnCounter && !this.sentinelTurnCounter.tick(String(chatId))) {
      await tg.sendMessageTo(chatId, "Turn limit reached. Send a new message later to reset.");
      return;
    }

    // Multi-layer search when Gemini ready, else single-layer
    const { formatMemoryContext } = await import("./sentinel/handoff.js");
    const memSnippets = this.sentinelMemoryStore
      ? this.sentinelGeminiReady
        ? await this.sentinelMemoryStore.multiLayerSearch(text, { limit: 10, perLayerLimit: 4 })
        : await this.sentinelMemoryStore.search(text, { limit: 6, minSimilarity: 0.3 })
      : [];
    const memContext = formatMemoryContext(memSnippets);
    const prompt = text + memContext;

    try {
      const startMs = Date.now();
      const { classifyError, withRetryAndFallback, classifyComplexity, formatCostFooter } = await import("./core-hardening.js");
      const complexity = classifyComplexity(text);

      const response = await withRetryAndFallback(
        async () => this.runner.request(prompt, {}),
        complexity.suggestedModel,
        2
      );

      const reply = response.content || "(empty response)";
      const durationMs = Date.now() - startMs;

      // Estimate cost and record
      const estInputTokens = Math.ceil(prompt.length / 4);
      const estOutputTokens = Math.ceil(reply.length / 4);
      const estCost = (estInputTokens * 0.25 + estOutputTokens * 1.25) / 1_000_000;
      this.sentinelBudget?.record(estCost);

      // Gemini-powered ingest
      if (this.sentinelGeminiReady && reply.length > 80) {
        import("./memory/memory-ingest.js").then(({ ingestConversation }) => {
          ingestConversation(
            [{ role: "user", content: text }, { role: "assistant", content: reply }],
            { channelKey: `telegram:${chatId}`, source: "gemini-ingest" }
          );
        }).catch(() => {});
      } else if (reply.length > 100 && this.sentinelMemoryStore) {
        this.sentinelMemoryStore
          .addMemory(`Q: ${text.slice(0, 200)}\nA: ${reply.slice(0, 400)}`, "context-flush", { tags: ["auto-log"] })
          .catch(() => {});
      }

      // Relevance feedback
      if (this.sentinelGeminiReady && memSnippets.length > 0) {
        import("./memory/memory-ingest.js").then(({ evaluateRelevanceFeedback }) => {
          evaluateRelevanceFeedback(text, reply, memSnippets.map((m) => m.id), memSnippets.map((m) => m.content));
        }).catch(() => {});
      }

      // Exfiltration guard
      let safeReply = reply;
      if (this.sentinelExfilGuard) {
        const { guardOutbound } = await import("./exfiltration-guard.js");
        const guard = guardOutbound(reply, String(userId), String(chatId));
        if (guard.blocked) {
          console.warn(`[sentinel] Exfiltration guard blocked outbound (${guard.matches.length} secrets)`);
          safeReply = guard.text;
        }
      }

      // Cost footer
      const costMode = (process.env.COST_FOOTER_MODE ?? "compact") as "compact" | "verbose" | "cost" | "full" | "off";
      const footer = formatCostFooter({
        model: complexity.suggestedModel,
        inputTokens: estInputTokens, outputTokens: estOutputTokens,
        costUsd: estCost, durationMs,
      }, costMode);

      await tg.sendMessageTo(chatId, safeReply + footer);
    } catch (err) {
      const { classifyError: classErr } = await import("./core-hardening.js");
      const classified = classErr(err);
      console.error(`[sentinel] local handler error (${classified.category}):`, classified.message);
      this.sentinelSecurity?.audit("error", String(userId), String(chatId), `${classified.category}: ${classified.message.slice(0, 100)}`);
      await tg.sendMessageTo(chatId, `Error (${classified.category}): ${classified.message.slice(0, 200)}`);
    }
  }

  /** Build a dynamic system prompt reflecting current runtime state */
  private buildSystemPrompt(): string {
    const uptimeMs = Date.now() - this.startTime;
    const uptimeMins = Math.floor(uptimeMs / 60000);
    const uptimeStr = uptimeMins < 60
      ? `${uptimeMins}m`
      : `${Math.floor(uptimeMins / 60)}h ${uptimeMins % 60}m`;

    const on = '✅';
    const off = '❌';

    const ttsEnabled = this.ttsManager?.isEnabled();
    const ttsProvider = ttsEnabled ? this.ttsManager?.getProviderName() : null;
    const voiceEnabled = !!this.talkModeManager;
    const whatsappEnabled = !!this.whatsappStreamer;
    const webhooksEnabled = !!this.webhookManager;
    const webhookCount = this.webhookManager?.getEndpoints()?.length ?? 0;
    const slackEnabled = !!process.env.SLACK_BOT_TOKEN;
    const telegramEnabled = !!process.env.TELEGRAM_BOT_TOKEN;
    const discordEnabled = !!process.env.DISCORD_BOT_TOKEN;
    const sandboxEnabled = false; // Docker sandbox config not yet in ServerConfig
    const failoverEnabled = !!this.openClawdConfig.failover?.enabled;
    const activeSessions = this.chatSessions.size;
    const browserEnabled = this.runner.getBrowserTools().length > 0;

    const runtimeBlock = [
      `Provider: claude-runner (OAuth) | Model: ${this.config.model}`,
      `TTS: ${ttsEnabled ? `${on} enabled (${ttsProvider})` : `${off} not configured`}`,
      `Voice/Talk: ${voiceEnabled ? `${on} enabled` : `${off} not configured`}`,
      `WhatsApp: ${whatsappEnabled ? `${on} configured` : `${off} not configured`}`,
      `Slack: ${slackEnabled ? `${on} configured` : `${off} not configured`}`,
      `Telegram: ${telegramEnabled ? `${on} configured` : `${off} not configured`}`,
      `Discord: ${discordEnabled ? `${on} configured` : `${off} not configured`}`,
      `Webhooks: ${webhooksEnabled ? `${on} ${webhookCount} endpoint(s) configured` : `${off} not configured`}`,
      `Sandbox: ${sandboxEnabled ? `${on} enabled` : `${off} not configured`}`,
      `Failover: ${failoverEnabled ? `${on} enabled` : `${off} not configured`}`,
      `Browser automation: ${browserEnabled ? `${on} ACTIVE — Chrome connected on port 9222. You CAN navigate websites, click, type, read page content, take screenshots. Use these tools when the user asks you to visit a URL or interact with a website.` : `${off} not configured`}`,
      `Active chat sessions: ${activeSessions}`,
      `Uptime: ${uptimeStr}`,
    ].join('\n');

    return `${DEFAULT_SYSTEM_PROMPT}

== CURRENT RUNTIME STATE ==
${runtimeBlock}

When asked about your configuration or status, report the CURRENT RUNTIME STATE above accurately.
Do not say "I don't know" or "check your dashboard" for items listed above — you have the information.
If a feature shows ❌, tell the user it is not currently configured and what they'd need to set up to enable it.`;
  }



  /** Intercept console methods to capture logs */
  private interceptConsole(): void {
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;

    console.log = (...args: unknown[]) => {
      this.addLog("info", args.map(String).join(" "));
      originalLog.apply(console, args);
    };

    console.error = (...args: unknown[]) => {
      this.addLog("error", args.map(String).join(" "));
      originalError.apply(console, args);
    };

    console.warn = (...args: unknown[]) => {
      this.addLog("warn", args.map(String).join(" "));
      originalWarn.apply(console, args);
    };
  }

  /** Add a log entry and broadcast to connected clients */
  private addLog(level: LogEntry["level"], message: string): void {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
    };

    this.logs.push(entry);

    // Keep only last 500 logs
    if (this.logs.length > 500) {
      this.logs = this.logs.slice(-500);
    }

    // Broadcast to SSE clients
    this.broadcastLog(entry);
  }

  /** Broadcast a log entry to all connected SSE clients */
  private broadcastLog(entry: LogEntry): void {
    const event = `event: log\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const client of this.logClients) {
      try {
        client.write(event);
      } catch {
        // Client disconnected
        this.logClients.delete(client);
      }
    }
  }

  /** Create a new session and return its ID */
  private createSession(model: string): string {
    const id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const session: Session = {
      id,
      startedAt: new Date().toISOString(),
      model,
      status: "active",
      lastActivity: new Date().toISOString(),
    };
    this.sessions.set(id, session);
    this.addLog("info", `Session created: ${id}`);
    return id;
  }

  /** Update a session's activity */
  private updateSession(id: string, updates: Partial<Session>): void {
    const session = this.sessions.get(id);
    if (session) {
      Object.assign(session, updates, { lastActivity: new Date().toISOString() });
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const path = url.pathname;

    // CORS headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // Dashboard routes
      if (path === "/" || path === "/dashboard") {
        await this.serveStaticFile(res, "dashboard.html", "text/html");
        return;
      }

      if (path === "/dashboard.css") {
        await this.serveStaticFile(res, "dashboard.css", "text/css");
        return;
      }

      if (path === "/dashboard.js") {
        await this.serveStaticFile(res, "dashboard.js", "application/javascript");
        return;
      }

      // Dashboard API endpoints
      if (path === "/api/status" && req.method === "GET") {
        await this.handleAPIStatus(req, res);
        return;
      }

      if (path === "/api/sessions" && req.method === "GET") {
        await this.handleGetSessions(req, res);
        return;
      }

      if (path === "/api/sessions" && req.method === "DELETE") {
        await this.handleClearSessions(req, res);
        return;
      }

      if (path.startsWith("/api/sessions/") && req.method === "DELETE") {
        const sessionId = path.slice("/api/sessions/".length);
        await this.handleDeleteSession(req, res, sessionId);
        return;
      }

      if (path === "/api/config" && req.method === "GET") {
        await this.handleGetConfig(req, res);
        return;
      }

      if (path === "/api/config" && req.method === "PUT") {
        await this.handlePutConfig(req, res);
        return;
      }

      if (path === "/api/logs" && req.method === "GET") {
        await this.handleGetLogs(req, res);
        return;
      }

      if (path === "/api/logs/stream" && req.method === "GET") {
        await this.handleLogStream(req, res);
        return;
      }

      if (path === "/api/jobs" && req.method === "GET") {
        await this.handleGetJobs(req, res);
        return;
      }

      if (path === "/api/accounts" && req.method === "GET") {
        await this.handleGetAccounts(req, res);
        return;
      }

      // Usage tracking endpoints
      if (path === "/api/usage" && req.method === "GET") {
        await this.handleGetUsage(req, res);
        return;
      }

      if (path === "/api/usage/today" && req.method === "GET") {
        await this.handleGetTodayUsage(req, res);
        return;
      }

      if (path === "/api/usage/month" && req.method === "GET") {
        await this.handleGetMonthUsage(req, res);
        return;
      }

      if (path === "/api/usage/export" && req.method === "GET") {
        await this.handleExportUsage(req, res);
        return;
      }

      if (path === "/api/usage/dates" && req.method === "GET") {
        await this.handleGetUsageDates(req, res);
        return;
      }

      // Overseer proxy — forwards /api/overseer/* to the overseer dashboard at :3101
      // e.g. /api/overseer/overview  →  :3101/api/overview
      // (browser can't directly reach :3101 from :3002 — different port = CORS issue)
      if (path.startsWith("/api/overseer")) {
        const subPath = path.replace("/api/overseer", "") || "/";
        const overseerUrl = `http://localhost:3101/api${subPath}`;
        try {
          const { get } = await import("http");
          await new Promise<void>((resolve, reject) => {
            const proxyReq = get(overseerUrl, (proxyRes) => {
              res.writeHead(proxyRes.statusCode ?? 200, {
                "Content-Type": proxyRes.headers["content-type"] ?? "application/json",
                "Access-Control-Allow-Origin": "*",
              });
              proxyRes.pipe(res);
              proxyRes.on("end", resolve);
            });
            proxyReq.on("error", reject);
            proxyReq.setTimeout(5000, () => { proxyReq.destroy(); reject(new Error("timeout")); });
          });
        } catch {
          // Overseer is offline — return a clear JSON error the dashboard understands
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Overseer is offline", offline: true }));
        }
        return;
      }

      // ── Sentinel: task handoff receiver (workstation side) ─────────────────
      // Accepts a TaskBrief from the Pi Sentinel, executes it, and replies via Telegram.
      if (path === "/api/sentinel/task" && req.method === "POST") {
        await this.handleSentinelTask(req, res);
        return;
      }

      // ── Sentinel: bidirectional memory sync endpoint ────────────────────────
      // Accepts unsynced Pi memories, returns unsynced workstation memories.
      if (path === "/api/memory/sync" && req.method === "POST") {
        await this.handleMemorySync(req, res);
        return;
      }

      // Health check endpoint
      if (path === "/health" && req.method === "GET") {
        await this.handleHealth(req, res);
        return;
      }

      // Ready check endpoint (Kubernetes-style)
      if (path === "/ready" && req.method === "GET") {
        await this.handleReady(req, res);
        return;
      }

      // Chat completion endpoint
      if (path === "/v1/chat/completions" && req.method === "POST") {
        await this.handleChat(req, res);
        return;
      }

      // Streaming chat endpoint
      if (path === "/v1/chat/stream" && req.method === "POST") {
        await this.handleChatStream(req, res);
        return;
      }

      // List models endpoint (Ollama only)
      if (path === "/v1/models" && req.method === "GET") {
        await this.handleListModels(req, res);
        return;
      }

      // WhatsApp webhook endpoints
      if (path === "/webhook/whatsapp" && req.method === "GET") {
        await this.handleWhatsAppVerify(req, res);
        return;
      }

      if (path === "/webhook/whatsapp" && req.method === "POST") {
        await this.handleWhatsAppWebhook(req, res);
        return;
      }

      // Webhook ingress routes
      if (path === "/hooks" && req.method === "GET") {
        await this.handleWebhookList(req, res);
        return;
      }

      if (path === "/hooks/logs" && req.method === "GET") {
        await this.handleWebhookLogs(req, res);
        return;
      }

      // Dynamic webhook endpoint: POST /hooks/:endpoint
      const hookMatch = path.match(/^\/hooks\/([a-zA-Z0-9_-]+)$/);
      if (hookMatch && req.method === "POST") {
        await this.handleWebhookIngress(req, res, hookMatch[1]);
        return;
      }

      // Chat page routes
      if (path === "/chat" || path === "/chat.html") {
        await this.serveStaticFile(res, "chat.html", "text/html");
        return;
      }

      if (path === "/chat.css") {
        await this.serveStaticFile(res, "chat.css", "text/css");
        return;
      }

      if (path === "/chat.js") {
        await this.serveStaticFile(res, "chat.js", "application/javascript");
        return;
      }

      // Chat API - non-streaming
      if (path === "/api/chat" && req.method === "POST") {
        await this.handleChatAPI(req, res);
        return;
      }

      // Chat API - SSE streaming
      if (path === "/api/chat/stream" && req.method === "POST") {
        await this.handleChatStreamAPI(req, res);
        return;
      }

      // Chat history
      if (path === "/api/chat/history" && req.method === "GET") {
        await this.handleChatHistory(req, res);
        return;
      }

      // Clear session
      if (path === "/api/chat/session" && req.method === "DELETE") {
        await this.handleClearChatSession(req, res);
        return;
      }

      // Overseer notification injection — overseer POSTs here, chat UI polls GET
      // (Also handle access from overseer proxy path)
      if (path === "/api/chat/inject" && req.method === "POST") {
        await this.handleChatInject(req, res);
        return;
      }

      if (path === "/api/chat/notifications" && req.method === "GET") {
        await this.handleChatNotifications(req, res);
        return;
      }

      // TTS endpoints
      if (path === "/api/tts" && req.method === "POST") {
        await this.handleTTSSynthesize(req, res);
        return;
      }

      if (path === "/api/tts/status" && req.method === "GET") {
        await this.handleTTSStatus(req, res);
        return;
      }

      // TTS audio file serving: /api/tts/{cacheKey}.{extension}
      const ttsMatch = path.match(/^\/api\/tts\/([a-f0-9]+)\.(mp3|wav|opus|aac|flac|pcm|ulaw|alaw)$/);
      if (ttsMatch && req.method === "GET") {
        await this.handleTTSAudio(req, res, ttsMatch[1], ttsMatch[2]);
        return
      }

      // WebSocket endpoint info (actual upgrade handled by server 'upgrade' event)
      if (path === "/ws/talk" && req.method === "GET") {
        res.writeHead(426, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Upgrade required", hint: "Use WebSocket connection with Upgrade header" }));
        return;
      }

      // ── Overseer proxy: forward /api/overseer/* to localhost:3101/api/* ──
      if (path.startsWith("/api/overseer/")) {
        const overseerPath = path.replace("/api/overseer/", "/api/");
        const overseerUrl = `http://localhost:3101${overseerPath}`;
        try {
          const proxyRes = await fetch(overseerUrl, {
            method: req.method ?? "GET",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          const body = await proxyRes.text();
          res.writeHead(proxyRes.status, { "Content-Type": "application/json" });
          res.end(body);
        } catch {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Overseer unreachable", hint: "Is the overseer running on port 3101?" }));
        }
        return;
      }

      // 404 for unknown routes
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (error) {
      console.error("Request error:", error);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : "Internal server error",
        })
      );
    }
  }

  /** Serve a static file from the web directory */
  private async serveStaticFile(
    res: ServerResponse,
    filename: string,
    contentType: string
  ): Promise<void> {
    try {
      const filePath = join(this.webDir, filename);
      await access(filePath);
      const content = await readFile(filePath, "utf-8");
      res.writeHead(200, { "Content-Type": contentType });
      res.end(content);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("File not found");
    }
  }

  /** GET /api/status - System status */
  private async handleAPIStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const providerAvailable = await this.runner.isProviderAvailable();

    const status = {
      status: providerAvailable ? "healthy" : "degraded",
      provider: "claude-runner",
      model: this.config.model,
      providerAvailable,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      timestamp: new Date().toISOString(),
      accountsAvailable: this.runner.getAvailableAccountCount(),
      activeSessions: this.sessions.size,
    };

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status, null, 2));
  }

  /** GET /api/sessions - List active sessions */
  private async handleGetSessions(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessions = Array.from(this.sessions.values());
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(sessions, null, 2));
  }

  /** DELETE /api/sessions - Clear all sessions */
  private async handleClearSessions(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const count = this.sessions.size;
    this.sessions.clear();
    this.addLog("info", `Cleared ${count} sessions`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true, cleared: count }));
  }

  /** DELETE /api/sessions/:id - Delete a specific session */
  private async handleDeleteSession(
    req: IncomingMessage,
    res: ServerResponse,
    sessionId: string
  ): Promise<void> {
    if (this.sessions.has(sessionId)) {
      this.sessions.delete(sessionId);
      this.addLog("info", `Session deleted: ${sessionId}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Session not found" }));
    }
  }

  /** GET /api/config - Get current configuration */
  private async handleGetConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(this.openClawdConfig, null, 2));
  }

  /** PUT /api/config - Update configuration */
  private async handlePutConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await parseJsonBody<Partial<OpenClawdConfig>>(req);

    // provider is always claude-runner; ignore any incoming provider value
    if (body.provider && body.provider !== "claude-runner") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid provider. Only 'claude-runner' is supported." }));
      return;
    }

    // Validate timeout
    if (body.timeout !== undefined && (typeof body.timeout !== "number" || body.timeout < 0)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "timeout must be a non-negative number" }));
      return;
    }

    const newConfig: OpenClawdConfig = {
      ...this.openClawdConfig,
      ...body,
      provider: "claude-runner",
    };

    try {
      this.runner.reloadConfig(newConfig);
      this.openClawdConfig = newConfig;
      this.addLog("info", "Configuration updated");

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true }));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to update config" })
      );
    }
  }

  /** GET /api/logs - Get recent logs */
  private async handleGetLogs(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const limit = parseInt(url.searchParams.get("limit") || "100", 10);
    const level = url.searchParams.get("level");

    let logs = this.logs;
    if (level && ["debug", "info", "warn", "error"].includes(level)) {
      logs = logs.filter((l) => l.level === level);
    }
    logs = logs.slice(-limit);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(logs, null, 2));
  }

  /** GET /api/logs/stream - SSE stream for real-time logs */
  private async handleLogStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    });

    // Register this client
    this.logClients.add(res);

    // Send recent logs first
    for (const log of this.logs.slice(-20)) {
      res.write(`event: log\ndata: ${JSON.stringify(log)}\n\n`);
    }

    // Handle client disconnect
    req.on("close", () => {
      this.logClients.delete(res);
    });
  }

  /** GET /api/jobs - Get scheduled jobs */
  private async handleGetJobs(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Calculate next run times (simplified)
    const jobsWithNextRun = this.jobs.map((job) => ({
      ...job,
      nextRun: job.enabled ? this.estimateNextRun(job.schedule) : undefined,
    }));

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(jobsWithNextRun, null, 2));
  }

  /** Estimate next run time from cron schedule (simplified) */
  private estimateNextRun(schedule: string): string {
    // Very simplified estimation - just for display purposes
    const now = new Date();

    if (schedule === "0 0 * * *") {
      // Daily at midnight
      const tomorrow = new Date(now);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      tomorrow.setUTCHours(0, 0, 0, 0);
      return tomorrow.toISOString();
    }

    if (schedule.startsWith("*/")) {
      // Every N minutes
      const minutes = parseInt(schedule.split("/")[1].split(" ")[0], 10);
      const next = new Date(now);
      next.setMinutes(Math.ceil(next.getMinutes() / minutes) * minutes, 0, 0);
      return next.toISOString();
    }

    // Default: 1 hour from now
    return new Date(now.getTime() + 3600000).toISOString();
  }

  /** GET /api/accounts - Get account usage information */
  private async handleGetAccounts(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify([
        {
          id: "default",
          model: this.config.model,
          usedToday: 0,
          dailyLimit: null,
        },
      ])
    );
  }

  /** GET /api/usage - Get usage for a specific period or range */
  private async handleGetUsage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const date = url.searchParams.get("date");
    const month = url.searchParams.get("month");
    const startDate = url.searchParams.get("start");
    const endDate = url.searchParams.get("end");

    try {
      const usageTracker = this.runner.getUsageTracker();

      if (date) {
        // Get usage for a specific day (YYYY-MM-DD)
        const summary = await usageTracker.getDayUsage(date);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(summary, null, 2));
        return;
      }

      if (month) {
        // Get usage for a specific month (YYYY-MM)
        const summary = await usageTracker.getMonthUsage(month);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(summary, null, 2));
        return;
      }

      if (startDate && endDate) {
        // Get usage for a date range
        const summary = await usageTracker.getRangeUsage(startDate, endDate);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(summary, null, 2));
        return;
      }

      // Default: get all-time usage
      const summary = await usageTracker.getAllTimeUsage();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(summary, null, 2));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to get usage" })
      );
    }
  }

  /** GET /api/usage/today - Get today's usage */
  private async handleGetTodayUsage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const usageTracker = this.runner.getUsageTracker();
      const summary = await usageTracker.getTodayUsage();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(summary, null, 2));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to get today's usage" })
      );
    }
  }

  /** GET /api/usage/month - Get current month's usage */
  private async handleGetMonthUsage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const month = url.searchParams.get("month") || new Date().toISOString().slice(0, 7);

    try {
      const usageTracker = this.runner.getUsageTracker();
      const summary = await usageTracker.getMonthUsage(month);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(summary, null, 2));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to get month usage" })
      );
    }
  }

  /** GET /api/usage/export - Export usage to CSV */
  private async handleExportUsage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const startDate = url.searchParams.get("start");
    const endDate = url.searchParams.get("end");

    try {
      const usageTracker = this.runner.getUsageTracker();
      const csv = await usageTracker.exportToCsv(startDate ?? undefined, endDate ?? undefined);

      const filename = startDate && endDate
        ? `usage-${startDate}-to-${endDate}.csv`
        : `usage-all-${new Date().toISOString().slice(0, 10)}.csv`;

      res.writeHead(200, {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="${filename}"`,
      });
      res.end(csv);
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to export usage" })
      );
    }
  }

  /** GET /api/usage/dates - Get available usage dates */
  private async handleGetUsageDates(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const usageTracker = this.runner.getUsageTracker();
      const [dates, months] = await Promise.all([
        usageTracker.getAvailableDates(),
        usageTracker.getAvailableMonths(),
      ]);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ dates, months }, null, 2));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Failed to get usage dates" })
      );
    }
  }

  private async handleHealth(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const providerAvailable = await this.runner.isProviderAvailable();
    const status: HealthStatus = {
      status: providerAvailable ? "healthy" : "degraded",
      provider: "claude-runner",
      model: this.config.model,
      providerAvailable,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      timestamp: new Date().toISOString(),
    };

    res.writeHead(providerAvailable ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status, null, 2));
  }

  private async handleReady(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ready = await this.runner.isProviderAvailable();

    res.writeHead(ready ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ready }));
  }

  private async handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await parseJsonBody<{
      messages?: Array<{ role: string; content: string }>;
      prompt?: string;
      model?: string;
      temperature?: number;
      max_tokens?: number;
      session_id?: string;
    }>(req);

    // Support both OpenAI-style messages and simple prompt
    const prompt =
      body.prompt || body.messages?.map((m) => m.content).join("\n") || "";

    if (!prompt) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "No prompt or messages provided" }));
      return;
    }

    const model = body.model ?? this.config.model;

    // Create or update session
    let sessionId = body.session_id;
    if (!sessionId || !this.sessions.has(sessionId)) {
      sessionId = this.createSession(model);
    } else {
      this.updateSession(sessionId, { lastActivity: new Date().toISOString() });
    }

    try {
      const response = await this.runner.request(prompt, {
        model: body.model,
        temperature: body.temperature,
        maxTokens: body.max_tokens,
      });

      // Update session with tokens used
      this.updateSession(sessionId, {
        status: "completed",
        tokensUsed: (this.sessions.get(sessionId)?.tokensUsed ?? 0) + (response.tokensUsed ?? 0),
      });

      // OpenAI-compatible response format
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: response.model,
          session_id: sessionId,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: response.content,
              },
              finish_reason: "stop",
            },
          ],
          usage: response.tokensUsed
            ? {
                prompt_tokens: 0,
                completion_tokens: response.tokensUsed,
                total_tokens: response.tokensUsed,
              }
            : undefined,
        })
      );
    } catch (error) {
      this.updateSession(sessionId, { status: "error" });
      throw error;
    }
  }

  private async handleChatStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await parseJsonBody<{
      messages?: Array<{ role: string; content: string }>;
      prompt?: string;
      model?: string;
      temperature?: number;
      max_tokens?: number;
      session_id?: string;
    }>(req);

    const prompt =
      body.prompt || body.messages?.map((m) => m.content).join("\n") || "";

    if (!prompt) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "No prompt or messages provided" }));
      return;
    }

    const model = body.model ?? this.config.model;

    // Create or update session
    let sessionId = body.session_id;
    if (!sessionId || !this.sessions.has(sessionId)) {
      sessionId = this.createSession(model);
    } else {
      this.updateSession(sessionId, { lastActivity: new Date().toISOString() });
    }

    // Set SSE headers
    const streamer = createWebStreamer();
    const headers = streamer.getSSEHeaders();
    Object.entries(headers).forEach(([key, value]) => {
      res.setHeader(key, value);
    });
    res.writeHead(200);

    try {
      const result = await streamer.streamResponse(this.runner, prompt, {
        onEvent: (event) => res.write(event),
        onError: (error) => {
          console.error("Stream error:", error);
          this.updateSession(sessionId!, { status: "error" });
        },
        onComplete: (result) => {
          this.updateSession(sessionId!, {
            status: "completed",
            tokensUsed: (this.sessions.get(sessionId!)?.tokensUsed ?? 0) + (result.tokensUsed ?? 0),
          });
        },
      });

      // Send session ID in final event
      res.write(`event: session\ndata: ${JSON.stringify({ session_id: sessionId })}\n\n`);
    } catch (error) {
      this.updateSession(sessionId, { status: "error" });
      throw error;
    }

    res.end();
  }

  private async handleListModels(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [{ id: this.config.model, object: "model", owned_by: "claude-runner" }],
      })
    );
  }

  /** GET /webhook/whatsapp - WhatsApp webhook verification */
  private async handleWhatsAppVerify(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.whatsappStreamer) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "WhatsApp not configured" }));
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const mode = url.searchParams.get("hub.mode") ?? "";
    const token = url.searchParams.get("hub.verify_token") ?? "";
    const challenge = url.searchParams.get("hub.challenge") ?? "";

    const result = this.whatsappStreamer.verifyWebhook(mode, token, challenge);

    if (result.verified) {
      this.addLog("info", "WhatsApp webhook verified successfully");
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(result.challenge);
    } else {
      this.addLog("warn", "WhatsApp webhook verification failed");
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Verification failed");
    }
  }

  /** POST /webhook/whatsapp - WhatsApp webhook handler */
  private async handleWhatsAppWebhook(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.whatsappStreamer) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "WhatsApp not configured" }));
      return;
    }

    try {
      const payload = await parseJsonBody<WhatsAppWebhookPayload>(req);
      const messages = this.whatsappStreamer.processWebhook(payload);

      // Respond quickly to WhatsApp (they expect 200 within 20 seconds)
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, received: messages.length }));

      // Process messages asynchronously
      for (const { phoneNumber, message, contactName } of messages) {
        this.addLog("info", `WhatsApp message from ${phoneNumber}: ${message.type}`);

        // Handle message in background
        this.whatsappStreamer.handleMessage(this.runner, phoneNumber, message, contactName)
          .then((result) => {
            if (result) {
              this.addLog("info", `WhatsApp response sent to ${phoneNumber}`);
            }
          })
          .catch((error) => {
            this.addLog("error", `WhatsApp handler error for ${phoneNumber}: ${error}`);
          });
      }
    } catch (error) {
      this.addLog("error", `WhatsApp webhook error: ${error}`);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Webhook processing failed" })
      );
    }
  }

  /** GET /hooks - List available webhook endpoints */
  private async handleWebhookList(_req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.webhookManager) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Webhooks not configured" }));
      return;
    }

    const endpoints = this.webhookManager.getEndpoints().map((ep) => ({
      path: ep.path,
      name: ep.name || ep.path,
      deliverTo: ep.deliverTo ?? "response",
      enabled: ep.enabled !== false,
    }));

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ endpoints }));
  }

  /** GET /hooks/logs - Get webhook invocation logs */
  private async handleWebhookLogs(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.webhookManager) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Webhooks not configured" }));
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const limit = parseInt(url.searchParams.get("limit") || "100", 10);

    const logs = this.webhookManager.getLogs(limit);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      logs: logs.map((log) => ({
        ...log,
        payload: log.payload ? sanitizeForLog(log.payload) : undefined,
        response: log.response ? sanitizeForLog(log.response) : undefined,
      })),
      total: this.webhookManager.getLogCount(),
    }));
  }

  /** POST /hooks/:endpoint - Handle incoming webhook */
  private async handleWebhookIngress(
    req: IncomingMessage,
    res: ServerResponse,
    endpointPath: string
  ): Promise<void> {
    if (!this.webhookManager) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Webhooks not configured" }));
      return;
    }

    // Check if endpoint exists
    const endpoint = this.webhookManager.getEndpoint(endpointPath);
    if (!endpoint) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Unknown endpoint: ${endpointPath}` }));
      return;
    }

    try {
      // Read raw body
      const rawBody = await new Promise<string>((resolve, reject) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString();
        });
        req.on("end", () => resolve(body));
        req.on("error", reject);
      });

      // Get signature from header
      const signature = req.headers["x-signature"] as string | undefined;

      // Extract client IP
      const sourceIp = extractClientIp(req.headers as Record<string, string | undefined>);

      this.addLog("info", `Webhook received: ${endpointPath} from ${sourceIp || "unknown"}`);

      // Process webhook
      const result = await this.webhookManager.handleWebhook(
        endpointPath,
        rawBody,
        signature || null,
        sourceIp
      );

      // Log result
      if (result.body.success) {
        this.addLog("info", `Webhook ${endpointPath} completed: ${result.statusCode}`);
      } else {
        this.addLog("warn", `Webhook ${endpointPath} failed: ${result.body.message}`);
      }

      res.writeHead(result.statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result.body));
    } catch (error) {
      this.addLog("error", `Webhook ${endpointPath} error: ${error}`);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Webhook processing failed" })
      );
    }
  }

  /** POST /api/chat - Non-streaming chat API */
  private async handleChatAPI(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await parseJsonBody<ChatRequest>(req);

      if (!body.message && !body.images?.length) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Message or images required" }));
        return;
      }

      // Get or create session — use client's roomId as session key for persistence
      let session = body.sessionId
        ? this.chatSessions.get(body.sessionId)
        : null;

      if (!session) {
        const sessionId = body.sessionId ?? `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        session = {
          id: sessionId,
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.chatSessions.set(sessionId, session);
      }

      // Add user message to session
      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: "user",
        content: body.message || "",
        timestamp: Date.now(),
        images: body.images,
      };
      session.messages.push(userMessage);
      session.updatedAt = Date.now();

      // Build prompt from session history with live runtime state
      const systemPrompt = this.openClawdConfig.systemPrompt || this.buildSystemPrompt();
      const history = session.messages.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join("\n\n");
      const prompt = `${systemPrompt}\n\n${history}`;

      // ── Provider switching: slash-command or natural language ────────────────────────
      const userText = body.message ?? '';
      const channelCtx = { channelKey: `web:${session.id}`, sendReply: async (t: string) => {
        session!.messages.push({ id: `msg_${Date.now()}`, role: 'assistant', content: t, timestamp: Date.now() });
        session!.updatedAt = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: session!.id, message: { id: `msg_${Date.now()}`, role: 'assistant', content: t, timestamp: Date.now() }, model: 'system' }));
      }};

      // Try slash-command first (/provider glm, /help, etc.)
      if (userText.startsWith('/')) {
        const handled = await getCommandDispatcher().dispatch(userText, channelCtx);
        if (handled) return;
      }

      // Then try natural language intent ("switch to GLM", "use Anthropic")
      if (await handleProviderIntentIfMatched(userText, channelCtx)) return;
      // ────────────────────────────────────────────────────────────────────────

      // Get response from LLM — inject browser tools automatically if enabled
      const browserTools = this.runner.getBrowserTools();
      const browserHandlers = this.runner.getBrowserHandlers();
      const response = browserTools.length > 0
        ? await this.runner.requestWithTools(prompt, browserTools, browserHandlers, { apiKey: this.runner.getBrowserApiKey() })
        : await this.runner.request(prompt, {});

      // Add assistant message to session
      const assistantMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: "assistant",
        content: response.content,
        timestamp: Date.now(),
      };
      session.messages.push(assistantMessage);
      session.updatedAt = Date.now();

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          sessionId: session.id,
          message: assistantMessage,
          model: ("model" in response ? response.model : null) ?? this.config.model,
        })
      );
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "Chat request failed" })
      );
    }
  }

  /** POST /api/chat/stream - SSE streaming chat API */
  private async handleChatStreamAPI(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await parseJsonBody<ChatRequest>(req);

      if (!body.message && !body.images?.length) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Message or images required" }));
        return;
      }

      // Get or create session — use client's roomId as session key for persistence
      let session = body.sessionId
        ? this.chatSessions.get(body.sessionId)
        : null;

      if (!session) {
        const sessionId = body.sessionId ?? `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        session = {
          id: sessionId,
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.chatSessions.set(sessionId, session);
      }

      // Add user message to session
      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: "user",
        content: body.message || "",
        timestamp: Date.now(),
        images: body.images,
      };
      session.messages.push(userMessage);
      session.updatedAt = Date.now();

      // Build prompt from session history with live runtime state
      const systemPrompt = this.openClawdConfig.systemPrompt || this.buildSystemPrompt();
      const history = session.messages.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join("\n\n");
      const prompt = `${systemPrompt}\n\n${history}`;

      // ── Provider switching: slash-command or natural language (stream) ───────────────
      const userTextStream = body.message ?? '';
      if (userTextStream.startsWith('/')) {
        const streamChannelCtx = { channelKey: `web:${session.id}`, sendReply: async (t: string) => {
          const headers = createWebStreamer().getSSEHeaders();
          Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
          res.writeHead(200);
          const evt = `event: message\ndata: ${JSON.stringify({ delta: t, accumulated: t, done: true, timestamp: Date.now() })}\n\n`;
          if (!res.writableEnded) { res.write(evt); res.end(); }
        }};
        const handled = await getCommandDispatcher().dispatch(userTextStream, streamChannelCtx);
        if (handled) return;
        if (await handleProviderIntentIfMatched(userTextStream, streamChannelCtx)) return;
      } else if (await handleProviderIntentIfMatched(userTextStream, {
        channelKey: `web:${session.id}`,
        sendReply: async (t: string) => {
          const headers = createWebStreamer().getSSEHeaders();
          Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
          res.writeHead(200);
          const evt = `event: message\ndata: ${JSON.stringify({ delta: t, accumulated: t, done: true, timestamp: Date.now() })}\n\n`;
          if (!res.writableEnded) { res.write(evt); res.end(); }
        },
      })) return;
      // ────────────────────────────────────────────────────────────────────────

      // Set SSE headers
      const streamer = createWebStreamer();
      const headers = streamer.getSSEHeaders();
      Object.entries(headers).forEach(([key, value]) => {
        res.setHeader(key, value);
      });
      res.writeHead(200);

      let fullContent = "";

      // ── Browser tools path: use tool loop instead of plain stream ──
      const browserTools = this.runner.getBrowserTools();
      const browserHandlers = this.runner.getBrowserHandlers();

      if (browserTools.length > 0) {
        // Send a "thinking" event so the UI shows activity
        const thinkingEvt = `event: message\ndata: ${JSON.stringify({ delta: "🔍 Using browser tools…", accumulated: "🔍 Using browser tools…", done: false, timestamp: Date.now() })}\n\n`;
        if (!res.writableEnded) res.write(thinkingEvt);

        const toolResult = await this.runner.requestWithTools(prompt, browserTools, browserHandlers, { apiKey: this.runner.getBrowserApiKey() });
        fullContent = toolResult.content;

        // Emit the full result as a single SSE chunk
        const doneEvt = `event: message\ndata: ${JSON.stringify({ delta: fullContent, accumulated: fullContent, done: true, timestamp: Date.now() })}\n\n`;
        if (!res.writableEnded) res.write(doneEvt);

        // Save assistant message
        const assistantMessage: ChatMessage = {
          id: `msg_${Date.now()}`,
          role: "assistant",
          content: fullContent,
          timestamp: Date.now(),
        };
        session!.messages.push(assistantMessage);
        session!.updatedAt = Date.now();

      } else {
        // ── Plain streaming path (no browser tools) ──
        const streamer = createWebStreamer();
        await streamer.streamResponse(this.runner, prompt, {
          onEvent: (event) => {
            try {
              if (!res.writableEnded) res.write(event);
            } catch { /* client disconnected */ }
            try {
              const lines = event.split("\n");
              for (const line of lines) {
                if (line.startsWith("data: ")) {
                  const data = JSON.parse(line.slice(6));
                  fullContent = data.accumulated || fullContent;
                }
              }
            } catch { /* Ignore parse errors */ }
          },
          onError: (error) => {
            this.addLog("error", `Chat stream error: ${error}`);
          },
          onComplete: async () => {
            const assistantMessage: ChatMessage = {
              id: `msg_${Date.now()}`,
              role: "assistant",
              content: fullContent,
              timestamp: Date.now(),
            };
            session!.messages.push(assistantMessage);
            session!.updatedAt = Date.now();
          },
        });
      }


      // Process speak directives for audio URLs
      const speakDirectives = extractSpeakDirectives(fullContent);
      const audioUrls: Array<{ text: string; url: string }> = [];

      if (speakDirectives.length > 0 && this.ttsManager?.isEnabled()) {
        for (const directive of speakDirectives) {
          try {
            const ttsResult = await this.ttsManager.speak(directive.text);
            audioUrls.push({
              text: directive.text,
              url: `/api/tts/${ttsResult.cacheKey}.${ttsResult.extension}`,
            });
          } catch (error) {
            this.addLog("error", `TTS synthesis error: ${error}`);
          }
        }
      }

      // Send session ID and audio URLs in final event
      try {
        if (!res.writableEnded) {
          res.write(`event: session\ndata: ${JSON.stringify({
            sessionId: session.id,
            model: this.config.model,
            audioUrls: audioUrls.length > 0 ? audioUrls : undefined,
          })}\n\n`);
          res.end();
        }
      } catch { /* client disconnected */ }

    } catch (error) {
      this.addLog("error", `Chat stream error: ${error}`);
      try {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : "Chat stream failed" }));
        } else if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ error: error instanceof Error ? error.message : "Stream failed", done: true })}\n\n`);
          res.end();
        }
      } catch { /* response already closed */ }
    }
  }

  /** GET /api/chat/history - Get chat history for a session */
  private async handleChatHistory(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const sessionId = url.searchParams.get("sessionId");

    if (!sessionId) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "sessionId required" }));
      return;
    }

    const session = this.chatSessions.get(sessionId);
    if (!session) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Session not found" }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(session));
  }

  /** DELETE /api/chat/session - Clear a chat session */
  private async handleClearChatSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const sessionId = url.searchParams.get("sessionId");

    if (!sessionId) {
      // Clear all sessions if no sessionId provided
      const count = this.chatSessions.size;
      this.chatSessions.clear();
      this.addLog("info", `Cleared ${count} chat sessions`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, cleared: count }));
      return;
    }

    if (this.chatSessions.has(sessionId)) {
      this.chatSessions.delete(sessionId);
      this.addLog("info", `Chat session deleted: ${sessionId}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Session not found" }));
    }
  }

  /**
   * POST /api/chat/inject
   * Called by the overseer to push a notification into the chat interface.
   * Body: { level: 'info'|'warn'|'error'|'success', source: string, message: string }
   */
  private async handleChatInject(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const body = await parseJsonBody<{ level?: string; source?: string; message?: string }>(req);
      if (!body.message) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "message is required" }));
        return;
      }
      const notif = {
        id: ++this.overseerNotifId,
        timestamp: new Date().toISOString(),
        level: body.level || "info",
        source: body.source || "overseer",
        message: body.message,
      };
      this.overseerNotifications.push(notif);
      if (this.overseerNotifications.length > 50) {
        this.overseerNotifications = this.overseerNotifications.slice(-50);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, id: notif.id }));
    } catch {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to inject notification" }));
    }
  }

  /**
   * GET /api/chat/notifications?sinceId=N
   * Returns overseer notifications newer than sinceId.
   * Chat UI polls this every 10s to display overseer commentary in the chat panel.
   */
  private async handleChatNotifications(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const sinceId = parseInt(url.searchParams.get("sinceId") || "0", 10);
    const notifications = this.overseerNotifications.filter(n => n.id > sinceId);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ notifications, latestId: this.overseerNotifId }));
  }

  /** POST /api/tts - Synthesize text to speech */
  private async handleTTSSynthesize(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.ttsManager || !this.ttsManager.isEnabled()) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "TTS is not enabled or available" }));
      return;
    }

    try {
      const body = await parseJsonBody<{ text: string }>(req);

      if (!body.text || body.text.trim().length === 0) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Text is required" }));
        return;
      }

      const result = await this.ttsManager.speak(body.text);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          cacheKey: result.cacheKey,
          extension: result.extension,
          contentType: result.contentType,
          fromCache: result.fromCache,
          audioUrl: `/api/tts/${result.cacheKey}.${result.extension}`,
        })
      );
    } catch (error) {
      this.addLog("error", `TTS synthesis error: ${error}`);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: error instanceof Error ? error.message : "TTS synthesis failed" })
      );
    }
  }

  /** GET /api/tts/status - Get TTS status */
  private async handleTTSStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const status = {
      enabled: this.ttsManager?.isEnabled() ?? false,
      provider: this.ttsManager?.getProviderName() ?? null,
      available: this.ttsManager ? await this.ttsManager.isAvailable() : false,
    };

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status, null, 2));
  }

  /** GET /api/tts/{cacheKey}.{extension} - Serve cached TTS audio */
  private async handleTTSAudio(
    req: IncomingMessage,
    res: ServerResponse,
    cacheKey: string,
    extension: string
  ): Promise<void> {
    if (!this.ttsManager) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "TTS is not enabled" }));
      return;
    }

    try {
      const cachePath = this.ttsManager.getCachePath(cacheKey, extension);
      const audio = await readFile(cachePath);

      // Determine content type from extension
      const contentTypes: Record<string, string> = {
        mp3: "audio/mpeg",
        wav: "audio/wav",
        opus: "audio/opus",
        aac: "audio/aac",
        flac: "audio/flac",
        pcm: "audio/pcm",
        ulaw: "audio/basic",
        alaw: "audio/basic",
      };

      const contentType = contentTypes[extension] || "application/octet-stream";

      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": audio.length.toString(),
        "Cache-Control": "public, max-age=31536000", // Cache for 1 year
      });
      res.end(audio);
    } catch {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Audio not found" }));
    }
  }

  start(): Promise<void> {
    return new Promise((resolve) => {
      // Initialize WebSocket server for talk mode
      this.wsServer = new WebSocketServer({ noServer: true });
      this.wsServer.on("connection", (ws: WebSocket, req: IncomingMessage) => {
        this.handleWebSocketConnection(ws, req);
      });

      // Handle WebSocket upgrade requests
      this.server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const url = new URL(req.url || "/", `http://${req.headers.host}`);
        if (url.pathname === "/ws/talk") {
          if (!this.wsServer) {
            socket.destroy();
            return;
          }
          this.wsServer.handleUpgrade(req, socket, head, (ws: WebSocket) => {
            this.wsServer!.emit("connection", ws, req);
          });
        }
      });

      this.server.listen(this.config.port, this.config.host, () => {
        console.log(`OpenClawd server listening on http://${this.config.host}:${this.config.port}`);
        console.log(`Provider: claude-runner (OAuth)`);
        console.log(`Model: ${this.config.model}`);
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Stop sentinel Telegram polling and memory sync heartbeat
      this.sentinelTelegram?.stopPolling();
      this.sentinelSyncClient?.stopHeartbeat();
      // Close all talk mode sessions
      if (this.talkModeManager) {
        this.talkModeManager.destroy();
      }
      // Close WebSocket server
      if (this.wsServer) {
        this.wsServer.close();
      }
      this.server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Handle WebSocket upgrade request
   */
  private handleWebSocketUpgrade(req: IncomingMessage, res: ServerResponse, socket: Duplex): void {
    if (!this.wsServer) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "WebSocket server not initialized" }));
      return;
    }

    // Handle WebSocket upgrade
    this.wsServer.handleUpgrade(req, socket, Buffer.alloc(0), (ws: WebSocket) => {
      this.wsServer!.emit("connection", ws, req);
    });
  }

  /**
   * Handle new WebSocket connection for talk mode
   */
  private handleWebSocketConnection(ws: WebSocket, req: IncomingMessage): void {
    if (!this.talkModeManager) {
      ws.send(JSON.stringify({
        type: "error",
        error: "Talk mode is not enabled",
      }));
      ws.close();
      return;
    }

    // Handle the WebSocket connection through talk mode manager
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    this.talkModeManager.handleConnection(ws);

    console.log(`Talk mode session started via WebSocket at ${url.pathname}`);
  }

  // ─── Sentinel Handler Methods ─────────────────────────────────────────────────

  /**
   * POST /api/sentinel/task
   * Workstation receiver: accepts a TaskBrief from the Pi Sentinel,
   * runs the task via the LLM runner, and replies to the originating Telegram chat.
   */
  private async handleSentinelTask(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Auth: Bearer token must match MEMORY_SYNC_SECRET
    const authHeader = req.headers.authorization || "";
    const secret = process.env.MEMORY_SYNC_SECRET || "";
    if (!secret || authHeader !== `Bearer ${secret}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    let brief: Record<string, unknown>;
    try {
      brief = await parseJsonBody<Record<string, unknown>>(req);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const message = String(brief.message || "");
    const memoryContext = Array.isArray(brief.memoryContext)
      ? (brief.memoryContext as Array<{ content: string }>).map((m) => `[${(m as any).source}] ${m.content}`).join("\n")
      : "";
    const replyBotToken = String(brief.replyBotToken || "");
    const replyTarget = String(brief.replyTarget || "");
    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    // Acknowledge immediately so Sentinel doesn't time out
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ accepted: true, taskId }));

    // Execute async — reply to Telegram when done
    (async () => {
      try {
        const prompt = memoryContext
          ? `${message}\n\n## Memory Context from Sentinel\n${memoryContext}`
          : message;

        const sessionId = this.createSession(this.config.model);
        const streamer = createWebStreamer();
        let fullReply = "";

        await streamer.streamResponse(
          this.runner,
          prompt,
          {
            onEvent: () => {}, // SSE events discarded — we only need final content
            onComplete: (result) => { fullReply = result.content; },
            onError: (err) => { throw err; },
          }
        );
        this.updateSession(sessionId, { status: "completed" });

        // Reply back to Telegram
        if (replyBotToken && replyTarget) {
          await fetch(`https://api.telegram.org/bot${replyBotToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: replyTarget,
              text: fullReply || "(No response generated)",
              parse_mode: "Markdown",
            }),
            signal: AbortSignal.timeout(15000),
          });
        }

        console.log(`[sentinel] Task ${taskId} completed and replied to Telegram chat ${replyTarget}`);
      } catch (err) {
        console.error(`[sentinel] Task ${taskId} failed:`, err);
        if (replyBotToken && replyTarget) {
          await fetch(`https://api.telegram.org/bot${replyBotToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: replyTarget,
              text: `❌ Workstation task failed: ${String(err)}`,
            }),
          }).catch(() => {});
        }
      }
    })();
  }

  /**
   * POST /api/memory/sync
   * Workstation receiver: accepts unsynced Sentinel memories, upserts them locally,
   * and returns unsynced workstation memories as a delta since the Sentinel's last sync.
   */
  private async handleMemorySync(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Auth
    const authHeader = req.headers.authorization || "";
    const secret = process.env.MEMORY_SYNC_SECRET || "";
    if (!secret || authHeader !== `Bearer ${secret}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = await parseJsonBody<Record<string, unknown>>(req);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const since = String(payload.since || new Date(0).toISOString());
    const incomingMemories = Array.isArray(payload.memories) ? payload.memories : [];

    try {
      const { migrateMemorySchema } = await import("./sentinel/memory-sync.js");
      const { default: Database } = await import("better-sqlite3");
      const { join, dirname } = await import("path");
      const { fileURLToPath } = await import("url");
      const __dirname = dirname(fileURLToPath(import.meta.url));
      const dbPath = join(__dirname, "..", "data", "memories.db");
      const db = new Database(dbPath);
      migrateMemorySchema(db, "workstation");

      // Upsert Sentinel memories
      const accepted: string[] = [];
      const conflicts: string[] = [];
      const upsert = db.prepare(`
        INSERT INTO memories (id, content, embedding, source, channel_key, created_at, last_accessed_at, access_count, tags, metadata, node_origin, synced_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sentinel', ?)
        ON CONFLICT(id) DO UPDATE SET
          content = excluded.content,
          embedding = excluded.embedding,
          last_accessed_at = excluded.last_accessed_at,
          synced_at = excluded.synced_at
        WHERE excluded.created_at >= memories.created_at
      `);
      const now = new Date().toISOString();
      const tx = db.transaction((memories: any[]) => {
        for (const m of memories) {
          try {
            upsert.run(m.id, m.content, m.embedding, m.source, m.channel_key, m.created_at, m.last_accessed_at, m.access_count, m.tags, m.metadata, now);
            accepted.push(m.id);
          } catch {
            conflicts.push(m.id);
          }
        }
      });
      tx(incomingMemories);

      // Query workstation-origin memories not yet synced to Sentinel
      const newMemories = db.prepare(
        `SELECT * FROM memories WHERE node_origin = 'workstation' AND synced_at IS NULL ORDER BY created_at ASC LIMIT 500`
      ).all();

      // Mark them as synced
      if (newMemories.length > 0) {
        const ids = newMemories.map((m: any) => m.id);
        const placeholders = ids.map(() => "?").join(",");
        db.prepare(`UPDATE memories SET synced_at = ? WHERE id IN (${placeholders})`).run(now, ...ids);
      }

      console.log(`[sentinel:sync] Accepted ${accepted.length} from Sentinel, returning ${newMemories.length} workstation memories`);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted, conflicts, newMemories }));
    } catch (err) {
      console.error("[sentinel:sync] Memory sync error:", err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
  }
}


// Start server if run directly
async function main(): Promise<void> {
  const { setupNeeded, runSetupWizard, loadEnv } = await import("./setup/wizard.js");

  // Load .env on every start
  loadEnv();

  // Run interactive setup wizard if not yet configured
  if (setupNeeded()) {
    await runSetupWizard();
  }

  const config = parseEnvConfig();
  const server = new OpenClawdServer(config);

  // Graceful shutdown
  process.on("SIGTERM", async () => {
    console.log("Received SIGTERM, shutting down...");
    await server.stop();
    process.exit(0);
  });

  process.on("SIGINT", async () => {
    console.log("Received SIGINT, shutting down...");
    await server.stop();
    process.exit(0);
  });

  // Prevent crashes from unhandled errors
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception (server kept running):", err.message);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection (server kept running):", reason);
  });

  await server.start();
}

export { OpenClawdServer, parseEnvConfig, buildOpenClawdConfig };
export type { ServerConfig, HealthStatus };

// Run main if this is the entry point
const entryFile = process.argv[1]?.replace(/\\/g, "/") ?? "";
const isEntryPoint = entryFile && (
  import.meta.url === `file://${entryFile}` ||
  import.meta.url.endsWith("/server.ts") ||
  import.meta.url.endsWith("/server.js")
);

if (isEntryPoint) {
  main().catch((error) => {
    console.error("Server error:", error);
    process.exit(1);
  });
}
