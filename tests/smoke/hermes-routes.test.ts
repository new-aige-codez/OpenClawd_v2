import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  toInternalMessages,
  buildCompletion,
  buildChunk,
} from "../../src/hermes/openai-adapter.js";

describe("openai-adapter", () => {
  it("toInternalMessages splits system from messages", () => {
    const { messages, options } = toInternalMessages({
      model: "test",
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "Hello" },
      ],
    });
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, "user");
    assert.equal(options.system, "You are helpful.");
  });

  it("toInternalMessages maps options", () => {
    const { options } = toInternalMessages({
      model: "test",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.7,
      max_tokens: 256,
      stop: "END",
    });
    assert.equal(options.temperature, 0.7);
    assert.equal(options.maxTokens, 256);
    assert.deepEqual(options.stop, ["END"]);
  });

  it("buildCompletion produces valid OpenAI shape", () => {
    const c = buildCompletion("id1", "gpt-test", "Hello there");
    assert.equal(c.object, "chat.completion");
    assert.equal(c.choices[0].message.content, "Hello there");
    assert.equal(c.choices[0].finish_reason, "stop");
  });

  it("buildChunk produces valid OpenAI stream chunk", () => {
    const ch = buildChunk("id2", "gpt-test", { content: "hi" });
    assert.equal(ch.object, "chat.completion.chunk");
    assert.equal(ch.choices[0].delta.content, "hi");
  });
});
