// ─── OpenClawd: Session Management ─────────────────────────────────────────────
// Provides isolated session management for regular API calls and cron jobs.

/** Session types for isolation */
export type SessionType = "regular" | "cron" | "webhook" | "chat";

/** Base session interface */
export interface BaseSession {
  /** Unique session identifier */
  id: string;
  /** Type of session for categorization */
  type: SessionType;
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
  /**
   * Channel-scoped identifier for memory partitioning and per-channel flush.
   * Format: "{adapter}:{id}"
   * Examples: "whatsapp:15551234567", "telegram:123456789",
   *           "slack:T123:C456", "web:sess_abc", "discord:G123:C456"
   */
  channelKey?: string;
}

/** Regular API session */
export interface RegularSession extends BaseSession {
  type: "regular";
}

/** Cron job session with additional metadata */
export interface CronSession extends BaseSession {
  type: "cron";
  /** Name of the cron job that owns this session */
  jobName: string;
  /** Run number for recurring jobs */
  runNumber: number;
  /** Whether session is reused across runs */
  reused: boolean;
  /** Original session ID if reused */
  originalSessionId?: string;
}

/** Webhook session */
export interface WebhookSession extends BaseSession {
  type: "webhook";
  /** Webhook endpoint that triggered this session */
  endpoint: string;
}

/** Chat session with message history */
export interface ChatSession extends BaseSession {
  type: "chat";
  /** Message history */
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  /** When session was last updated */
  updatedAt: string;
}

/** Union type of all session types */
export type Session = RegularSession | CronSession | WebhookSession | ChatSession;

/** Configuration for job session management */
export interface JobSessionConfig {
  /** Whether to reuse sessions across recurring job runs */
  reuseSessions: boolean;
  /** Maximum sessions to keep per job before cleanup */
  maxSessionsPerJob: number;
  /** Age in ms after which sessions are considered expired */
  sessionExpiryMs: number;
  /** Session ID format prefix */
  sessionPrefix: string;
}

/** Default job session configuration */
export const DEFAULT_JOB_SESSION_CONFIG: JobSessionConfig = {
  reuseSessions: false,
  maxSessionsPerJob: 10,
  sessionExpiryMs: 24 * 60 * 60 * 1000, // 24 hours
  sessionPrefix: "cron",
};

/**
 * Session Manager - handles isolated sessions for different contexts
 */
export class SessionManager {
  private sessions: Map<string, Session> = new Map();
  private jobSessionConfig: JobSessionConfig;

  constructor(config: Partial<JobSessionConfig> = {}) {
    this.jobSessionConfig = { ...DEFAULT_JOB_SESSION_CONFIG, ...config };
  }

  /**
   * Generate a session ID with appropriate prefix
   */
  generateSessionId(type: SessionType, prefix?: string): string {
    const timestamp = Date.now();
    const random = Math.random().toString(36).slice(2, 8);
    const actualPrefix = prefix ?? type;
    return `${actualPrefix}:${timestamp}_${random}`;
  }

  /**
   * Generate a cron job session ID
   * Format: cron:{jobName}:{date}:{random}
   */
  generateCronSessionId(jobName: string, date?: Date): string {
    const d = date ?? new Date();
    const dateStr = d.toISOString().split("T")[0]; // YYYY-MM-DD
    const random = Math.random().toString(36).slice(2, 6);
    return `cron:${jobName}:${dateStr}:${random}`;
  }

