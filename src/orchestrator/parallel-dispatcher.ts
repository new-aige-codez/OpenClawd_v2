// ─── Parallel Dispatcher ──────────────────────────────────────────────────────
// Executes a ParallelPlan by fanning out subtasks concurrently, respecting:
//   - dependency DAG (dependsOn edges)
//   - per-provider concurrency caps (OAuth: 2, API/Gemini/GLM: 5, Ollama: 3)
// Tolerates partial failures via Promise.allSettled.
// After all waves complete, calls a reducer LLM to synthesize the final answer.

import { getProviderRegistry } from "../providers/registry.js";
import { getMissionQueue } from "../mission.js";
import type {
  ParallelPlan,
  ParallelResult,
  SubtaskResult,
  Subtask,
  DispatchOptions,
} from "./types.js";

// ─── Concurrency helpers ──────────────────────────────────────────────────────

class Semaphore {
  private permits: number;
  private waiting: Array<() => void> = [];

  constructor(permits: number) {
    this.permits = Math.max(1, permits);
  }

  async acquire(): Promise<void> {
    if (this.permits > 0) { this.permits--; return; }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  release(): void {
    const next = this.waiting.shift();
    if (next) { next(); } else { this.permits++; }
  }
}

function getConcurrencyLimit(providerName: string, override?: number): number {
  if (override !== undefined) return Math.max(1, override);
  if (providerName.includes("oauth")) return 2;   // Each OAuth process ~200MB RAM
  if (providerName.includes("ollama")) return 3;  // Ollama is single-threaded per model
  return 5;
}

// ─── Wave execution ───────────────────────────────────────────────────────────

/** Topological sort: return subtask IDs grouped into execution waves */
function buildWaves(subtasks: Subtask[]): string[][] {
  const idSet = new Set(subtasks.map((s) => s.id));
  const remaining = new Set(subtasks.map((s) => s.id));
  const completed = new Set<string>();
  const waves: string[][] = [];

  // Guard: remove dangling dependsOn references
  const clean = subtasks.map((s) => ({
    ...s,
    dependsOn: s.dependsOn?.filter((d) => idSet.has(d)),
  }));

  while (remaining.size > 0) {
    const wave = clean
      .filter(
        (s) =>
          remaining.has(s.id) &&
          (!s.dependsOn?.length || s.dependsOn.every((d) => completed.has(d)))
      )
      .map((s) => s.id);

    if (wave.length === 0) {
      // Cycle or all remaining have unsatisfied deps — run everything left
      waves.push([...remaining]);
      break;
    }
    waves.push(wave);
    for (const id of wave) { remaining.delete(id); completed.add(id); }
  }

  return waves;
}

// ─── Subtask execution ────────────────────────────────────────────────────────

async function executeSubtask(
  subtask: Subtask,
  semaphore: Semaphore,
  systemPrompt: string | undefined,
  timeoutMs: number,
  priorResults: SubtaskResult[]
): Promise<SubtaskResult> {
  const start = Date.now();
  await semaphore.acquire();

  // Inject prior wave results as context when depended upon
  let prompt = subtask.prompt;
  if (subtask.dependsOn?.length && priorResults.length > 0) {
    const deps = priorResults.filter((r) => subtask.dependsOn!.includes(r.id) && !r.error);
    if (deps.length > 0) {
      const ctx = deps.map((r) => `### ${r.title}\n${r.content}`).join("\n\n");
      prompt = `Context from previous steps:\n${ctx}\n\n---\n\n${prompt}`;
    }
  }

  const messages: Array<{ role: "system" | "user"; content: string }> = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: prompt });

  const registry = getProviderRegistry();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const result = await registry.chat(messages, { temperature: 0.3 });
    clearTimeout(timer);

    semaphore.release();
    return {
      id: subtask.id,
      title: subtask.title,
      content: result.content,
      provider: result.provider,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    semaphore.release();
    return {
      id: subtask.id,
      title: subtask.title,
      content: "",
      provider: "unknown",
      durationMs: Date.now() - start,
      error: (err as Error).message ?? String(err),
    };
  }
}

// ─── Synthesis ────────────────────────────────────────────────────────────────

