import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import {
  getOllamaHealth,
  reportPullProgress,
  stopOllamaHealthMonitor,
} from "../../src/providers/ollama-health.js";

describe("ollama-health", () => {
  after(() => stopOllamaHealthMonitor());

  it("initial state is offline with empty model list", () => {
    const s = getOllamaHealth();
    assert.equal(s.reachable, false);
    assert.deepEqual(s.models, []);
    assert.equal(s.pullingModel, null);
  });

  it("reportPullProgress updates state", () => {
    reportPullProgress("llama3.2", 42);
    const s = getOllamaHealth();
    assert.equal(s.pullingModel, "llama3.2");
    assert.equal(s.pullProgress, 42);
    // clear
    reportPullProgress(null, null);
    const s2 = getOllamaHealth();
    assert.equal(s2.pullingModel, null);
  });
});
