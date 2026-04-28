// ─── OpenClawd: Multi-Agent Manager ───────────────────────────────────────────────
// Manages multiple isolated agents with their own sessions, personas, and routing.

import { readFile, writeFile, watchFile } from "fs/promises";
import { existsSync } from "fs";
import { resolve, dirname } from "path";
import {
  type AgentConfig,
  type AgentRuntime,
  type AgentSession,
  type AgentMessage,
  type AgentRegistryConfig,
  type ChannelRoute,
  DEFAULT_AGENT_REGISTRY_CONFIG,
  validateAgentConfig,
  generateSystemPrompt,
  matchesChannelRoute,
} from "./config.js";
import { createRunner, OpenClawdRunner } from "../runner.js";
import type { OpenClawdConfig } from "../config.js";

/** Event types emitted by the agent manager */
export type AgentEventType =
  | "agent_created"
  | "agent_updated"
  | "agent_deleted"
  | "agent_status_changed"
  | "session_created"
  | "session_completed"
  | "message_logged";

/** Agent event */
export interface AgentEvent {
  type: AgentEventType;
  agentId: string;
  timestamp: string;
  data?: unknown;
}

/** Agent event listener */
export type AgentEventListener = (event: AgentEvent) => void;

/** Result of routing a channel to an agent */
export interface RoutingResult {
  /** The matched agent */
  agent: AgentConfig;
  /** The route that matched */
  route: ChannelRoute;
  /** The system prompt to use */
  systemPrompt: string;
}

/**
 * AgentManager - manages multiple isolated agents
 *
 * Features:
 * - Per-agent session isolation
 * - Channel-based routing to agents
 * - Per-agent personas (system prompts)
 * - Hot-reload configuration
 * - Event emission for lifecycle tracking
 */
export class AgentManager {
  private config: AgentRegistryConfig;
  private agents: Map<string, AgentRuntime> = new Map();
  private listeners: Set<AgentEventListener> = new Set();
  private reloadTimer: NodeJS.Timeout | null = null;
  private fileWatcher: FSWatcher | null = null;

  constructor(config: Partial<AgentRegistryConfig> = {}) {
    this.config = { ...DEFAULT_AGENT_REGISTRY_CONFIG, ...config };
  }

  /**
   * Initialize the agent manager
   * - Loads agent configuration
   * - Sets up auto-reload if enabled
   */
  async initialize(baseConfig: OpenClawdConfig): Promise<void> {
    if (!this.config.enabled) {
      console.log("[AgentManager] Multi-agent mode is disabled");
      return;
    }

    await this.loadAgents();

    if (this.config.autoReload) {
      this.startAutoReload();
    }

    console.log(`[AgentManager] Initialized with ${this.agents.size} agents`);
  }

  /**
   * Load agents from configuration file
   */
  async loadAgents(): Promise<void> {
    const configPath = resolve(this.config.configPath);

    if (!existsSync(configPath)) {
      console.warn(`[AgentManager] Config file not found: ${configPath}`);
      await this.saveConfig({ agents: [] });
      return;
    }

    try {
      const content = await readFile(configPath, "utf-8");
      const data = JSON.parse(content) as { agents: AgentConfig[] };

      // Clear existing agents
      for (const [id, runtime] of this.agents) {
        if (runtime.config.status === "active") {
          runtime.sessions.clear();
        }
      }
      this.agents.clear();

      // Load agents from config
      for (const agentConfig of data.agents) {
        const validationError = validateAgentConfig(agentConfig);
        if (validationError) {
          console.error(`[AgentManager] Invalid agent config for ${agentConfig.id}: ${validationError}`);
          continue;
        }

        await this.createAgentRuntime(agentConfig);
      }

      this.emit({
        type: "agent_created",
        agentId: "system",
        timestamp: new Date().toISOString(),
        data: { count: this.agents.size },
      });
    } catch (error) {
      console.error("[AgentManager] Failed to load agent config:", error);
      throw new Error(`Failed to load agent configuration: ${error}`);
    }
  }

  /**
   * Save current agent configuration to file
   */
  async saveConfig(data: { agents: AgentConfig[] }): Promise<void> {
    const configPath = resolve(this.config.configPath);
    const content = JSON.stringify(data, null, 2);
    await writeFile(configPath, content, "utf-8");
  }

  /**
   * Create runtime state for an agent
   */
  private async createAgentRuntime(config: AgentConfig): Promise<void> {
    const runtime: AgentRuntime = {
      config,
      sessions: new Map(),
      messageHistory: [],
      tokenUsage: {
        inputTokens: 0,
        outputTokens: 0,
        requestCount: 0,
      },
      lastActivity: new Date().toISOString(),
    };
    this.agents.set(config.id, runtime);
  }

