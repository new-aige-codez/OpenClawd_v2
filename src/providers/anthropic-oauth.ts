// ─── Anthropic OAuth Provider ─────────────────────────────────────────────────
// Wraps the Claude Code CLI (spawn-claude) as an LLMProvider.
// Uses the local OAuth session at ~/.claude/.credentials.json —
// no API key needed, runs on the flat-rate Claude Pro subscription.
// This is the default and preferred provider on the Pi.

import { homedir, tmpdir } from "os";
import { join } from "path";
import { writeFile, unlink } from "fs/promises";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LLMProvider,
  ModelInfo,
  StreamCallback,
} from "../types.js";
import {
  spawnClaude,
  isRateLimited,
} from "../runner/spawn-claude.js";
import { checkOAuthHealth } from "../core-hardening.js";
import { withRetryAndFallback } from "../core-hardening.js";

const STATIC_MODELS: ModelInfo[] = [
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
  { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
  { id: "claude-opus-4-7", name: "Claude Opus 4.7" },
];

const DEFAULT_MODEL = "claude-haiku-4-5";
const DEFAULT_TIMEOUT_MS = 300_000;

function buildPrompt(messages: ChatMessage[], options?: ChatOptions): string {
  // Merge system message with user turns into a single prompt string for the CLI
  const parts: string[] = [];
  if (options?.system) parts.push(options.system);

  for (const msg of messages) {
    if (msg.role === "system") {
      parts.push(msg.content);
    } else if (msg.role === "user") {
      parts.push(`User: ${msg.content}`);
    } else if (msg.role === "assistant") {
      parts.push(`Assistant: ${msg.content}`);
    }
  }
  return parts.join("\n\n");
}

export class AnthropicOAuthProvider implements LLMProvider {
  readonly name = "anthropic-oauth";

  private claudeBin: string;
  private timeoutMs: number;

  constructor(opts: { claudeBin?: string; timeoutMs?: number } = {}) {
    this.claudeBin =
      opts.claudeBin ??
      process.env.CLAUDE_BIN ??
      'claude';
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const model = DEFAULT_MODEL;
    const prompt = buildPrompt(messages, options);

    // Write temp MCP config file when local MCP servers are requested (FEATURE_MCP_TOOLS)
    let mcpConfigPath: string | undefined;
    if (options?.mcpServers?.length) {
      mcpConfigPath = join(tmpdir(), `openclawd-mcp-${Date.now()}.json`);
      const mcpConfig: Record<string, unknown> = { mcpServers: {} };
      for (const s of options.mcpServers) {
        (mcpConfig.mcpServers as Record<string, unknown>)[s.name] = {
          command: s.command,
          args: s.args,
          ...(s.env ? { env: s.env } : {}),
        };
      }
      await writeFile(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));
    }

    const result = await withRetryAndFallback(
      async (currentModel: string) => {
        const useNode = this.claudeBin !== 'claude' && this.claudeBin.endsWith('.js');
        const res = await spawnClaude({
          prompt,
          provider: "anthropic",
          model: currentModel,
          outputFormat: "text",
          timeoutMs: this.timeoutMs,
          claudeBin: this.claudeBin,
          useNode,
          ...(mcpConfigPath ? { mcpConfigPath } : {}),
        });

        if (res.exitCode !== 0 || isRateLimited(res)) {
          throw new Error(
            `Claude OAuth CLI exited ${res.exitCode}: ${(res.stderr || res.stdout).slice(0, 300)}`
          );
        }
        const content = res.stdout.trim();
        if (!content) throw new Error("Claude OAuth CLI returned empty response");
        return content;
      },
      model,
      0
    ).finally(() => {
      if (mcpConfigPath) unlink(mcpConfigPath).catch(() => {});
    });

    return {
      content: result,
      provider: this.name,
      model,
    };
  }

  async chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult> {
    // The CLI supports --output-format stream-json but parsing the NDJSON
    // stream requires the subprocess stdout pipe. For Phase 1 we collect the
    // full response and emit it as a single chunk so callers get a consistent
    // interface. True streaming can be wired in Phase 3 when the SSE path needs it.
    const result = await this.chat(messages, options);
    onChunk({ content: result.content, done: false });
    onChunk({ content: "", done: true });
    return result;
  }

  async listModels(): Promise<ModelInfo[]> {
    return STATIC_MODELS;
  }

  async isAvailable(): Promise<boolean> {
    const health = checkOAuthHealth();
    return health.credentialsExist;
  }
}
