// ─── OpenClawd: Configuration Types ───────────────────────────────────────────
// Configuration types for multi-account API key management.

import type { OllamaConfig } from "./ollama-config.js";

/** Supported LLM providers — OAuth only via claude-runner */
export type ProviderType = "claude-runner";

/** Rotation strategy — kept for FailoverConfig compat */
export type RotationStrategy = "round-robin" | "least-used" | "random";

/** Reason for failover */
export type FailoverReason =
  | "rate_limit"      // 429 status
  | "server_error"    // 5xx status
  | "timeout"         // Request timed out
  | "network_error"   // Connection refused, DNS failure, etc.
  | "invalid_response"// Malformed response
  | "unknown";        // Other errors

/** Configuration for a single failover provider */
export interface FailoverProviderConfig {
  /** Unique identifier for this provider */
  id: string;
  /** Model to use with this provider */
  model: string;
  /** Optional: mark as backup only (skip in normal rotation) */
  backupOnly?: boolean;
}

// ─── Claude Code Runner Config ─────────────────────────────────────────────────

/**
 * Configuration for the claude -p subprocess runner.
 * Spawns the `claude` CLI binary using the local OAuth session from
 * ~/.claude/.credentials.json. No API key required.
 */
export interface ClaudeRunnerConfig {
  /**
   * Anthropic provider settings.
   * No API key needed — inherits Claude Code OAuth session.
   */
  anthropic: {
    /** Model to use for all requests */
    model: string;
    /** Fallback model when primary is unavailable */
    fallbackModel?: string;
  };
  /**
   * Security / tool restriction level.
   */
  security: {
    level: 'locked' | 'strict' | 'moderate' | 'unrestricted';
    allowedTools?: string[];
    disallowedTools?: string[];
  };
  /**
   * Fallback policy on rate limit.
   */
  fallback: {
    enabled: boolean;
    rateLimitPatterns?: string[];
  };
  /** Timeout for a single claude -p invocation in ms (default: 300_000) */
  timeoutMs?: number;
}

/** Failover configuration */
export interface FailoverConfig {
  /** Enable failover mode */
  enabled: boolean;
  /** Ordered list of providers to try */
  providers: FailoverProviderConfig[];
  /** Maximum retry attempts before giving up */
  maxRetries: number;
  /** Base delay for exponential backoff (ms) */
  baseDelayMs: number;
  /** Maximum delay cap for backoff (ms) */
  maxDelayMs: number;
  /** Timeout for individual requests (ms) */
  timeoutMs: number;
  /** Recovery period before returning to primary (ms) */
  recoveryPeriodMs: number;
}

/** WhatsApp Business API configuration */
export interface WhatsAppConfig {
  /** WhatsApp Business API access token */
  token: string;
  /** WhatsApp Business phone number ID */
  phoneNumberId: string;
  /** Webhook verification token (set in Meta app settings) */
  verifyToken: string;
  /** List of phone numbers authorized to use the bot */
  allowedPhoneNumbers: string[];
  /** Optional: Whisper API key for voice transcription */
  whisperApiKey?: string;
  /** Optional: Whisper API base URL */
  whisperBaseUrl?: string;
}

// ─── Sentinel / Pi Mode Configuration ───────────────────────────────────────

/**
 * Deployment mode.
 * - workstation: Full feature set (browser, sandbox, voice, all channels). Default.
 *   Uses claude-runner with OAuth for LLM inference.
 * - sentinel: Pi-optimised orchestrator (Telegram + memory + WoL + escalation + sync).
 *   OAuth-only architecture: NO local LLM, NO API keys. ALL messages escalate to workstation.
 *   Heavy modules (Ollama, Playwright, Dockerode, TTS/Voice, Slack, Discord, WhatsApp) are
 *   skipped at startup. ONNX memory remains active for local semantic search.
 */
export type OpenClawdMode = "workstation" | "sentinel";

