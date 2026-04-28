// ─── OpenClawd Sentinel: Bidirectional Memory Sync ───────────────────────────
// Syncs the Sentinel's local SQLite memory DB with the workstation OpenClawd.
//
// Protocol:
//   - Sentinel pushes unsynced local memories to workstation on wake/heartbeat
//   - Workstation returns its unsynced memories (delta since last sync)
//   - Both sides stamp synced_at after successful exchange
//
// Schema additions required on both nodes:
//   ALTER TABLE memories ADD COLUMN node_origin TEXT DEFAULT 'sentinel';
//   ALTER TABLE memories ADD COLUMN synced_at TEXT DEFAULT NULL;
// Active only when OPENCLAWD_MODE=sentinel.

import type Database from "better-sqlite3";

export interface SyncableMemory {
  id: string;
  content: string;
  embedding: Buffer;
  source: string;
  channel_key: string | null;
  created_at: string;
  last_accessed_at: string;
  access_count: number;
  tags: string | null;
  metadata: string | null;
  node_origin: string;
  synced_at: string | null;
}

export interface SyncPayload {
  since: string;
  memories: SyncableMemory[];
  nodeOrigin: "sentinel";
}

export interface SyncResponse {
  accepted: string[];
  conflicts: string[];
  newMemories: SyncableMemory[];
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  conflicts: number;
  lastSyncAt: string;
  error?: string;
}

// ─── Schema migration ─────────────────────────────────────────────────────────

/**
 * Add sync columns to the memories table if they don't exist.
 * Safe to call multiple times (idempotent). Runs on both sentinel and workstation.
 */
