// ─── PiClawd: Trimmed Configuration ────────────────────────────────────────────
// Stripped-down config for the Raspberry Pi 5 Sentinel instance.
// Removes: BrowserConfig, SandboxConfig, TTSConfig, VoiceConfig, SlackConfig.
// Adds: SentinelConfig for WoL + ThinkStation handoff.

import type { OllamaConfig } from "./ollama-config.js";

export type RotationStrategy = "round-robin" | "least-used" | "random";

export type FailoverReason =
  | "rate_limit"
  | "server_error"
  | "timeout"
  | "network_error"
  | "invalid_response"
  | "unknown";

export interface FailoverProviderConfig {
  id: string;
  model: string;
  backupOnly?: boolean;
}

export interface FailoverConfig {
  enabled: boolean;
  providers: FailoverProviderConfig[];
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  timeoutMs: number;
  recoveryPeriodMs: number;
}

/** WhatsApp config kept for future use */
export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  verifyToken: string;
  allowedPhoneNumbers: string[];
}

/** Telegram configuration */
export interface TelegramConfig {
  /** Bot token from BotFather */
  botToken: string;
  /** List of Telegram user IDs allowed to use the bot */
  allowedUserIds: string[];
  /** Optional: System prompt override for this channel */
  systemPrompt?: string;
  /** Enable streaming (edit-based message updates, default: true) */
  enableStreaming?: boolean;
}

export interface MemoryFlushConfig {
  enabled: boolean;
  thresholdRatio: number;
  minMessages: number;
  maxExtractionTokens: number;
  memorySource: string;
  verboseLogging: boolean;
}

/** ThinkStation / WoL sentinel configuration */
export interface SentinelConfig {
  /** ThinkStation MAC address for Wake-on-LAN */
  thinkstationMac: string;
  /** ThinkStation LAN IP for status ping */
  thinkstationIp: string;
  /** ThinkStation OpenClawd URL (prefer Tailscale IP) */
  thinkstationUrl: string;
  /** Host bridge service URL (WoL + status proxy) */
  bridgeUrl: string;
  /** Shared secret for memory sync API auth */
  memorySyncSecret: string;
  /** Memory sync interval when ThinkStation is online (ms, default: 900000 = 15min) */
  syncIntervalMs?: number;
  /** Max time to wait for ThinkStation to boot after WoL (ms, default: 90000) */
  wolTimeoutMs?: number;
}

/** Security configuration */
export interface SecurityPiClawdConfig {
  /** Enable PIN lock system */
  pinEnabled: boolean;
  /** Pre-computed PIN hash (use hashPin() to generate) */
  pinHash: string;
  /** Salt for PIN hash */
  pinSalt: string;
  /** Minutes of inactivity before auto-lock (0 = disabled) */
  idleAutoLockMinutes: number;
  /** Enable emergency kill phrase */
  killPhraseEnabled: boolean;
  /** Pre-computed kill phrase hash */
  killPhraseHash: string;
  /** Salt for kill phrase hash */
  killPhraseSalt: string;
  /** Start the system in locked state (default: true when PIN is set) */
  startLocked: boolean;
  /** Enable exfiltration guard on outbound messages */
  exfiltrationGuard: boolean;
}

/** Dashboard configuration */
export interface DashboardConfig {
  /** Enable the web dashboard */
  enabled: boolean;
  /** Dashboard HTTP port (default: 3141) */
  port: number;
  /** Bearer token for API authentication */
  token: string;
}

export const DEFAULT_DASHBOARD_CONFIG: DashboardConfig = {
  enabled: false,
  port: 3141,
  token: "",
};

/** Core hardening configuration */
export interface CoreHardeningConfig {
  /** Max conversation turns before forcing stop (default: 30) */
  agentMaxTurns: number;
  /** Max wall-clock ms for a single agent call (default: 900000 = 15min) */
  agentTimeoutMs: number;
  /** Cost footer mode: compact, verbose, cost, full, off */
  costFooterMode: "compact" | "verbose" | "cost" | "full" | "off";
  /** Daily API spend limit in USD */
  dailyCostLimitUsd: number;
}

export const DEFAULT_CORE_HARDENING_CONFIG: CoreHardeningConfig = {
  agentMaxTurns: 30,
  agentTimeoutMs: 900_000,
  costFooterMode: "compact",
  dailyCostLimitUsd: 2.00,
};

