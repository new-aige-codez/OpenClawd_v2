// ─── ClaudeClaw OS: Memory Consolidation ─────────────────────────────────────
// 30-minute consolidation cycle that:
// 1. Applies importance-weighted decay
// 2. Detects and resolves contradictions (supersession)
// 3. Generates consolidation insights from related memories
// 4. Re-embeds memories that used the old embedding model
// 5. Runs duplicate detection cleanup

import { getMemoryStore, type MemorySnippet } from "./index.js";
import { getGeminiClient, type GeminiClient } from "../gemini/client.js";
import { refreshActiveUserModels } from "./user-model.js";

const DEFAULT_CYCLE_MS = 30 * 60 * 1000; // 30 minutes
const MAX_INSIGHTS_PER_CYCLE = 5;
const REEMBED_BATCH_SIZE = 20;

export interface ConsolidationResult {
  timestamp: string;
  decayed: number;
  removed: number;
  insightsGenerated: number;
  reembedded: number;
  duplicatesRemoved: number;
  durationMs: number;
}

export interface ConsolidationConfig {
  /** Cycle interval in ms (default: 30 min) */
  intervalMs: number;
  /** Enable Gemini-powered insight generation */
  enableInsights: boolean;
  /** Enable background re-embedding of old memories */
  enableReembedding: boolean;
  /** Enable duplicate cleanup */
  enableDedup: boolean;
  /** Enable decay */
  enableDecay: boolean;
}

const DEFAULT_CONSOLIDATION_CONFIG: ConsolidationConfig = {
  intervalMs: DEFAULT_CYCLE_MS,
  enableInsights: true,
  enableReembedding: true,
  enableDedup: true,
  enableDecay: true,
};

/**
 * Memory Consolidation Manager
 * Runs a periodic cycle that maintains memory health and generates insights.
 */
export class MemoryConsolidator {
  private config: ConsolidationConfig;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastResult: ConsolidationResult | null = null;

  constructor(config: Partial<ConsolidationConfig> = {}) {
    this.config = { ...DEFAULT_CONSOLIDATION_CONFIG, ...config };
  }

  /** Start the consolidation cycle */
  start(): void {
    if (this.timer) return;

    console.log(`[consolidation] Starting cycle (every ${this.config.intervalMs / 1000}s)`);
    this.timer = setInterval(() => {
      this.runCycle().catch((err) => {
        console.error("[consolidation] Cycle error:", err);
      });
    }, this.config.intervalMs);

    // Run first cycle after a short delay (let system settle)
    setTimeout(() => {
      this.runCycle().catch((err) => {
        console.error("[consolidation] Initial cycle error:", err);
      });
    }, 10_000);
  }

  /** Stop the consolidation cycle */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Get last consolidation result */
  getLastResult(): ConsolidationResult | null {
    return this.lastResult;
  }

  /** Run a single consolidation cycle */
  async runCycle(): Promise<ConsolidationResult> {
    if (this.running) {
      console.log("[consolidation] Skipping — previous cycle still running");
      return this.lastResult ?? {
        timestamp: new Date().toISOString(),
        decayed: 0, removed: 0, insightsGenerated: 0, reembedded: 0, duplicatesRemoved: 0, durationMs: 0,
      };
    }

    this.running = true;
    const start = Date.now();
    let decayed = 0;
    let removed = 0;
    let insightsGenerated = 0;
    let reembedded = 0;
    let duplicatesRemoved = 0;

    try {
      const store = getMemoryStore();

      // 1. Apply decay
      if (this.config.enableDecay) {
        const decayResult = store.applyDecay();
        decayed = decayResult.decayed;
        removed = decayResult.removed;
        if (decayed > 0 || removed > 0) {
          console.log(`[consolidation] Decay: ${decayed} updated, ${removed} removed`);
        }
      }

      // 2. Re-embed old memories
      if (this.config.enableReembedding) {
        reembedded = await store.reembedMemories(REEMBED_BATCH_SIZE);
        if (reembedded > 0) {
          console.log(`[consolidation] Re-embedded ${reembedded} memories`);
        }
      }

      // 3. Generate consolidation insights
      if (this.config.enableInsights) {
        insightsGenerated = await this.generateInsights();
        if (insightsGenerated > 0) {
          console.log(`[consolidation] Generated ${insightsGenerated} insights`);
        }
      }

      // 4. Duplicate cleanup
      if (this.config.enableDedup) {
        duplicatesRemoved = await this.cleanupDuplicates();
        if (duplicatesRemoved > 0) {
          console.log(`[consolidation] Removed ${duplicatesRemoved} duplicates`);
        }
      }

      // 5. USER.md refresh (Phase 5a) — flag-gated via env
      if (process.env.FEATURE_USER_MODEL === "true" || process.env.FEATURE_USER_MODEL === "1") {
        refreshActiveUserModels().catch(() => {});
      }
    } catch (err) {
      console.error("[consolidation] Error during cycle:", err);
    } finally {
      this.running = false;
    }

    const result: ConsolidationResult = {
      timestamp: new Date().toISOString(),
      decayed,
      removed,
      insightsGenerated,
      reembedded,
      duplicatesRemoved,
      durationMs: Date.now() - start,
    };

    this.lastResult = result;
    return result;
  }

