// ─── OpenClawd: Interactive Setup Wizard ────────────────────────────────────
// Runs on first start when not yet configured.
// Authentication is via Claude Code OAuth (claude auth login) — no API key needed.

import { createInterface } from "readline";
import { existsSync, writeFileSync, readFileSync } from "fs";
import { join } from "path";

const ENV_PATH = join(process.cwd(), ".env");

// ── Helpers ───────────────────────────────────────────────────────────────────

function ask(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, (answer) => resolve(answer.trim()));
  });
}

function setEnvVar(key: string, value: string): void {
  if (!existsSync(ENV_PATH)) {
    writeFileSync(ENV_PATH, "");
  }
  const existing = readFileSync(ENV_PATH, "utf8");
  const lines = existing.split("\n").filter((l) => !l.startsWith(`${key}=`));
  lines.push(`${key}=${value}`);
  writeFileSync(ENV_PATH, lines.filter(Boolean).join("\n") + "\n");
}

function loadEnv(): void {
  if (!existsSync(ENV_PATH)) return;
  const lines = readFileSync(ENV_PATH, "utf8").split("\n");
  for (const line of lines) {
    const [key, ...rest] = line.split("=");
    if (key?.trim() && rest.length > 0) {
      process.env[key.trim()] = rest.join("=").trim();
    }
  }
}

function header(): void {
  console.log("\n" + "═".repeat(56));
  console.log("  OpenClawd — First-Time Setup");
  console.log("═".repeat(56));
  console.log("  OpenClawd uses Claude Code OAuth for authentication.");
  console.log("  No API key is required — run `claude auth login` once");
  console.log("  to activate your session, then start OpenClawd.\n");
}

// ── Main wizard ───────────────────────────────────────────────────────────────

export async function runSetupWizard(): Promise<void> {
  header();

  const rl = createInterface({ input: process.stdin, output: process.stdout });

  try {
    // Model selection
    console.log("  Which Claude model would you like to use?\n");
    console.log("    1) claude-sonnet-4-20250514  (recommended)");
    console.log("    2) claude-haiku-4-5-20251001  (fast, lower cost)");
    console.log("    3) claude-opus-4-6            (most capable)");
    console.log("    4) Enter manually\n");

    const mc = await ask(rl, "  Choose model [1-4, default 1]: ");
    const models: Record<string, string> = {
      "1": "claude-sonnet-4-20250514",
      "2": "claude-haiku-4-5-20251001",
      "3": "claude-opus-4-6",
    };
    const model = models[mc] ?? (mc === "4" ? await ask(rl, "  Model name: ") : "claude-sonnet-4-20250514");
    setEnvVar("OPENCLAWD_MODEL", model);

    // Port
    const port = await ask(rl, "\n  Server port [3000]: ");
    setEnvVar("OPENCLAWD_PORT", port || "3000");

    // Mark as configured
    setEnvVar("OPENCLAWD_CONFIGURED", "true");

    rl.close();

    console.log("\n" + "═".repeat(56));
    console.log("  Setup complete! Configuration saved to .env");
    console.log("  Starting OpenClawd...\n");
    console.log("═".repeat(56) + "\n");

    loadEnv();

  } catch (err) {
    try { rl.close(); } catch {}
    throw err;
  }
}

/**
 * Returns true if setup is needed (not yet configured).
 */
export function setupNeeded(): boolean {
  if (process.env.OPENCLAWD_CONFIGURED) return false;
  if (existsSync(ENV_PATH)) {
    loadEnv();
    if (process.env.OPENCLAWD_CONFIGURED) return false;
  }
  return true;
}

export { loadEnv };
