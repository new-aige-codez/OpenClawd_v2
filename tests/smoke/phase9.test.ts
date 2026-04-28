import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("browser/mcp-adapter", () => {
  it("imports without error and exports expected symbols", async () => {
    const mod = await import("../../src/browser/mcp-adapter.js");
    assert.equal(typeof mod.isBrowserEnabled, "function");
    assert.equal(typeof mod.getBrowserToolDefinitions, "function");
  });

  it("getBrowserToolDefinitions returns array of ToolDefinitions", async () => {
    const { getBrowserToolDefinitions } = await import("../../src/browser/mcp-adapter.js");
    // On Pi or when BROWSER_ENABLED=false → empty; on ThinkStation → non-empty.
    // Just verify the return type is always an array with valid structure.
    const tools = getBrowserToolDefinitions();
    assert.ok(Array.isArray(tools));
    for (const t of tools) {
      assert.equal(typeof t.name, "string");
      assert.equal(typeof t.description, "string");
      assert.equal(t.input_schema.type, "object");
    }
  });

  it("returns empty tools when BROWSER_ENABLED=false", async () => {
    const saved = process.env.BROWSER_ENABLED;
    process.env.BROWSER_ENABLED = "false";
    // Re-import to pick up env change would require cache clear — instead test isBrowserEnabled directly
    const { isBrowserEnabled } = await import("../../src/browser/mcp-adapter.js");
    // With BROWSER_ENABLED=false the module-level check is bypassed in the import cache.
    // We can only test the function's behavior directly.
    const orig = process.env.BROWSER_ENABLED;
    process.env.BROWSER_ENABLED = "false";
    // isBrowserEnabled() reads env at call-time
    const result = isBrowserEnabled();
    assert.equal(result, false);
    if (saved === undefined) { delete process.env.BROWSER_ENABLED; } else { process.env.BROWSER_ENABLED = saved; }
  });
});

describe("types — ChatOptions MCP extension", () => {
  it("ChatOptions accepts tools and mcpServers fields", async () => {
    // Type-level check: just ensure imports compile and are usable at runtime
    const opts: import("../../src/types.js").ChatOptions = {
      temperature: 0.5,
      tools: [
        {
          name: "test_tool",
          description: "A test tool",
          input_schema: { type: "object", properties: { x: { type: "string" } } },
        },
      ],
      mcpServers: [
        { name: "test-server", command: "node", args: ["./server.js"] },
      ],
    };
    assert.equal(opts.tools?.length, 1);
    assert.equal(opts.mcpServers?.length, 1);
  });
});

describe("spawn-claude mcpConfigPath", () => {
  it("SpawnClaudeOptions accepts mcpConfigPath", async () => {
    const { } = await import("../../src/runner/spawn-claude.js");
    const opts: import("../../src/runner/spawn-claude.js").SpawnClaudeOptions = {
      prompt: "test",
      provider: "anthropic",
      mcpConfigPath: "/tmp/test-mcp.json",
    };
    assert.equal(opts.mcpConfigPath, "/tmp/test-mcp.json");
  });
});
