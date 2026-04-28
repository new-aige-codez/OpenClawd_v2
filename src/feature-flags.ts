// ─── Feature Flags ────────────────────────────────────────────────────────────
// Env-driven boolean gates for every new capability introduced in the
// Hermes-feature-parity roadmap. All flags default OFF so each phase ships
// reversibly — existing behaviour is untouched until a flag is explicitly set.
//
// Usage:
//   import { flags } from "./feature-flags.js";
//   if (flags.PROVIDER_ABSTRACTION) { ... }

function boolFlag(name: string, defaultVal = false): boolean {
  const val = process.env[name];
  if (val === undefined || val === "") return defaultVal;
  return val === "1" || val.toLowerCase() === "true";
}

function enumFlag<T extends string>(
  name: string,
  allowed: readonly T[],
  defaultVal: T
): T {
  const val = process.env[name] as T | undefined;
  if (val && (allowed as readonly string[]).includes(val)) return val;
  return defaultVal;
}

export const DEPLOYMENT_MODES = ["airgapped", "hybrid", "cloud"] as const;
export type DeploymentMode = (typeof DEPLOYMENT_MODES)[number];

export const flags = {
  /** Route callLLM() through the LLMProvider registry instead of hard-coded spawnClaude */
  PROVIDER_ABSTRACTION: boolFlag("FEATURE_PROVIDER_ABSTRACTION"),

  /** Expose OpenAI-compatible /v1/* + Hermes /api/* endpoints on the dashboard server */
  HERMES_API: boolFlag("FEATURE_HERMES_API"),

  /** Auto-capture SKILL.md procedural skills after tasks with ≥5 tool calls */
  PROCEDURAL_SKILLS: boolFlag("FEATURE_PROCEDURAL_SKILLS"),

  /** Fan-out task decomposition with parallel subagent execution */
  PARALLEL_ORCHESTRATION: boolFlag("FEATURE_PARALLEL_ORCHESTRATION"),

  /** Discord Gateway integration */
  DISCORD: boolFlag("FEATURE_DISCORD"),

  /** Slack Events API integration */
  SLACK: boolFlag("FEATURE_SLACK"),

  /** USER.md per-user model injected into system prompt */
  USER_MODEL: boolFlag("FEATURE_USER_MODEL"),

  /** Compact long sessions by summarising old turns */
  SESSION_COMPACTION: boolFlag("FEATURE_SESSION_COMPACTION"),

  /** Rotate across multiple Anthropic API accounts with rate-limit tracking */
  CREDENTIAL_POOLS: boolFlag("FEATURE_CREDENTIAL_POOLS"),

  /** Wire MCP tool servers into the message pipeline */
  MCP_TOOLS: boolFlag("FEATURE_MCP_TOOLS"),

  /** Push task results back to the originating channel on completion */
  TASK_DELIVERY: boolFlag("FEATURE_TASK_DELIVERY"),

  /** Enable Hermes-compatible Conductor, Operations, Tasks, Files, and Terminal routes */
  HERMES_MODE: boolFlag("FEATURE_HERMES_MODE"),

  /** Deployment target: airgapped disables all cloud providers */
  DEPLOYMENT_MODE: enumFlag("DEPLOYMENT_MODE", DEPLOYMENT_MODES, "hybrid"),
} as const;

export type FeatureFlags = typeof flags;