  /**
   * Get all agent configurations
   */
  getAgents(): AgentConfig[] {
    return Array.from(this.agents.values()).map((r) => r.config);
  }

  /**
   * Get an agent by ID
   */
  getAgent(id: string): AgentConfig | undefined {
    return this.agents.get(id)?.config;
  }

  /**
   * Get agent runtime state
   */
  getAgentRuntime(id: string): AgentRuntime | undefined {
    return this.agents.get(id);
  }

  /**
   * Get active agents only
   */
  getActiveAgents(): AgentConfig[] {
    return Array.from(this.agents.values())
      .filter((r) => r.config.status === "active")
      .map((r) => r.config);
  }

  /**
   * Route a channel to the appropriate agent
   * Returns the agent, matching route, and system prompt
   */
  routeChannel(channelKey: string): RoutingResult | null {
    const allRoutes: Array<{ agent: AgentConfig; route: ChannelRoute }> = [];

    // Collect all routes from active agents
    for (const runtime of this.agents.values()) {
      if (runtime.config.status !== "active") continue;

      for (const route of runtime.config.channelRoutes) {
        allRoutes.push({ agent: runtime.config, route });
      }
    }

    // Sort by priority (descending)
    allRoutes.sort((a, b) => b.route.priority - a.route.priority);

    // Find first matching route
    for (const { agent, route } of allRoutes) {
      if (matchesChannelRoute(channelKey, route)) {
        const systemPrompt = generateSystemPrompt(
          agent.personality,
          agent.systemPrompt
        );
        return { agent, route, systemPrompt };
      }
    }

    // Check for default agent
    if (this.config.defaultAgentId) {
      const defaultAgent = this.agents.get(this.config.defaultAgentId);
      if (defaultAgent && defaultAgent.config.status === "active") {
        const systemPrompt = generateSystemPrompt(
          defaultAgent.config.personality,
          defaultAgent.config.systemPrompt
        );
        return {
          agent: defaultAgent.config,
          route: { strategy: "default", pattern: "", priority: 0 },
          systemPrompt,
        };
      }
    }

    return null;
  }

  /**
   * Create or get a session for an agent
   */
  getOrCreateSession(agentId: string, channelKey: string): AgentSession {
    const runtime = this.agents.get(agentId);
    if (!runtime) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    // Look for existing session
    const sessionKey = `${agentId}:${channelKey}`;
    let session = runtime.sessions.get(sessionKey);

    if (!session || session.status !== "active") {
      // Create new session
      session = {
        id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        agentId,
        channelKey,
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        status: "active",
        model: runtime.config.model,
        messageCount: 0,
      };
      runtime.sessions.set(sessionKey, session);

      this.emit({
        type: "session_created",
        agentId,
        timestamp: session.createdAt,
        data: { sessionId: session.id, channelKey },
      });
    }

    return session;
  }

  /**
   * Update a session
   */
  updateSession(agentId: string, channelKey: string, updates: Partial<AgentSession>): void {
    const runtime = this.agents.get(agentId);
    if (!runtime) return;

    const sessionKey = `${agentId}:${channelKey}`;
    const session = runtime.sessions.get(sessionKey);
    if (session) {
      Object.assign(session, updates, { lastActivity: new Date().toISOString() });
    }
  }

  /**
   * Complete a session
   */
  completeSession(agentId: string, channelKey: string, tokensUsed?: number): void {
    this.updateSession(agentId, channelKey, {
      status: "completed",
      tokensUsed,
    });

    this.emit({
      type: "session_completed",
      agentId,
      timestamp: new Date().toISOString(),
      data: { channelKey, tokensUsed },
    });
  }

  /**
   * Log a message for an agent
   */
  logMessage(agentId: string, channelKey: string, role: "user" | "assistant" | "system", content: string): void {
    const runtime = this.agents.get(agentId);
    if (!runtime) return;

    const message: AgentMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      agentId,
      channelKey,
      role,
      content,
      timestamp: new Date().toISOString(),
      tokens: Math.ceil(content.length / 4), // Rough estimate
    };

    runtime.messageHistory.push(message);
    runtime.lastActivity = new Date().toISOString();

    // Update session message count
    const sessionKey = `${agentId}:${channelKey}`;
    const session = runtime.sessions.get(sessionKey);
    if (session) {
      session.messageCount++;
      session.lastActivity = new Date().toISOString();
    }

