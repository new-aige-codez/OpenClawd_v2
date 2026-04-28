// ─── Parallel Orchestration Types ─────────────────────────────────────────────

/** A single subtask in a decomposed plan */
export interface Subtask {
  /** Local ID within the plan (e.g. "1", "2") */
  id: string;
  /** Short human-readable title */
  title: string;
  /** Full prompt to send to the LLM for this subtask */
  prompt: string;
  /** IDs of subtasks that must complete before this one starts */
  dependsOn?: string[];
}

/** Decomposed parallel execution plan */
export interface ParallelPlan {
  /** Parent mission task ID */
  taskId: string;
  /** Brief description of the overall task */
  summary: string;
  /** Ordered list of subtasks (may include dependency edges) */
  subtasks: Subtask[];
}

/** Result of a single executed subtask */
export interface SubtaskResult {
  id: string;
  title: string;
  /** Response text — empty string on failure */
  content: string;
  provider: string;
  durationMs: number;
  /** Non-null when the subtask failed */
  error?: string;
}

/** Final result of a full parallel execution */
export interface ParallelResult {
  plan: ParallelPlan;
  results: SubtaskResult[];
  /** LLM-synthesized final answer */
  synthesis: string;
  totalDurationMs: number;
  succeeded: number;
  failed: number;
}

/** Options for parallel dispatch */
export interface DispatchOptions {
  /** Per-subtask timeout in ms (default: 120_000) */
  subtaskTimeoutMs?: number;
  /** Override concurrency limit (default: auto based on provider) */
  concurrencyLimit?: number;
  /** System prompt fragment prepended to each subtask */
  systemPrompt?: string;
}