/** Sentinel / Pi Mode configuration — required when mode === 'sentinel' */
export interface SentinelConfig {
  /**
   * Workstation (ThinkStation) network details.
   * Used for WoL, status checks, task handoff, and memory sync.
   * Workstation handles ALL LLM via claude-runner (OAuth).
   * Reach the workstation via Tailscale IP for reliable cross-network access.
   */
  workstation: {
    /** LAN or Tailscale IP used for TCP ping / status checks */
    ip: string;
    /** OpenClawd base URL on the workstation (e.g. http://100.x.x.x:3000) */
    url: string;
    /** MAC address for Wake-on-LAN (format: AA:BB:CC:DD:EE:FF) */
    mac: string;
  };
  /** Shared secret used for memory sync and task handoff auth */
  syncSecret: string;
  /**
   * Host bridge service URL.
   * The bridge runs outside Docker on the Pi host and relays WoL UDP packets.
   * Default: http://172.17.0.1:7755 (Docker host gateway)
   */
  bridgeUrl?: string;
  /** Memory sync heartbeat interval in milliseconds (default: 15 minutes) */
  syncIntervalMs?: number;
  /**
   * Daily API spend cap in USD (for tracking/monitoring only).
   * Not enforced — OAuth quota is managed by Anthropic account.
   * Default: 2.00
   */
  dailyCostLimitUsd?: number;
  /** Telegram user IDs allowed to interact with Sentinel (comma-separated) */
  allowedUserIds?: string[];
  /** System prompt override for Sentinel identity */
  systemPrompt?: string;
}

/** Security configuration (PIN lock, kill phrase, exfiltration guard) */
export interface SecurityConfig {
  pinEnabled: boolean;
  pinHash: string;
  pinSalt: string;
  idleAutoLockMinutes: number;
  killPhraseEnabled: boolean;
  killPhraseHash: string;
  killPhraseSalt: string;
  startLocked: boolean;
  exfiltrationGuard: boolean;
}