    this.emit({
      type: "message_logged",
      agentId,
      timestamp: message.timestamp,
      data: { messageId: message.id, role, channelKey },
    });
  }

  /**
   * Get message history for an agent
   */
  getAgentHistory(agentId: string, channelKey?: string, limit = 100): AgentMessage[] {
    const runtime = this.agents.get(agentId);
    if (!runtime) return [];

    let history = runtime.messageHistory;

    if (channelKey) {
      history = history.filter((m) => m.channelKey === channelKey);
    }

    return history.slice(-limit);
  }

  /**
   * Get token usage for an agent
   */
  getAgentUsage(agentId: string) {
    const runtime = this.agents.get(agentId);
    return runtime?.tokenUsage || {
      inputTokens: 0,
      outputTokens: 0,
      requestCount: 0,
    };
  }

  /**
   * Update token usage for an agent
   */
  updateAgentUsage(agentId: string, inputTokens: number, outputTokens: number): void {
    const runtime = this.agents.get(agentId);
    if (!runtime) return;

    runtime.tokenUsage.inputTokens += inputTokens;
    runtime.tokenUsage.outputTokens += outputTokens;
    runtime.tokenUsage.requestCount++;
  }

  /**
   * Create a new agent
   */
  async createAgent(config: AgentConfig): Promise<void> {
    const validationError = validateAgentConfig(config);
    if (validationError) {
      throw new Error(`Invalid agent config: ${validationError}`);
    }

    // Check for duplicate ID
    if (this.agents.has(config.id)) {
      throw new Error(`Agent already exists: ${config.id}`);
    }

    await this.createAgentRuntime(config);
    await this.saveAllAgents();

    this.emit({
      type: "agent_created",
      agentId: config.id,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Update an existing agent
   */
  async updateAgent(id: string, updates: Partial<AgentConfig>): Promise<void> {
    const runtime = this.agents.get(id);
    if (!runtime) {
      throw new Error(`Agent not found: ${id}`);
    }

    // Merge updates with existing config
    const updatedConfig: AgentConfig = {
      ...runtime.config,
      ...updates,
      id, // Preserve ID
      updatedAt: new Date().toISOString(),
    };

    const validationError = validateAgentConfig(updatedConfig);
    if (validationError) {
      throw new Error(`Invalid agent config: ${validationError}`);
    }

    runtime.config = updatedConfig;
    await this.saveAllAgents();

    this.emit({
      type: "agent_updated",
      agentId: id,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Delete an agent
   */
  async deleteAgent(id: string): Promise<void> {
    const runtime = this.agents.get(id);
    if (!runtime) {
      throw new Error(`Agent not found: ${id}`);
    }

    // Clear sessions
    runtime.sessions.clear();
    this.agents.delete(id);

    await this.saveAllAgents();

    this.emit({
      type: "agent_deleted",
      agentId: id,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Set agent status
   */
  async setAgentStatus(id: string, status: AgentConfig["status"]): Promise<void> {
    await this.updateAgent(id, { status });

    this.emit({
      type: "agent_status_changed",
      agentId: id,
      timestamp: new Date().toISOString(),
      data: { status },
    });
  }

  /**
   * Save all agents to configuration file
   */
  private async saveAllAgents(): Promise<void> {
    const agents = Array.from(this.agents.values()).map((r) => r.config);
    await this.saveConfig({ agents });
  }

  /**
   * Start auto-reload timer
   */
  private startAutoReload(): void {
    if (this.reloadTimer) {
      clearInterval(this.reloadTimer);
    }

    this.reloadTimer = setInterval(async () => {
      try {
        await this.loadAgents();
        console.log("[AgentManager] Configuration reloaded");
      } catch (error) {
        console.error("[AgentManager] Failed to reload configuration:", error);
      }
    }, this.config.reloadIntervalMs);
  }

  /**
   * Stop auto-reload timer
   */
  private stopAutoReload(): void {
    if (this.reloadTimer) {
      clearInterval(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  /**
   * Add event listener
   */
  addEventListener(listener: AgentEventListener): void {
    this.listeners.add(listener);
  }

  /**
   * Remove event listener
   */
  removeEventListener(listener: AgentEventListener): void {
    this.listeners.delete(listener);
  }

  /**
   * Emit event to all listeners
   */
  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("[AgentManager] Error in event listener:", error);
      }
    }
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    this.stopAutoReload();

    // Clear all sessions
    for (const runtime of this.agents.values()) {
      runtime.sessions.clear();
    }

    this.agents.clear();
    this.listeners.clear();
  }
}

/**
 * Create an agent manager
 */
export function createAgentManager(
  config?: Partial<AgentRegistryConfig>
): AgentManager {
  return new AgentManager(config);
}

// Singleton instance
let defaultAgentManager: AgentManager | null = null;

/**
 * Get the default agent manager instance
 */
export function getAgentManager(): AgentManager {
  if (!defaultAgentManager) {
    defaultAgentManager = createAgentManager();
  }
  return defaultAgentManager;
}

/**
 * Reset the default agent manager
 */
export function resetAgentManager(): void {
  if (defaultAgentManager) {
    defaultAgentManager.destroy();
  }
  defaultAgentManager = null;
}

// Type stub for FS watcher (simplified)
interface FSWatcher {
  close(): void;
}
