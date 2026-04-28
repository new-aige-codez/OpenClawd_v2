import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("provider registry (unit)", () => {
  it("registry module imports without error", async () => {
    // Just verify the module resolves — actual provider construction
    // requires env vars / live services so we don't instantiate here.
    const mod = await import("../../src/providers/registry.js");
    assert.ok(typeof mod.ProviderRegistry === "function", "ProviderRegistry class exported");
    assert.ok(typeof mod.getProviderRegistry === "function", "getProviderRegistry exported");
  });

  it("anthropic-oauth provider module imports without error", async () => {
    const mod = await import("../../src/providers/anthropic-oauth.js");
    assert.ok(typeof mod.AnthropicOAuthProvider === "function");
  });

  it("anthropic-api provider module imports without error", async () => {
    const mod = await import("../../src/providers/anthropic-api.js");
    assert.ok(typeof mod.AnthropicApiProvider === "function");
  });

  it("gemini provider module imports without error", async () => {
    const mod = await import("../../src/providers/gemini-provider.js");
    assert.ok(typeof mod.GeminiProvider === "function");
  });

  it("glm provider module imports without error", async () => {
    const mod = await import("../../src/providers/glm-provider.js");
    assert.ok(typeof mod.GlmProvider === "function");
  });
});
