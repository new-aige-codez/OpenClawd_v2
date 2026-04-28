// ─── OpenClawd: Channel-to-Agent Routing ───────────────────────────────────────────
// Routes incoming channels to the appropriate agent based on routing rules.

import type { AgentConfig, ChannelRoute } from "./config.js";
import { matchesChannelRoute } from "./config.js";

/** Routing result containing agent and system prompt */
export interface RoutingResult {
  /** The agent that should handle this channel */
  agent: AgentConfig;
  /** The specific route that matched */
  route: ChannelRoute;
  /** System prompt to use for this interaction */
  systemPrompt: string;
  /** Priority of the matched route */
  priority: number;
}

/** Routing cache entry */
interface CacheEntry {
  result: RoutingResult;
  timestamp: number;
}

/** Agent routing statistics */
export interface RoutingStats {
  /** Total routing decisions made */
  totalRouteCalls: number;
  /** Cache hits */
  cacheHits: number;
  /** Cache misses */
  cacheMisses: number;
  /** Routes per agent */
  routesPerAgent: Record<string, number>;
  /** Most recently routed agents */
  recentRoutes: Array<{ agentId: string; channelKey: string; timestamp: number }>;
}

/**
 * ChannelRouter - routes channels to agents based on configuration
 *
 * Features:
 * - Priority-based route matching
 * - Result caching for performance
 * - Fallback to default agent
 * - Routing statistics
 */
export class ChannelRouter {
  private agents: Map<string, AgentConfig> = new Map();
  private defaultAgentId: string | null = null;
  private cache: Map<string, CacheEntry> = new Map();
  private cacheEnabled: boolean;
  private cacheTtlMs: number;
  private stats: RoutingStats = {
    totalRouteCalls: 0,
    cacheHits: 0,
    cacheMisses: 0,
    routesPerAgent: {},
    recentRoutes: [],
  };
  private maxRecentRoutes: number = 100;

  constructor(cacheEnabled = true, cacheTtlMs = 60000) {
    this.cacheEnabled = cacheEnabled;
    this.cacheTtlMs = cacheTtlMs;
  }

  /**
   * Register an agent for routing
   */
  registerAgent(agent: AgentConfig): void {
    this.agents.set(agent.id, agent);
    this.stats.routesPerAgent[agent.id] = agent.channelRoutes.length;

    // Invalidate cache when agents change
    this.clearCache();
  }

  /**
   * Unregister an agent
   */
  unregisterAgent(agentId: string): void {
    this.agents.delete(agentId);
    delete this.stats.routesPerAgent[agentId];
    this.clearCache();
  }

  /**
   * Update an agent's configuration
   */
  updateAgent(agent: AgentConfig): void {
    this.agents.set(agent.id, agent);
    this.stats.routesPerAgent[agent.id] = agent.channelRoutes.length;
    this.clearCache();
  }

  /**
   * Set the default agent for unmatched channels
   */
  setDefaultAgent(agentId: string | null): void {
    this.defaultAgentId = agentId;
  }

  /**
   * Get the default agent ID
   */
  getDefaultAgentId(): string | null {
    return this.defaultAgentId;
  }

  /**
   * Route a channel to the appropriate agent
   *
   * @param channelKey The channel identifier to route (e.g., "telegram:123", "whatsapp:15551234567")
   * @returns Routing result or null if no agent matches
   */
  route(channelKey: string): RoutingResult | null {
    this.stats.totalRouteCalls++;

    // Check cache first
    if (this.cacheEnabled) {
      const cached = this.cache.get(channelKey);
      if (cached && Date.now() - cached.timestamp < this.cacheTtlMs) {
        this.stats.cacheHits++;
        this.recordRoute(cached.result.agent.id, channelKey);
        return cached.result;
      }
    }
    this.stats.cacheMisses++;

    // Collect all routes from active agents
    const allRoutes: Array<{ agent: AgentConfig; route: ChannelRoute }> = [];

    for (const agent of this.agents.values()) {
      if (agent.status !== "active") continue;

      for (const route of agent.channelRoutes) {
        allRoutes.push({ agent, route });
      }
    }

    // Sort by priority (descending) and then by route order
    allRoutes.sort((a, b) => {
      if (a.route.priority !== b.route.priority) {
        return b.route.priority - a.route.priority;
      }
      return 0;
    });

    // Find first matching route
    for (const { agent, route } of allRoutes) {
      if (matchesChannelRoute(channelKey, route)) {
        const result = this.createRoutingResult(agent, route);
        this.cacheResult(channelKey, result);
        this.recordRoute(agent.id, channelKey);
        return result;
      }
    }

    // Fall back to default agent
    if (this.defaultAgentId) {
      const defaultAgent = this.agents.get(this.defaultAgentId);
      if (defaultAgent && defaultAgent.status === "active") {
        const defaultRoute: ChannelRoute = {
          strategy: "default",
          pattern: "",
          priority: -1, // Lowest priority
        };
        const result = this.createRoutingResult(defaultAgent, defaultRoute);
        this.cacheResult(channelKey, result);
        this.recordRoute(defaultAgent.id, channelKey);
        return result;
      }
    }

    return null;
  }

  /**
   * Check if a channel would match a specific agent
   */
  wouldRouteTo(agentId: string, channelKey: string): boolean {
    const result = this.route(channelKey);
    return result?.agent.id === agentId;
  }

  /**
   * Get all channels that route to a specific agent
   * (based on current cache - useful for testing)
   */
  getChannelsForAgent(agentId: string): string[] {
    const channels: string[] = [];
    for (const [channelKey, entry] of this.cache.entries()) {
      if (entry.result.agent.id === agentId) {
        channels.push(channelKey);
      }
    }
    return channels;
  }