export function migrateMemorySchema(db: Database.Database, nodeOrigin = "sentinel"): void {
  // Add node_origin column
  try {
    db.exec(`ALTER TABLE memories ADD COLUMN node_origin TEXT DEFAULT '${nodeOrigin}'`);
    console.log(`[sentinel:memory-sync] Added node_origin column (default: ${nodeOrigin})`);
  } catch {
    // Column already exists — ignore
  }

  // Add synced_at column
  try {
    db.exec(`ALTER TABLE memories ADD COLUMN synced_at TEXT DEFAULT NULL`);
    console.log("[sentinel:memory-sync] Added synced_at column");
  } catch {
    // Column already exists — ignore
  }

  // Index for efficient unsynced queries
  try {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_sync ON memories(node_origin, synced_at)`);
  } catch {
    // Ignore
  }
}

// ─── MemorySyncClient ─────────────────────────────────────────────────────────

export class MemorySyncClient {
  private db: Database.Database;
  private workstationUrl: string;
  private secret: string;
  private nodeOrigin: string;
  private lastSyncAt: string = new Date(0).toISOString();
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: Database.Database,
    workstationUrl: string,
    secret: string,
    nodeOrigin = "sentinel"
  ) {
    this.db = db;
    this.workstationUrl = workstationUrl;
    this.secret = secret;
    this.nodeOrigin = nodeOrigin;
    migrateMemorySchema(db, nodeOrigin);
  }

  /** Start periodic sync heartbeat */
  startHeartbeat(intervalMs = 900000): void {
    if (this.syncTimer) return;
    this.syncTimer = setInterval(() => {
      this.sync().catch((err) => console.error("[sentinel:memory-sync] Heartbeat sync error:", err));
    }, intervalMs);
    console.log(`[sentinel:memory-sync] Heartbeat started (every ${intervalMs / 60000} min)`);
  }

  /** Stop periodic sync */
  stopHeartbeat(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  /**
   * Run a full bidirectional sync with the workstation.
   * Push unsynced local memories → pull workstation deltas.
   */
  async sync(): Promise<SyncResult> {
    const startedAt = new Date().toISOString();
    console.log("[sentinel:memory-sync] Starting sync...");

    try {
      // 1. Get unsynced local memories
      const unsynced = this.getUnsyncedMemories();
      console.log(`[sentinel:memory-sync] Pushing ${unsynced.length} unsynced memories`);

      // 2. POST to workstation
      const payload: SyncPayload = {
        since: this.lastSyncAt,
        memories: unsynced,
        nodeOrigin: "sentinel",
      };

      const res = await fetch(`${this.workstationUrl}/api/memory/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.secret}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Workstation sync endpoint returned ${res.status}: ${text}`);
      }

      const response = (await res.json()) as SyncResponse;

      // 3. Mark pushed memories as synced
      this.markSynced(response.accepted, startedAt);

      // 4. Upsert workstation memories into local DB
      this.upsertMemoriesBulk(response.newMemories);

      this.lastSyncAt = startedAt;

      const result: SyncResult = {
        pushed: response.accepted.length,
        pulled: response.newMemories.length,
        conflicts: response.conflicts.length,
        lastSyncAt: startedAt,
      };

      console.log(`[sentinel:memory-sync] ✓ Pushed: ${result.pushed}, Pulled: ${result.pulled}, Conflicts: ${result.conflicts}`);
      return result;
    } catch (err) {
      const error = String(err);
      console.error("[sentinel:memory-sync] Sync failed:", error);
      return { pushed: 0, pulled: 0, conflicts: 0, lastSyncAt: startedAt, error };
    }
  }

  // ─── DB Helpers ──────────────────────────────────────────────────────────────

  /** Get all local-origin memories not yet synced to workstation */
  getUnsyncedMemories(): SyncableMemory[] {
    try {
      const stmt = this.db.prepare(
        `SELECT * FROM memories WHERE node_origin = ? AND synced_at IS NULL ORDER BY created_at ASC LIMIT 500`
      );
      return stmt.all(this.nodeOrigin) as SyncableMemory[];
    } catch {
      return [];
    }
  }

  /** Mark a list of memory IDs as synced */
  markSynced(ids: string[], syncedAt: string): void {
    if (!ids.length) return;
    const placeholders = ids.map(() => "?").join(",");
    try {
      this.db
        .prepare(`UPDATE memories SET synced_at = ? WHERE id IN (${placeholders})`)
        .run(syncedAt, ...ids);
    } catch (err) {
      console.error("[sentinel:memory-sync] markSynced error:", err);
    }
  }

  /**
   * Upsert an array of workstation memories into the local DB.
   * Uses INSERT OR REPLACE, respecting last-write-wins by created_at.
   */
  upsertMemoriesBulk(memories: SyncableMemory[]): void {
    if (!memories.length) return;

    const upsert = this.db.prepare(`
      INSERT INTO memories (
        id, content, embedding, source, channel_key,
        created_at, last_accessed_at, access_count,
        tags, metadata, node_origin, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        content = excluded.content,
        embedding = excluded.embedding,
        last_accessed_at = excluded.last_accessed_at,
        access_count = excluded.access_count,
        synced_at = excluded.synced_at
      WHERE excluded.created_at >= memories.created_at
    `);

    const now = new Date().toISOString();
    const tx = this.db.transaction((rows: SyncableMemory[]) => {
      for (const m of rows) {
        upsert.run(
          m.id, m.content, m.embedding, m.source,
          m.channel_key, m.created_at, m.last_accessed_at,
          m.access_count, m.tags, m.metadata,
          "workstation", now
        );
      }
    });

    try {
      tx(memories);
      console.log(`[sentinel:memory-sync] Upserted ${memories.length} workstation memories`);
    } catch (err) {
      console.error("[sentinel:memory-sync] upsertMemoriesBulk error:", err);
    }
  }

  /** Last sync timestamp */
  getLastSyncAt(): string {
    return this.lastSyncAt;
  }
}

// Singleton
let _client: MemorySyncClient | null = null;

export function createMemorySyncClient(
  db: Database.Database,
  workstationUrl: string,
  secret: string,
  nodeOrigin = "sentinel"
): MemorySyncClient {
  _client = new MemorySyncClient(db, workstationUrl, secret, nodeOrigin);
  return _client;
}

export function getMemorySyncClient(): MemorySyncClient | null {
  return _client;
}
