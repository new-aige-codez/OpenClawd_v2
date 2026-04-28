// ─── Hermes Mode Runtime Settings ─────────────────────────────────────────────
// Reads/writes data/settings.json for runtime-togglable feature flags.
// Env vars (FEATURE_HERMES_MODE=true) serve as the startup default;
// POST /api/settings overrides them without a server restart.

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import type { IncomingMessage, ServerResponse } from "http";
import { flags } from "../feature-flags.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = join(__dirname, "../../data/settings.json");

interface Settings {
  hermesMode?: boolean;
  [key: string]: unknown;
}

function loadSettings(): Settings {
  try {
    return JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as Settings;
  } catch {
    return {};
  }
}

function saveSettings(patch: Partial<Settings>): Settings {
  const current = loadSettings();
  const next = { ...current, ...patch };
  try {
    mkdirSync(dirname(SETTINGS_PATH), { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify(next, null, 2), "utf8");
  } catch (e) {
    console.error("[settings] Failed to save settings:", e);
  }
  return next;
}

export function isHermesModeEnabled(): boolean {
  const s = loadSettings();
  if (typeof s.hermesMode === "boolean") return s.hermesMode;
  return flags.HERMES_MODE;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

export async function handleGetSettings(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  const s = loadSettings();
  json(res, {
    hermesMode: typeof s.hermesMode === "boolean" ? s.hermesMode : flags.HERMES_MODE,
    source: typeof s.hermesMode === "boolean" ? "settings.json" : "env",
  });
}

export async function handlePostSettings(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: string;
  try {
    body = await readBody(req);
  } catch {
    json(res, { error: "Failed to read body" }, 400);
    return;
  }
  let patch: Partial<Settings>;
  try {
    patch = JSON.parse(body) as Partial<Settings>;
  } catch {
    json(res, { error: "Invalid JSON" }, 400);
    return;
  }
  const next = saveSettings(patch);
  json(res, {
    ok: true,
    hermesMode: typeof next.hermesMode === "boolean" ? next.hermesMode : flags.HERMES_MODE,
  });
}