/** Gemini API configuration for Memory v2 */
export interface GeminiConfig {
  apiKey: string;
  embeddingModel?: string;
  generationModel?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

/** Memory v2 configuration */
export interface MemoryV2Config {
  geminiEmbeddings: boolean;
  consolidation: boolean;
  consolidationIntervalMs: number;
  geminiIngest: boolean;
  decay: boolean;
  nudging: boolean;
  nudgeIntervalMs: number;
}

/** Core hardening configuration */
export interface CoreHardeningConfig {
  agentMaxTurns: number;
  agentTimeoutMs: number;
  costFooterMode: "compact" | "verbose" | "cost" | "full" | "off";
  dailyCostLimitUsd: number;
}

/** Dashboard configuration */
export interface DashboardConfig {
  enabled: boolean;
  port: number;
  token: string;
}

/** STT cascade configuration */
export interface STTCascadeConfig {
  enabled: boolean;
  /** Provider priority order */
  providers: Array<"groq" | "whisper-cpp">;
  groq?: { apiKey: string; model?: string; language?: string };
  whisperCpp?: { executable?: string; modelPath: string; language?: string; threads?: number };
}

/** TTS cascade configuration (failover across providers) */
export interface TTSCascadeConfig {
  enabled: boolean;
  /** Provider priority order (first available wins) */
  providers: Array<"elevenlabs" | "openai" | "kokoro" | "piper" | "macos-say">;
  elevenlabs?: { apiKey: string; voiceId: string; modelId?: string };
  openai?: { apiKey: string; voice?: string; model?: string };
  kokoro?: { executable?: string; voice?: string; speed?: number };
  piper?: { executable?: string; modelPath: string; noiseScale?: number; lengthScale?: number };
  macosSay?: { voice?: string; rate?: number };
}

/** Memory flush configuration for pre-compaction fact extraction */
export interface MemoryFlushConfig {
  /** Enable automatic memory flush before context compaction */
  enabled: boolean;
  /** Token threshold ratio (0-1) to trigger flush (e.g., 0.75 = 75% of context limit) */
  thresholdRatio: number;
  /** Minimum number of messages before considering flush */
  minMessages: number;
  /** Maximum tokens to include in extraction prompt */
  maxExtractionTokens: number;
  /** Source label for stored memories */
  memorySource: string;
  /** Enable detailed logging of flush operations */
  verboseLogging: boolean;
}

/** OpenClawd configuration */
export interface OpenClawdConfig {
  /**
   * Deployment mode. Controls which modules are initialized at startup.
   * Set via OPENCLAWD_MODE env var. Default: 'workstation'.
   */
  mode?: OpenClawdMode;
  /** Provider — always claude-runner (OAuth) */
  provider?: ProviderType;
  /** Model to use */
  model: string;
  /** Base URL (optional, used by browser tools path) */
  baseUrl?: string;
  /** Failover configuration for provider redundancy */
  failover?: FailoverConfig;
  /** Request timeout in milliseconds */
  timeout?: number;
  /** Maximum retries on failure */
  maxRetries?: number;
  /** Ollama-specific configuration (used when provider is 'ollama') */
  ollama?: Partial<OllamaConfig> & { model: string };
  /** WhatsApp Business API configuration */
  whatsapp?: WhatsAppConfig;
  /** Slack bot configuration */
  slack?: SlackConfig;
  /** Text-to-Speech configuration */
  tts?: TTSConfig;
  /** Webhook ingress configuration */
  webhooks?: WebhookConfig;
  /** Sandbox container configuration */
  sandbox?: SandboxConfig;
  /** Approval gating configuration for high-risk commands */
  approval?: ApprovalConfig;
  /** Pairing/authorization configuration for DM channels */
  pairing?: PairingConfig;
  /** Memory flush configuration for pre-compaction fact extraction */
  memoryFlush?: Partial<MemoryFlushConfig>;
  /** Custom system prompt for chat (overrides default OpenClawd identity) */
  systemPrompt?: string;
  /**
   * Claude Code subprocess runner config.
   * Required when provider === 'claude-runner'.
   * Enables vision-aware automatic GLM ↔ Anthropic routing per-request.
   */
  claudeRunner?: ClaudeRunnerConfig;
  /**
   * MCP (Model Context Protocol) server configuration.
   * Enables integration with MCP servers for extended tool capabilities.
   */
  mcp?: Partial<MCPConfig>;
  /**
   * Multi-agent configuration.
   * Enables multiple isolated agents with separate personas and routing.
   */
  agents?: {
    /** Enable multi-agent mode */
    enabled: boolean;
    /** Path to agent configuration file */
    configPath?: string;
    /** Default agent for unmatched channels */
    defaultAgentId?: string;
    /** Auto-reload configuration on change */
    autoReload?: boolean;
  };
  /**
   * Browser automation configuration.
   * Enables Chrome DevTools Protocol browser control for web automation.
   */
  browser?: Partial<BrowserConfig>;
  /**
   * Sentinel / Pi Mode configuration.
   * Required (and only used) when mode === 'sentinel'.
   */
  sentinel?: SentinelConfig;
  /** Gemini API config (Memory v2 — works in both modes) */
  gemini?: GeminiConfig;
  /** Memory v2 config */
  memoryV2?: Partial<MemoryV2Config>;
  /** Security config (PIN lock, kill phrase, exfiltration guard) */
  security?: Partial<SecurityConfig>;
  /** Core hardening config (agent limits, cost footer, budget) */
  coreHardening?: Partial<CoreHardeningConfig>;
  /** Dashboard config (web UI on port 3141) */
  dashboard?: Partial<DashboardConfig>;
  /** STT cascade config (Groq Whisper -> whisper-cpp) */
  sttCascade?: Partial<STTCascadeConfig>;
  /** TTS cascade config (ElevenLabs -> OpenAI -> Kokoro -> Piper -> macOS say) */
  ttsCascade?: Partial<TTSCascadeConfig>;
  /** Meeting bot config (pre-flight briefing, Recall.ai, Pika) */
  meeting?: {
    enabled: boolean;
    defaultMode?: "pika" | "recall" | "audio-only";
    recallApiKey?: string;
    recallBaseUrl?: string;
    briefingLeadMinutes?: number;
    autoJoin?: boolean;
  };
  /** War Room config (multi-agent voice council) */
  warRoom?: {
    enabled: boolean;
    pipecatUrl?: string;
    routingMode?: "broadcast" | "prefix" | "pinned" | "auto";
    pinStatePath?: string;
    geminiLiveMode?: boolean;
  };
}

/** Slack bot configuration for Socket Mode connections */
export interface SlackConfig {
  /** Bot User OAuth Token (xoxb-...) */
  botToken: string;
  /** App-Level Token (xapp-...) for Socket Mode */
  appToken: string;
  /** Signing Secret from app credentials */
  signingSecret: string;
  /** List of Slack user IDs allowed to interact with the bot */
  allowedUsers?: string[];
  /** List of channel IDs where bot can respond (optional, responds to all if empty) */
  allowedChannels?: string[];
  /** List of channel IDs to listen to for proactive monitoring */
  listenChannels?: string[];
  /** Enable streaming responses by editing messages (default: true) */
  enableStreaming?: boolean;
  /** Throttle interval for message edits in ms (default: 1000) */
  editThrottleMs?: number;
  /** Optional: System prompt to append to every message */
  systemPrompt?: string;
}

/** Supported TTS providers */
export type TTSProviderType = "openai" | "elevenlabs" | "piper";

/** OpenAI TTS configuration */
export interface OpenAITTSConfig {
  /** OpenAI API key (defaults to main apiKey if not provided) */
  apiKey?: string;
  /** Voice to use: alloy, echo, fable, onyx, nova, shimmer (default: alloy) */
  voice?: "alloy" | "echo" | "fable" | "onyx" | "nova" | "shimmer";
  /** Model to use: tts-1 (faster) or tts-1-hd (higher quality) */
  model?: "tts-1" | "tts-1-hd";
  /** Output format: mp3, opus, aac, flac (default: mp3) */
  format?: "mp3" | "opus" | "aac" | "flac";
}

/** ElevenLabs TTS configuration */
export interface ElevenLabsTTSConfig {
  /** ElevenLabs API key */
  apiKey: string;
  /** Voice ID to use */
  voiceId: string;
  /** Model ID (default: eleven_monolingual_v1) */
  modelId?: string;
  /** Output format: mp3, pcm, ulaw, alaw (default: mp3) */
  format?: "mp3" | "pcm" | "ulaw" | "alaw";
}

/** Piper TTS configuration (local) */
export interface PiperTTSConfig {
  /** Path to Piper executable (default: piper) */
  executable?: string;
  /** Path to voice model file (.onnx) */
  modelPath: string;
  /** Path to speaker noise scale (optional) */
  noiseScale?: number;
  /** Length scale for speech speed (default: 1.0) */
  lengthScale?: number;
}

/** Text-to-Speech configuration */
export interface TTSConfig {
  /** Enable TTS functionality */
  enabled: boolean;
  /** TTS provider to use */
  provider: TTSProviderType;
  /** Cache directory for generated audio files (default: .claude/claudeclaw/tts) */
  cacheDir?: string;
  /** Maximum text length to synthesize (default: 4000 chars) */
  maxTextLength?: number;
  /** OpenAI-specific configuration */
  openai?: OpenAITTSConfig;
  /** ElevenLabs-specific configuration */
  elevenlabs?: ElevenLabsTTSConfig;
  /** Piper-specific configuration */
  piper?: PiperTTSConfig;
}

/** Delivery channel for webhook responses */
export type WebhookDeliveryChannel = "telegram" | "discord" | "none" | "response";

/** Single webhook endpoint configuration */
export interface WebhookEndpoint {
  /** URL path for this webhook (e.g., "github", "stripe") */
  path: string;
  /** Human-readable name for this webhook */
  name?: string;
  /** Optional: Where to deliver the agent response */
  deliverTo?: WebhookDeliveryChannel;
  /** Optional: Template for formatting the prompt ({{payload}} is replaced with JSON) */
  promptTemplate?: string;
  /** Optional: Telegram chat ID if deliverTo is "telegram" */
  telegramChatId?: string;
  /** Optional: Discord channel ID if deliverTo is "discord" */
  discordChannelId?: string;
  /** Optional: Custom secret for this endpoint (overrides global secret) */
  secret?: string;
  /** Optional: Whether this endpoint is enabled (default: true) */
  enabled?: boolean;
}

/** Webhook system configuration */
export interface WebhookConfig {
  /** Global secret for HMAC signature verification */
  secret: string;
  /** List of webhook endpoints */
  endpoints: WebhookEndpoint[];
  /** Optional: Require signature verification (default: true) */
  requireSignature?: boolean;
  /** Optional: Maximum payload size in bytes (default: 1MB) */
  maxPayloadSize?: number;
  /** Optional: Log all webhook invocations (default: true) */
  logInvocations?: boolean;
}

/** Sandbox container configuration */
export interface SandboxConfig {
  /** Enable sandbox mode for tool execution */
  enabled: boolean;
  /** Docker image to use for sandbox (default: openclawd-sandbox:latest) */
  image: string;
  /** Timeout for container execution in milliseconds (default: 60000) */
  timeoutMs: number;
  /** Memory limit for container (e.g., "512m", "1g") */
  memoryLimit: string;
  /** CPU limit for container (e.g., "0.5" = 50%, "1.0" = 1 CPU) */
  cpuLimit: string;
  /** Mount workspace as read-only (default: true) */
  readOnlyWorkspace?: boolean;
  /** Allow network access from container (default: false) */
  allowNetwork?: boolean;
  /** Additional directories to mount (beyond workspace) */
  extraMounts?: Array<{
    hostPath: string;
    containerPath: string;
    readOnly?: boolean;
  }>;
}

/** Approval gating configuration for high-risk commands */
export interface ApprovalConfig {
  /** Enable approval gating */
  enabled: boolean;
  /** Command patterns that require approval (regex strings) */
  requireApprovalFor: string[];
  /** Command patterns that are auto-approved (bypass approval, regex strings) */
  autoApproveFor?: string[];
  /** Timeout for approval requests in milliseconds (default: 60000 = 1 minute) */
  timeoutMs?: number;
  /** Default approval channel when source channel doesn't support buttons */
  defaultChannel?: "telegram" | "discord";
}

/** Pairing configuration for DM authorization */
export interface PairingConfig {
  /** Enable pairing requirement for new users (default: false) */
  enabled: boolean;
  /** Time in milliseconds before pairing codes expire (default: 300000 = 5 minutes) */
  codeExpiryMs: number;
  /** Require admin approval before authorizing users (default: true) */
  adminApprovalRequired: boolean;
  /** List of admin user IDs to notify for approval (Telegram/Discord/Slack user IDs) */
  adminUserIds?: string[];
  /** Custom message to show unauthorized users */
  unauthorizedMessage?: string;
  /** Path to store authorized users (default: in-memory only) */
  storagePath?: string;
}

/** Authorized user record */
export interface AuthorizedUser {
  /** Unique user identifier (platform-specific) */
  userId: string;
  /** Platform this user is authorized on */
  platform: "telegram" | "discord" | "slack" | "whatsapp";
  /** Display name if available */
  displayName?: string;
  /** When the user was authorized */
  authorizedAt: number;
  /** Who authorized this user (admin userId or "self" if no approval required) */
  authorizedBy: string;
}

/** Default configuration values */
export const DEFAULT_CONFIG: Partial<OpenClawdConfig> = {
  provider: "claude-runner",
  model: "claude-sonnet-4-20250514",
  timeout: 90000,
  maxRetries: 3,
};

export const DEFAULT_SECURITY_CONFIG: SecurityConfig = {
  pinEnabled: false, pinHash: "", pinSalt: "", idleAutoLockMinutes: 0,
  killPhraseEnabled: false, killPhraseHash: "", killPhraseSalt: "",
  startLocked: true, exfiltrationGuard: true,
};

export const DEFAULT_MEMORY_V2_CONFIG: MemoryV2Config = {
  geminiEmbeddings: true, consolidation: true, consolidationIntervalMs: 30 * 60 * 1000,
  geminiIngest: true, decay: true, nudging: true, nudgeIntervalMs: 60 * 60 * 1000,
};

export const DEFAULT_CORE_HARDENING_CONFIG: CoreHardeningConfig = {
  agentMaxTurns: 30, agentTimeoutMs: 900_000, costFooterMode: "compact", dailyCostLimitUsd: 2.00,
};

export const DEFAULT_DASHBOARD_CONFIG: DashboardConfig = {
  enabled: false, port: 3141, token: "",
};

/** Default failover configuration */
export const DEFAULT_FAILOVER_CONFIG: Omit<FailoverConfig, "providers"> = {
  enabled: false,
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  timeoutMs: 30000,
  recoveryPeriodMs: 60000,
};

/** Default sandbox configuration */
export const DEFAULT_SANDBOX_CONFIG: Omit<SandboxConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  image: "openclawd-sandbox:latest",
  timeoutMs: 60000,
  memoryLimit: "512m",
  cpuLimit: "0.5",
  readOnlyWorkspace: true,
  allowNetwork: false,
};

