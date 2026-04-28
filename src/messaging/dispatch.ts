// ─── Platform-Agnostic Message Dispatch ──────────────────────────────────────
// Shared message lifecycle used by Telegram, Discord, and Slack gateways.
// Pipeline: memory retrieval → skill context → provider call →
//           memory ingest → exfil scan → send via platform callback.
//
// Platform-specific concerns (auth, commands, budget) are handled by each
// gateway before calling dispatchMessage(). This module is pure conversation.

import { getMemoryStore } from "../memory/index.js";
import { getProviderRegistry } from "../providers/registry.js";
import { guardOutbound } from "../exfiltration-guard.js";
import { flags } from "../feature-flags.js";
import { captureSkill, retrieveRelevantSkills } from "../skills/procedural.js";
import { formatUserModelContext, updateUserModel } from "../memory/user-model.js";
import {
  appendTurn,
  shouldCompact,
  compact,
  getHistoryContext,
} from "../session-compaction.js";
import type { MissionTask } from "../mission.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export type Platform = "telegram" | "discord" | "slack";

export interface InboundMessage {
  platform: Platform;
  /**
   * Channel-scoped memory partition key.
   * Format: "{platform}:{id}" or "{platform}:{guildId}:{channelId}"
   * Examples: "telegram:123456789", "discord:G123456:C789012", "slack:T123:C456"
   */
  channelKey: string;
  /** User or member ID on the platform */
  userId: string;
  /** The cleaned text content of the message */
  text: string;
}

/** Callback for sending a reply back on the originating platform */
export type SendFn = (text: string) => Promise<void>;

export interface DispatchConfig {
  systemPrompt: string;
  /** Whether to run the exfiltration guard on the reply (default: true) */
  exfilGuard?: boolean;
}

export interface DispatchResult {
  reply: string;
  provider: string;
  durationMs: number;
}

// ─── Core dispatch ────────────────────────────────────────────────────────────

/**
 * Execute the full AI conversation pipeline and send the reply.
 * All Phase 4/5 features are gated by their feature flags and run transparently.
 */
export async function dispatchMessage(
  msg: InboundMessage,
  send: SendFn,
  config: DispatchConfig
): Promise<DispatchResult> {
  const start = Date.now();
  const { text, channelKey, userId } = msg;
  const store = getMemoryStore();

  // ── 1. Memory retrieval ──────────────────────────────────────────────────
  let memContext = "";
  try {
    const snippets = await store.search(text, { limit: 6, minSimilarity: 0.25 });
    if (snippets.length > 0) {
      const parts = snippets.map((s) => `- ${s.content.slice(0, 200)}`).join("\n");
      memContext = `\n\n---\nRelevant memory:\n${parts}\n---`;
    }
  } catch {
    // Non-fatal — proceed without memory
  }

  // ── 2. Procedural skill context (Phase 4) ────────────────────────────────
  const skillContext = flags.PROCEDURAL_SKILLS ? await retrieveRelevantSkills(text, 3) : "";

  // ── 3. User model context (Phase 5a) ────────────────────────────────────
  const userModelCtx = flags.USER_MODEL ? formatUserModelContext(channelKey) : "";

  // ── 4. Session history (Phase 5b) ────────────────────────────────────────
  const historyCtx = flags.SESSION_COMPACTION ? getHistoryContext(channelKey) : "";

  const prompt = text + memContext + skillContext + userModelCtx + historyCtx;

  // ── 5. LLM call ──────────────────────────────────────────────────────────
  const registry = getProviderRegistry();
  const result = await registry.chat(
    [
      { role: "system", content: config.systemPrompt },
      { role: "user", content: prompt },
    ],
    { temperature: 0.7 }
  );
  const reply = result.content;
  const durationMs = Date.now() - start;

  // ── 6. Post-reply hooks (fire-and-forget, never block send) ──────────────
  setImmediate(() => {
    // Skill capture (Phase 4)
    if (flags.PROCEDURAL_SKILLS) {
      captureSkill(text, reply).catch(() => {});
    }

    // Session history + compaction (Phase 5b)
    if (flags.SESSION_COMPACTION) {
      appendTurn(channelKey, "user", text);
      appendTurn(channelKey, "assistant", reply);
      if (shouldCompact(channelKey)) {
        compact(channelKey).catch(() => {});
      }
    }

    // User model update (Phase 5a)
    if (flags.USER_MODEL) {
      updateUserModel(channelKey, `User: ${text}\n\nAssistant: ${reply.slice(0, 400)}`).catch(() => {});
    }

    // Memory ingest
    if (reply.length > 100) {
      store.addMemory(
        `Q: ${text.slice(0, 200)}\nA: ${reply.slice(0, 400)}`,
        `${msg.platform}-dispatch`,
        { channelKey, tags: ["auto-log"] }
      ).catch(() => {});
    }
  });

  // ── 7. Exfiltration guard ────────────────────────────────────────────────
  let safeReply = reply;
  if (config.exfilGuard !== false) {
    const guard = guardOutbound(reply, userId, channelKey);
    if (guard.blocked) {
      console.warn(`[dispatch] Exfil guard blocked outbound on ${channelKey} (${guard.matches.length} secrets)`);
      safeReply = guard.text;
    }
  }

  // ── 8. Send ───────────────────────────────────────────────────────────────
  await send(safeReply);

  return { reply: safeReply, provider: result.provider, durationMs };
}

// ─── Task result delivery ─────────────────────────────────────────────────────

/**
 * Deliver a completed or failed task result to its originating channel.
 * channelKey must have been stored in task.metadata.channelKey at creation time.
 * Silently no-ops when channelKey is absent or platform credentials are missing.
 */
export async function deliverTaskResult(task: MissionTask): Promise<void> {
  const channelKey = task.metadata?.channelKey as string | undefined;
  if (!channelKey) return;

  const succeeded = task.status === "completed";
  const body = succeeded
    ? `✓ Task complete: *${task.title}*\n\n${task.result ?? "Done."}`
    : `✗ Task failed: *${task.title}*\n\nError: ${task.error ?? "Unknown error"}`;

  const [platform, part1, part2] = channelKey.split(":");

  if (platform === "telegram") {
    const chatId = part1;
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !chatId) return;
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: body, parse_mode: "Markdown" }),
    }).catch(() => {});
  } else if (platform === "discord") {
    const channelId = part2 ?? part1;
    if (!channelId) return;
    const token = process.env.DISCORD_BOT_TOKEN ?? "";
    const { discordSend } = await import("./discord-gateway.js");
    await discordSend(channelId, body, token).catch(() => {});
  } else if (platform === "slack") {
    const channelId = part2 ?? part1;
    if (!channelId) return;
    const token = process.env.SLACK_BOT_TOKEN ?? "";
    const { slackSend } = await import("./slack-events.js");
    await slackSend(channelId, body, token).catch(() => {});
  }
}
