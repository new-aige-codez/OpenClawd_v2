// ─── OpenClawd: Per-Agent Session Isolation ──────────────────────────────────────
// Provides isolated session management scoped to individual agents.

import type { AgentConfig } from "./config.js";

/** Agent-scoped session data */
export interface AgentScopedSession {
  /** Unique session identifier */
  id: string;
  /** Agent this session belongs to */
  agentId: string;
  /** Namespaced channel identifier */
  channelKey: string;
  /** When the session was created */
  createdAt: string;
  /** Last activity timestamp */
  lastActivity: string;
  /** Session status */
  status: "active" | "completed" | "error" | "expired";
  /** Model being used */
  model: string;
  /** Tokens used in this session */
  tokensUsed?: number;
  /** Message count in this session */
  messageCount: number;
  /** Per-agent system prompt used for this session */
  systemPrompt?: string;
}

/** Per-agent session storage key format: agentId:channelKey */

/**
 * AgentSessionManager - manages sessions isolated per agent
 *
 * This ensures that:
 * - Each agent has its own session history
 * - Channels mapped to different agents don't share context
 * - Memory can be optionally shared between agents
 */
export class AgentSessionManager {
  private sessions: Map<string, AgentScopedSession> = new Map();
  private agentMemoryIsolation: Map<string, boolean> = new Map();

  /**
   * Set memory isolation for an agent
   * @param agentId Agent identifier
   * @param isolated If true, memory is NOT shared with other agents
   */
  setAgentMemoryIsolation(agentId: string, isolated: boolean): void {
    this.agentMemoryIsolation.set(agentId, isolated);
  }

  /**
   * Get memory isolation setting for an agent
   */
  getAgentMemoryIsolation(agentId: string): boolean {
    return this.agentMemoryIsolation.get(agentId) ?? false;
  }

  /**
   * Generate a session key for per-agent isolation
   */
  private sessionKey(agentId: string, channelKey: string): string {
    return `${agentId}:${channelKey}`;
  }

  /**
   * Create a new agent-scoped session
   */
  createSession(
    agentId: string,
    channelKey: string,
    model: string,
    systemPrompt?: string
  ): AgentScopedSession {
    const key = this.sessionKey(agentId, channelKey);
    const now = new Date().toISOString();
    const randomSuffix = Math.random().toString(36).slice(2, 8);

    const session: AgentScopedSession = {
      id: `agent_sess_${agentId}_${Date.now()}_${randomSuffix}`,
      agentId,
      channelKey,
      createdAt: now,
      lastActivity: now,
      status: "active",
      model,
      messageCount: 0,
      systemPrompt,
    };

    this.sessions.set(key, session);
    return session;
  }

  /**
   * Get an agent-scoped session
   */
  getSession(agentId: string, channelKey: string): AgentScopedSession | undefined {
    return this.sessions.get(this.sessionKey(agentId, channelKey));
  }

  /**
   * Get or create a session (active only)
   */
  getOrCreateSession(
    agentId: string,
    channelKey: string,
    model: string,
    systemPrompt?: string
  ): AgentScopedSession {
    const existing = this.getSession(agentId, channelKey);
    if (existing && existing.status === "active") {
      return existing;
    }
    return this.createSession(agentId, channelKey, model, systemPrompt);
  }

  /**
   * Update a session
   */
  updateSession(
    agentId: string,
    channelKey: string,
    updates: Partial<Omit<AgentScopedSession, "id" | "agentId" | "channelKey" | "createdAt" | "lastActivity">>
  ): AgentScopedSession | undefined {
    const session = this.sessions.get(this.sessionKey(agentId, channelKey));
    if (session) {
      Object.assign(session, updates, {
        lastActivity: new Date().toISOString(),
      });
      return session;
    }
    return undefined;
  }

  /**
   * Increment message count for a session
   */
  incrementMessageCount(agentId: string, channelKey: string): number {
    const session = this.getSession(agentId, channelKey);
    if (session) {
      session.messageCount++;
      session.lastActivity = new Date().toISOString();
      return session.messageCount;
    }
    return 0;
  }

  /**
   * Mark a session as completed
   */
  completeSession(agentId: string, channelKey: string, tokensUsed?: number): AgentScopedSession | undefined {
    return this.updateSession(agentId, channelKey, {
      status: "completed",
      tokensUsed,
    });
  }

