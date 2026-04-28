import { describe, it } from "node:test";
import assert from "node:assert/strict";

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
