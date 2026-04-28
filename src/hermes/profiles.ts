// ─── Hermes Profiles Routes — Operations Panel ────────────────────────────────
// Wraps AgentManager to expose /api/profiles/* endpoints that hermes-workspace's
// Operations panel expects. Each "profile" maps 1:1 to an AgentConfig.

import type { IncomingMessage, ServerResponse } from "http";
import { getAgentManager } from "../agents/manager.js";
import type { AgentConfig } from "../agents/config.js";
import { isHermesModeEnabled } from "./settings.js";
import { randomUUID } from "crypto";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(data));
}

function hermesUnavailable(res: ServerResponse): void {
  json(res, { error: "Hermes Mode is disabled" }, 503);
}

function toHermesProfile(a: AgentConfig) {
  return {
    name: a.id,
    path: `~/.openclawd/profiles/${a.id}`,
    active: a.status === "active",
    model: a.model,
    provider: a.provider,
    skillCount: 0,
    sessionCount: 0,
    hasEnv: false,
    updatedAt: a.updatedAt,
    description: a.description ?? "",
    systemPrompt: a.systemPrompt ?? "",
  };
}

export async function handleProfilesList(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  try {
    const mgr = getAgentManager();
    const profiles = mgr.getAgents().map(toHermesProfile);
    const active = mgr.getAgents().find((a) => a.status === "active");
    json(res, { profiles, activeProfile: active?.id ?? null });
  } catch {
    json(res, { profiles: [], activeProfile: null });
  }
}

export async function handleProfilesCreate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { name?: string; model?: string; provider?: string; description?: string; systemPrompt?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.name?.trim()) return json(res, { error: "name is required" }, 400);

  const now = new Date().toISOString();
  const config: AgentConfig = {
    id: data.name.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
    name: data.name,
    description: data.description,
    status: "active",
    personality: "custom",
    systemPrompt: data.systemPrompt,
    model: data.model ?? "claude-haiku-4-5",
    provider: (data.provider as AgentConfig["provider"]) ?? "anthropic",
    channelRoutes: [],
    sharedMemory: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
  };

  try {
    const mgr = getAgentManager();
    await mgr.createAgent(config);
    json(res, { ok: true, profile: toHermesProfile(config) }, 201);
  } catch (e) {
    json(res, { error: (e as Error).message }, 500);
  }
}

export async function handleProfilesUpdate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { name?: string; patch?: { model?: string; system_prompt?: string; description?: string } };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.name) return json(res, { error: "name is required" }, 400);

  const updates: Partial<AgentConfig> = { updatedAt: new Date().toISOString() };
  if (data.patch?.model) updates.model = data.patch.model;
  if (data.patch?.system_prompt) updates.systemPrompt = data.patch.system_prompt;
  if (data.patch?.description) updates.description = data.patch.description;

  try {
    const mgr = getAgentManager();
    await mgr.updateAgent(data.name, updates);
    const updated = mgr.getAgents().find((a) => a.id === data.name);
    json(res, { ok: true, profile: updated ? toHermesProfile(updated) : null });
  } catch (e) {
    json(res, { error: (e as Error).message }, 500);
  }
}

export async function handleProfilesDelete(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { name?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.name) return json(res, { error: "name is required" }, 400);

  try {
    const mgr = getAgentManager();
    await mgr.deleteAgent(data.name);
    json(res, { ok: true });
  } catch (e) {
    json(res, { error: (e as Error).message }, 500);
  }
}
