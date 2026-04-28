import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSkillMd, serializeSkillMd } from "../../src/skills/skill-md-parser.js";

describe("skill-md-parser", () => {
  const SAMPLE = `---
id: "skill_abc"
name: "Check Ollama Health"
description: "Query Ollama API to verify model availability"
tags: ["ollama", "health"]
quality: 0.85
---

## Steps
1. Fetch /api/tags
2. Parse models list`;

  it("parses frontmatter and body", () => {
    const { frontmatter, body } = parseSkillMd(SAMPLE);
    assert.equal(frontmatter.id, "skill_abc");
    assert.equal(frontmatter.name, "Check Ollama Health");
    assert.deepEqual(frontmatter.tags, ["ollama", "health"]);
    assert.equal(frontmatter.quality, 0.85);
    assert.ok(body.includes("## Steps"));
  });

  it("returns empty frontmatter when no --- markers", () => {
    const { frontmatter, body } = parseSkillMd("just plain text");
    assert.deepEqual(frontmatter, {});
    assert.equal(body, "just plain text");
  });

  it("round-trips through serialize+parse preserving id", () => {
    const { frontmatter, body } = parseSkillMd(SAMPLE);
    const serialized = serializeSkillMd(frontmatter, body);
    const reparsed = parseSkillMd(serialized);
    assert.equal(reparsed.frontmatter.id, "skill_abc");
    assert.equal(reparsed.frontmatter.name, "Check Ollama Health");
    assert.ok(reparsed.body.includes("## Steps"));
  });

  it("serializeSkillMd produces valid --- block", () => {
    const md = serializeSkillMd({ id: "x1", name: "Test", tags: ["a", "b"] }, "body text");
    assert.ok(md.startsWith("---\n"));
    assert.ok(md.includes("id:"));
    assert.ok(md.includes("body text"));
  });
});
