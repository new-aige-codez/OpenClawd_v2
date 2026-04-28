// ─── Claude Code Spawn Helper ─────────────────────────────────────────────────
// Spawns the `claude` CLI binary using the local Claude Code OAuth session.
// No API keys required — inherits credentials from ~/.claude/.credentials.json.
// Run `claude auth login` on the Pi once to activate the session.

import { spawn } from 'child_process';

export type SpawnProvider = 'anthropic';

export interface SpawnClaudeOptions {
  /** Text prompt to pass via -p */
  prompt: string;
  /** Provider — always 'anthropic' (OAuth session) */
  provider: SpawnProvider;
  /** Model name, e.g. "claude-haiku-4-5" */
  model?: string;
  /** Existing Claude Code session ID to resume */
  sessionId?: string;
  /** Output format: 'json' for new sessions (to capture session_id), 'text' for resumed */
  outputFormat?: 'json' | 'text' | 'stream-json';
  /** Security level → tool restrictions */
  security?: {
    level: 'locked' | 'strict' | 'moderate' | 'unrestricted';
    allowedTools?: string[];
    disallowedTools?: string[];
  };
  /** System prompt to append on every call */
  systemPrompt?: string;
  /** Working directory for the claude process */
  cwd?: string;
  /** Timeout in ms (default: 300_000 = 5 min) */
  timeoutMs?: number;
  /** Full path to claude binary (default: 'claude', relies on PATH) */
  claudeBin?: string;
  /** Use node to execute the CLI script directly (for symlink issues) */
  useNode?: boolean;
  /** Path to a JSON MCP config file — passed as --mcp-config when set */
  mcpConfigPath?: string;
}

export interface SpawnClaudeResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const RATE_LIMIT_PATTERN = /you.ve hit your limit|out of extra usage|rate.?limit|usage limit|exceeded.*limit|limit.*exceeded|too many requests|429|quota exceeded|please wait.*before|try again.*later/i;

export function isRateLimited(result: SpawnClaudeResult): boolean {
  return RATE_LIMIT_PATTERN.test(result.stdout) || RATE_LIMIT_PATTERN.test(result.stderr);
}

/**
 * Build the child process environment for the given provider.
 */
function buildEnv(opts: SpawnClaudeOptions): NodeJS.ProcessEnv {
  // Strip CLAUDECODE so nested claude processes don't think they're inside Claude Code
  const { CLAUDECODE: _, ...cleanEnv } = process.env;
  const env: NodeJS.ProcessEnv = { ...cleanEnv };

  // Inherit parent env as-is — OAuth session already active in ~/.claude/.credentials.json

  return env;
}

/**
 * Build the CLI args array for claude.
 */
function buildArgs(opts: SpawnClaudeOptions): string[] {
  const format = opts.outputFormat ?? (opts.sessionId ? 'text' : 'json');
  const args: string[] = ['claude', '--bare', '-p', opts.prompt, '--output-format', format];

  if (opts.model) {
    args.push('--model', opts.model);
  }

  // Session resume
  if (opts.sessionId) {
    args.push('--resume', opts.sessionId);
  }

  // Always skip interactive permission prompts
  args.push('--dangerously-skip-permissions');

  // Security tool restrictions
  const sec = opts.security;
  if (sec) {
    switch (sec.level) {
      case 'locked':
        args.push('--tools', 'Read,Grep,Glob');
        break;
      case 'strict':
        args.push('--disallowedTools', 'Bash,WebSearch,WebFetch');
        break;
      // 'moderate' and 'unrestricted' handled via allowedTools/disallowedTools below
    }
    if (sec.allowedTools?.length) args.push('--allowedTools', sec.allowedTools.join(','));
    if (sec.disallowedTools?.length) args.push('--disallowedTools', sec.disallowedTools.join(','));
  }

  // Append system prompt (persistent identity + scope constraints)
  if (opts.systemPrompt) {
    args.push('--append-system-prompt', opts.systemPrompt);
  }

  // MCP server config file (Phase 9)
  if (opts.mcpConfigPath) {
    args.push('--mcp-config', opts.mcpConfigPath);
  }

  return args;
}

/**
 * Spawn the claude CLI and collect output.
 * Resolves with stdout/stderr/exitCode — never rejects (non-zero exits are
 * captured in exitCode so callers can decide how to handle them).
 */
export function spawnClaude(opts: SpawnClaudeOptions): Promise<SpawnClaudeResult> {
  return new Promise((resolve) => {
    const args = buildArgs(opts);
    const env = buildEnv(opts);
    const timeout = opts.timeoutMs ?? 300_000;
    let bin = opts.claudeBin ?? 'claude';
    let spawnArgs = args.slice(1); // Remove 'claude' from args, keep rest

    // If useNode is true, use node to execute the CLI script directly
    if (opts.useNode) {
      bin = 'node';
      // Prepend the CLI script path as the first argument to node
      spawnArgs = [opts.claudeBin ?? 'claude', ...spawnArgs];
    }

    const proc = spawn(bin, spawnArgs, {
      env,
      cwd: opts.cwd ?? process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });

    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      resolve({ stdout, stderr: stderr + '\n[spawn-claude] timed out', exitCode: 124 });
    }, timeout);

    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stdout: '', stderr: err.message, exitCode: 1 });
    });
  });
}

/**
 * Parse a new-session JSON response from claude to extract session_id and result text.
 * Returns null if parsing fails (e.g. rate-limit message in plain text).
 */
export function parseNewSessionResponse(raw: string): { sessionId: string; result: string } | null {
  try {
    const parsed = JSON.parse(raw.trim());
    if (parsed.session_id && parsed.result !== undefined) {
      return { sessionId: parsed.session_id, result: String(parsed.result) };
    }
    return null;
  } catch {
    return null;
  }
}
