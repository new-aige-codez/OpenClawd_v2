// ─── Ollama Health Monitor ────────────────────────────────────────────────────
// Polls Ollama every 30s and broadcasts status via the dashboard SSE channel.
// Tracks whether Ollama is reachable, which models are loaded, and whether a
// pull is in progress. Imported once from server.ts startup.

import { broadcastSSE } from "../dashboard.js";

export interface OllamaHealthState {
  reachable: boolean;
  models: string[];
  pullingModel: string | null;
  pullProgress: number | null; // 0-100
  checkedAt: string;
  error?: string;
}

let state: OllamaHealthState = {
  reachable: false,
  models: [],
  pullingModel: null,
  pullProgress: null,
  checkedAt: new Date().toISOString(),
};

let pollTimer: ReturnType<typeof setInterval> | null = null;

function baseUrl(): string {
  return (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(/\/+$/, "");
}

async function probe(): Promise<void> {
  try {
    const res = await fetch(`${baseUrl()}/api/tags`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      state = { ...state, reachable: false, models: [], checkedAt: new Date().toISOString(), error: `HTTP ${res.status}` };
    } else {
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const models = (data.models ?? []).map((m) => m.name);
      state = {
        reachable: true,
        models,
        pullingModel: state.pullingModel,
        pullProgress: state.pullProgress,
        checkedAt: new Date().toISOString(),
        error: undefined,
      };
    }
  } catch (err) {
    state = {
      ...state,
      reachable: false,
      models: [],
      checkedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
    };
  }

  broadcastSSE("ollama_health", { ollama: state });
}

/** Start the 30-second polling loop. Safe to call multiple times — only starts once. */
export function startOllamaHealthMonitor(): void {
  if (pollTimer) return;
  void probe(); // immediate first check
  pollTimer = setInterval(() => void probe(), 30_000);
  console.log("[ollama-health] Monitor started (30s interval)");
}

/** Stop the monitor (used in tests / graceful shutdown). */
export function stopOllamaHealthMonitor(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Current snapshot without triggering a probe. */
export function getOllamaHealth(): OllamaHealthState {
  return state;
}

/** Update pull progress — called from OllamaProvider.pullModel during streaming pull. */
export function reportPullProgress(model: string | null, percent: number | null): void {
  state = { ...state, pullingModel: model, pullProgress: percent };
  broadcastSSE("ollama_health", { ollama: state });
}
