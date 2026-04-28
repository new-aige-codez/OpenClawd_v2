import { describe, it } from "node:test";
import assert from "node:assert/strict";

// ─── Task decomposer helpers (no LLM call) ───────────────────────────────────

// Test the wave-building logic by accessing the types
import type { Subtask } from "../../src/orchestrator/types.js";

// Inline the buildWaves function to test it without a registry
function buildWaves(subtasks: Subtask[]): string[][] {
  const idSet = new Set(subtasks.map((s) => s.id));
  const remaining = new Set(subtasks.map((s) => s.id));
  const completed = new Set<string>();
  const waves: string[][] = [];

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
      waves.push([...remaining]);
      break;
    }
    waves.push(wave);
    for (const id of wave) { remaining.delete(id); completed.add(id); }
  }

  return waves;
}

describe("parallel-orchestration types", () => {
  it("ParallelPlan and SubtaskResult types are importable", async () => {
    // Just import to ensure no TS errors at runtime
    const mod = await import("../../src/orchestrator/types.js");
    assert.ok(mod !== undefined);
  });
});

describe("buildWaves (DAG scheduler)", () => {
  it("independent subtasks run in a single wave", () => {
    const subtasks: Subtask[] = [
      { id: "1", title: "A", prompt: "do A" },
      { id: "2", title: "B", prompt: "do B" },
      { id: "3", title: "C", prompt: "do C" },
    ];
    const waves = buildWaves(subtasks);
    assert.equal(waves.length, 1);
    assert.deepEqual(waves[0].sort(), ["1", "2", "3"]);
  });

  it("dependent subtasks run in separate waves", () => {
    const subtasks: Subtask[] = [
      { id: "1", title: "A", prompt: "do A" },
      { id: "2", title: "B", prompt: "do B", dependsOn: ["1"] },
      { id: "3", title: "C", prompt: "do C", dependsOn: ["2"] },
    ];
    const waves = buildWaves(subtasks);
    assert.equal(waves.length, 3);
    assert.deepEqual(waves[0], ["1"]);
    assert.deepEqual(waves[1], ["2"]);
    assert.deepEqual(waves[2], ["3"]);
  });

  it("mixed deps: some independent, some dependent", () => {
    const subtasks: Subtask[] = [
      { id: "1", title: "A", prompt: "do A" },
      { id: "2", title: "B", prompt: "do B" },
      { id: "3", title: "C", prompt: "do C", dependsOn: ["1", "2"] },
    ];
    const waves = buildWaves(subtasks);
    assert.equal(waves.length, 2);
    assert.deepEqual(waves[0].sort(), ["1", "2"]);
    assert.deepEqual(waves[1], ["3"]);
  });

  it("dangling dependsOn references are ignored", () => {
    const subtasks: Subtask[] = [
      { id: "1", title: "A", prompt: "do A", dependsOn: ["nonexistent"] },
    ];
    const waves = buildWaves(subtasks);
    // nonexistent dep is filtered — subtask runs in wave 0
    assert.equal(waves.length, 1);
    assert.deepEqual(waves[0], ["1"]);
  });
});
