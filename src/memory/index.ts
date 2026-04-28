// ─── ClaudeClaw OS: Memory v2 ────────────────────────────────────────────────
// Semantic search over stored memory snippets using vector embeddings.
// v2 adds: importance/salience scoring, decay, pinning, supersession,
// FTS5 full-text search, duplicate detection, and 5-layer retrieval.

import Database from "better-sqlite3";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { existsSync, mkdirSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Memory snippet stored in the database */
export interface MemorySnippet {
  /** Unique identifier */
  id: string;
  /** Content of the memory */
  content: string;
  /** Vector embedding (float array) */
  embedding: number[];
  /** Source of the memory (chat session, system, etc.) */
  source: string;
  /** Optional channel key for partitioning */
  channelKey?: string;
  /** When the memory was created */
  createdAt: string;
  /** Last access timestamp */
  lastAccessedAt: string;
  /** Access frequency */
  accessCount: number;
  /** Optional tags for categorization */
  tags?: string[];
  /** Optional metadata as JSON */
  metadata?: Record<string, unknown>;
  /** Memory type for Phase 4+ classification */
  memoryType?: "episodic" | "semantic" | "procedural";
  /** Importance score 0-1 (higher = more important) */
  importance: number;
  /** Salience score 0-5 (separate from importance — how "interesting" or noteworthy) */
  salience: number;
  /** Whether this memory is pinned (exempt from decay) */
  pinned: boolean;
  /** Which embedding model generated the vector */
  embeddingModel: string;
  /** Agent ID that created this memory (for hive mind) */
  agentId?: string;
  /** ID of memory this supersedes (contradiction resolution) */
  supersedes?: string;
}

/** Search result with similarity score */
export interface MemorySearchResult extends MemorySnippet {
  /** Similarity score (0-1, higher is better) */
  similarity: number;
  /** Which retrieval layer surfaced this result */
  retrievalLayer?: string;
}

/** Search options */
export interface MemorySearchOptions {
  /** Maximum number of results to return */
  limit?: number;
  /** Minimum similarity threshold (0-1) */
  minSimilarity?: number;
  /** Filter by source */
  source?: string;
  /** Filter by channel key */
  channelKey?: string;
  /** Filter by tags (all must match) */
  tags?: string[];
  /** Filter by date range */
  startDate?: string;
  endDate?: string;
  /** Filter by agent ID */
  agentId?: string;
  /** Minimum importance threshold */
  minImportance?: number;
  /** Include pinned memories regardless of similarity */
  includePinned?: boolean;
  /** Filter to a specific memory type (episodic | semantic | procedural) */
  memoryType?: "episodic" | "semantic" | "procedural";
}

/** Multi-layer retrieval options */
export interface MultiLayerRetrievalOptions extends MemorySearchOptions {
  /** Enable all 5 retrieval layers (default: true) */
  allLayers?: boolean;
  /** Number of results per layer before merging */
  perLayerLimit?: number;
  /** Include cross-agent hive mind results */
  includeHive?: boolean;
  /** Recent conversation messages for the conversation-history layer */
  recentMessages?: string[];
}

/** Embedding provider interface */
export interface EmbeddingProvider {
  /** Generate embedding for text */
  embed(text: string): Promise<number[]>;
  /** Dimension of embeddings */
  readonly dimension: number;
}

/**
 * Simple Jaccard-based embedding for when API is unavailable.
 * Creates bag-of-words character n-gram vectors.
 */
export class SimpleEmbeddingProvider implements EmbeddingProvider {
  readonly dimension = 256;

  /** Generate simple embedding using character n-grams */
  async embed(text: string): Promise<number[]> {
    const embedding = new Float32Array(this.dimension);
    const normalized = text.toLowerCase().replace(/[^\w\s]/g, " ");

    // Character trigram bag-of-words
    for (let i = 0; i < normalized.length - 2; i++) {
      const trigram = normalized.slice(i, i + 3);
      const hash = this.hashString(trigram);
      const index = Math.abs(hash) % this.dimension;
      embedding[index] += 1;
    }

    // Normalize to unit length
    const magnitude = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    if (magnitude > 0) {
      for (let i = 0; i < this.dimension; i++) {
        embedding[i] /= magnitude;
      }
    }

    return Array.from(embedding);
  }

  /** Simple string hash */
  private hashString(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return hash;
  }
}

// ─── Decay rates (per day) ───────────────────────────────────────────────────

const DECAY_RATES: Record<string, number> = {
  pinned: 0,       // 0% — never decays
  high: 0.01,      // 1%/day — importance >= 0.7
  mid: 0.02,       // 2%/day — importance 0.3–0.7
  low: 0.05,       // 5%/day — importance < 0.3
};

function getDecayTier(importance: number, pinned: boolean): keyof typeof DECAY_RATES {
  if (pinned) return "pinned";
  if (importance >= 0.7) return "high";
  if (importance >= 0.3) return "mid";
  return "low";
}

/** Duplicate detection threshold */
const DUPLICATE_COSINE_THRESHOLD = 0.85;

/**
 * Memory Store v2 — handles persistent storage and semantic search of memories
 * with importance scoring, decay, pinning, supersession, and multi-layer retrieval.
 */
export class MemoryStore {
  private db: Database.Database;
  private embeddingProvider: EmbeddingProvider;
  private embeddingCache = new Map<string, number[]>();

  constructor(dbPath?: string, embeddingProvider?: EmbeddingProvider) {
    const dataDir = join(dirname(__dirname), "data");
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }

    const actualDbPath = dbPath || join(dataDir, "memories.db");
    this.db = new Database(actualDbPath);
    this.embeddingProvider = embeddingProvider || new SimpleEmbeddingProvider();

    this.initializeSchema();
    this.migrateToV2();
    this.migrateToV3();
  }

  /** Set a new embedding provider (e.g., when Gemini becomes available) */
  setEmbeddingProvider(provider: EmbeddingProvider): void {
    this.embeddingProvider = provider;
    this.embeddingCache.clear();
  }

  /** Get current embedding provider info */
  getEmbeddingInfo(): { model: string; dimension: number } {
    return {
      model: this.embeddingProvider.constructor.name,
      dimension: this.embeddingProvider.dimension,
    };
  }

  // ─── Schema ─────────────────────────────────────────────────────────────────

  /** Create database schema */
  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        embedding BLOB NOT NULL,
        source TEXT NOT NULL,
        channel_key TEXT,
        created_at TEXT NOT NULL,
        last_accessed_at TEXT NOT NULL,
        access_count INTEGER DEFAULT 0,
        tags TEXT,
        metadata TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source);
      CREATE INDEX IF NOT EXISTS idx_memories_channel_key ON memories(channel_key);
      CREATE INDEX IF NOT EXISTS idx_memories_created_at ON memories(created_at);
    `);
  }

  /** Migrate existing database to v2 schema */
  private migrateToV2(): void {
    // Check if v2 columns already exist
    const columns = this.db.pragma("table_info(memories)") as Array<{ name: string }>;
    const columnNames = new Set(columns.map((c) => c.name));

    if (!columnNames.has("importance")) {
      console.log("[memory-v2] Migrating schema to v2...");

      this.db.exec(`
        ALTER TABLE memories ADD COLUMN importance REAL DEFAULT 0.5;
        ALTER TABLE memories ADD COLUMN salience REAL DEFAULT 2.5;
        ALTER TABLE memories ADD COLUMN pinned INTEGER DEFAULT 0;
        ALTER TABLE memories ADD COLUMN embedding_model TEXT DEFAULT 'simple';
        ALTER TABLE memories ADD COLUMN agent_id TEXT;
        ALTER TABLE memories ADD COLUMN supersedes TEXT;
        ALTER TABLE memories ADD COLUMN last_decay_at TEXT;
      `);

      // Indexes for v2 queries
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_memories_importance ON memories(importance);
        CREATE INDEX IF NOT EXISTS idx_memories_pinned ON memories(pinned);
        CREATE INDEX IF NOT EXISTS idx_memories_agent_id ON memories(agent_id);
        CREATE INDEX IF NOT EXISTS idx_memories_salience ON memories(salience);
      `);

      console.log("[memory-v2] Schema migration complete");
    }

    // Create FTS5 virtual table if it doesn't exist
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
          content,
          tags,
          content=memories,
          content_rowid=rowid
        );
      `);

      // Triggers to keep FTS5 in sync
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS memories_fts_insert AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts(rowid, content, tags)
          VALUES (new.rowid, new.content, new.tags);
        END;

        CREATE TRIGGER IF NOT EXISTS memories_fts_delete AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content, tags)
          VALUES ('delete', old.rowid, old.content, old.tags);
        END;

        CREATE TRIGGER IF NOT EXISTS memories_fts_update AFTER UPDATE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, content, tags)
          VALUES ('delete', old.rowid, old.content, old.tags);
          INSERT INTO memories_fts(rowid, content, tags)
          VALUES (new.rowid, new.content, new.tags);
        END;
      `);

      // Populate FTS5 from existing data
      const ftsCount = (this.db.prepare("SELECT COUNT(*) as cnt FROM memories_fts").get() as { cnt: number }).cnt;
      if (ftsCount === 0) {
        const memCount = (this.db.prepare("SELECT COUNT(*) as cnt FROM memories").get() as { cnt: number }).cnt;
        if (memCount > 0) {
          this.db.exec(`INSERT INTO memories_fts(rowid, content, tags) SELECT rowid, content, tags FROM memories`);
          console.log(`[memory-v2] Populated FTS5 index with ${memCount} existing memories`);
        }
      }
    } catch (err) {
      // FTS5 might already exist — that's fine
      if (!(err instanceof Error && err.message.includes("already exists"))) {
        console.warn("[memory-v2] FTS5 setup warning:", err);
      }
    }

    // Create hive mind table for cross-agent activity
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hive_mind (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        action TEXT NOT NULL,
        summary TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_hive_agent ON hive_mind(agent_id);
      CREATE INDEX IF NOT EXISTS idx_hive_created ON hive_mind(created_at);
    `);

    // Create consolidation insights table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS consolidation_insights (
        id TEXT PRIMARY KEY,
        insight TEXT NOT NULL,
        source_memory_ids TEXT NOT NULL,
        created_at TEXT NOT NULL,
        importance REAL DEFAULT 0.7,
        embedding BLOB,
        embedding_model TEXT
      );
    `);
  }

  /** Migrate to v3 schema — adds memory_type column for procedural/semantic classification. */
  private migrateToV3(): void {
    const columns = this.db.pragma("table_info(memories)") as Array<{ name: string }>;
    if (!columns.some((c) => c.name === "memory_type")) {
      this.db.exec(`ALTER TABLE memories ADD COLUMN memory_type TEXT DEFAULT 'episodic';`);
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_memory_type ON memories(memory_type);`);
      console.log("[memory-v3] Added memory_type column");
    }
  }

  // ─── Write Operations ───────────────────────────────────────────────────────

  /** Store a new memory snippet with v2 fields */
  async addMemory(
    content: string,
    source: string,
    options?: {
      id?: string;
      channelKey?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
      importance?: number;
      salience?: number;
      pinned?: boolean;
      agentId?: string;
      supersedes?: string;
      memoryType?: "episodic" | "semantic" | "procedural";
    }
  ): Promise<string> {
    const id = options?.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const importance = Math.max(0, Math.min(1, options?.importance ?? 0.5));
    const salience = Math.max(0, Math.min(5, options?.salience ?? 2.5));

    // Check for duplicates before inserting
    const isDuplicate = await this.checkDuplicate(content);
    if (isDuplicate) {
      console.log(`[memory-v2] Duplicate detected (cosine >= ${DUPLICATE_COSINE_THRESHOLD}), skipping: "${content.slice(0, 60)}..."`);
      return isDuplicate; // Return the existing memory's ID
    }

    // Handle supersession
    if (options?.supersedes) {
      this.markSuperseded(options.supersedes, id);
    }

    // Generate embedding
    const embedding = await this.getEmbedding(content);
    const embeddingBlob = this.floatArrayToBlob(embedding);
    const embeddingModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
      ? "gemini-embedding-001"
      : "simple";

    const stmt = this.db.prepare(`
      INSERT INTO memories (
        id, content, embedding, source, channel_key,
        created_at, last_accessed_at, access_count, tags, metadata,
        importance, salience, pinned, embedding_model, agent_id, supersedes, last_decay_at,
        memory_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      content,
      embeddingBlob,
      source,
      options?.channelKey || null,
      now,
      now,
      0,
      options?.tags ? JSON.stringify(options.tags) : null,
      options?.metadata ? JSON.stringify(options.metadata) : null,
      importance,
      salience,
      options?.pinned ? 1 : 0,
      embeddingModel,
      options?.agentId || null,
      options?.supersedes || null,
      now,
      options?.memoryType ?? "episodic"
    );

    // Log to hive mind if agent-scoped
    if (options?.agentId) {
      this.logHiveActivity(options.agentId, id, "create", content.slice(0, 120));
    }

    return id;
  }

  /** Check if content is a duplicate of an existing memory */
  private async checkDuplicate(content: string): Promise<string | null> {
    const embedding = await this.getEmbedding(content);
    const rows = this.db.prepare(`
      SELECT id, embedding, embedding_model FROM memories
      ORDER BY created_at DESC LIMIT 200
    `).all() as MemoryRow[];

    const currentModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
      ? "gemini-embedding-001"
      : "simple";

    for (const row of rows) {
      // Only compare embeddings from the same model
      if (row.embedding_model !== currentModel) continue;

      const existing = this.blobToFloatArray(row.embedding);
      const similarity = this.cosineSimilarity(embedding, existing);
      if (similarity >= DUPLICATE_COSINE_THRESHOLD) {
        return row.id;
      }
    }
    return null;
  }

  /** Mark a memory as superseded by a newer one */
  private markSuperseded(oldId: string, newId: string): void {
    // Lower importance of the superseded memory
    this.db.prepare(`
      UPDATE memories SET importance = importance * 0.3, metadata = json_set(
        COALESCE(metadata, '{}'), '$.superseded_by', ?
      ) WHERE id = ?
    `).run(newId, oldId);
  }

  /** Pin or unpin a memory */
  pinMemory(id: string, pin: boolean): boolean {
    const result = this.db.prepare("UPDATE memories SET pinned = ? WHERE id = ?").run(pin ? 1 : 0, id);
    return result.changes > 0;
  }

  /** Update importance score for a memory */
  setImportance(id: string, importance: number): boolean {
    const clamped = Math.max(0, Math.min(1, importance));
    const result = this.db.prepare("UPDATE memories SET importance = ? WHERE id = ?").run(clamped, id);
    return result.changes > 0;
  }

  /** Update salience score for a memory */
  setSalience(id: string, salience: number): boolean {
    const clamped = Math.max(0, Math.min(5, salience));
    const result = this.db.prepare("UPDATE memories SET salience = ? WHERE id = ?").run(clamped, id);
    return result.changes > 0;
  }

  // ─── Decay ──────────────────────────────────────────────────────────────────

  /** Apply importance-weighted decay to all non-pinned memories */
  applyDecay(): { decayed: number; removed: number } {
    const now = Date.now();
    const rows = this.db.prepare(`
      SELECT id, importance, pinned, last_decay_at, salience FROM memories
      WHERE pinned = 0
    `).all() as Array<{
      id: string;
      importance: number;
      pinned: number;
      last_decay_at: string | null;
      salience: number;
    }>;

    let decayed = 0;
    let removed = 0;

    const updateStmt = this.db.prepare(
      "UPDATE memories SET importance = ?, last_decay_at = ? WHERE id = ?"
    );
    const deleteStmt = this.db.prepare("DELETE FROM memories WHERE id = ?");

    const transaction = this.db.transaction(() => {
      for (const row of rows) {
        const lastDecay = row.last_decay_at ? new Date(row.last_decay_at).getTime() : now;
        const daysSinceDecay = (now - lastDecay) / (1000 * 60 * 60 * 24);
        if (daysSinceDecay < 0.5) continue; // Skip if less than half a day

        const tier = getDecayTier(row.importance, false);
        const rate = DECAY_RATES[tier];
        const newImportance = row.importance * Math.pow(1 - rate, daysSinceDecay);

        // Remove memories that have decayed below threshold
        if (newImportance < 0.01) {
          deleteStmt.run(row.id);
          removed++;
        } else {
          updateStmt.run(newImportance, new Date().toISOString(), row.id);
          decayed++;
        }
      }
    });

    transaction();
    return { decayed, removed };
  }

  // ─── Search & Retrieval ─────────────────────────────────────────────────────

  /** Full-text search using FTS5 */
  ftsSearch(query: string, limit = 20): MemorySnippet[] {
    try {
      const rows = this.db.prepare(`
        SELECT m.* FROM memories m
        JOIN memories_fts fts ON m.rowid = fts.rowid
        WHERE memories_fts MATCH ?
        ORDER BY rank
        LIMIT ?
      `).all(query, limit) as MemoryRow[];

      return rows.map((row) => this.rowToSnippet(row));
    } catch {
      // FTS5 query syntax error — fall back to LIKE
      const likeQuery = `%${query}%`;
      const rows = this.db.prepare(`
        SELECT * FROM memories WHERE content LIKE ? LIMIT ?
      `).all(likeQuery, limit) as MemoryRow[];

      return rows.map((row) => this.rowToSnippet(row));
    }
  }

  /** Semantic search over memories (single-layer) */
  async search(
    query: string,
    options: MemorySearchOptions = {}
  ): Promise<MemorySearchResult[]> {
    const {
      limit = 10,
      minSimilarity = 0.3,
      source,
      channelKey,
      tags,
      startDate,
      endDate,
      agentId,
      minImportance,
      includePinned,
      memoryType,
    } = options;

    const queryEmbedding = await this.getEmbedding(query);

    // Build WHERE clause
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (source) {
      conditions.push("source = ?");
      params.push(source);
    }
    if (channelKey) {
      conditions.push("channel_key = ?");
      params.push(channelKey);
    }
    if (startDate) {
      conditions.push("created_at >= ?");
      params.push(startDate);
    }
    if (endDate) {
      conditions.push("created_at <= ?");
      params.push(endDate);
    }
    if (agentId) {
      conditions.push("agent_id = ?");
      params.push(agentId);
    }
    if (minImportance !== undefined) {
      conditions.push("importance >= ?");
      params.push(minImportance);
    }
    if (memoryType) {
      conditions.push("memory_type = ?");
      params.push(memoryType);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const rows = this.db.prepare(`SELECT * FROM memories ${whereClause}`).all(...params) as MemoryRow[];

    const currentModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
      ? "gemini-embedding-001"
      : "simple";

    const results: MemorySearchResult[] = [];

    for (const row of rows) {
      // Only compare same-model embeddings for accurate similarity
      if (row.embedding_model !== currentModel) continue;

      const embedding = this.blobToFloatArray(row.embedding);
      const similarity = this.cosineSimilarity(queryEmbedding, embedding);

      if (similarity >= minSimilarity) {
        if (tags && tags.length > 0) {
          const memoryTags = row.tags ? JSON.parse(row.tags) : [];
          const hasAllTags = tags.every((tag) => memoryTags.includes(tag));
          if (!hasAllTags) continue;
        }

        results.push({
          ...this.rowToSnippet(row),
          similarity,
          retrievalLayer: "semantic",
        });

        this.updateAccess(row.id);
      }
    }

    // Include pinned memories if requested
    if (includePinned) {
      const pinnedRows = this.db.prepare(`
        SELECT * FROM memories WHERE pinned = 1
      `).all() as MemoryRow[];

      for (const row of pinnedRows) {
        if (!results.some((r) => r.id === row.id)) {
          results.push({
            ...this.rowToSnippet(row),
            similarity: 1.0, // Pinned always top relevance
            retrievalLayer: "pinned",
          });
        }
      }
    }

    results.sort((a, b) => b.similarity - a.similarity);
    return results.slice(0, limit);
  }

  /**
   * 5-layer retrieval — merges results from:
   * 1. Semantic similarity (embedding cosine)
   * 2. Recent high-importance (last 48h, importance >= 0.7)
   * 3. Consolidation insights
   * 4. Cross-agent hive mind
   * 5. Conversation history (FTS match against recent messages)
   */
  async multiLayerSearch(
    query: string,
    options: MultiLayerRetrievalOptions = {}
  ): Promise<MemorySearchResult[]> {
    const perLayer = options.perLayerLimit ?? 5;
    const totalLimit = options.limit ?? 15;
    const seen = new Set<string>();
    const allResults: MemorySearchResult[] = [];

    const addUnique = (results: MemorySearchResult[], layer: string) => {
      for (const r of results) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          r.retrievalLayer = layer;
          allResults.push(r);
        }
      }
    };

    // Layer 1: Semantic similarity
    const semanticResults = await this.search(query, {
      ...options,
      limit: perLayer,
      includePinned: true,
    });
    addUnique(semanticResults, "semantic");

    // Layer 2: Recent high-importance (last 48 hours)
    const cutoff48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const highImportanceRows = this.db.prepare(`
      SELECT * FROM memories
      WHERE importance >= 0.7 AND created_at >= ?
      ORDER BY importance DESC, created_at DESC
      LIMIT ?
    `).all(cutoff48h, perLayer) as MemoryRow[];

    addUnique(
      highImportanceRows.map((row) => ({
        ...this.rowToSnippet(row),
        similarity: row.importance ?? 0.7,
        retrievalLayer: "recent-high-importance",
      })),
      "recent-high-importance"
    );

    // Layer 3: Consolidation insights
    try {
      const currentModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
        ? "gemini-embedding-001"
        : "simple";

      const queryEmbedding = await this.getEmbedding(query);
      const insightRows = this.db.prepare(`
        SELECT * FROM consolidation_insights
        WHERE embedding IS NOT NULL AND embedding_model = ?
        ORDER BY created_at DESC LIMIT 50
      `).all(currentModel) as Array<{
        id: string;
        insight: string;
        source_memory_ids: string;
        created_at: string;
        importance: number;
        embedding: Buffer;
        embedding_model: string;
      }>;

      const insightResults: MemorySearchResult[] = [];
      for (const row of insightRows) {
        const emb = this.blobToFloatArray(row.embedding);
        const sim = this.cosineSimilarity(queryEmbedding, emb);
        if (sim >= 0.3) {
          insightResults.push({
            id: `insight_${row.id}`,
            content: row.insight,
            embedding: emb,
            source: "consolidation",
            createdAt: row.created_at,
            lastAccessedAt: row.created_at,
            accessCount: 0,
            importance: row.importance,
            salience: 3,
            pinned: false,
            embeddingModel: row.embedding_model,
            similarity: sim,
            retrievalLayer: "consolidation",
          });
        }
      }
      insightResults.sort((a, b) => b.similarity - a.similarity);
      addUnique(insightResults.slice(0, perLayer), "consolidation");
    } catch {
      // Consolidation table might not have data yet
    }

    // Layer 4: Cross-agent hive mind
    if (options.includeHive !== false) {
      try {
        const hiveRows = this.db.prepare(`
          SELECT m.* FROM memories m
          JOIN hive_mind h ON m.id = h.memory_id
          WHERE h.agent_id != COALESCE(?, '')
          ORDER BY h.created_at DESC
          LIMIT ?
        `).all(options.agentId ?? "", perLayer) as MemoryRow[];

        addUnique(
          hiveRows.map((row) => ({
            ...this.rowToSnippet(row),
            similarity: 0.5,
            retrievalLayer: "hive",
          })),
          "hive"
        );
      } catch {
        // Hive mind table might not have data yet
      }
    }

    // Layer 5: Conversation history (FTS match against recent messages)
    if (options.recentMessages?.length) {
      const keywords = options.recentMessages
        .join(" ")
        .replace(/[^\w\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3)
        .slice(0, 10);

      if (keywords.length > 0) {
        const ftsQuery = keywords.map((k) => `"${k}"`).join(" OR ");
        try {
          const ftsResults = this.ftsSearch(ftsQuery, perLayer);
          addUnique(
            ftsResults.map((r) => ({
              ...r,
              similarity: 0.4,
              retrievalLayer: "conversation-history",
            })),
            "conversation-history"
          );
        } catch {
          // FTS query might fail on special characters
        }
      }
    }

    // Sort by similarity (semantic layer gets natural priority)
    allResults.sort((a, b) => b.similarity - a.similarity);
    return allResults.slice(0, totalLimit);
  }

  // ─── Supersession ───────────────────────────────────────────────────────────

  /**
   * Detect and resolve contradictions: if new content contradicts an existing
   * memory, supersede the old one (lower its importance, link via supersedes).
   * Returns the ID of the superseded memory, or null if no contradiction found.
   */
  async checkAndSupersede(
    newContent: string,
    options?: { channelKey?: string; agentId?: string }
  ): Promise<string | null> {
    // Find highly similar existing memories that might be contradicted
    const candidates = await this.search(newContent, {
      limit: 5,
      minSimilarity: 0.6,
      channelKey: options?.channelKey,
      agentId: options?.agentId,
    });

    if (candidates.length === 0) return null;

    // The top candidate is the most likely contradiction
    const top = candidates[0];
    if (top.similarity >= 0.75) {
      // High similarity but different content = likely supersession
      this.markSuperseded(top.id, "pending");
      return top.id;
    }

    return null;
  }

  // ─── Relevance Feedback ─────────────────────────────────────────────────────

  /** Boost importance of memories that were actually useful in a response */
  boostRelevance(memoryIds: string[], boostAmount = 0.1): void {
    const stmt = this.db.prepare(`
      UPDATE memories SET importance = MIN(1.0, importance + ?)
      WHERE id = ?
    `);

    const transaction = this.db.transaction(() => {
      for (const id of memoryIds) {
        stmt.run(boostAmount, id);
      }
    });

    transaction();
  }

  /** Decrease importance of memories that were surfaced but not useful */
  penalizeRelevance(memoryIds: string[], penaltyAmount = 0.05): void {
    const stmt = this.db.prepare(`
      UPDATE memories SET importance = MAX(0.0, importance - ?)
      WHERE id = ? AND pinned = 0
    `);

    const transaction = this.db.transaction(() => {
      for (const id of memoryIds) {
        stmt.run(penaltyAmount, id);
      }
    });

    transaction();
  }

  // ─── Hive Mind ──────────────────────────────────────────────────────────────

  /** Log cross-agent activity for hive mind */
  logHiveActivity(agentId: string, memoryId: string, action: string, summary?: string): void {
    this.db.prepare(`
      INSERT INTO hive_mind (id, agent_id, memory_id, action, summary, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      `hive_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      agentId,
      memoryId,
      action,
      summary ?? null,
      new Date().toISOString()
    );
  }

  /** Get recent hive mind activity entries (cross-agent feed) */
  getHiveActivity(limit = 50): Array<{ id: string; agentId: string; memoryId: string; action: string; summary: string | null; createdAt: string }> {
    const rows = this.db.prepare(`
      SELECT id, agent_id, memory_id, action, summary, created_at
      FROM hive_mind
      ORDER BY created_at DESC
      LIMIT ?
    `).all(limit) as Array<{ id: string; agent_id: string; memory_id: string; action: string; summary: string | null; created_at: string }>;

    return rows.map((r) => ({
      id: r.id,
      agentId: r.agent_id,
      memoryId: r.memory_id,
      action: r.action,
      summary: r.summary,
      createdAt: r.created_at,
    }));
  }

  // ─── Memory Nudging ─────────────────────────────────────────────────────────

  /** Get memories that should be nudged (surfaced proactively based on recency and importance) */
  getNudgeCandidates(limit = 3): MemorySnippet[] {
    // High importance memories that haven't been accessed recently
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(); // 24h ago
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE importance >= 0.6
        AND last_accessed_at < ?
        AND pinned = 0
      ORDER BY importance DESC, salience DESC
      LIMIT ?
    `).all(cutoff, limit) as MemoryRow[];

    return rows.map((row) => this.rowToSnippet(row));
  }

  // ─── Re-embedding ──────────────────────────────────────────────────────────

  /** Re-embed memories that were created with a different model */
  async reembedMemories(batchSize = 50): Promise<number> {
    const currentModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
      ? "gemini-embedding-001"
      : "simple";

    const rows = this.db.prepare(`
      SELECT id, content FROM memories
      WHERE embedding_model != ?
      LIMIT ?
    `).all(currentModel, batchSize) as Array<{ id: string; content: string }>;

    if (rows.length === 0) return 0;

    const updateStmt = this.db.prepare(
      "UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ?"
    );

    const transaction = this.db.transaction(async () => {
      for (const row of rows) {
        const embedding = await this.embeddingProvider.embed(row.content);
        const blob = this.floatArrayToBlob(embedding);
        updateStmt.run(blob, currentModel, row.id);
      }
    });

    await transaction();
    console.log(`[memory-v2] Re-embedded ${rows.length} memories with ${currentModel}`);
    return rows.length;
  }

  // ─── Consolidation Support ──────────────────────────────────────────────────

  /** Store a consolidation insight */
  async addConsolidationInsight(
    insight: string,
    sourceMemoryIds: string[],
    importance = 0.7
  ): Promise<string> {
    const id = `ci_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const embedding = await this.getEmbedding(insight);
    const embeddingBlob = this.floatArrayToBlob(embedding);
    const embeddingModel = this.embeddingProvider.constructor.name === "GeminiEmbeddingProvider"
      ? "gemini-embedding-001"
      : "simple";

    this.db.prepare(`
      INSERT INTO consolidation_insights (id, insight, source_memory_ids, created_at, importance, embedding, embedding_model)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, insight, JSON.stringify(sourceMemoryIds), new Date().toISOString(), importance, embeddingBlob, embeddingModel);

    return id;
  }

  /** Get recent memories for consolidation processing */
  getRecentMemories(sinceHours = 1, limit = 100): MemorySnippet[] {
    const since = new Date(Date.now() - sinceHours * 60 * 60 * 1000).toISOString();
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE created_at >= ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(since, limit) as MemoryRow[];

    return rows.map((row) => this.rowToSnippet(row));
  }

  // ─── Existing CRUD (preserved) ──────────────────────────────────────────────

  /** Get a memory by ID */
  getMemory(id: string): MemorySnippet | null {
    const stmt = this.db.prepare("SELECT * FROM memories WHERE id = ?");
    const row = stmt.get(id) as MemoryRow | undefined;
    if (!row) return null;
    return this.rowToSnippet(row);
  }

  /** Delete a memory by ID */
  deleteMemory(id: string): boolean {
    const stmt = this.db.prepare("DELETE FROM memories WHERE id = ?");
    const result = stmt.run(id);
    return result.changes > 0;
  }

  /** Update mutable fields of an existing memory. Returns true if the row existed. */
  updateMemory(
    id: string,
    changes: {
      content?: string;
      importance?: number;
      tags?: string[];
      pinned?: boolean;
    }
  ): boolean {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (changes.content !== undefined) { sets.push("content = ?"); params.push(changes.content); }
    if (changes.importance !== undefined) {
      sets.push("importance = ?");
      params.push(Math.max(0, Math.min(1, changes.importance)));
    }
    if (changes.tags !== undefined) { sets.push("tags = ?"); params.push(JSON.stringify(changes.tags)); }
    if (changes.pinned !== undefined) { sets.push("pinned = ?"); params.push(changes.pinned ? 1 : 0); }
    if (sets.length === 0) return false;
    params.push(id);
    const result = this.db.prepare(`UPDATE memories SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return result.changes > 0;
  }

  /** List all memories (with optional filtering) */
  listMemories(options?: {
    source?: string;
    channelKey?: string;
    limit?: number;
    offset?: number;
    memoryType?: "episodic" | "semantic" | "procedural";
  }): MemorySnippet[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options?.source) {
      conditions.push("source = ?");
      params.push(options.source);
    }
    if (options?.channelKey) {
      conditions.push("channel_key = ?");
      params.push(options.channelKey);
    }
    if (options?.memoryType) {
      conditions.push("memory_type = ?");
      params.push(options.memoryType);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limitClause = options?.limit ? `LIMIT ${options.limit}` : "";
    const offsetClause = options?.offset ? `OFFSET ${options.offset}` : "";

    const rows = this.db.prepare(`
      SELECT * FROM memories ${whereClause}
      ORDER BY created_at DESC
      ${limitClause} ${offsetClause}
    `).all(...params) as MemoryRow[];

    return rows.map((row) => this.rowToSnippet(row));
  }

  /** Get statistics about stored memories */
  getStats(): {
    totalCount: number;
    bySource: Record<string, number>;
    byChannel: Record<string, number>;
    totalAccessCount: number;
    pinnedCount: number;
    avgImportance: number;
    embeddingModels: Record<string, number>;
  } {
    const totalStmt = this.db.prepare("SELECT COUNT(*) as count FROM memories");
    const { count } = totalStmt.get() as { count: number };

    const sourceStmt = this.db.prepare("SELECT source, COUNT(*) as count FROM memories GROUP BY source");
    const sourceRows = sourceStmt.all() as { source: string; count: number }[];
    const bySource: Record<string, number> = {};
    for (const row of sourceRows) bySource[row.source] = row.count;

    const channelStmt = this.db.prepare("SELECT channel_key, COUNT(*) as count FROM memories WHERE channel_key IS NOT NULL GROUP BY channel_key");
    const channelRows = channelStmt.all() as { channel_key: string; count: number }[];
    const byChannel: Record<string, number> = {};
    for (const row of channelRows) byChannel[row.channel_key] = row.count;

    const accessStmt = this.db.prepare("SELECT SUM(access_count) as total FROM memories");
    const { total } = accessStmt.get() as { total: number | null };

    const pinnedStmt = this.db.prepare("SELECT COUNT(*) as count FROM memories WHERE pinned = 1");
    const { count: pinnedCount } = pinnedStmt.get() as { count: number };

    const avgStmt = this.db.prepare("SELECT AVG(importance) as avg FROM memories");
    const { avg } = avgStmt.get() as { avg: number | null };

    const modelStmt = this.db.prepare("SELECT embedding_model, COUNT(*) as count FROM memories GROUP BY embedding_model");
    const modelRows = modelStmt.all() as { embedding_model: string; count: number }[];
    const embeddingModels: Record<string, number> = {};
    for (const row of modelRows) embeddingModels[row.embedding_model ?? "simple"] = row.count;

    return {
      totalCount: count,
      bySource,
      byChannel,
      totalAccessCount: total || 0,
      pinnedCount,
      avgImportance: avg ?? 0.5,
      embeddingModels,
    };
  }

  /** Clear old memories (before a certain date) */
  clearMemoriesBefore(date: string): number {
    const stmt = this.db.prepare("DELETE FROM memories WHERE created_at < ? AND pinned = 0");
    const result = stmt.run(date);
    return result.changes;
  }

  /** Close the database connection */
  close(): void {
    this.db.close();
  }

  /** Expose db for modules that need direct access (e.g., memory-sync) */
  getDatabase(): Database.Database {
    return this.db;
  }

  // ─── Private Helpers ────────────────────────────────────────────────────────

  /** Update access tracking for a memory */
  private updateAccess(id: string): void {
    this.db.prepare(`
      UPDATE memories
      SET last_accessed_at = ?, access_count = access_count + 1
      WHERE id = ?
    `).run(new Date().toISOString(), id);
  }

  /** Get or compute embedding for text */
  private async getEmbedding(text: string): Promise<number[]> {
    if (this.embeddingCache.has(text)) {
      return this.embeddingCache.get(text)!;
    }

    const embedding = await this.embeddingProvider.embed(text);
    this.embeddingCache.set(text, embedding);

    if (this.embeddingCache.size > 1000) {
      const firstKey = this.embeddingCache.keys().next().value;
      this.embeddingCache.delete(firstKey);
    }

    return embedding;
  }

  /** Calculate cosine similarity between two vectors */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;

    let dotProduct = 0;
    let magnitudeA = 0;
    let magnitudeB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      magnitudeA += a[i] * a[i];
      magnitudeB += b[i] * b[i];
    }

    magnitudeA = Math.sqrt(magnitudeA);
    magnitudeB = Math.sqrt(magnitudeB);

    if (magnitudeA === 0 || magnitudeB === 0) return 0;

    return dotProduct / (magnitudeA * magnitudeB);
  }

  /** Convert float array to blob */
  private floatArrayToBlob(arr: number[]): Buffer {
    const buffer = Buffer.allocUnsafe(arr.length * 4);
    for (let i = 0; i < arr.length; i++) {
      buffer.writeFloatLE(arr[i], i * 4);
    }
    return buffer;
  }

  /** Convert blob to float array */
  private blobToFloatArray(blob: Buffer): number[] {
    const arr: number[] = [];
    for (let i = 0; i < blob.length; i += 4) {
      arr.push(blob.readFloatLE(i));
    }
    return arr;
  }

  /** Convert a raw DB row to a MemorySnippet */
  private rowToSnippet(row: MemoryRow): MemorySnippet {
    return {
      id: row.id,
      content: row.content,
      embedding: this.blobToFloatArray(row.embedding),
      source: row.source,
      channelKey: row.channel_key || undefined,
      createdAt: row.created_at,
      lastAccessedAt: row.last_accessed_at,
      accessCount: row.access_count,
      tags: row.tags ? JSON.parse(row.tags) : undefined,
      metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
      importance: row.importance ?? 0.5,
      salience: row.salience ?? 2.5,
      pinned: (row.pinned ?? 0) === 1,
      embeddingModel: row.embedding_model ?? "simple",
      agentId: row.agent_id || undefined,
      supersedes: row.supersedes || undefined,
      memoryType: (row.memory_type as "episodic" | "semantic" | "procedural" | null) ?? "episodic",
    };
  }
}

