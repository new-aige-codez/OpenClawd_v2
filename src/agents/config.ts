// ─── OpenClawd: Multi-Agent Configuration ──────────────────────────────────────────
// Defines types and interfaces for managing multiple isolated agents.

/** Agent status for lifecycle management */
export type AgentStatus = "active" | "paused" | "archived" | "error";

/** Agent personality style */
export type AgentPersonality =
  | "professional"
  | "friendly"
  | "technical"
  | "creative"
  | "concise"
  | "custom";

/** Channel routing strategy */
export type ChannelRoutingStrategy = "prefix" | "regex" | "exact" | "default";

/** Channel routing rule */
export interface ChannelRoute {
  /** How to match the channel */
  strategy: ChannelRoutingStrategy;
  /** Pattern to match (prefix, regex pattern, or exact channel ID) */
  pattern: string;
  /** Priority for matching routes (higher = checked first) */
  priority: number;
}

/** Agent configuration definition */
export interface AgentConfig {
  /** Unique agent identifier (URL-safe slug) */
  id: string;
  /** Display name for this agent */
  name: string;
  /** Agent description */
  description?: string;
  /** Current status */
  status: AgentStatus;
  /** Personality preset (used to generate default system prompt) */
  personality: AgentPersonality;
  /** Custom system prompt (overrides personality) */
  systemPrompt?: string;
  /** Default model for this agent */
  model: string;
  /** Provider for this agent */
  provider: "anthropic" | "ollama" | "openai" | "claude-runner";
  /** API key override (optional, uses default if not set) */
  apiKey?: string;
  /** Base URL override (optional) */
  baseUrl?: string;
  /** Maximum tokens for responses */
  maxTokens?: number;
  /** Temperature for generation */
  temperature?: number;
  /** Channel routing rules - determines which channels this agent handles */
  channelRoutes: ChannelRoute[];
  /** Memory isolation - whether this agent shares memory with others */
  sharedMemory: boolean;
  /** Tags for grouping/filtering agents */
  tags: string[];
  /** Timestamp when agent was created */
  createdAt: string;
  /** Timestamp when agent was last updated */
  updatedAt: string;
  /** Optional metadata */
  metadata?: Record<string, unknown>;
}

/** Agent runtime state (not persisted) */
export interface AgentRuntime {
  /** Reference to agent config */
  config: AgentConfig;
  /** Per-agent session manager */
  sessions: Map<string, AgentSession>;
  /** Message history for this agent */
  messageHistory: AgentMessage[];
  /** Token usage tracking */
  tokenUsage: {
    inputTokens: number;
    outputTokens: number;
    requestCount: number;
  };
  /** Last activity timestamp */
  lastActivity: string;
}

/** Session scoped to a specific agent */
export interface AgentSession {
  /** Unique session ID */
  id: string;
  /** Agent this session belongs to */
  agentId: string;
  /** Channel this session is for */
  channelKey: string;
  /** Session creation time */
  createdAt: string;
  /** Last activity time */
  lastActivity: string;
  /** Session status */
  status: "active" | "completed" | "error" | "expired";
  /** Model being used */
  model: string;
  /** Tokens used in this session */
  tokensUsed?: number;
  /** Message count */
  messageCount: number;
}

/** Message in an agent's history */
export interface AgentMessage {
  /** Message ID */
  id: string;
  /** Agent this message belongs to */
  agentId: string;
  /** Channel this message was sent to/from */
  channelKey: string;
  /** Message role */
  role: "user" | "assistant" | "system";
  /** Message content */
  content: string;
  /** Timestamp */
  timestamp: string;
  /** Tokens used (estimated) */
  tokens?: number;
}

/** Agent registry configuration */
export interface AgentRegistryConfig {
  /** Enable multi-agent mode */
  enabled: boolean;
  /** Path to agent configuration file */
  configPath: string;
  /** Default agent for unmatched channels */
  defaultAgentId?: string;
  /** Auto-reload configuration on change */
  autoReload: boolean;
  /** Reload interval in milliseconds */
  reloadIntervalMs: number;
}

/** Default agent configuration values */
export const DEFAULT_AGENT_CONFIG: Partial<AgentConfig> = {
  status: "active",
  personality: "professional",
  model: "gpt-4",
  provider: "openai",
  channelRoutes: [],
  sharedMemory: false,
  tags: [],
};

/** Default agent registry configuration */
export const DEFAULT_AGENT_REGISTRY_CONFIG: AgentRegistryConfig = {
  enabled: false,
  configPath: "./agents.json",
  autoReload: true,
  reloadIntervalMs: 60000, // 1 minute
};

/** Personality presets for system prompts */
export const PERSONALITY_PRESETS: Record<AgentPersonality, string> = {
  professional: `You are a professional AI assistant. You communicate formally and precisely, focusing on accuracy and completeness. You are helpful but maintain a business-like tone.`,
  friendly: `You are a friendly AI assistant. You communicate warmly and casually, using emojis where appropriate. You aim to be approachable and make users feel comfortable.`,
  technical: `You are a technical AI assistant specializing in software development, system architecture, and engineering. You communicate precisely with technical terminology and focus on practical solutions.`,
  creative: `You are a creative AI assistant with a focus on brainstorming, ideation, and artistic thinking. You encourage exploration of ideas and think outside the box.`,
  concise: `You are a concise AI assistant. You provide brief, direct answers without unnecessary elaboration. You get straight to the point while remaining helpful.`,
  custom: "", // User must provide systemPrompt
};

/**
 * Generate a system prompt from personality preset
 */
export function generateSystemPrompt(personality: AgentPersonality, customPrompt?: string): string {
  if (customPrompt) {
    return customPrompt;
  }
  return PERSONALITY_PRESETS[personality] || PERSONALITY_PRESETS.professional;
}

/**
 * Validate agent configuration
 */
export function validateAgentConfig(config: AgentConfig): string | null {
  if (!config.id || config.id.trim() === "") {
    return "Agent id is required";
  }
  if (!config.name || config.name.trim() === "") {
    return "Agent name is required";
  }
  if (!/^[a-z0-9_-]+$/i.test(config.id)) {
    return "Agent id must be URL-safe (alphanumeric, dash, underscore only)";
  }
  if (!config.model || config.model.trim() === "") {
    return "Agent model is required";
  }
  if (!config.channelRoutes || config.channelRoutes.length === 0) {
    return "Agent must have at least one channel route";
  }

  // Validate channel routes
  for (let i = 0; i < config.channelRoutes.length; i++) {
    const route = config.channelRoutes[i];
    if (!route.pattern || route.pattern.trim() === "") {
      return `Channel route ${i} pattern is required`;
    }
    if (route.priority < 0 || route.priority > 1000) {
      return `Channel route ${i} priority must be between 0 and 1000`;
    }
    if (route.strategy === "regex") {
      try {
        new RegExp(route.pattern);
      } catch {
        return `Channel route ${i} has invalid regex pattern`;
      }
    }
  }

  return null;
}

/**
 * Validate channel route pattern
 */
export function matchesChannelRoute(
  channelKey: string,
  route: ChannelRoute
): boolean {
  switch (route.strategy) {
    case "exact":
      return channelKey === route.pattern;
    case "prefix":
      return channelKey.startsWith(route.pattern);
    case "regex":
      try {
        return new RegExp(route.pattern).test(channelKey);
      } catch {
        return false;
      }
    case "default":
      return true; // Always matches
    default:
      return false;
  }
}
