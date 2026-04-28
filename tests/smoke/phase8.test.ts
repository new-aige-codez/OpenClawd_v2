import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("messaging/dispatch", () => {
  it("dispatch module imports without error", async () => {
    const mod = await import("../../src/messaging/dispatch.js");
    assert.equal(typeof mod.dispatchMessage, "function");
  });
});

