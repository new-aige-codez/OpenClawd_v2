// ─── OpenClawd: Streaming Message Edits Tests ────────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRunner } from "../src/runner";
import { TelegramStreamer, createTelegramStreamer } from "../src/commands/telegram";
import { DiscordStreamer, createDiscordStreamer } from "../src/commands/discord";
import { WebStreamer, createWebStreamer } from "../src/commands/web";
import type { StreamingChunk } from "../src/runner";

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("Streaming Message Edits", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe("TelegramStreamer", () => {
    it("should send initial message and edit as content streams", async () => {
      // Use real timers for this test to avoid timer/promises race issues
      vi.useRealTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 123, chat: { id: 456 } } }),
      });

      // Mock Ollama availability and model checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Hello" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " world" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "!" }, done: true }) + "\n"),
      ];

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < streamBody.length) {
            return { done: false, value: streamBody[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      // Mock edit messages
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true }),
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createTelegramStreamer({
        botToken: "test-token",
        chatId: 456,
        editThrottleMs: 10, // Fast throttle for testing
        streamingIndicator: "✨",
      });

      const result = await streamer.streamResponse(runner, "Hello");

      expect(result.messageId).toBe(123);
      expect(result.content).toBe("Hello world!");

      // Verify initial message was sent
      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.telegram.org/bottest-token/sendMessage",
        expect.objectContaining({ method: "POST" })
      );

      // Verify at least one edit was made (final edit without indicator)
      const editCalls = mockFetch.mock.calls.filter(
        (call) => call[0]?.includes("editMessageText")
      );
      expect(editCalls.length).toBeGreaterThanOrEqual(1);
    });

    it("should throttle edits to avoid rate limits", async () => {
      vi.useFakeTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 456, chat: { id: 789 } } }),
      });

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create many streaming chunks to test throttling
      const encoder = new TextEncoder();
      const chunks = [];
      for (let i = 0; i < 20; i++) {
        chunks.push(encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: `Word${i} ` }, done: false }) + "\n"));
      }
      chunks.push(encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "" }, done: true }) + "\n"));

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < chunks.length) {
            return { done: false, value: chunks[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      // Track edit calls
      const editCalls: number[] = [];
      mockFetch.mockImplementation(async (url: string) => {
        if (url.includes("editMessageText")) {
          editCalls.push(Date.now());
        }
        return { ok: true, json: async () => ({ ok: true }) };
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createTelegramStreamer({
        botToken: "test-token",
        chatId: 789,
        editThrottleMs: 500, // 500ms throttle
      });

      const streamPromise = streamer.streamResponse(runner, "Test");
      await vi.runAllTimersAsync();
      await streamPromise;

      // Verify that edits are at least 500ms apart (except possibly the last one)
      for (let i = 1; i < editCalls.length - 1; i++) {
        expect(editCalls[i] - editCalls[i - 1]).toBeGreaterThanOrEqual(450); // Allow small variance
      }
    });

    it("should handle errors mid-stream", async () => {
      vi.useFakeTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 789, chat: { id: 123 } } }),
      });

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock stream that errors
      const encoder = new TextEncoder();
      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Partial" }, done: false }) + "\n") })
          .mockRejectedValueOnce(new Error("Stream interrupted")),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      // Mock error message edit
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true }),
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createTelegramStreamer({
        botToken: "test-token",
        chatId: 123,
      });

      // Start the stream and catch the error
      let error: Error | null = null;
      const streamPromise = streamer.streamResponse(runner, "Test").catch((e) => {
        error = e;
        // Return a default result to prevent unhandled rejection
        return { messageId: 0, content: "" };
      });

      await vi.runAllTimersAsync();
      await streamPromise;

      // Ollama provider wraps stream errors in OllamaConnectionError
      expect(error).not.toBeNull();
      expect(error!.message).toContain("Failed to communicate with Ollama");
    });

    it("should remove streaming indicator from final message", async () => {
      vi.useFakeTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 111, chat: { id: 222 } } }),
      });

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Done" }, done: true }) + "\n"),
      ];

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      let lastEditBody: string | null = null;
      mockFetch.mockImplementation(async (url: string, options: { body?: string }) => {
        if (url.includes("editMessageText") && options?.body) {
          lastEditBody = options.body;
        }
        return { ok: true, json: async () => ({ ok: true }) };
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createTelegramStreamer({
        botToken: "test-token",
        chatId: 222,
        streamingIndicator: "✨",
      });

      const streamPromise = streamer.streamResponse(runner, "Test");
      await vi.runAllTimersAsync();
      await streamPromise;

      // Final message should not contain the streaming indicator
      expect(lastEditBody).not.toBeNull();
      const body = JSON.parse(lastEditBody!);
      expect(body.text).not.toContain("✨");
    });
  });

  describe("DiscordStreamer", () => {
    it("should send initial message and edit as content streams", async () => {
      vi.useFakeTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: "msg-123", channel_id: "ch-456", content: "Thinking..." }),
      });

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Hello" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " Discord" }, done: true }) + "\n"),
      ];

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < streamBody.length) {
            return { done: false, value: streamBody[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      // Mock edits
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({}),
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createDiscordStreamer({
        botToken: "discord-token",
        channelId: "ch-456",
        editThrottleMs: 1000,
      });

      const streamPromise = streamer.streamResponse(runner, "Hello");
      await vi.runAllTimersAsync();
      const result = await streamPromise;

      expect(result.messageId).toBe("msg-123");
      expect(result.content).toBe("Hello Discord");

      // Verify Discord API was called
      const postCall = mockFetch.mock.calls.find(
        (call) => call[0]?.includes("/channels/ch-456/messages") && call[1]?.method === "POST"
      );
      expect(postCall).toBeDefined();
    });

    it("should truncate long messages to Discord limit", async () => {
      vi.useFakeTimers();

      // Mock initial message send
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: "msg-456", channel_id: "ch-789", content: "" }),
      });

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create a very long response (3000 chars)
      const longContent = "A".repeat(3000);
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: longContent }, done: true }) + "\n"),
      ];

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      let lastEditBody: string | null = null;
      mockFetch.mockImplementation(async (url: string, options: { body?: string }) => {
        if (url.includes("/messages/") && options?.body) {
          lastEditBody = options.body;
        }
        return { ok: true, json: async () => ({}) };
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createDiscordStreamer({
        botToken: "discord-token",
        channelId: "ch-789",
        maxMessageLength: 1950,
      });

      const streamPromise = streamer.streamResponse(runner, "Long");
      await vi.runAllTimersAsync();
      await streamPromise;

      expect(lastEditBody).not.toBeNull();
      const body = JSON.parse(lastEditBody!);
      expect(body.content.length).toBeLessThanOrEqual(1953); // 1950 + "..."
      expect(body.content).toContain("...");
    });
  });

  describe("WebStreamer (SSE)", () => {
    it("should emit SSE events as content streams", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Hello" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " SSE" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " world" }, done: true }) + "\n"),
      ];

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < streamBody.length) {
            return { done: false, value: streamBody[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createWebStreamer({
        eventThrottleMs: 50,
        minChunkSize: 1,
      });

      const events: string[] = [];
      const result = await streamer.streamResponse(runner, "Test", {
        onEvent: (event) => events.push(event),
      });

      expect(result.content).toBe("Hello SSE world");
      expect(events.length).toBeGreaterThan(0);

      // Verify SSE format
      events.forEach((event) => {
        expect(event).toMatch(/^event: message\ndata: .+\n\n$/);
      });

      // Verify final event has done: true
      const lastEvent = events[events.length - 1];
      const lastData = JSON.parse(lastEvent.match(/data: (.+)\n\n$/)?.[1] || "{}");
      expect(lastData.done).toBe(true);
    });

    it("should provide correct SSE headers", () => {
      const streamer = createWebStreamer();
      const headers = streamer.getSSEHeaders();

      expect(headers["Content-Type"]).toBe("text/event-stream");
      expect(headers["Cache-Control"]).toBe("no-cache");
      expect(headers["Connection"]).toBe("keep-alive");
    });

    it("should handle stream errors and emit error event", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock stream that errors
      const encoder = new TextEncoder();
      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Partial" }, done: false }) + "\n") })
          .mockRejectedValueOnce(new Error("Connection lost")),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createWebStreamer();
      const events: string[] = [];
      let errorCalled = false;
      let caughtError: Error | null = null;

      // Start the stream and catch the error to prevent unhandled rejection
      const streamPromise = streamer.streamResponse(runner, "Test", {
        onEvent: (event) => events.push(event),
        onError: (err) => {
          errorCalled = true;
          caughtError = err;
        },
      }).catch((e) => {
        caughtError = e;
        // Return a default result to prevent unhandled rejection
        return { content: "", model: "", duration: 0 };
      });

      await vi.runAllTimersAsync();
      await streamPromise;

      // Ollama provider wraps stream errors in OllamaConnectionError
      expect(errorCalled).toBe(true);
      expect(caughtError).not.toBeNull();
      expect(caughtError!.message).toContain("Failed to communicate with Ollama");

      // Verify error event was emitted
      const errorEvent = events.find((e) => {
        const data = JSON.parse(e.match(/data: (.+)\n\n$/)?.[1] || "{}");
        return data.error !== undefined;
      });
      expect(errorEvent).toBeDefined();
    });

    it("should include timestamp in SSE events", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Test" }, done: true }) + "\n"),
      ];

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createWebStreamer();
      const events: string[] = [];

      await streamer.streamResponse(runner, "Test", {
        onEvent: (event) => events.push(event),
      });

      await vi.runAllTimersAsync();

      events.forEach((event) => {
        const data = JSON.parse(event.match(/data: (.+)\n\n$/)?.[1] || "{}");
        expect(data.timestamp).toBeDefined();
        expect(typeof data.timestamp).toBe("number");
      });
    });

    it("should call onComplete callback with result", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Complete" }, done: true, prompt_eval_count: 5, eval_count: 10 }) + "\n"),
      ];

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const streamer = createWebStreamer();
      let completeResult: { content: string; model: string; duration: number } | null = null;

      await streamer.streamResponse(runner, "Test", {
        onEvent: () => {},
        onComplete: (result) => { completeResult = result; },
      });

      await vi.runAllTimersAsync();

      expect(completeResult).not.toBeNull();
      expect(completeResult!.content).toBe("Complete");
      expect(completeResult!.model).toBe("llama3.2");
      expect(completeResult!.duration).toBeGreaterThanOrEqual(0);
    });
  });

  describe("Runner Streaming API", () => {
    it("should emit chunks with accumulated content", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "One" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " Two" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: " Three" }, done: true }) + "\n"),
      ];

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < streamBody.length) {
            return { done: false, value: streamBody[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const chunks: StreamingChunk[] = [];
      const response = await runner.requestStream("Test", (chunk) => {
        chunks.push(chunk);
      });

      await vi.runAllTimersAsync();

      expect(response.content).toBe("One Two Three");

      // Verify accumulated content grows
      const nonFinalChunks = chunks.filter((c) => !c.done);
      if (nonFinalChunks.length > 1) {
        for (let i = 1; i < nonFinalChunks.length; i++) {
          expect(nonFinalChunks[i].accumulated.length).toBeGreaterThan(
            nonFinalChunks[i - 1].accumulated.length
          );
        }
      }

      // Final chunk should have done: true
      const finalChunk = chunks[chunks.length - 1];
      expect(finalChunk.done).toBe(true);
    });

    it("should support throttling via options", async () => {
      vi.useFakeTimers();

      // Mock Ollama checks
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create many small chunks
      const encoder = new TextEncoder();
      const chunks = [];
      for (let i = 0; i < 10; i++) {
        chunks.push(encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: `${i} ` }, done: false }) + "\n"));
      }
      chunks.push(encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "" }, done: true }) + "\n"));

      let readerIndex = 0;
      const mockReader = {
        read: vi.fn().mockImplementation(async () => {
          if (readerIndex < chunks.length) {
            return { done: false, value: chunks[readerIndex++] };
          }
          return { done: true, value: undefined };
        }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        ollama: { model: "llama3.2" },
      });

      const chunkTimes: number[] = [];
      await runner.requestStream("Test", () => {
        chunkTimes.push(Date.now());
      }, { throttleMs: 100, minChunkSize: 1 });

      await vi.runAllTimersAsync();

      // Verify throttling - chunks should be spaced by at least 100ms
      for (let i = 1; i < chunkTimes.length - 1; i++) {
        expect(chunkTimes[i] - chunkTimes[i - 1]).toBeGreaterThanOrEqual(90); // Allow small variance
      }
    });
  });
});