/** Gemini API configuration for Memory v2 */
export interface GeminiConfig {
  /** Gemini API key */
  apiKey: string;
  /** Embedding model (default: gemini-embedding-001) */
  embeddingModel?: string;
  /** Generation model for extraction/consolidation (default: gemini-2.5-flash-preview-05-20) */
  generationModel?: string;
  /** API base URL override */
  baseUrl?: string;
  /** Request timeout in ms (default: 30000) */
  timeoutMs?: number;
}

/** Memory v2 configuration */
export interface MemoryV2Config {
  /** Enable Gemini-powered embeddings (requires GEMINI_API_KEY) */
  geminiEmbeddings: boolean;
  /** Enable 30-minute consolidation cycle */
  consolidation: boolean;
  /** Consolidation interval in ms (default: 1800000 = 30 min) */
  consolidationIntervalMs: number;
  /** Enable Gemini-powered memory extraction */
  geminiIngest: boolean;
  /** Enable importance-weighted decay */
  decay: boolean;
  /** Enable memory nudging */
  nudging: boolean;
  /** Nudge interval in ms (default: 3600000 = 1 hour) */
  nudgeIntervalMs: number;
}

/** Memory sync configuration */
export interface MemorySyncConfig {
  /** Enable bidirectional memory sync with ThinkStation */
  enabled: boolean;
  /** Sync interval when ThinkStation is online (ms) */
  intervalMs: number;
  /** This node's identity tag */
  nodeOrigin: "piclawd" | "thinkstation";
}