/** Default approval configuration */
export const DEFAULT_APPROVAL_CONFIG: Omit<ApprovalConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  requireApprovalFor: [
    "^rm\\s",           // rm commands
    "^rm\\s+-rf",       // rm -rf (more specific)
    "^(sudo|su)\\s",    // sudo/su commands
    "\\s*>\\s*",        // file writes with >
    "\\s*>>\\s*",       // file appends with >>
    "^(mv|cp)\\s+.*\\s+/", // mv/cp to root paths
    "^chmod\\s",        // chmod commands
    "^chown\\s",        // chown commands
    "^dd\\s",           // dd commands (disk operations)
    "^mkfs\\s",         // filesystem creation
    "^fdisk\\s",        // disk partitioning
    "^format\\s",       // format commands (Windows)
    "^del\\s+",         // del commands (Windows)
    "^rmdir\\s+",       // rmdir commands (Windows)
  ],
  autoApproveFor: [],
  timeoutMs: 60000,
};

/** Default pairing configuration */
export const DEFAULT_PAIRING_CONFIG: Omit<PairingConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  codeExpiryMs: 300000, // 5 minutes
  adminApprovalRequired: true,
  adminUserIds: [],
  unauthorizedMessage: "You are not authorized to use this bot. Please request a pairing code from the administrator.",
};

