// ─── ClaudeClaw OS: Meeting Bot ──────────────────────────────────────────────
// Pre-flight briefing from Calendar + Gmail + Memory, session tracking,
// Pika video avatar support, Recall.ai voice-only alternative.

import Database from "better-sqlite3";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { existsSync, mkdirSync } from "fs";
import { getMemoryStore } from "../memory/index.js";
import { getGeminiClient } from "../gemini/client.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── Types ───────────────────────────────────────────────────────────────────

export type MeetingMode = "pika" | "recall" | "audio-only";
export type SessionStatus = "scheduled" | "briefing" | "joining" | "active" | "ended" | "failed";

export interface MeetingConfig {
  enabled: boolean;
  /** Default join mode */
  defaultMode: MeetingMode;
  /** Recall.ai API key (for voice-only bot) */
  recallApiKey?: string;
  /** Recall.ai API base URL */
  recallBaseUrl?: string;
  /** Pika video avatar config */
  pika?: {
    apiKey?: string;
    avatarId?: string;
  };
  /** Google Calendar integration */
  calendar?: {
    credentialsPath: string;
  };
  /** Gmail integration for meeting context */
  gmail?: {
    credentialsPath: string;
  };
  /** Pre-flight briefing: how many minutes before meeting to prepare */
  briefingLeadMinutes: number;
  /** Auto-join scheduled meetings */
  autoJoin: boolean;
}

export interface MeetingSession {
  id: string;
  title: string;
  meetingUrl: string;
  mode: MeetingMode;
  status: SessionStatus;
  scheduledAt?: string;
  startedAt?: string;
  endedAt?: string;
  briefing?: string;
  participants?: string[];
  transcript?: string;
  summary?: string;
  recallBotId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BriefingContext {
  calendarEvents: CalendarEvent[];
  recentEmails: EmailSummary[];
  memoryContext: string[];
  generatedBriefing: string;
}

export interface CalendarEvent {
  title: string;
  start: string;
  end: string;
  attendees: string[];
  meetingUrl?: string;
  description?: string;
}

export interface EmailSummary {
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

// ─── Meeting Manager ─────────────────────────────────────────────────────────

export class MeetingManager {
  private db: Database.Database;
  private config: MeetingConfig;

