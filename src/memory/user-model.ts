// ─── USER.md User Model ───────────────────────────────────────────────────────
// Maintains a per-channelKey "user model" memory — preferences, projects, and
// communication style extracted from recent conversation turns. Injected near the
// top of the system prompt so the LLM knows who it's talking to without re-deriving
// it from raw memory search every turn.
//
// Stored as a pinned memory with source='user-model', memory_type='semantic'.
// One row per channelKey; supersedes its own previous version on each update.

import { getMemoryStore, type MemorySnippet } from "./index.js";

const SOURCE = "user-model";
const MAX_MODEL_CHARS = 1500;

function channelId(channelKey: string): string {
  // Stable ID derived from channelKey — avoids generating duplicate rows
  return `user_model_${channelKey.replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

/** Retrieve the current user model for a channelKey, or null if none exists. */
export function getUserModel(channelKey: string): MemorySnippet | null {
  try {
    const store = getMemoryStore();
    const id = channelId(channelKey);
    return store.getMemory(id) ?? null;
  } catch {
    return null;
  }
}

/**
 * Update the user model for a channelKey by running an LLM extraction over
 * recent conversation content. Fire-and-forget safe — never throws.
 */
export async function updateUserModel(
  channelKey: string,
  recentContent: string
): Promise<void> {
  if (!recentContent.trim()) return;

  try {
    const { getProviderRegistry } = await import("../providers/registry.js");
    const registry = getProviderRegistry();
    const primary = await registry.getPrimaryProvider();
    if (!primary) return;

    const prompt = `You are extracting a compact user model from recent conversation history.

Channel: ${channelKey}
Recent conversations:
${recentContent.slice(0, 2000)}

Extract and summarize:
1. Communication style preferences (concise? detailed? formal?)
2. Ongoing projects or areas of focus
3. Expertise level and domain knowledge
4. Any stated preferences or constraints

Reply with a short markdown document (max 300 words) that starts with "## User Profile".
Focus on what would help an AI assistant serve this user better in future conversations.`;

    const result = await primary.chat(
      [{ role: "user", content: prompt }],
      { temperature: 0.2, maxTokens: 400 }
    );

    const content = result.content.trim();
    if (content.length < 50) return;

    const store = getMemoryStore();
    const id = channelId(channelKey);
    const existing = store.getMemory(id);

    await store.addMemory(content, SOURCE, {
      id,
      channelKey,
      tags: ["user-model", "profile"],
      importance: 0.9,
      salience: 4,
      pinned: true,
      memoryType: "semantic",
      supersedes: existing?.id !== id ? existing?.id : undefined,
    });

    console.log(`[user-model] Updated model for ${channelKey} (${content.length} chars)`);
  } catch (err) {
    console.warn("[user-model] Update failed:", (err as Error).message);
  }
}

/**
 * Return a formatted string for system prompt injection.
 * Returns empty string if no model exists for this channel.
 */
export function formatUserModelContext(channelKey: string): string {
  const model = getUserModel(channelKey);
  if (!model) return "";
  const content = model.content.slice(0, MAX_MODEL_CHARS);
  return `\n\n---\n${content}\n---`;
}

/**
 * Scan recent memories to find active channelKeys and update their models.
 * Called during the consolidation cycle when FEATURE_USER_MODEL is on.
 */
export async function refreshActiveUserModels(): Promise<number> {
  try {
    const store = getMemoryStore();
    // Find channelKeys with recent activity (last 24h)
    const db = store.getDatabase();
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const rows = db.prepare(`
      SELECT DISTINCT channel_key FROM memories
      WHERE channel_key IS NOT NULL
        AND source != ?
        AND created_at >= ?
      LIMIT 10
    `).all(SOURCE, cutoff) as Array<{ channel_key: string }>;

    let updated = 0;
    for (const row of rows) {
      const ck = row.channel_key;
      // Gather recent turns for this channel
      const recent = store.listMemories({ channelKey: ck, limit: 20 });
      if (recent.length < 3) continue;
      const content = recent.map((m) => m.content.slice(0, 300)).join("\n\n");
      await updateUserModel(ck, content);
      updated++;
    }
    return updated;
  } catch {
    return 0;
  }
}