/** Default memory flush configuration */
export const DEFAULT_MEMORY_FLUSH_CONFIG: MemoryFlushConfig = {
  enabled: true,
  thresholdRatio: 0.75, // Trigger at 75% of context window
  minMessages: 10, // At least 10 messages before flushing
  maxExtractionTokens: 8000, // Reserve room for extraction prompt
  memorySource: "context-flush",
  verboseLogging: false,
};

// ─── MCP (Model Context Protocol) Server Configuration ───────────────────────────

/** Configuration for a single MCP server */
export interface MCPServerConfig {
  /** Unique name for this server (used in tool name prefix) */
  name: string;
  /** Command to spawn the server (e.g. "node", "python") */
  command: string;
  /** Arguments to pass to the command */
  args: string[];
  /** Optional environment variables */
  env?: Record<string, string>;
  /** Timeout for requests in ms (default: 10000) */
  timeoutMs?: number;
  /** Whether this server is enabled */
  enabled?: boolean;
}

/** MCP manager configuration */
export interface MCPConfig {
  /** Enable MCP server integration */
  enabled: boolean;
  /** List of MCP servers to manage */
  servers: MCPServerConfig[];
  /** Enable automatic restart on crash */
  autoRestart?: boolean;
  /** Maximum restart attempts before giving up (0 = infinite) */
  maxRestartAttempts?: number;
  /** Initial restart delay in ms */
  restartDelayMs?: number;
  /** Maximum restart delay in ms (exponential backoff cap) */
  maxRestartDelayMs?: number;
  /** Backoff multiplier for restarts */
  restartBackoffMultiplier?: number;
  /** Health check interval in ms */
  healthCheckIntervalMs?: number;
}

