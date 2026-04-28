// ─── Provider Switch Command ──────────────────────────────────────────────────
// Handles in-chat provider switching via slash-command or natural language.
//
// Slash command:   /provider [glm | anthropic | auto | status]
// Natural lang:   "switch to GLM", "use Anthropic", "what model are you using?"
//
// The command patches openclawd.config.json in-place and the change takes effect
// on the next message (no restart required — config is re-read per spawn).

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { CommandContext, CommandDispatcher } from './command-dispatcher.js';

// ── Natural language trigger patterns ────────────────────────────────────────

const NL_TRIGGERS: Array<{ pattern: RegExp; target: 'glm' | 'anthropic' | 'claude-runner' | 'status' }> = [
  // Switch to GLM
  { pattern: /\b(switch|change|use|go)\b.{0,15}\bglm\b/i,                      target: 'glm' },
  { pattern: /\bglm\b.{0,15}\b(please|now|instead|mode)\b/i,                   target: 'glm' },
  // Switch to Anthropic
  { pattern: /\b(switch|change|use|go)\b.{0,15}\b(anthropic|claude)\b/i,       target: 'anthropic' },
  { pattern: /\b(anthropic|claude)\b.{0,15}\b(please|now|instead|mode)\b/i,    target: 'anthropic' },
  // Auto / vision-aware mode
  { pattern: /\b(switch|use|enable|auto|smart)\b.{0,20}\b(auto|automatic|vision.aware|smart)\b/i, target: 'claude-runner' },
  // Status
  { pattern: /\b(what|which|current).{0,20}\b(provider|model|llm|ai)\b.{0,10}\?(?: |$)/i, target: 'status' },
  { pattern: /\b(provider|model)\b.{0,10}\b(status|info|current|active)\b/i,   target: 'status' },
];

// ── Config path helpers ───────────────────────────────────────────────────────

function findConfigPath(): string {
  // Look for openclawd.config.json relative to the openclawd project root
  const candidates = [
    join(process.cwd(), 'openclawd.config.json'),
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'openclawd.config.json'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  // Fallback: return first candidate even if missing (will throw on read)
  return candidates[0];
}

function readConfig(): Record<string, unknown> {
  const configPath = findConfigPath();
  return JSON.parse(readFileSync(configPath, 'utf-8'));
}

function writeConfig(config: Record<string, unknown>): void {
  writeFileSync(findConfigPath(), JSON.stringify(config, null, 2), 'utf-8');
}

function getCurrentProvider(): string {
  try {
    const cfg = readConfig();
    return String(cfg.provider ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

// ── Formatter helpers ─────────────────────────────────────────────────────────

const PROVIDER_LABELS: Record<string, string> = {
  'glm':           '🌐 GLM (direct HTTP)',
  'anthropic':     '🤖 Anthropic (direct HTTP)',
  'claude-runner': '⚡ Auto (claude-runner — GLM for text, Anthropic for vision)',
  'ollama':        '🏠 Ollama (local)',
  'openai':        '🔵 OpenAI',
};

function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? `❓ ${provider}`;
}

// ── Switch logic ──────────────────────────────────────────────────────────────

async function switchProvider(
  target: 'glm' | 'anthropic' | 'claude-runner' | 'status',
  ctx: CommandContext
): Promise<void> {
  if (target === 'status') {
    const current = getCurrentProvider();
    await ctx.sendReply(
      `Current provider: ${providerLabel(current)}\n\n` +
      `Available:\n` +
      `  /provider auto       — ⚡ Auto (vision-aware, GLM default)\n` +
      `  /provider glm        — 🌐 GLM\n` +
      `  /provider anthropic  — 🤖 Anthropic\n` +
      `  /provider status     — this message`
    );
    return;
  }

  try {
    const cfg = readConfig();
    const previous = String(cfg.provider ?? 'unknown');

    if (previous === target) {
      await ctx.sendReply(`Already using ${providerLabel(target)}.`);
      return;
    }

    cfg.provider = target;
    writeConfig(cfg);

    await ctx.sendReply(
      `✅ Switched provider:\n` +
      `  ${providerLabel(previous)} → ${providerLabel(target)}\n\n` +
      `Takes effect on your next message.`
    );
  } catch (err) {
    await ctx.sendReply(`❌ Failed to switch provider: ${(err as Error).message}`);
  }
}

// ── Slash command handler (/provider [target]) ────────────────────────────────

async function providerCommandHandler(ctx: CommandContext): Promise<void> {
  const arg = ctx.args.trim().toLowerCase();

  if (!arg || arg === 'status') { await switchProvider('status', ctx); return; }
  if (arg === 'glm')            { await switchProvider('glm', ctx); return; }
  if (arg === 'anthropic' || arg === 'claude') { await switchProvider('anthropic', ctx); return; }
  if (arg === 'auto' || arg === 'claude-runner') { await switchProvider('claude-runner', ctx); return; }

  await ctx.sendReply(
    `Unknown provider "${arg}". Valid options:\n` +
    `  /provider auto        — ⚡ Auto (vision-aware)\n` +
    `  /provider glm         — 🌐 GLM\n` +
    `  /provider anthropic   — 🤖 Anthropic\n` +
    `  /provider status      — current provider`
  );
}

// ── Natural language detection ────────────────────────────────────────────────

/**
 * Check if a message is a natural-language provider switch request.
 * Returns the target provider if matched, null otherwise.
 * Call this BEFORE passing the message to the LLM.
 */
export function detectProviderIntent(
  text: string
): 'glm' | 'anthropic' | 'claude-runner' | 'status' | null {
  for (const { pattern, target } of NL_TRIGGERS) {
    if (pattern.test(text)) return target;
  }
  return null;
}

/**
 * Attempt to handle a message as a natural-language provider switch.
 * Returns true if the message was a provider switch (no LLM call needed).
 * Returns false if the message should be forwarded to the LLM.
 */
export async function handleProviderIntentIfMatched(
  text: string,
  ctx: Omit<CommandContext, 'args'>
): Promise<boolean> {
  const intent = detectProviderIntent(text);
  if (!intent) return false;
  await switchProvider(intent, { ...ctx, args: '' });
  return true;
}

// ── Registration ──────────────────────────────────────────────────────────────

/**
 * Register the /provider slash-command with the shared CommandDispatcher.
 * Call this during app startup (in index.ts, after getCommandDispatcher()).
 */
export function registerProviderCommand(dispatcher: CommandDispatcher): void {
  dispatcher.register(
    '/provider',
    'Switch LLM provider: /provider [auto | glm | anthropic | status]',
    providerCommandHandler
  );
}