  constructor(dbPath?: string, config?: Partial<MeetingConfig>) {
    const dataDir = join(dirname(dirname(__dirname)), "data");
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

    this.db = new Database(dbPath ?? join(dataDir, "meetings.db"));
    this.config = {
      enabled: config?.enabled ?? true,
      defaultMode: config?.defaultMode ?? "recall",
      recallApiKey: config?.recallApiKey,
      recallBaseUrl: config?.recallBaseUrl ?? "https://api.recall.ai/api/v1",
      pika: config?.pika,
      calendar: config?.calendar,
      gmail: config?.gmail,
      briefingLeadMinutes: config?.briefingLeadMinutes ?? 5,
      autoJoin: config?.autoJoin ?? false,
    };

    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meet_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        meeting_url TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'recall',
        status TEXT NOT NULL DEFAULT 'scheduled',
        scheduled_at TEXT,
        started_at TEXT,
        ended_at TEXT,
        briefing TEXT,
        participants TEXT,
        transcript TEXT,
        summary TEXT,
        recall_bot_id TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_meet_status ON meet_sessions(status);
      CREATE INDEX IF NOT EXISTS idx_meet_scheduled ON meet_sessions(scheduled_at);
    `);
  }

  // ─── Session CRUD ─────────────────────────────────────────────────────────

  /** Schedule a new meeting session */
  createSession(opts: {
    title: string;
    meetingUrl: string;
    mode?: MeetingMode;
    scheduledAt?: string;
  }): MeetingSession {
    const id = `meet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO meet_sessions (id, title, meeting_url, mode, status, scheduled_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?)
    `).run(id, opts.title, opts.meetingUrl, opts.mode ?? this.config.defaultMode, opts.scheduledAt ?? null, now, now);

    return this.getSession(id)!;
  }

  /** Get a session by ID */
  getSession(id: string): MeetingSession | null {
    const row = this.db.prepare("SELECT * FROM meet_sessions WHERE id = ?").get(id) as SessionRow | undefined;
    return row ? this.rowToSession(row) : null;
  }

  /** List sessions with optional status filter */
  listSessions(status?: SessionStatus, limit = 20): MeetingSession[] {
    const sql = status
      ? "SELECT * FROM meet_sessions WHERE status = ? ORDER BY created_at DESC LIMIT ?"
      : "SELECT * FROM meet_sessions ORDER BY created_at DESC LIMIT ?";
    const rows = status
      ? this.db.prepare(sql).all(status, limit) as SessionRow[]
      : this.db.prepare(sql).all(limit) as SessionRow[];
    return rows.map((r) => this.rowToSession(r));
  }

  /** Update session status */
  updateStatus(id: string, status: SessionStatus, extra?: Partial<MeetingSession>): boolean {
    const now = new Date().toISOString();
    const updates: string[] = ["status = ?", "updated_at = ?"];
    const params: unknown[] = [status, now];

    if (status === "active" && !extra?.startedAt) {
      updates.push("started_at = ?");
      params.push(now);
    }
    if (status === "ended" && !extra?.endedAt) {
      updates.push("ended_at = ?");
      params.push(now);
    }
    if (extra?.briefing) { updates.push("briefing = ?"); params.push(extra.briefing); }
    if (extra?.transcript) { updates.push("transcript = ?"); params.push(extra.transcript); }
    if (extra?.summary) { updates.push("summary = ?"); params.push(extra.summary); }
    if (extra?.recallBotId) { updates.push("recall_bot_id = ?"); params.push(extra.recallBotId); }
    if (extra?.error) { updates.push("error = ?"); params.push(extra.error); }
    if (extra?.participants) { updates.push("participants = ?"); params.push(JSON.stringify(extra.participants)); }

    params.push(id);
    const result = this.db.prepare(`UPDATE meet_sessions SET ${updates.join(", ")} WHERE id = ?`).run(...params);
    return result.changes > 0;
  }

  /** Delete a session */
  deleteSession(id: string): boolean {
    return this.db.prepare("DELETE FROM meet_sessions WHERE id = ?").run(id).changes > 0;
  }

  // ─── Pre-Flight Briefing ───────────────────────────────────────────────────

  /**
   * Generate a pre-flight briefing for a meeting.
   * Pulls context from Calendar, Gmail, and Memory, then uses Gemini to synthesize.
   */
  async generateBriefing(sessionId: string): Promise<string> {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);

    this.updateStatus(sessionId, "briefing");

    // 1. Gather memory context about participants/topic
    const memoryContext: string[] = [];
    const memoryStore = getMemoryStore();
    try {
      const searchTerms = [session.title, ...(session.participants ?? [])].join(" ");
      const results = await memoryStore.search(searchTerms, { limit: 8, minSimilarity: 0.2 });
      for (const r of results) {
        memoryContext.push(r.content.slice(0, 200));
      }
    } catch {}

    // 2. Calendar context (placeholder — requires Google Calendar API credentials)
    const calendarEvents: CalendarEvent[] = [];
    // In production: fetch today's calendar events near the meeting time

    // 3. Email context (placeholder — requires Gmail API credentials)
    const recentEmails: EmailSummary[] = [];
    // In production: search recent emails mentioning meeting participants/topic

    // 4. Generate briefing with Gemini (or fallback to template)
    const gemini = getGeminiClient();
    let briefing: string;

    if (gemini) {
      try {
        const { content } = await gemini.generate({
          prompt: `Generate a concise pre-meeting briefing for this meeting:

Title: ${session.title}
URL: ${session.meetingUrl}
${session.participants?.length ? `Participants: ${session.participants.join(", ")}` : ""}

Memory context (what we know about this topic/people):
${memoryContext.length ? memoryContext.map((c, i) => `${i + 1}. ${c}`).join("\n") : "No prior context found."}

${calendarEvents.length ? `Today's calendar:\n${calendarEvents.map((e) => `- ${e.title} (${e.start})`).join("\n")}` : ""}
${recentEmails.length ? `Recent related emails:\n${recentEmails.map((e) => `- ${e.subject} from ${e.from}`).join("\n")}` : ""}

Create a 3-5 bullet briefing covering:
1. Key context about participants/topic from memory
2. Suggested talking points
3. Any open items or follow-ups from prior interactions`,
          temperature: 0.3,
          maxTokens: 512,
        });
        briefing = content;
      } catch {
        briefing = this.fallbackBriefing(session, memoryContext);
      }
    } else {
      briefing = this.fallbackBriefing(session, memoryContext);
    }

    this.updateStatus(sessionId, "scheduled", { briefing });
    return briefing;
  }

  private fallbackBriefing(session: MeetingSession, memoryContext: string[]): string {
    const lines = [
      `Meeting: ${session.title}`,
      `URL: ${session.meetingUrl}`,
      session.participants?.length ? `Participants: ${session.participants.join(", ")}` : "",
      "",
      memoryContext.length ? "Context from memory:" : "No prior context found.",
      ...memoryContext.map((c) => `- ${c}`),
    ];
    return lines.filter(Boolean).join("\n");
  }

  // ─── Recall.ai Integration ────────────────────────────────────────────────

  /** Join a meeting via Recall.ai voice-only bot */
  async joinViaRecall(sessionId: string): Promise<{ botId: string } | { error: string }> {
    const session = this.getSession(sessionId);
    if (!session) return { error: "Session not found" };

    if (!this.config.recallApiKey) {
      return { error: "Recall.ai API key not configured" };
    }

    try {
      const res = await fetch(`${this.config.recallBaseUrl}/bot`, {
        method: "POST",
        headers: {
          Authorization: `Token ${this.config.recallApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          meeting_url: session.meetingUrl,
          bot_name: "OpenClawd",
          transcription_options: { provider: "default" },
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { error: `Recall.ai HTTP ${res.status}: ${errText.slice(0, 200)}` };
      }

      const data = (await res.json()) as { id: string };
      this.updateStatus(sessionId, "joining", { recallBotId: data.id });
      return { botId: data.id };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.updateStatus(sessionId, "failed", { error });
      return { error };
    }
  }