/** Default MCP configuration */
export const DEFAULT_MCP_CONFIG: Omit<MCPConfig, "servers"> & { servers: MCPServerConfig[] } = {
  enabled: false,
  servers: [],
  autoRestart: true,
  maxRestartAttempts: 0,
  restartDelayMs: 1000,
  maxRestartDelayMs: 60000,
  restartBackoffMultiplier: 2,
  healthCheckIntervalMs: 30000,
};

/**
 * Validate a single failover provider configuration
 */
export function validateFailoverProvider(provider: FailoverProviderConfig): string | null {
  if (!provider.id || provider.id.trim() === "") {
    return "Provider id is required";
  }
  if (!provider.model || provider.model.trim() === "") {
    return "Provider model is required";
  }
  return null;
}

/**
 * Validate failover configuration
 */
export function validateFailoverConfig(config: FailoverConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (!config.providers || config.providers.length === 0) {
    return "At least one provider is required when failover is enabled";
  }

  if (config.maxRetries < 0) {
    return "maxRetries must be non-negative";
  }

  if (config.baseDelayMs < 0) {
    return "baseDelayMs must be non-negative";
  }

  if (config.maxDelayMs < config.baseDelayMs) {
    return "maxDelayMs must be >= baseDelayMs";
  }

  if (config.timeoutMs < 0) {
    return "timeoutMs must be non-negative";
  }

  if (config.recoveryPeriodMs < 0) {
    return "recoveryPeriodMs must be non-negative";
  }

  // Check for duplicate provider IDs
  const ids = new Set<string>();
  for (const provider of config.providers) {
    const validationError = validateFailoverProvider(provider);
    if (validationError) {
      return `Provider ${provider.id || "(unknown)"}: ${validationError}`;
    }
    if (ids.has(provider.id)) {
      return `Duplicate provider id: ${provider.id}`;
    }
    ids.add(provider.id);
  }

  return null;
}

/**
 * Validate Slack configuration
 */
export function validateSlackConfig(config: SlackConfig): string | null {
  if (!config.botToken || !config.botToken.startsWith("xoxb-")) {
    return "Slack botToken must start with 'xoxb-'";
  }
  if (!config.appToken || !config.appToken.startsWith("xapp-")) {
    return "Slack appToken must start with 'xapp-' for Socket Mode";
  }
  if (!config.signingSecret || config.signingSecret.trim() === "") {
    return "Slack signingSecret is required";
  }
  return null;
}

/**
 * Validate TTS configuration
 */
export function validateTTSConfig(config: TTSConfig, mainApiKey?: string): string | null {
  if (!config.enabled) {
    return null;
  }

  const validProviders: TTSProviderType[] = ["openai", "elevenlabs", "piper"];
  if (!validProviders.includes(config.provider)) {
    return `Invalid TTS provider. Must be one of: ${validProviders.join(", ")}`;
  }

  if (config.provider === "openai") {
    // OpenAI can use the main API key if not provided
    if (!config.openai?.apiKey && !mainApiKey) {
      return "OpenAI TTS requires an API key (either tts.openai.apiKey or main apiKey)";
    }
  }

  if (config.provider === "elevenlabs") {
    if (!config.elevenlabs?.apiKey || config.elevenlabs.apiKey.trim() === "") {
      return "ElevenLabs TTS requires elevenlabs.apiKey";
    }
    if (!config.elevenlabs?.voiceId || config.elevenlabs.voiceId.trim() === "") {
      return "ElevenLabs TTS requires elevenlabs.voiceId";
    }
  }

  if (config.provider === "piper") {
    if (!config.piper?.modelPath || config.piper.modelPath.trim() === "") {
      return "Piper TTS requires piper.modelPath";
    }
  }

  if (config.maxTextLength !== undefined && config.maxTextLength < 1) {
    return "TTS maxTextLength must be at least 1";
  }

  return null;
}

