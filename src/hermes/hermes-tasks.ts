// ─── Hermes Tasks Routes — Kanban Panel ───────────────────────────────────────
// Wraps MissionQueue to expose /api/hermes-tasks/* endpoints for
// hermes-workspace's Tasks (kanban) panel. Maps MissionTask columns/priorities
// to the HermesTask shape the UI expects.

import type { IncomingMessage, ServerResponse } from "http";
import { getMissionQueue } from "../mission.js";
import type { MissionTask } from "../mission.js";
import { getAgentManager } from "../agents/manager.js";
import { isHermesModeEnabled } from "./settings.js";

type HermesColumn = "backlog" | "todo" | "in_progress" | "review" | "done";
type HermesPriority = "high" | "medium" | "low";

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

function statusToColumn(status: MissionTask["status"]): HermesColumn {
  switch (status) {
    case "pending": return "todo";
    case "running": return "in_progress";
    case "completed": return "done";
    case "failed": return "review";
    case "cancelled": return "done";
    case "stuck": return "review";
    default: return "backlog";
  }
}

function priorityToHermes(p: MissionTask["priority"]): HermesPriority {
  if (p === "critical" || p === "high") return "high";
  if (p === "normal") return "medium";
  return "low";
}

function hermesPriorityToInternal(p: string): MissionTask["priority"] {
  if (p === "high") return "high";
  if (p === "low") return "low";
  return "normal";
}

function toHermesTask(t: MissionTask, position: number) {
  return {
    id: t.id,
    title: t.title,
    description: t.description ?? "",
    column: statusToColumn(t.status),
    priority: priorityToHermes(t.priority),
    assignee: t.assignee ?? null,
    tags: t.tags ?? [],
    due_date: null,
    position,
    created_by: t.createdBy ?? "user",
    created_at: t.createdAt,
    updated_at: t.updatedAt,
  };
}

export async function handleHermesTasksList(
  _req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams
): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  try {
    const queue = getMissionQueue();
    let tasks = queue.list();
    const col = query.get("column");
    if (col) tasks = tasks.filter((t) => statusToColumn(t.status) === col);
    const assignee = query.get("assignee");
    if (assignee) tasks = tasks.filter((t) => t.assignee === assignee);
    json(res, { tasks: tasks.map((t, i) => toHermesTask(t, i)) });
  } catch {
    json(res, { tasks: [] });
  }
}

export async function handleHermesTasksCreate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { title?: string; description?: string; priority?: string; assignee?: string; tags?: string[]; column?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }
  if (!data.title?.trim()) return json(res, { error: "title is required" }, 400);

  try {
    const queue = getMissionQueue();
    const t = queue.create({
      title: data.title,
      description: data.description,
      priority: data.priority ? hermesPriorityToInternal(data.priority) : "normal",
      assignee: data.assignee ?? undefined,
      tags: data.tags ?? [],
      createdBy: "hermes-workspace",
    });
    json(res, { task: toHermesTask(t, 0) }, 201);
  } catch (e) {
    json(res, { error: (e as Error).message }, 500);
  }
}

export async function handleHermesTasksAssignees(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);
  try {
    const mgr = getAgentManager();
    const agents = mgr.getAgents().map((a) => ({
      id: a.id,
      label: a.name,
      isHuman: false,
    }));
    json(res, { assignees: [{ id: "user", label: "User", isHuman: true }, ...agents], humanReviewer: "user" });
  } catch {
    json(res, { assignees: [{ id: "user", label: "User", isHuman: true }], humanReviewer: "user" });
  }
}

/**
 * Prefix handler for dynamic /api/hermes-tasks/{id} routes.
 * Returns true if handled.
 */
export async function getHermesTasksPrefixHandler(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!pathname.startsWith("/api/hermes-tasks/")) return false;
  if (!isHermesModeEnabled()) { json(res, { error: "Hermes Mode is disabled" }, 503); return true; }

  const parts = pathname.split("/").filter(Boolean); // ["api","hermes-tasks","{id}"]
  if (parts.length < 3) return false;

  const taskId = parts[2];
  const queue = getMissionQueue();

  if (method === "GET") {
    const t = queue.get(taskId);
    if (!t) { json(res, { error: "Task not found" }, 404); return true; }
    json(res, { task: toHermesTask(t, 0) });
    return true;
  }

  if (method === "PATCH") {
    let body = "";
    try { body = await readBody(req); } catch { json(res, { error: "Failed to read body" }, 400); return true; }
    let patch: { title?: string; column?: string; priority?: string; assignee?: string };
    try { patch = JSON.parse(body) as typeof patch; } catch { json(res, { error: "Invalid JSON" }, 400); return true; }

    const t = queue.get(taskId);
    if (!t) { json(res, { error: "Task not found" }, 404); return true; }

    if (patch.priority) queue.setPriority(taskId, hermesPriorityToInternal(patch.priority));
    if (patch.assignee !== undefined) queue.assign(taskId, patch.assignee);
    if (patch.column === "in_progress") queue.start(taskId);
    else if (patch.column === "done") queue.complete(taskId);
    else if (patch.column === "review") {} // no direct mapping, leave as-is

    const updated = queue.get(taskId);
    json(res, { task: updated ? toHermesTask(updated, 0) : null });
    return true;
  }

  if (method === "DELETE") {
    queue.delete(taskId);
    json(res, { ok: true });
    return true;
  }

  return false;
}