  /** Get transcript from Recall.ai */
  async getRecallTranscript(botId: string): Promise<string | null> {
    if (!this.config.recallApiKey) return null;

    try {
      const res = await fetch(`${this.config.recallBaseUrl}/bot/${botId}/transcript`, {
        headers: { Authorization: `Token ${this.config.recallApiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;

      const data = (await res.json()) as Array<{ speaker: string; words: Array<{ text: string }> }>;
      return data.map((seg) => `${seg.speaker}: ${seg.words.map((w) => w.text).join(" ")}`).join("\n");
    } catch {
      return null;
    }
  }

  /** Generate a post-meeting summary from transcript */
  async generateSummary(sessionId: string): Promise<string | null> {
    const session = this.getSession(sessionId);
    if (!session?.transcript) return null;

    const gemini = getGeminiClient();
    if (!gemini) return null;

    try {
      const { content } = await gemini.generate({
        prompt: `Summarize this meeting transcript into key decisions, action items, and follow-ups:

${session.transcript.slice(0, 4000)}`,
        temperature: 0.2,
        maxTokens: 512,
      });

      this.updateStatus(sessionId, "ended", { summary: content });

      // Save summary to memory
      const memoryStore = getMemoryStore();
      await memoryStore.addMemory(
        `Meeting summary — ${session.title}:\n${content}`,
        "meeting",
        { tags: ["meeting", "summary"], importance: 0.8, salience: 3 }
      );

      return content;
    } catch {
      return null;
    }
  }

  // ─── Stats ─────────────────────────────────────────────────────────────────

  getStats(): { total: number; byStatus: Record<string, number>; todayCount: number } {
    const total = (this.db.prepare("SELECT COUNT(*) as cnt FROM meet_sessions").get() as { cnt: number }).cnt;
    const statusRows = this.db.prepare("SELECT status, COUNT(*) as cnt FROM meet_sessions GROUP BY status").all() as Array<{ status: string; cnt: number }>;
    const byStatus: Record<string, number> = {};
    for (const r of statusRows) byStatus[r.status] = r.cnt;

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const todayCount = (this.db.prepare("SELECT COUNT(*) as cnt FROM meet_sessions WHERE created_at >= ?").get(today.toISOString()) as { cnt: number }).cnt;

    return { total, byStatus, todayCount };
  }

  close(): void { this.db.close(); }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private rowToSession(row: SessionRow): MeetingSession {
    return {
      id: row.id,
      title: row.title,
      meetingUrl: row.meeting_url,
      mode: row.mode as MeetingMode,
      status: row.status as SessionStatus,
      scheduledAt: row.scheduled_at ?? undefined,
      startedAt: row.started_at ?? undefined,
      endedAt: row.ended_at ?? undefined,
      briefing: row.briefing ?? undefined,
      participants: row.participants ? JSON.parse(row.participants) : undefined,
      transcript: row.transcript ?? undefined,
      summary: row.summary ?? undefined,
      recallBotId: row.recall_bot_id ?? undefined,
      error: row.error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

interface SessionRow {
  id: string; title: string; meeting_url: string; mode: string; status: string;
  scheduled_at: string | null; started_at: string | null; ended_at: string | null;
  briefing: string | null; participants: string | null; transcript: string | null;
  summary: string | null; recall_bot_id: string | null; error: string | null;
  created_at: string; updated_at: string;
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultMeetingManager: MeetingManager | null = null;

export function getMeetingManager(): MeetingManager | null {
  return defaultMeetingManager;
}

export function initMeetingManager(dbPath?: string, config?: Partial<MeetingConfig>): MeetingManager {
  defaultMeetingManager = new MeetingManager(dbPath, config);
  return defaultMeetingManager;
}