/** Database row type (v2) */
interface MemoryRow {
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
  importance: number;
  salience: number;
  pinned: number;
  embedding_model: string;
  agent_id: string | null;
  supersedes: string | null;
  last_decay_at: string | null;
  memory_type: string | null;
}

/**
 * Create a new memory store
 */
export function createMemoryStore(
  dbPath?: string,
  embeddingProvider?: EmbeddingProvider
): MemoryStore {
  return new MemoryStore(dbPath, embeddingProvider);
}

// Singleton instance
let defaultMemoryStore: MemoryStore | null = null;

/**
 * Get the default memory store instance
 */
export function getMemoryStore(): MemoryStore {
  if (!defaultMemoryStore) {
    defaultMemoryStore = createMemoryStore();
  }
  return defaultMemoryStore;
}

/**
 * Reset the default memory store (useful for testing)
 */
export function resetMemoryStore(): void {
  if (defaultMemoryStore) {
    defaultMemoryStore.close();
  }
  defaultMemoryStore = null;
}

// ─── Re-export memory flush functionality ───────────────────────────────────────
export {
  MemoryFlushManager,
  getMemoryFlushManager,
  createMemoryFlushManager,
  resetMemoryFlushManager,
  estimateTokens,
  estimateMessagesTokens,
  type MemoryFlushConfig,
  type MemoryFlushResult,
  type FlushEvent,
  type FlushEventListener,
} from "./flush.js";

// ─── Re-export file-based memory functionality ───────────────────────────────────
export {
  FileMemoryStore,
  getFileMemoryStore,
  createFileMemoryStore,
  resetFileMemoryStore,
  type MemoryFileType,
  type MemoryEntry,
  type CuratedFact,
  type DailyLogEntry,
  type MemoryFileSearchResult,
  type MemoryFileSearchOptions,
} from "./file.js";

// ─── Re-export file memory tools ─────────────────────────────────────────────────
export {
  FILE_MEMORY_TOOLS,
  ALL_MEMORY_TOOLS,
  FILE_MEMORY_ADD_FACT_TOOL,
  FILE_MEMORY_ADD_LOG_TOOL,
  FILE_MEMORY_SEARCH_TOOL,
  FILE_MEMORY_READ_TOOL,
  FILE_MEMORY_STATS_TOOL,
  FILE_MEMORY_DELETE_FACT_TOOL,
  executeFileMemoryTool,
  executeAnyMemoryTool,
} from "./tool.js";
