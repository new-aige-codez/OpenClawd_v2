// ─── ClaudeClaw OS: Mission Task Queue ───────────────────────────────────────
// SQLite-backed priority task queue with lifecycle management, stuck task
// recovery, and optional Gemini auto-assignment.

import Database from "better-sqlite3";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { existsSync, mkdirSync } from "fs";
import { getGeminiClient } from "./gemini/client.js";
import { getSecurityManager } from "./security.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── Types ───────────────────────────────────────────────────────────────────

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "cancelled" | "stuck";
export type TaskPriority = "critical" | "high" | "normal" | "low";

const PRIORITY_ORDER: Record<TaskPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export interface MissionTask {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee?: string;        // Agent ID or "local" or "thinkstation"
  createdBy?: string;       // User/agent who created it
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: string;
  error?: string;
  tags: string[];
  metadata?: Record<string, unknown>;
  /** Max seconds before a running task is considered stuck (default: 900 = 15min) */
  timeoutSeconds: number;
}

export interface CreateTaskOptions {
  title: string;
  description?: string;
  priority?: TaskPriority;
  assignee?: string;
  createdBy?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  timeoutSeconds?: number;
}

export interface TaskFilter {
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
}

// ─── Mission Queue ───────────────────────────────────────────────────────────

export class MissionQueue {
  private db: Database.Database;

  constructor(dbPath?: string) {
    const dataDir = join(dirname(__dirname), "data");
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }

