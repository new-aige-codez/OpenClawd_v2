import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isRateLimited } from "../../src/runner/spawn-claude.js";

describe("spawn-claude helpers", () => {
  it("isRateLimited detects rate-limit signals in stdout", () => {
    assert.equal(isRateLimited({ stdout: "You've hit your limit", stderr: "", exitCode: 1 }), true);
    assert.equal(isRateLimited({ stdout: "out of extra usage", stderr: "", exitCode: 1 }), true);
    assert.equal(isRateLimited({ stdout: "rate_limit exceeded", stderr: "", exitCode: 1 }), true);
  });

  it("isRateLimited detects signals in stderr", () => {
    assert.equal(isRateLimited({ stdout: "", stderr: "rate-limit", exitCode: 1 }), true);
  });

  it("isRateLimited returns false for normal output", () => {
    assert.equal(isRateLimited({ stdout: "Hello world", stderr: "", exitCode: 0 }), false);
  });
});
