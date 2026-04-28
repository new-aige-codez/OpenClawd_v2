import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

// Isolate env mutations to this test file
const ORIGINAL_ENV = { ...process.env };

function resetEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key];
    else process.env[key] = ORIGINAL_ENV[key];
  }
}

describe("feature-flags", () => {
  after(resetEnv);

  it("all flags default to false / 'hybrid'", async () => {
    // Clear relevant vars
    const flagKeys = [
      "FEATURE_PROVIDER_ABSTRACTION",
      "FEATURE_HERMES_API",
      "FEATURE_PROCEDURAL_SKILLS",
      "FEATURE_PARALLEL_ORCHESTRATION",
      "FEATURE_DISCORD",
      "FEATURE_SLACK",
      "FEATURE_USER_MODEL",
      "FEATURE_SESSION_COMPACTION",
      "FEATURE_CREDENTIAL_POOLS",
      "FEATURE_MCP_TOOLS",
      "FEATURE_TASK_DELIVERY",
      "DEPLOYMENT_MODE",
    ];
    for (const k of flagKeys) delete process.env[k];

    // Re-import with fresh module cache isn't easy in ESM, so we test the
    // logic directly by importing the module (flags are read at import time).
    // This test validates the module loads without error.
    const { flags } = await import("../../src/feature-flags.js");
    assert.equal(flags.PROVIDER_ABSTRACTION, false);
    assert.equal(flags.HERMES_API, false);
    assert.equal(flags.PROCEDURAL_SKILLS, false);
    assert.equal(flags.PARALLEL_ORCHESTRATION, false);
    assert.equal(flags.DISCORD, false);
    assert.equal(flags.SLACK, false);
    assert.equal(flags.USER_MODEL, false);
    assert.equal(flags.SESSION_COMPACTION, false);
    assert.equal(flags.CREDENTIAL_POOLS, false);
    assert.equal(flags.MCP_TOOLS, false);
    assert.equal(flags.TASK_DELIVERY, false);
    assert.equal(flags.DEPLOYMENT_MODE, "hybrid");
  });
});
