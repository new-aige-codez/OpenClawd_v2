// ─── PiClawd: Bidirectional Memory Sync ───────────────────────────────────────
// Syncs the Pi's local SQLite memory DB with the ThinkStation OpenClawd instance.
//
// Protocol:
//   - Pi pushes unsynced local memories to ThinkStation on wake/heartbeat
//   - ThinkStation returns its unsynced memories (delta since last sync)
//   - Both sides stamp synced_at after successful exchange
//
// Schema additions required on both sides:
//   ALTER TABLE memories ADD COLUMN node_origin TEXT DEFAULT 'piclawd';
//   ALTER TABLE memories ADD COLUMN synced_at TEXT DEFAULT NULL;

import type Database from "better-sqlite3";
import { encrypt, decrypt, type EncryptedPayload } from "../crypto/aes.js";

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
  nodeOrigin: "piclawd";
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
 * Safe to call multiple times (idempotent).
 */
export function migrateMemorySchema(db: Database.Database): void {
  // Add node_origin column
  try {
    db.exec(`ALTER TABLE memories ADD COLUMN node_origin TEXT DEFAULT 'piclawd'`);
    console.log("[memory-sync] Added node_origin column");
  } catch {
    // Column already exists — ignore
  }

  // Add synced_at column
  try {
    db.exec(`ALTER TABLE memories ADD COLUMN synced_at TEXT DEFAULT NULL`);
    console.log("[memory-sync] Added synced_at column");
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
  private thinkstationUrl: string;
  private secret: string;
  private nodeOrigin = "piclawd" as const;
  private lastSyncAt: string = new Date(0).toISOString();
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  constructor(db: Database.Database, thinkstationUrl: string, secret: string) {
    this.db = db;
    this.thinkstationUrl = thinkstationUrl;
    this.secret = secret;
    migrateMemorySchema(db);
  }

  /** Start periodic sync heartbeat */
  startHeartbeat(intervalMs = 900000): void {
    if (this.syncTimer) return;
    this.syncTimer = setInterval(() => {
      this.sync().catch((err) => console.error("[memory-sync] Heartbeat sync error:", err));
    }, intervalMs);
    console.log(`[memory-sync] Heartbeat started (every ${intervalMs / 60000} min)`);
  }

  /** Stop periodic sync */
  stopHeartbeat(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  /**
   * Run a full bidirectional sync with ThinkStation.
   * Push unsynced Pi memories → pull ThinkStation deltas.
   */
  async sync(): Promise<SyncResult> {
    const startedAt = new Date().toISOString();
    console.log("[memory-sync] Starting sync...");

    try {
      // 1. Get unsynced Pi memories
      const unsynced = this.getUnsyncedMemories();
      console.log(`[memory-sync] Pushing ${unsynced.length} unsynced memories`);

      // 2. POST to ThinkStation
      const payload: SyncPayload = {
        since: this.lastSyncAt,
        memories: unsynced,
        nodeOrigin: "piclawd",
      };

      const plaintext = JSON.stringify(payload);
      const encryptedPayload: EncryptedPayload = encrypt(plaintext, this.secret);

      const res = await fetch(`${this.thinkstationUrl}/api/memory/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sync-Encrypted": "aes-256-gcm",
          Authorization: `Bearer ${this.secret}`,
        },
        body: JSON.stringify(encryptedPayload),
        signal: AbortSignal.timeout(30000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`ThinkStation sync endpoint returned ${res.status}: ${text}`);
      }

      // Response may be encrypted (if ThinkStation also uses AES) or plain JSON
      let response: SyncResponse;
      const encHeader = res.headers.get("X-Sync-Encrypted");
      if (encHeader === "aes-256-gcm") {
        const encResponse = (await res.json()) as EncryptedPayload;
        response = JSON.parse(decrypt(encResponse, this.secret)) as SyncResponse;
      } else {
        response = (await res.json()) as SyncResponse;
      }

      // 3. Mark pushed memories as synced
      this.markSynced(response.accepted, startedAt);

      // 4. Upsert ThinkStation memories into local DB
      this.upsertMemoriesBulk(response.newMemories);

      this.lastSyncAt = startedAt;

      const result: SyncResult = {
        pushed: response.accepted.length,
        pulled: response.newMemories.length,
        conflicts: response.conflicts.length,
        lastSyncAt: startedAt,
      };

      console.log(`[memory-sync] ✓ Pushed: ${result.pushed}, Pulled: ${result.pulled}, Conflicts: ${result.conflicts}`);
      return result;
    } catch (err) {
      const error = String(err);
      console.error("[memory-sync] Sync failed:", error);
      return { pushed: 0, pulled: 0, conflicts: 0, lastSyncAt: startedAt, error };
    }
  }

  // ─── DB Helpers ──────────────────────────────────────────────────────────────

  /** Get all Pi-origin memories not yet synced to ThinkStation */
  getUnsyncedMemories(): SyncableMemory[] {
    try {
      const stmt = this.db.prepare(
        `SELECT * FROM memories WHERE node_origin = 'piclawd' AND synced_at IS NULL ORDER BY created_at ASC LIMIT 500`
      );
      return stmt.all() as SyncableMemory[];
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
      console.error("[memory-sync] markSynced error:", err);
    }
  }

  /**
   * Upsert an array of ThinkStation memories into the Pi's local DB.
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
          "thinkstation", now
        );
      }
    });

    try {
      tx(memories);
      console.log(`[memory-sync] Upserted ${memories.length} ThinkStation memories`);
    } catch (err) {
      console.error("[memory-sync] upsertMemoriesBulk error:", err);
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
  thinkstationUrl: string,
  secret: string
): MemorySyncClient {
  _client = new MemorySyncClient(db, thinkstationUrl, secret);
  return _client;
}

export function getMemorySyncClient(): MemorySyncClient | null {
  return _client;
}