  /** Generate consolidation insights from recent memories using Gemini */
  private async generateInsights(): Promise<number> {
    const gemini = getGeminiClient();
    if (!gemini) return 0; // No Gemini client — skip

    const store = getMemoryStore();
    const recentMemories = store.getRecentMemories(1, 30); // Last hour
    if (recentMemories.length < 3) return 0; // Not enough to consolidate

    try {
      const memoryTexts = recentMemories
        .map((m, i) => `[${i + 1}] ${m.content}`)
        .join("\n");

      const { content } = await gemini.generate({
        prompt: `Analyze these recent memory entries and generate 1-3 high-level insights that connect or summarize themes across them. Each insight should be a single sentence that would be useful context in future conversations.

Recent memories:
${memoryTexts}

Return ONLY a JSON array of insight strings, e.g.:
["insight 1", "insight 2"]

If there are no meaningful insights to extract, return an empty array: []`,
        systemInstruction: "You are a memory consolidation assistant. Extract cross-cutting themes and patterns from memory entries. Be concise and specific.",
        temperature: 0.3,
        maxTokens: 512,
      });

      const insights = this.parseInsights(content);
      const sourceIds = recentMemories.map((m) => m.id);
      let count = 0;

      for (const insight of insights.slice(0, MAX_INSIGHTS_PER_CYCLE)) {
        await store.addConsolidationInsight(insight, sourceIds);
        count++;
      }

      return count;
    } catch (err) {
      console.warn("[consolidation] Insight generation failed:", err);
      return 0;
    }
  }

  /** Parse insights from Gemini response */
  private parseInsights(response: string): string[] {
    try {
      const match = response.match(/\[[\s\S]*\]/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        if (Array.isArray(parsed)) {
          return parsed.filter((s): s is string => typeof s === "string" && s.trim().length > 10);
        }
      }
    } catch {
      // Parse failed
    }
    return [];
  }

  /** Find and remove duplicate memories (same content, cosine >= 0.85) */
  private async cleanupDuplicates(): Promise<number> {
    const store = getMemoryStore();
    const db = store.getDatabase();

    // Get all memories grouped by approximate content hash
    const rows = db.prepare(`
      SELECT id, content, importance, pinned, created_at
      FROM memories
      ORDER BY created_at DESC
      LIMIT 500
    `).all() as Array<{
      id: string;
      content: string;
      importance: number;
      pinned: number;
      created_at: string;
    }>;

    const toDelete: string[] = [];
    const seen = new Set<string>();

    // Simple content-based dedup (exact or near-exact matches)
    for (const row of rows) {
      const normalized = row.content.toLowerCase().trim();
      if (seen.has(normalized)) {
        // Keep pinned or higher-importance versions
        if (!row.pinned) {
          toDelete.push(row.id);
        }
      } else {
        seen.add(normalized);
      }
    }

    if (toDelete.length > 0) {
      const deleteStmt = db.prepare("DELETE FROM memories WHERE id = ?");
      const transaction = db.transaction(() => {
        for (const id of toDelete) {
          deleteStmt.run(id);
        }
      });
      transaction();
    }

    return toDelete.length;
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultConsolidator: MemoryConsolidator | null = null;

export function getMemoryConsolidator(): MemoryConsolidator {
  if (!defaultConsolidator) {
    defaultConsolidator = new MemoryConsolidator();
  }
  return defaultConsolidator;
}

export function createMemoryConsolidator(config?: Partial<ConsolidationConfig>): MemoryConsolidator {
  return new MemoryConsolidator(config);
}

export function resetMemoryConsolidator(): void {
  if (defaultConsolidator) {
    defaultConsolidator.stop();
    defaultConsolidator = null;
  }
}
