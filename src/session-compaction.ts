// ─── Session Compaction ───────────────────────────────────────────────────────
// Tracks per-conversation history and compacts it when it grows too large.
// Keeps the last N turns verbatim; summarises older turns via LLM; archives
// pre-compaction history to SQLite so context is never permanently lost.
//
// Feature-flagged behind FEATURE_SESSION_COMPACTION — off by default.
// When off, the server behaves identically to before Phase 5.

import { getMemoryStore } from "./memory/index.js";

interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

const TURNS_TO_KEEP = 8;
const CHARS_PER_TOKEN = 4;
const DEFAULT_CONTEXT_LIMIT = parseInt(process.env.SESSION_CONTEXT_LIMIT ?? "8000", 10);
const COMPACT_THRESHOLD = 0.75; // Compact at 75% of context limit

// In-process history store — resets on server restart (intentional for Pi sentinel)
const histories = new Map<string, ConversationTurn[]>();

// ─── Archive (SQLite) ─────────────────────────────────────────────────────────

function ensureArchiveTable(): void {
  try {
    const store = getMemoryStore();
    const db = store.getDatabase();
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_archives (
        id TEXT PRIMARY KEY,
        channel_key TEXT NOT NULL,
        compacted_at TEXT NOT NULL,
        turn_count INTEGER NOT NULL,
        summary TEXT NOT NULL,
        turns_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_archives_channel ON session_archives(channel_key);
      CREATE INDEX IF NOT EXISTS idx_archives_time ON session_archives(compacted_at);
    `);
  } catch {
    // If memory store isn't ready, skip archiving
  }
}

let archiveTableReady = false;

function archiveHistory(channelKey: string, turns: ConversationTurn[], summary: string): void {
  try {
    if (!archiveTableReady) {
      ensureArchiveTable();
      archiveTableReady = true;
    }
    const store = getMemoryStore();
    const db = store.getDatabase();
    const id = `arc_${channelKey.replace(/[^a-z0-9]/gi, "_")}_${Date.now()}`;
    db.prepare(`
      INSERT INTO session_archives (id, channel_key, compacted_at, turn_count, summary, turns_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, channelKey, new Date().toISOString(), turns.length, summary, JSON.stringify(turns));
  } catch {
    // Archive failure is non-fatal
  }
}

// ─── Token estimation ─────────────────────────────────────────────────────────

function estimateTokens(turns: ConversationTurn[]): number {
  return turns.reduce((sum, t) => sum + Math.ceil(t.content.length / CHARS_PER_TOKEN), 0);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Append a turn to the history for a channel. */
export function appendTurn(
  channelKey: string,
  role: "user" | "assistant",
  content: string
): void {
  const history = histories.get(channelKey) ?? [];
  history.push({ role, content, timestamp: new Date().toISOString() });
  histories.set(channelKey, history);
}

/** Returns true when the history is approaching the context limit. */
export function shouldCompact(channelKey: string): boolean {
  const history = histories.get(channelKey);
  if (!history || history.length <= TURNS_TO_KEEP) return false;
  return estimateTokens(history) > DEFAULT_CONTEXT_LIMIT * COMPACT_THRESHOLD;
}

/**
 * Compact the history for a channelKey:
 * 1. Archive the full history to SQLite
 * 2. Summarise turns [0..N-TURNS_TO_KEEP] via LLM
 * 3. Replace history with [summary-turn, ...last TURNS_TO_KEEP turns]
 *
 * Never throws — on failure the history is left unchanged.
 */
export async function compact(channelKey: string): Promise<void> {
  const history = histories.get(channelKey);
  if (!history || history.length <= TURNS_TO_KEEP) return;

  const toSummarise = history.slice(0, history.length - TURNS_TO_KEEP);
  const toKeep = history.slice(history.length - TURNS_TO_KEEP);

  try {
    const { getProviderRegistry } = await import("./providers/registry.js");
    const registry = getProviderRegistry();
    const primary = await registry.getPrimaryProvider();

    let summary = `[Conversation summary: ${toSummarise.length} earlier turns compressed]`;

    if (primary) {
      const transcript = toSummarise
        .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content.slice(0, 400)}`)
        .join("\n");

      const result = await primary.chat(
        [
          {
            role: "user",
            content: `Summarise this conversation in 2-3 concise paragraphs. Preserve key facts, decisions, and context that would help continue the conversation:\n\n${transcript}`,
          },
        ],
        { temperature: 0.2, maxTokens: 500 }
      );
      summary = result.content.trim() || summary;
    }

    // Archive before discarding
    archiveHistory(channelKey, toSummarise, summary);

    // Replace with summary sentinel + recent turns
    const compacted: ConversationTurn[] = [
      { role: "assistant", content: `[Earlier context]: ${summary}`, timestamp: new Date().toISOString() },
      ...toKeep,
    ];

    histories.set(channelKey, compacted);
    console.log(`[compaction] Compacted ${toSummarise.length} turns for ${channelKey}`);
  } catch (err) {
    console.warn("[compaction] Failed:", (err as Error).message);
  }
}

/**
 * Format conversation history as a prompt context block.
 * Returns empty string when no history exists.
 */
export function getHistoryContext(channelKey: string): string {
  const history = histories.get(channelKey);
  if (!history || history.length === 0) return "";

  const lines = history.map((t) => {
    const speaker = t.role === "user" ? "User" : "Assistant";
    return `${speaker}: ${t.content.slice(0, 600)}`;
  });

  return "\n\n---\n**Conversation history:**\n" + lines.join("\n") + "\n---";
}

/** Clear history for a channel (e.g., on /reset command). */
export function clearHistory(channelKey: string): void {
  histories.delete(channelKey);
}

/** Return raw turn count for a channel (used in tests). */
export function getTurnCount(channelKey: string): number {
  return histories.get(channelKey)?.length ?? 0;
}
