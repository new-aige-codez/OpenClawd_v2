// ─── Conductor — Parallel Multi-Agent Orchestration ───────────────────────────
// Implements POST /api/conductor-spawn and POST /api/conductor-stop.
// Uses decomposeTask() for LLM-driven subtask planning, then spawns true
// parallel workers via registry.chat(), creating hermes-workspace-compatible
// session keys (cron_<jobId>_pending, cron_<jobId>_1, ...) so the Conductor
// UI panel shows live worker cards.

import type { IncomingMessage, ServerResponse } from "http";
import { randomBytes } from "crypto";
import { getProviderRegistry } from "../providers/registry.js";
import { decomposeTask } from "../orchestrator/task-decomposer.js";
import {
  createSessionWithKey,
  updateSessionByKey,
  deleteSessionsByKeyPrefix,
} from "./session-routes.js";
import { isHermesModeEnabled } from "./settings.js";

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

function hermesUnavailable(res: ServerResponse): void {
  json(res, { error: "Hermes Mode is disabled. Enable it via POST /api/settings { hermesMode: true }" }, 503);
}

/** Run all subtask workers in parallel, updating sessions as they complete. */
async function runConductorMission(
  jobId: string,
  goal: string,
  workerModel: string | undefined,
  maxParallel: number
): Promise<void> {
  const orchestratorKey = `cron_${jobId}_pending`;
  const registry = getProviderRegistry();

  try {
    updateSessionByKey(orchestratorKey, { status: "running", preview: "Decomposing task…" });

    // LLM-driven decomposition into 2-5 parallel subtasks
    const plan = await decomposeTask(goal, `conductor_${jobId}`);
    updateSessionByKey(orchestratorKey, {
      preview: `Plan: ${plan.subtasks.length} subtask(s) — ${plan.summary}`,
    });

    // Create a session for each worker (cron_<jobId>_1, cron_<jobId>_2, …)
    const workerKeys = plan.subtasks.map((s, i) => {
      const key = `cron_${jobId}_${i + 1}`;
      createSessionWithKey(key, {
        title: s.title,
        model: workerModel,
        source: "conductor-worker",
      });
      updateSessionByKey(key, { status: "running", preview: "Starting…" });
      return { key, subtask: s };
    });

    // Dispatch all workers in parallel, up to maxParallel at a time
    const semaphore = { running: 0, max: maxParallel };
    const queue = [...workerKeys];
    const promises: Promise<void>[] = [];

    async function runWorker(key: string, prompt: string): Promise<void> {
      try {
        const opts = workerModel ? { model: workerModel } : {};
        const result = await registry.chat(
          [{ role: "user", content: prompt }],
          { maxTokens: 4096, ...opts }
        );
        const preview = result.content.slice(0, 200).replace(/\n/g, " ");
        updateSessionByKey(key, {
          status: "complete",
          preview,
          ended_at: Math.floor(Date.now() / 1000),
        });
      } catch (err) {
        updateSessionByKey(key, {
          status: "error",
          preview: (err as Error).message.slice(0, 200),
          ended_at: Math.floor(Date.now() / 1000),
        });
      }
    }

    // Semaphore-controlled parallel dispatch
    await new Promise<void>((resolve) => {
      function dispatch(): void {
        while (semaphore.running < semaphore.max && queue.length > 0) {
          const item = queue.shift()!;
          semaphore.running++;
          promises.push(
            runWorker(item.key, item.subtask.prompt).finally(() => {
              semaphore.running--;
              dispatch();
              if (semaphore.running === 0 && queue.length === 0) resolve();
            })
          );
        }
        if (semaphore.running === 0 && queue.length === 0) resolve();
      }
      dispatch();
    });

    await Promise.allSettled(promises);

    updateSessionByKey(orchestratorKey, {
      status: "complete",
      preview: `Completed ${plan.subtasks.length} subtask(s).`,
      ended_at: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    updateSessionByKey(orchestratorKey, {
      status: "error",
      preview: (err as Error).message.slice(0, 200),
      ended_at: Math.floor(Date.now() / 1000),
    });
  }
}

export async function handleConductorSpawn(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);

  let body: string;
  try {
    body = await readBody(req);
  } catch {
    return json(res, { error: "Failed to read body" }, 400);
  }

  let data: {
    goal?: string;
    orchestratorModel?: string;
    workerModel?: string;
    maxParallel?: number;
    supervised?: boolean;
  };
  try {
    data = JSON.parse(body) as typeof data;
  } catch {
    return json(res, { error: "Invalid JSON" }, 400);
  }

  if (!data.goal?.trim()) {
    return json(res, { error: "goal is required" }, 400);
  }

  const jobId = randomBytes(6).toString("hex");
  const orchestratorKey = `cron_${jobId}_pending`;
  const maxParallel = Math.min(Math.max(data.maxParallel ?? 3, 1), 5);

  // Create orchestrator session immediately so the UI can show it
  createSessionWithKey(orchestratorKey, {
    title: data.goal.slice(0, 80),
    model: data.orchestratorModel,
    source: "conductor",
  });

  // Fire and forget — workers update their own sessions as they run
  void runConductorMission(jobId, data.goal, data.workerModel, maxParallel);

  json(res, {
    ok: true,
    jobId,
    jobName: `conductor-${jobId}`,
    sessionKey: orchestratorKey,
    sessionKeyPrefix: `cron_${jobId}_`,
    runId: null,
  });
}

export async function handleConductorStop(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);

  let body: string;
  try {
    body = await readBody(req);
  } catch {
    return json(res, { error: "Failed to read body" }, 400);
  }

  let data: { sessionKeys?: string[] };
  try {
    data = JSON.parse(body) as typeof data;
  } catch {
    return json(res, { error: "Invalid JSON" }, 400);
  }

  let deleted = 0;
  for (const key of data.sessionKeys ?? []) {
    // Each key is a full key like "cron_abc_pending" — extract the prefix
    const match = key.match(/^(cron_[^_]+_)/);
    if (match) {
      deleted += deleteSessionsByKeyPrefix(match[1]);
    }
  }

  json(res, { ok: true, deleted });
}