    const actualDbPath = dbPath || join(dataDir, "missions.db");
    this.db = new Database(actualDbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'normal',
        priority_order INTEGER NOT NULL DEFAULT 2,
        assignee TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        result TEXT,
        error TEXT,
        tags TEXT DEFAULT '[]',
        metadata TEXT,
        timeout_seconds INTEGER DEFAULT 900
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority_order, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee);
      CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at);
    `);
  }

  // ─── CRUD ─────────────────────────────────────────────────────────────────

  /** Create a new task */
  create(options: CreateTaskOptions): MissionTask {
    const id = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    const priority = options.priority ?? "normal";

    this.db.prepare(`
      INSERT INTO tasks (id, title, description, status, priority, priority_order,
        assignee, created_by, created_at, updated_at, tags, metadata, timeout_seconds)
      VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      options.title,
      options.description ?? "",
      priority,
      PRIORITY_ORDER[priority],
      options.assignee ?? null,
      options.createdBy ?? null,
      now,
      now,
      JSON.stringify(options.tags ?? []),
      options.metadata ? JSON.stringify(options.metadata) : null,
      options.timeoutSeconds ?? 900,
    );

    const security = getSecurityManager();
    security?.audit("command_executed", options.createdBy, undefined, `Task created: ${id} — ${options.title}`);

    return this.get(id)!;
  }

  /** Get a task by ID */
  get(id: string): MissionTask | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
    if (!row) return null;
    return this.rowToTask(row);
  }

  /** List tasks with optional filtering, ordered by priority then creation time */
  list(filter?: TaskFilter): MissionTask[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter?.status) {
      conditions.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.priority) {
      conditions.push("priority = ?");
      params.push(filter.priority);
    }
    if (filter?.assignee) {
      conditions.push("assignee = ?");
      params.push(filter.assignee);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = filter?.limit ?? 50;
    const offset = filter?.offset ?? 0;

    const rows = this.db.prepare(`
      SELECT * FROM tasks ${where}
      ORDER BY
        CASE status
          WHEN 'running' THEN 0
          WHEN 'pending' THEN 1
          WHEN 'stuck' THEN 2
          WHEN 'failed' THEN 3
          WHEN 'completed' THEN 4
          WHEN 'cancelled' THEN 5
        END,
        priority_order ASC,
        created_at ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as TaskRow[];

    let tasks = rows.map((row) => this.rowToTask(row));

    // Filter by tags (post-query since tags is JSON)
    if (filter?.tags?.length) {
      tasks = tasks.filter((t) =>
        filter.tags!.every((tag) => t.tags.includes(tag))
      );
    }

    return tasks;
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** Start a pending task */
  start(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'running', started_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(now, now, id);
    return result.changes > 0;
  }

  /** Complete a task with a result */
  complete(id: string, resultText?: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'completed', completed_at = ?, result = ?, updated_at = ?
      WHERE id = ? AND status IN ('running', 'pending')
    `).run(now, resultText ?? null, now, id);
    return result.changes > 0;
  }

  /** Fail a task with an error */
  fail(id: string, error: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'failed', error = ?, updated_at = ?
      WHERE id = ? AND status IN ('running', 'pending')
    `).run(error, now, id);
    return result.changes > 0;
  }

  /** Cancel a task */
  cancel(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'cancelled', updated_at = ?
      WHERE id = ? AND status IN ('pending', 'running', 'stuck')
    `).run(now, id);
    return result.changes > 0;
  }

  /** Retry a failed task (reset to pending) */
  retry(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET status = 'pending', error = NULL, started_at = NULL,
        completed_at = NULL, result = NULL, updated_at = ?
      WHERE id = ? AND status IN ('failed', 'stuck', 'cancelled')
    `).run(now, id);
    return result.changes > 0;
  }

  /** Delete a task permanently */
  delete(id: string): boolean {
    const result = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return result.changes > 0;
  }

  /** Update task priority */
  setPriority(id: string, priority: TaskPriority): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET priority = ?, priority_order = ?, updated_at = ?
      WHERE id = ?
    `).run(priority, PRIORITY_ORDER[priority], now, id);
    return result.changes > 0;
  }

  /** Assign a task */
  assign(id: string, assignee: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks SET assignee = ?, updated_at = ?
      WHERE id = ?
    `).run(assignee, now, id);
    return result.changes > 0;
  }

  // ─── Queue Operations ─────────────────────────────────────────────────────

  /** Get the next pending task by priority (FIFO within same priority) */
  dequeue(assignee?: string): MissionTask | null {
    const conditions = ["status = 'pending'"];
    const params: unknown[] = [];

    if (assignee) {
      conditions.push("(assignee = ? OR assignee IS NULL)");
      params.push(assignee);
    }

    const row = this.db.prepare(`
      SELECT * FROM tasks
      WHERE ${conditions.join(" AND ")}
      ORDER BY priority_order ASC, created_at ASC
      LIMIT 1
    `).get(...params) as TaskRow | undefined;

    if (!row) return null;

    // Mark as running
    this.start(row.id);
    return this.get(row.id);
  }

  // ─── Stuck Task Recovery ───────────────────────────────────────────────────

  /** Find and recover stuck tasks (running longer than their timeout) */
  recoverStuckTasks(): MissionTask[] {
    const now = Date.now();
    const runningRows = this.db.prepare(`
      SELECT * FROM tasks WHERE status = 'running'
    `).all() as TaskRow[];

    const recovered: MissionTask[] = [];

    for (const row of runningRows) {
      if (!row.started_at) continue;
      const startedMs = new Date(row.started_at).getTime();
      const elapsedSec = (now - startedMs) / 1000;

      if (elapsedSec > (row.timeout_seconds ?? 900)) {
        const nowIso = new Date().toISOString();
        this.db.prepare(`
          UPDATE tasks SET status = 'stuck', updated_at = ?,
            error = ? WHERE id = ?
        `).run(nowIso, `Task stuck after ${Math.round(elapsedSec)}s (timeout: ${row.timeout_seconds}s)`, row.id);

        const task = this.get(row.id);
        if (task) recovered.push(task);

        const security = getSecurityManager();
        security?.audit("error", undefined, undefined,
          `Stuck task recovered: ${row.id} — ${row.title} (${Math.round(elapsedSec)}s)`
        );
      }
    }

    return recovered;
  }

  // ─── Auto-Assignment ───────────────────────────────────────────────────────

  /** Use Gemini to classify and assign a task to the best handler */
  async autoAssign(id: string): Promise<string | null> {
    const task = this.get(id);
    if (!task) return null;

    const gemini = getGeminiClient();
    if (!gemini) {
      // Fallback: assign based on simple heuristics
      return this.heuristicAssign(task);
    }

    try {
      const { content } = await gemini.generate({
        prompt: `Classify this task and assign it to the best handler.

Task: ${task.title}
Description: ${task.description}

Available handlers:
- "local" — Simple tasks: reminders, memory queries, status checks, short Q&A
- "thinkstation" — Heavy tasks: code generation, research, browser automation, content pipelines

Return ONLY the handler name as a single word: "local" or "thinkstation"`,
        temperature: 0.1,
        maxTokens: 16,
      });

      const assignee = content.trim().toLowerCase().replace(/[^a-z]/g, "");
      const valid = assignee === "local" || assignee === "thinkstation" ? assignee : "local";

      this.assign(id, valid);
      return valid;
    } catch {
      return this.heuristicAssign(task);
    }
  }

  /** Simple heuristic assignment (fallback when Gemini unavailable) */
  private heuristicAssign(task: MissionTask): string {
    const text = `${task.title} ${task.description}`.toLowerCase();
    const heavyPatterns = /\b(code|build|implement|refactor|debug|scrape|browse|research|generate|pipeline|deploy)\b/;
    const assignee = heavyPatterns.test(text) ? "thinkstation" : "local";
    this.assign(task.id, assignee);
    return assignee;
  }

  // ─── Stats ─────────────────────────────────────────────────────────────────

  getStats(): {
    total: number;
    byStatus: Record<string, number>;
    byPriority: Record<string, number>;
    pending: number;
    running: number;
    completedToday: number;
  } {
    const total = (this.db.prepare("SELECT COUNT(*) as cnt FROM tasks").get() as { cnt: number }).cnt;

    const statusRows = this.db.prepare(
      "SELECT status, COUNT(*) as cnt FROM tasks GROUP BY status"
    ).all() as Array<{ status: string; cnt: number }>;
    const byStatus: Record<string, number> = {};
    for (const row of statusRows) byStatus[row.status] = row.cnt;

    const priorityRows = this.db.prepare(
      "SELECT priority, COUNT(*) as cnt FROM tasks GROUP BY priority"
    ).all() as Array<{ priority: string; cnt: number }>;
    const byPriority: Record<string, number> = {};
    for (const row of priorityRows) byPriority[row.priority] = row.cnt;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const completedToday = (this.db.prepare(
      "SELECT COUNT(*) as cnt FROM tasks WHERE status = 'completed' AND completed_at >= ?"
    ).get(today.toISOString()) as { cnt: number }).cnt;

    return {
      total,
      byStatus,
      byPriority,
      pending: byStatus.pending ?? 0,
      running: byStatus.running ?? 0,
      completedToday,
    };
  }

  /** Close the database */
  close(): void {
    this.db.close();
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private rowToTask(row: TaskRow): MissionTask {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      status: row.status as TaskStatus,
      priority: row.priority as TaskPriority,
      assignee: row.assignee || undefined,
      createdBy: row.created_by || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      startedAt: row.started_at || undefined,
      completedAt: row.completed_at || undefined,
      result: row.result || undefined,
      error: row.error || undefined,
      tags: row.tags ? JSON.parse(row.tags) : [],
      metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
      timeoutSeconds: row.timeout_seconds ?? 900,
    };
  }
}

interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  priority_order: number;
  assignee: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  result: string | null;
  error: string | null;
  tags: string | null;
  metadata: string | null;
  timeout_seconds: number;
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultQueue: MissionQueue | null = null;

export function getMissionQueue(): MissionQueue {
  if (!defaultQueue) {
    defaultQueue = new MissionQueue();
  }
  return defaultQueue;
}

export function resetMissionQueue(): void {
  if (defaultQueue) {
    defaultQueue.close();
    defaultQueue = null;
  }
}