  /**
   * Test which channels match an agent's routes
   */
  testAgentRoutes(agentId: string, testChannels: string[]): Array<{ channel: string; matches: boolean }> {
    const agent = this.agents.get(agentId);
    if (!agent) return [];

    return testChannels.map((channel) => ({
      channel,
      matches: agent.channelRoutes.some((route) => matchesChannelRoute(channel, route)),
    }));
  }

  /**
   * Create a routing result from an agent and route
   */
  private createRoutingResult(agent: AgentConfig, route: ChannelRoute): RoutingResult {
    // Generate system prompt from personality or custom prompt
    let systemPrompt: string;
    if (agent.systemPrompt) {
      systemPrompt = agent.systemPrompt;
    } else {
      // Personality-based prompts are handled by the personality presets
      systemPrompt = this.getPersonalityPrompt(agent.personality);
    }

    return {
      agent,
      route,
      systemPrompt,
      priority: route.priority,
    };
  }

  /**
   * Get system prompt for personality type
   */
  private getPersonalityPrompt(personality: AgentConfig["personality"]): string {
    const prompts: Record<AgentConfig["personality"], string> = {
      professional: `You are a professional AI assistant. You communicate formally and precisely, focusing on accuracy and completeness.`,
      friendly: `You are a friendly AI assistant. You communicate warmly and casually, using emojis where appropriate.`,
      technical: `You are a technical AI assistant specializing in software development, system architecture, and engineering.`,
      creative: `You are a creative AI assistant with a focus on brainstorming, ideation, and artistic thinking.`,
      concise: `You are a concise AI assistant. You provide brief, direct answers without unnecessary elaboration.`,
      custom: `You are a helpful AI assistant.`,
    };
    return prompts[personality] || prompts.professional;
  }

  /**
   * Cache a routing result
   */
  private cacheResult(channelKey: string, result: RoutingResult): void {
    if (this.cacheEnabled) {
      this.cache.set(channelKey, {
        result,
        timestamp: Date.now(),
      });

      // Clean old cache entries
      this.cleanCache();
    }
  }

  /**
   * Clear the routing cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Clean expired cache entries
   */
  private cleanCache(): void {
    const now = Date.now();
    const maxCacheSize = 1000;

    // Remove expired entries
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > this.cacheTtlMs) {
        this.cache.delete(key);
      }
    }

    // Limit cache size
    if (this.cache.size > maxCacheSize) {
      const entries = Array.from(this.cache.entries())
        .sort((a, b) => a[1].timestamp - b[1].timestamp);

      for (let i = 0; i < entries.length - maxCacheSize; i++) {
        this.cache.delete(entries[i][0]);
      }
    }
  }

  /**
   * Record a routing decision for statistics
   */
  private recordRoute(agentId: string, channelKey: string): void {
    this.stats.recentRoutes.push({
      agentId,
      channelKey,
      timestamp: Date.now(),
    });

    // Trim recent routes
    if (this.stats.recentRoutes.length > this.maxRecentRoutes) {
      this.stats.recentRoutes.shift();
    }
  }

  /**
   * Get routing statistics
   */
  getStats(): RoutingStats {
    return {
      ...this.stats,
      routesPerAgent: { ...this.stats.routesPerAgent },
      recentRoutes: [...this.stats.recentRoutes],
    };
  }

  /**
   * Reset statistics
   */
  resetStats(): void {
    this.stats = {
      totalRouteCalls: 0,
      cacheHits: 0,
      cacheMisses: 0,
      routesPerAgent: {},
      recentRoutes: [],
    };

    // Rebuild routes per agent
    for (const [id, agent] of this.agents.entries()) {
      this.stats.routesPerAgent[id] = agent.channelRoutes.length;
    }
  }

  /**
   * Enable or disable caching
   */
  setCacheEnabled(enabled: boolean): void {
    this.cacheEnabled = enabled;
    if (!enabled) {
      this.clearCache();
    }
  }

  /**
   * Set cache TTL
   */
  setCacheTtl(ttlMs: number): void {
    this.cacheTtlMs = ttlMs;
    this.cleanCache();
  }

  /**
   * Get all registered agents
   */
  getAgents(): AgentConfig[] {
    return Array.from(this.agents.values());
  }

  /**
   * Get an agent by ID
   */
  getAgent(id: string): AgentConfig | undefined {
    return this.agents.get(id);
  }

  /**
   * Get active agents only
   */
  getActiveAgents(): AgentConfig[] {
    return Array.from(this.agents.values()).filter((a) => a.status === "active");
  }

  /**
   * Clear all state
   */
  destroy(): void {
    this.agents.clear();
    this.cache.clear();
    this.resetStats();
  }
}

/**
 * Create a channel router
 */
export function createChannelRouter(cacheEnabled = true, cacheTtlMs = 60000): ChannelRouter {
  return new ChannelRouter(cacheEnabled, cacheTtlMs);
}

// Singleton instance
let defaultChannelRouter: ChannelRouter | null = null;

/**
 * Get the default channel router instance
 */
export function getChannelRouter(): ChannelRouter {
  if (!defaultChannelRouter) {
    defaultChannelRouter = createChannelRouter();
  }
  return defaultChannelRouter;
}

/**
 * Reset the default channel router
 */
export function resetChannelRouter(): void {
  if (defaultChannelRouter) {
    defaultChannelRouter.destroy();
  }
  defaultChannelRouter = null;
}
