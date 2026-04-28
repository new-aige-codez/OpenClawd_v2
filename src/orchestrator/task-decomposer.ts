// ─── Task Decomposer ──────────────────────────────────────────────────────────
// Uses the primary LLM to break a task into 2-5 parallel subtasks.
// Falls back to a single-subtask plan if the task is simple or the LLM fails.

import { getProviderRegistry } from "../providers/registry.js";
import { getMissionQueue } from "../mission.js";
import type { ParallelPlan, Subtask } from "./types.js";

const DECOMPOSITION_KEYWORDS = [
  "research", "compare", "analyze", "analyse", "list", "find all",
  "summarize", "summarise", "investigate", "gather", "collect",
  "review", "audit", "survey", "explore", "identify",
];

const MIN_DECOMPOSE_LENGTH = 80;

function isDecomposable(task: string): boolean {
  if (task.length < MIN_DECOMPOSE_LENGTH) return false;
  const lower = task.toLowerCase();
  return DECOMPOSITION_KEYWORDS.some((kw) => lower.includes(kw));
}

const DECOMPOSE_SYSTEM = `You are a task decomposition assistant. Split a complex task into 2-5 independent subtasks that can run in parallel. Each subtask should be self-contained and independently executable.`;

const DECOMPOSE_PROMPT = (task: string) => `Decompose this task into parallel subtasks:

"${task}"

Rules:
- 2-5 subtasks maximum
- Each subtask is independently executable where possible
- Use dependsOn only when a subtask genuinely requires results from another
- Each prompt should be complete and self-contained

Return ONLY valid JSON (no markdown fences):
{
  "summary": "one sentence describing the overall goal",
  "subtasks": [
    { "id": "1", "title": "short title", "prompt": "detailed instructions" },
    { "id": "2", "title": "short title", "prompt": "detailed instructions" }
  ]
}

If the task cannot be meaningfully parallelized, return a single subtask:
{ "summary": "...", "subtasks": [{ "id": "1", "title": "...", "prompt": "${task}" }] }`;

function parsePlan(raw: string, task: string, taskId: string): ParallelPlan {
  try {
    // Strip markdown code fences if present
    const cleaned = raw.replace(/^```(?:json)?\s*/m, "").replace(/```\s*$/m, "").trim();
    const obj = JSON.parse(cleaned) as { summary?: string; subtasks?: unknown[] };
    if (!obj.subtasks || !Array.isArray(obj.subtasks) || obj.subtasks.length === 0) {
      throw new Error("No subtasks array");
    }
    const subtasks: Subtask[] = (obj.subtasks as Array<Record<string, unknown>>).map((s) => ({
      id: String(s.id ?? "1"),
      title: String(s.title ?? "Subtask"),
      prompt: String(s.prompt ?? task),
      dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : undefined,
    }));
    return { taskId, summary: String(obj.summary ?? task.slice(0, 80)), subtasks };
  } catch {
    return fallbackPlan(task, taskId);
  }
}

function fallbackPlan(task: string, taskId: string): ParallelPlan {
  return {
    taskId,
    summary: task.slice(0, 80),
    subtasks: [{ id: "1", title: "Complete task", prompt: task }],
  };
}

/**
 * Decompose a task description into a parallel execution plan.
 * If the task is too simple or LLM decomposition fails, returns a single-subtask plan.
 */
export async function decomposeTask(
  task: string,
  parentTaskId?: string
): Promise<ParallelPlan> {
  const taskId = parentTaskId ?? `plan_${Date.now()}`;

  if (!isDecomposable(task)) {
    return fallbackPlan(task, taskId);
  }

  const registry = getProviderRegistry();
  try {
    const result = await registry.chat(
      [
        { role: "system", content: DECOMPOSE_SYSTEM },
        { role: "user", content: DECOMPOSE_PROMPT(task) },
      ],
      { temperature: 0.2, maxTokens: 1024 }
    );
    const plan = parsePlan(result.content, task, taskId);
    // If only one subtask was generated for a long task, that's fine — single path
    console.log(`[decomposer] Plan: ${plan.subtasks.length} subtasks for "${task.slice(0, 60)}"`);
    return plan;
  } catch (err) {
    console.warn("[decomposer] Decomposition failed, using fallback:", (err as Error).message);
    return fallbackPlan(task, taskId);
  }
}

/**
 * Create a parent mission task for a parallel run, returning the task ID.
 */
export function createParentTask(task: string, createdBy: string): string {
  const queue = getMissionQueue();
  const t = queue.create({
    title: `[parallel] ${task.slice(0, 60)}`,
    description: task,
    priority: "normal",
    createdBy,
    tags: ["parallel-orchestration"],
  });
  return t.id;
}
