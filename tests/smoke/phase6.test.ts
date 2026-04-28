import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseBlock, serializeBlock } from "../../src/hermes/md-frontmatter.js";

describe("md-frontmatter", () => {
  it("parseBlock extracts key-value fields and body", () => {
    const input = "id: abc123\nimportance: 0.8\npinned: true\ntags: [foo, bar]\nsource: chat\n\nContent here.";
    const { fields, body } = parseBlock(input);
    assert.equal(fields.id, "abc123");
    assert.equal(fields.importance, 0.8);
    assert.equal(fields.pinned, true);
    assert.deepEqual(fields.tags, ["foo", "bar"]);
    assert.equal(fields.source, "chat");
    assert.equal(body, "Content here.");
  });

  it("parseBlock handles block with no blank line (all body)", () => {
    const { fields, body } = parseBlock("Just some content\nwith no frontmatter");
    assert.equal(fields.id, undefined);
    assert.ok(body.includes("Just some content"));
  });

  it("parseBlock empty tags string produces empty array", () => {
    const { fields } = parseBlock("tags: []\n\nbody");
    assert.deepEqual(fields.tags, []);
  });

  it("serializeBlock round-trips fields and body", () => {
    const fields = { id: "x1", importance: 0.7, pinned: false, tags: ["a", "b"] };
    const body = "Test memory content.";
    const serialized = serializeBlock(fields, body);
    const { fields: f2, body: b2 } = parseBlock(serialized);
    assert.equal(f2.id, "x1");
    assert.equal(f2.importance, 0.7);
    assert.deepEqual(f2.tags, ["a", "b"]);
    assert.equal(b2, body);
  });

  it("serializeBlock skips undefined values", () => {
    const fields = { id: "x2", pinned: undefined };
    const out = serializeBlock(fields, "body");
    assert.ok(out.includes("id: x2"));
    assert.ok(!out.includes("pinned"));
  });
});