const SYNTHESIS_SYSTEM = `You are a synthesis assistant. Combine results from parallel research subtasks into a single coherent answer. Be concise and accurate.`;

async function synthesize(
  task: string,
  results: SubtaskResult[]
): Promise<string> {
  const successful = results.filter((r) => !r.error);
  if (successful.length === 0) {
    return "All subtasks failed — no results to synthesize.";
  }
  if (successful.length === 1) {
    return successful[0].content;
  }

  const sections = successful.map((r) => `## ${r.title}\n${r.content}`).join("\n\n");
  const prompt = `Original task: "${task}"\n\nSubtask results:\n\n${sections}\n\nSynthesize these into a single comprehensive answer:`;

  try {
    const registry = getProviderRegistry();
    const result = await registry.chat(
      [
        { role: "system", content: SYNTHESIS_SYSTEM },
        { role: "user", content: prompt },
      ],
      { temperature: 0.3, maxTokens: 2048 }
    );
    return result.content;
  } catch (err) {
    console.warn("[dispatcher] Synthesis failed, concatenating:", (err as Error).message);
    return successful.map((r) => `**${r.title}**\n${r.content}`).join("\n\n---\n\n");
  }
}

// ─── Main dispatcher ──────────────────────────────────────────────────────────

/**
 * Execute a ParallelPlan wave-by-wave with concurrency capping + fault tolerance.
 * Returns a ParallelResult with all subtask results and the synthesized answer.
 */
export async function dispatchParallel(
  plan: ParallelPlan,
  options: DispatchOptions = {}
): Promise<ParallelResult> {
  const totalStart = Date.now();
  const timeoutMs = options.subtaskTimeoutMs ?? 120_000;

  // Determine concurrency cap from primary provider name
  const registry = getProviderRegistry();
  const primary = await registry.getPrimaryProvider().catch(() => null);
  const limit = getConcurrencyLimit(primary?.name ?? "", options.concurrencyLimit);
  const semaphore = new Semaphore(limit);

  const queue = getMissionQueue();
  const allResults: SubtaskResult[] = [];

  const waves = buildWaves(plan.subtasks);
  const subtaskMap = new Map(plan.subtasks.map((s) => [s.id, s]));

  for (const wave of waves) {
    const subtasks = wave.map((id) => subtaskMap.get(id)!).filter(Boolean);
    const settled = await Promise.allSettled(
      subtasks.map((s) =>
        executeSubtask(s, semaphore, options.systemPrompt, timeoutMs, allResults)
      )
    );

    for (const r of settled) {
      const result: SubtaskResult =
        r.status === "fulfilled"
          ? r.value
          : {
              id: "unknown",
              title: "Unknown",
              content: "",
              provider: "unknown",
              durationMs: 0,
              error: r.reason instanceof Error ? r.reason.message : String(r.reason),
            };

      allResults.push(result);

      // Create child mission task row for observability
      if (plan.taskId) {
        const childTitle = result.error
          ? `[failed] ${result.title}`
          : `[done] ${result.title}`;
        const t = queue.create({
          title: childTitle,
          description: subtaskMap.get(result.id)?.prompt ?? result.title,
          priority: "normal",
          assignee: result.provider,
          createdBy: "parallel-dispatcher",
          tags: ["parallel-subtask", `parent:${plan.taskId}`],
          metadata: { parentId: plan.taskId, subtaskId: result.id },
        });
        // Immediately complete/fail the child task for observability
        if (result.error) {
          queue.fail(t.id, result.error);
        } else {
          queue.complete(t.id, result.content.slice(0, 500));
        }
      }
    }
  }

  const synthesis = await synthesize(plan.summary, allResults);
  const succeeded = allResults.filter((r) => !r.error).length;
  const failed = allResults.filter((r) => r.error).length;

  console.log(`[dispatcher] Plan ${plan.taskId}: ${succeeded} succeeded, ${failed} failed in ${Date.now() - totalStart}ms`);

  return {
    plan,
    results: allResults,
    synthesis,
    totalDurationMs: Date.now() - totalStart,
    succeeded,
    failed,
  };
}