  /**
   * Mark a session as errored
   */
  errorSession(agentId: string, channelKey: string): AgentScopedSession | undefined {
    return this.updateSession(agentId, channelKey, { status: "error" });
  }

  /**
   * Mark a session as expired
   */
  expireSession(agentId: string, channelKey: string): AgentScopedSession | undefined {
    return this.updateSession(agentId, channelKey, { status: "expired" });
  }

  /**
   * Delete a session
   */
  deleteSession(agentId: string, channelKey: string): boolean {
    return this.sessions.delete(this.sessionKey(agentId, channelKey));
  }

  /**
   * Get all sessions for a specific agent
   */
  getAgentSessions(agentId: string): AgentScopedSession[] {
    const prefix = `${agentId}:`;
    return Array.from(this.sessions.entries())
      .filter(([key]) => key.startsWith(prefix))
      .map(([, session]) => session);
  }

  /**
   * Get all active sessions for an agent
   */
  getAgentActiveSessions(agentId: string): AgentScopedSession[] {
    return this.getAgentSessions(agentId).filter((s) => s.status === "active");
  }

  /**
   * Get all sessions across all agents
   */
  getAllSessions(): AgentScopedSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get session count
   */
  getSessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Get session count for a specific agent
   */
  getAgentSessionCount(agentId: string): number {
    return this.getAgentSessions(agentId).length;
  }

  /**
   * Clean up expired sessions for an agent
   */
  cleanupAgentSessions(agentId: string, maxAgeMs: number): number {
    const now = Date.now();
    let removed = 0;

    for (const [key, session] of this.sessions.entries()) {
      if (!key.startsWith(`${agentId}:`)) continue;

      const age = now - new Date(session.lastActivity).getTime();
      if (age > maxAgeMs) {
        this.sessions.delete(key);
        removed++;
      }
    }

    return removed;
  }

  /**
   * Clean up all expired sessions
   */
  cleanupAllSessions(maxAgeMs: number): number {
    const now = Date.now();
    let removed = 0;

    for (const [key, session] of this.sessions.entries()) {
      const age = now - new Date(session.lastActivity).getTime();
      if (age > maxAgeMs) {
        this.sessions.delete(key);
        removed++;
      }
    }

    return removed;
  }

  /**
   * Clear all sessions for an agent
   */
  clearAgentSessions(agentId: string): number {
    let removed = 0;
    for (const [key, session] of this.sessions.entries()) {
      if (key.startsWith(`${agentId}:`)) {
        this.sessions.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Clear all sessions
   */
  clearAll(): number {
    const count = this.sessions.size;
    this.sessions.clear();
    return count;
  }

  /**
   * Export session data for persistence
   */
  exportSessions(): AgentScopedSession[] {
    return this.getAllSessions();
  }

  /**
   * Import session data from persistence
   */
  importSessions(sessions: AgentScopedSession[]): void {
    for (const session of sessions) {
      const key = this.sessionKey(session.agentId, session.channelKey);
      this.sessions.set(key, session);
    }
  }

  /**
   * Get session statistics
   */
  getStats(): {
    totalSessions: number;
    activeSessions: number;
    sessionsByAgent: Record<string, number>;
    sessionsByStatus: Record<string, number>;
  } {
    const sessions = this.getAllSessions();
    const sessionsByAgent: Record<string, number> = {};
    const sessionsByStatus: Record<string, number> = {};

    for (const session of sessions) {
      // Count by agent
      sessionsByAgent[session.agentId] = (sessionsByAgent[session.agentId] || 0) + 1;

      // Count by status
      sessionsByStatus[session.status] = (sessionsByStatus[session.status] || 0) + 1;
    }

    return {
      totalSessions: sessions.length,
      activeSessions: sessions.filter((s) => s.status === "active").length,
      sessionsByAgent,
      sessionsByStatus,
    };
  }
}

/**
 * Create an agent session manager
 */
export function createAgentSessionManager(): AgentSessionManager {
  return new AgentSessionManager();
}

// Singleton instance
let defaultAgentSessionManager: AgentSessionManager | null = null;

/**
 * Get the default agent session manager instance
 */
export function getAgentSessionManager(): AgentSessionManager {
  if (!defaultAgentSessionManager) {
    defaultAgentSessionManager = createAgentSessionManager();
  }
  return defaultAgentSessionManager;
}

/**
 * Reset the default agent session manager
 */
export function resetAgentSessionManager(): void {
  defaultAgentSessionManager = null;
}