/**
 * Validate a single webhook endpoint configuration
 */
export function validateWebhookEndpoint(endpoint: WebhookEndpoint): string | null {
  if (!endpoint.path || endpoint.path.trim() === "") {
    return "Webhook endpoint path is required";
  }

  // Path should be URL-safe (no slashes, spaces, or special chars)
  if (!/^[a-zA-Z0-9_-]+$/.test(endpoint.path)) {
    return `Webhook endpoint path "${endpoint.path}" must be URL-safe (alphanumeric, dash, underscore only)`;
  }

  // Validate delivery channel requirements
  if (endpoint.deliverTo === "telegram" && !endpoint.telegramChatId) {
    return `Webhook endpoint "${endpoint.path}" with deliverTo="telegram" requires telegramChatId`;
  }

  if (endpoint.deliverTo === "discord" && !endpoint.discordChannelId) {
    return `Webhook endpoint "${endpoint.path}" with deliverTo="discord" requires discordChannelId`;
  }

  return null;
}

/**
 * Validate webhook configuration
 */
export function validateWebhookConfig(config: WebhookConfig): string | null {
  if (!config.secret || config.secret.trim() === "") {
    return "Webhook secret is required";
  }

  if (!config.endpoints || config.endpoints.length === 0) {
    return "At least one webhook endpoint is required";
  }

  // Check for duplicate paths
  const paths = new Set<string>();
  for (const endpoint of config.endpoints) {
    const validationError = validateWebhookEndpoint(endpoint);
    if (validationError) {
      return validationError;
    }
    if (paths.has(endpoint.path)) {
      return `Duplicate webhook endpoint path: ${endpoint.path}`;
    }
    paths.add(endpoint.path);
  }

  if (config.maxPayloadSize !== undefined && config.maxPayloadSize < 1024) {
    return "Webhook maxPayloadSize must be at least 1024 bytes";
  }

  return null;
}

/**
 * Validate sandbox configuration
 */
export function validateSandboxConfig(config: SandboxConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (!config.image || config.image.trim() === "") {
    return "Sandbox image is required when sandbox is enabled";
  }

  if (config.timeoutMs < 1000) {
    return "Sandbox timeoutMs must be at least 1000ms";
  }

  if (!config.memoryLimit || config.memoryLimit.trim() === "") {
    return "Sandbox memoryLimit is required";
  }

  // Validate memory limit format (e.g., "512m", "1g", "1024k")
  if (!/^\d+[kmg]$/i.test(config.memoryLimit)) {
    return "Sandbox memoryLimit must be in format like '512m', '1g', '1024k'";
  }

  if (!config.cpuLimit || config.cpuLimit.trim() === "") {
    return "Sandbox cpuLimit is required";
  }

  // Validate CPU limit format (decimal number)
  const cpuNum = parseFloat(config.cpuLimit);
  if (isNaN(cpuNum) || cpuNum <= 0) {
    return "Sandbox cpuLimit must be a positive number";
  }

  // Validate extra mounts if provided
  if (config.extraMounts) {
    for (let i = 0; i < config.extraMounts.length; i++) {
      const mount = config.extraMounts[i];
      if (!mount.hostPath || mount.hostPath.trim() === "") {
        return `Sandbox extraMounts[${i}].hostPath is required`;
      }
      if (!mount.containerPath || mount.containerPath.trim() === "") {
        return `Sandbox extraMounts[${i}].containerPath is required`;
      }
    }
  }

  return null;
}

/**
 * Validate approval configuration
 */
export function validateApprovalConfig(config: ApprovalConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (!config.requireApprovalFor || config.requireApprovalFor.length === 0) {
    return "At least one requireApprovalFor pattern is required when approval is enabled";
  }

  // Validate regex patterns
  for (let i = 0; i < config.requireApprovalFor.length; i++) {
    const pattern = config.requireApprovalFor[i];
    try {
      new RegExp(pattern);
    } catch {
      return `Invalid regex pattern at requireApprovalFor[${i}]: ${pattern}`;
    }
  }

  // Validate auto-approve patterns if provided
  if (config.autoApproveFor) {
    for (let i = 0; i < config.autoApproveFor.length; i++) {
      const pattern = config.autoApproveFor[i];
      try {
        new RegExp(pattern);
      } catch {
        return `Invalid regex pattern at autoApproveFor[${i}]: ${pattern}`;
      }
    }
  }

  if (config.timeoutMs !== undefined && config.timeoutMs < 1000) {
    return "Approval timeoutMs must be at least 1000ms";
  }

  return null;
}

