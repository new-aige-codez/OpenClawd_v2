// ─── OpenClawd: Public API ─────────────────────────────────────────────────────

// Core Types
export type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
  StreamChunk,
} from "./types.js";

// Runner - Main API for making requests
export { OpenClawdRunner, createRunner } from "./runner.js";
export type {
  RequestOptions,
  StreamingChunk,
  StreamingCallback,
  StreamingOptions,
  APIResponse,
  TokenUsage,
} from "./runner.js";

// Configuration
export type {
  OpenClawdConfig,
  ProviderType,
} from "./config.js";
export { DEFAULT_CONFIG } from "./config.js";

// Usage Tracking
export {
  UsageTracker,
  createUsageTracker,
  getUsageTracker,
  setUsageTracker,
  getModelPricing,
  calculateCost,
  MODEL_PRICING,
} from "./usage/tracker.js";
export type {
  ModelPricing,
  UsageRecord,
  UsageSummary,
  UsageTrackerOptions,
} from "./usage/tracker.js";

// Commands
export {
  TelegramStreamer,
  TelegramStreamConfig,
  createTelegramStreamer,
} from "./commands/telegram.js";
export type { DiscordStreamConfig } from "./commands/discord.js";
export { DiscordStreamer, createDiscordStreamer,
} from "./commands/discord.js";
export type { WebStreamConfig } from "./commands/web.js";
export {
  WebStreamer,
  createWebStreamer,
} from "./commands/web.js";
export {
  WhatsAppStreamer,
  createWhatsAppStreamer,
  createWhatsAppWebhookHandlers,
} from "./commands/whatsapp.js";
export type {
  WhatsAppMessage,
  WhatsAppWebhookEntry,
  WhatsAppWebhookPayload,
} from "./commands/whatsapp.js";
export type { WhatsAppConfig } from "./config.js";

// Auth/Pairing
export {
  PairingManager,
  createPairingManager,
} from "./auth/pairing.js";
export type {
  PendingPairing,
  AuthorizationResult,
  CodeSubmissionResult,
  AdminNotificationCallback,
  PairingPlatform,
} from "./auth/pairing.js";
export type {
  PairingConfig,
  AuthorizedUser,
} from "./config.js";
export {
  DEFAULT_PAIRING_CONFIG,
  validatePairingConfig,
} from "./config.js";

// Approval Gating
export {
  ApprovalGate,
  createApprovalGate,
  type PendingApproval,
  type ApprovalCheckResult,
  type ApprovalResolvedCallback,
  type ApprovalLogger,
  type ApprovalLogEvent,
} from "./approval/gate.js";
export type { ApprovalConfig } from "./config.js";
export { DEFAULT_APPROVAL_CONFIG, validateApprovalConfig } from "./config.js";

// Memory Search
export {
  MemoryStore,
  createMemoryStore,
  getMemoryStore,
  resetMemoryStore,
} from "./memory/index.js";
export type {
  MemorySnippet,
  MemorySearchResult,
  MemorySearchOptions,
  EmbeddingProvider,
} from "./memory/index.js";
export {
  MEMORY_TOOLS,
  MEMORY_SEARCH_TOOL,
  MEMORY_ADD_TOOL,
  MEMORY_GET_TOOL,
  MEMORY_LIST_TOOL,
  MEMORY_STATS_TOOL,
  MEMORY_DELETE_TOOL,
  MEMORY_FLUSH_TOOL,
  MEMORY_FLUSH_STATS_TOOL,
  executeMemoryTool,
} from "./memory/tool.js";
export {
  MemoryFlushManager,
  getMemoryFlushManager,
  createMemoryFlushManager,
  resetMemoryFlushManager,
  estimateTokens,
  estimateMessagesTokens,
} from "./memory/flush.js";
export type {
  MemoryFlushConfig,
  MemoryFlushResult,
  FlushEvent,
  FlushEventListener,
} from "./memory/flush.js";
export {
  getMemoryToolHandlers,
  combineWithMemoryTools,
  getMemoryHandlers,
  getMemoryTools,
} from "./memory/integration.js";

// Skills Registry
export {
  SkillsManager,
  SkillsRegistry,
  getSkillsManager,
  resetSkillsManager,
  generateSkillId,
} from "./skills/storage.js";
export type {
  Skill,
  SkillSource,
  SkillStatus,
  SkillManifest,
  RegistryEntry,
  SkillsStore,
} from "./skills/types.js";