/** MCP server configuration */
export interface MCPServerConfig {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface MCPConfig {
  enabled: boolean;
  servers: MCPServerConfig[];
  autoRestart?: boolean;
  maxRestartAttempts?: number;
  restartDelayMs?: number;
  /** Extended fields used by runner.ts MCP manager init */
  maxRestartDelayMs?: number;
  restartBackoffMultiplier?: number;
  healthCheckIntervalMs?: number;
}

export interface ApprovalConfig {
  enabled: boolean;
  requireApprovalFor: string[];
  autoApproveFor?: string[];
  timeoutMs?: number;
  defaultChannel?: "telegram";
}

export interface PairingConfig {
  enabled: boolean;
  codeExpiryMs: number;
  adminApprovalRequired: boolean;
  adminUserIds?: string[];
  unauthorizedMessage?: string;
  storagePath?: string;
}

export interface AuthorizedUser {
  userId: string;
  /** Extended union for compat with auth/pairing.ts PairingPlatform type */
  platform: "telegram" | "whatsapp" | "discord" | "slack";
  displayName?: string;
  authorizedAt: number;
  authorizedBy: string;
}

export interface WebhookEndpoint {
  path: string;
  name?: string;
  deliverTo?: "telegram" | "none" | "response";
  promptTemplate?: string;
  telegramChatId?: string;
  /** Kept for compat with webhooks module — Discord delivery not active on Pi */
  discordChannelId?: string;
  secret?: string;
  enabled?: boolean;
}

export interface WebhookConfig {
  secret: string;
  endpoints: WebhookEndpoint[];
  requireSignature?: boolean;
  maxPayloadSize?: number;
  logInvocations?: boolean;
}

/** PiClawd main configuration */
export interface PiClawdConfig {
  model: string;
  failover?: FailoverConfig;
  timeout?: number;
  maxRetries?: number;
  ollama?: Partial<OllamaConfig> & { model: string };
  /** Telegram bot configuration */
  telegram?: TelegramConfig;
  /** Pairing/authorization config */
  pairing?: PairingConfig;
  /** Memory flush config */
  memoryFlush?: Partial<MemoryFlushConfig>;
  /** Custom system prompt */
  systemPrompt?: string;
  /** MCP servers */
  mcp?: Partial<MCPConfig>;
  /** Approval gating */
  approval?: ApprovalConfig;
  /** Webhooks */
  webhooks?: WebhookConfig;
  /** Sentinel / ThinkStation orchestration */
  sentinel?: SentinelConfig;
  /** Memory sync config */
  memorySync?: MemorySyncConfig;
  /** Gemini API config (for Memory v2) */
  gemini?: GeminiConfig;
  /** Memory v2 config */
  memoryV2?: Partial<MemoryV2Config>;
  /** Security config (PIN lock, kill phrase, exfiltration guard) */
  security?: Partial<SecurityPiClawdConfig>;
  /** Core hardening config (agent limits, cost footer, budget) */
  coreHardening?: Partial<CoreHardeningConfig>;
  /** Dashboard config */
  dashboard?: Partial<DashboardConfig>;
  /** Multi-agent routing */
  agents?: {
    enabled: boolean;
    configPath?: string;
    defaultAgentId?: string;
    autoReload?: boolean;
  };
  /**
   * Browser config stub — Pi does not run browser automation.
   * Kept for runner.ts compat; always undefined at runtime on Pi.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  browser?: any;
  /**
   * Claude-runner subprocess config — ThinkStation only.
   * Kept for runner.ts compat; always undefined at runtime on Pi.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  claudeRunner?: any;
}

// ─── Defaults ─────────────────────────────────────────────────────────────────

export const DEFAULT_CONFIG: Partial<PiClawdConfig> = {
  model: "claude-haiku-4-5",
  timeout: 90000,
  maxRetries: 3,
};

export const DEFAULT_MEMORY_FLUSH_CONFIG: MemoryFlushConfig = {
  enabled: true,
  thresholdRatio: 0.75,
  minMessages: 10,
  maxExtractionTokens: 8000,
  memorySource: "context-flush",
  verboseLogging: false,
};

export const DEFAULT_APPROVAL_CONFIG: Omit<ApprovalConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  requireApprovalFor: [
    "^rm\\s",
    "^rm\\s+-rf",
    "^(sudo|su)\\s",
    "\\s*>\\s*",
    "^chmod\\s",
    "^chown\\s",
    "^dd\\s",
  ],
  autoApproveFor: [],
  timeoutMs: 60000,
};

export const DEFAULT_PAIRING_CONFIG: Omit<PairingConfig, "enabled"> & { enabled: boolean } = {
  enabled: false,
  codeExpiryMs: 300000,
  adminApprovalRequired: true,
  adminUserIds: [],
  unauthorizedMessage: "You are not authorized to use PiClawd.",
};

export const DEFAULT_SECURITY_CONFIG: SecurityPiClawdConfig = {
  pinEnabled: false,
  pinHash: "",
  pinSalt: "",
  idleAutoLockMinutes: 0,
  killPhraseEnabled: false,
  killPhraseHash: "",
  killPhraseSalt: "",
  startLocked: true,
  exfiltrationGuard: true,
};

export const DEFAULT_MEMORY_V2_CONFIG: MemoryV2Config = {
  geminiEmbeddings: true,
  consolidation: true,
  consolidationIntervalMs: 30 * 60 * 1000, // 30 minutes
  geminiIngest: true,
  decay: true,
  nudging: true,
  nudgeIntervalMs: 60 * 60 * 1000, // 1 hour
};

export const DEFAULT_SENTINEL_CONFIG: Omit<SentinelConfig, "thinkstationMac" | "thinkstationIp" | "thinkstationUrl" | "bridgeUrl" | "memorySyncSecret"> = {
  syncIntervalMs: 900000,   // 15 minutes
  wolTimeoutMs: 90000,      // 90 seconds to boot
};

// ─── Validation helpers ────────────────────────────────────────────────────────

export function validatePairingConfig(config: PairingConfig): string | null {
  if (!config.enabled) return null;
  if (config.codeExpiryMs < 60000) return "codeExpiryMs must be at least 60 seconds";
  return null;
}

export function validateApprovalConfig(config: ApprovalConfig): string | null {
  if (!config.enabled) return null;
  if (!config.requireApprovalFor?.length) return "requireApprovalFor must have at least one pattern";
  return null;
}

// ─── Backward-compat aliases (for copied openclawd-refined modules) ───────────

/** Alias: copied modules import OpenClawdConfig — maps to PiClawdConfig */
export type OpenClawdConfig = PiClawdConfig;

/** Stub: Pi does not run browser automation — satisfies runner.ts BrowserConfig import */
export type BrowserConfig = Record<string, never>;

/** Webhook delivery channel type — discord kept for compat, not active on Pi */
export type WebhookDeliveryChannel = "telegram" | "discord" | "none" | "response";

/** Default failover config — failover disabled on Pi by default */
export const DEFAULT_FAILOVER_CONFIG: FailoverConfig = {
  enabled: false,
  providers: [],
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  timeoutMs: 30000,
  recoveryPeriodMs: 60000,
};

/** Validate failover config — stub for compat with failover.ts */
export function validateFailoverConfig(config: FailoverConfig): string | null {
  if (!config.enabled) return null;
  if (!config.providers?.length) return "At least one failover provider is required";
  return null;
}