  /**
   * Create a new regular session
   */
  createRegularSession(model: string, channelKey?: string): RegularSession {
    const id = this.generateSessionId("regular", "sess");
    const session: RegularSession = {
      id,
      type: "regular",
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      status: "active",
      model,
      channelKey,
    };
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Create a new cron job session
   */
  createCronSession(
    jobName: string,
    model: string,
    runNumber: number,
    reuseFromId?: string
  ): CronSession {
    let session: CronSession;

    if (reuseFromId && this.jobSessionConfig.reuseSessions) {
      const existing = this.sessions.get(reuseFromId);
      if (existing && existing.type === "cron") {
        // Reuse existing session
        session = {
          ...existing,
          id: this.generateCronSessionId(jobName),
          runNumber,
          reused: true,
          originalSessionId: reuseFromId,
          lastActivity: new Date().toISOString(),
          status: "active",
        };
      } else {
        session = this.createNewCronSession(jobName, model, runNumber);
      }
    } else {
      session = this.createNewCronSession(jobName, model, runNumber);
    }

    this.sessions.set(session.id, session);
    this.cleanupJobSessions(jobName);
    return session;
  }

  /**
   * Create a brand new cron session (no reuse)
   */
  private createNewCronSession(
    jobName: string,
    model: string,
    runNumber: number
  ): CronSession {
    return {
      id: this.generateCronSessionId(jobName),
      type: "cron",
      jobName,
      runNumber,
      reused: false,
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      status: "active",
      model,
    };
  }

  /**
   * Create a webhook session
   */
  createWebhookSession(endpoint: string, model: string, channelKey?: string): WebhookSession {
    const id = this.generateSessionId("webhook");
    const session: WebhookSession = {
      id,
      type: "webhook",
      endpoint,
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      status: "active",
      model,
      channelKey,
    };
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Create a chat session
   */
  createChatSession(model: string, channelKey?: string): ChatSession {
    const id = this.generateSessionId("chat");
    const session: ChatSession = {
      id,
      type: "chat",
      messages: [],
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "active",
      model,
      channelKey,
    };
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Get a session by ID
   */
  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  /**
   * Get a cron session by job name (most recent by runNumber)
   */
  getLatestCronSession(jobName: string): CronSession | undefined {
    const cronSessions = Array.from(this.sessions.values()).filter(
      (s): s is CronSession => s.type === "cron" && s.jobName === jobName
    );
    // Sort by runNumber descending for stable ordering
    return cronSessions.sort((a, b) => b.runNumber - a.runNumber)[0];
  }

  /**
   * Get all sessions for a specific job
   */
  getJobSessions(jobName: string): CronSession[] {
    return Array.from(this.sessions.values()).filter(
      (s): s is CronSession => s.type === "cron" && s.jobName === jobName
    );
  }

  /**
   * Update a session
   */
  updateSession(
    id: string,
    updates: Partial<Omit<Session, "id" | "type" | "lastActivity">>
  ): Session | undefined {
    const session = this.sessions.get(id);
    if (session) {
      Object.assign(session, updates, {
        lastActivity: new Date().toISOString(),
      });
      return session;
    }
    return undefined;
  }

  /**
   * Update a chat session with a new message
   */
  addChatMessage(
    sessionId: string,
    role: "user" | "assistant" | "system",
    content: string
  ): ChatSession | undefined {
    const session = this.sessions.get(sessionId);
    if (session && session.type === "chat") {
      session.messages.push({ role, content });
      session.updatedAt = new Date().toISOString();
      session.lastActivity = new Date().toISOString();
      return session;
    }
    return undefined;
  }

  /**
   * Mark a session as completed
   */
  completeSession(id: string, tokensUsed?: number): Session | undefined {
    return this.updateSession(id, {
      status: "completed",
      tokensUsed,
    });
  }

  /**
   * Mark a session as errored
   */
  errorSession(id: string): Session | undefined {
    return this.updateSession(id, { status: "error" });
  }

  /**
   * Delete a session
   */
  deleteSession(id: string): boolean {
    return this.sessions.delete(id);
  }

  /**
   * Get all sessions of a specific type
   */
  getSessionsByType(type: SessionType): Session[] {
    return Array.from(this.sessions.values()).filter((s) => s.type === type);
  }

  /**
   * Get all sessions
   */
  getAllSessions(): Session[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get session count
   */
  getSessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Get session count by type
   */
  getSessionCountByType(type: SessionType): number {
    return this.getSessionsByType(type).length;
  }

  /**
   * Clean up old sessions for a job
   */
  cleanupJobSessions(jobName: string): number {
    const jobSessions = this.getJobSessions(jobName);
    const maxToKeep = this.jobSessionConfig.maxSessionsPerJob;

    if (jobSessions.length <= maxToKeep) {
      return 0;
    }

    // Sort by runNumber (highest/newest first) for stable ordering
    const sorted = jobSessions.sort((a, b) => b.runNumber - a.runNumber);

    // Remove oldest sessions beyond the limit
    const toRemove = sorted.slice(maxToKeep);
    let removed = 0;

    for (const session of toRemove) {
      if (this.sessions.delete(session.id)) {
        removed++;
      }
    }

    return removed;
  }

  /**
   * Clean up expired sessions
   */
  cleanupExpiredSessions(): number {
    const now = Date.now();
    const expiryMs = this.jobSessionConfig.sessionExpiryMs;
    let removed = 0;

    for (const [id, session] of this.sessions) {
      const age = now - new Date(session.lastActivity).getTime();
      if (age > expiryMs) {
        this.sessions.delete(id);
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
   * Clear sessions of a specific type
   */
  clearByType(type: SessionType): number {
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (session.type === type) {
        this.sessions.delete(id);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Export session data for persistence
   */
  exportSessions(): Session[] {
    return this.getAllSessions();
  }

  /**
   * Import session data from persistence
   */
  importSessions(sessions: Session[]): void {
    for (const session of sessions) {
      this.sessions.set(session.id, session);
    }
  }
}

/**
 * Create a new session manager
 */
export function createSessionManager(
  config?: Partial<JobSessionConfig>
): SessionManager {
  return new SessionManager(config);
}

// Singleton instance for convenience
let defaultSessionManager: SessionManager | null = null;

/**
 * Get the default session manager instance
 */
export function getSessionManager(): SessionManager {
  if (!defaultSessionManager) {
    defaultSessionManager = createSessionManager();
  }
  return defaultSessionManager;
}

/**
 * Reset the default session manager (useful for testing)
 */
export function resetSessionManager(): void {
  defaultSessionManager = null;
}