/**
 * Validate pairing configuration
 */
export function validatePairingConfig(config: PairingConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (config.codeExpiryMs < 60000) {
    return "Pairing codeExpiryMs must be at least 60000ms (1 minute)";
  }

  if (config.adminApprovalRequired && (!config.adminUserIds || config.adminUserIds.length === 0)) {
    return "Pairing adminUserIds is required when adminApprovalRequired is true";
  }

  return null;
}

/**
 * Validate MCP server configuration
 */
export function validateMCPServerConfig(config: MCPServerConfig): string | null {
  if (!config.name || config.name.trim() === "") {
    return "MCP server name is required";
  }

  // Server name must be URL-safe (used in tool name prefix)
  if (!/^[a-zA-Z0-9_-]+$/.test(config.name)) {
    return `MCP server name "${config.name}" must be URL-safe (alphanumeric, dash, underscore only)`;
  }

  if (!config.command || config.command.trim() === "") {
    return `MCP server "${config.name}" command is required`;
  }

  if (!Array.isArray(config.args)) {
    return `MCP server "${config.name}" args must be an array`;
  }

  if (config.timeoutMs !== undefined && config.timeoutMs < 1000) {
    return `MCP server "${config.name}" timeoutMs must be at least 1000ms`;
  }

  return null;
}

/**
 * Validate MCP configuration
 */
export function validateMCPConfig(config: MCPConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (!config.servers || config.servers.length === 0) {
    return "At least one MCP server is required when MCP is enabled";
  }

  // Check for duplicate server names
  const names = new Set<string>();
  for (const server of config.servers) {
    // Skip disabled servers
    if (server.enabled === false) {
      continue;
    }

    const validationError = validateMCPServerConfig(server);
    if (validationError) {
      return validationError;
    }

    if (names.has(server.name)) {
      return `Duplicate MCP server name: ${server.name}`;
    }
    names.add(server.name);
  }

  // Validate restart settings
  if (config.maxRestartAttempts !== undefined && config.maxRestartAttempts < 0) {
    return "MCP maxRestartAttempts must be non-negative";
  }

  if (config.restartDelayMs !== undefined && config.restartDelayMs < 0) {
    return "MCP restartDelayMs must be non-negative";
  }

  if (config.maxRestartDelayMs !== undefined && config.maxRestartDelayMs < 0) {
    return "MCP maxRestartDelayMs must be non-negative";
  }

  if (config.restartBackoffMultiplier !== undefined && config.restartBackoffMultiplier < 1) {
    return "MCP restartBackoffMultiplier must be at least 1";
  }

  if (config.healthCheckIntervalMs !== undefined && config.healthCheckIntervalMs < 1000) {
    return "MCP healthCheckIntervalMs must be at least 1000ms";
  }

  return null;
}

// ─── Browser Automation Configuration ─────────────────────────────────────────────

/** Browser automation configuration (uses playwright-core via connectOverCDP) */
export interface BrowserConfig {
  /** Enable browser automation */
  enabled: boolean;
  /**
   * Chrome DevTools Protocol URL for playwright-core to connect to.
   * Chrome must be running with --remote-debugging-port=9222.
   * Default: http://localhost:9222
   */
  cdpUrl?: string;
  /** Default viewport size (applied on first interaction if set) */
  viewport?: {
    width: number;
    height: number;
  };
  /** Connection timeout in ms (default: 15000) */
  connectionTimeoutMs?: number;
}

/** Default browser configuration */
export const DEFAULT_BROWSER_CONFIG: Omit<BrowserConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  cdpUrl: "http://localhost:9222",
  viewport: { width: 1920, height: 1080 },
  connectionTimeoutMs: 15000,
};

/**
 * Validate browser configuration
 */
export function validateBrowserConfig(config: BrowserConfig): string | null {
  if (!config.enabled) {
    return null;
  }

  if (config.connectionTimeoutMs !== undefined && config.connectionTimeoutMs < 1000) {
    return "Browser connectionTimeoutMs must be at least 1000ms";
  }

  if (config.viewport) {
    if (config.viewport.width <= 0 || config.viewport.height <= 0) {
      return "Browser viewport width and height must be positive";
    }
  }

  if (config.cdpUrl) {
    try {
      new URL(config.cdpUrl);
    } catch {
      return "Browser cdpUrl must be a valid URL (e.g. http://localhost:9222)";
    }
  }

  return null;
}
