// ─── OpenClawd: Ollama Integration Tests ────────────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRunner } from "../src/runner";
import { createOllamaProvider, OllamaConnectionError, OllamaModelError } from "../src/providers/ollama";
import type { OllamaConfig } from "../src/ollama-config";

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("Ollama Provider Integration", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("createOllamaProvider", () => {
    it("should create provider with model only", () => {
      const provider = createOllamaProvider({ model: "llama3.2" });
      expect(provider.name).toBe("ollama");
    });

    it("should create provider with full config", () => {
      const provider = createOllamaProvider({
        model: "llama3.2",
        baseUrl: "http://custom:11434",
        keepAlive: "10m",
        autoPull: false,
      });
      expect(provider.name).toBe("ollama");
    });
  });

  describe("isAvailable", () => {
    it("should return true when Ollama is running", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [] }),
      });

      const provider = createOllamaProvider({ model: "llama3.2" });
      const available = await provider.isAvailable();

      expect(available).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "http://localhost:11434/api/tags",
        expect.objectContaining({ method: "GET" })
      );
    });

    it("should return false when Ollama is not running", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Connection refused"));

      const provider = createOllamaProvider({ model: "llama3.2" });
      const available = await provider.isAvailable();

      expect(available).toBe(false);
    });
  });

  describe("listModels", () => {
    it("should list available models", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          models: [
            { name: "llama3.2:latest", modified_at: "2024-01-01", size: 2000000000, digest: "abc123" },
            { name: "mistral:latest", modified_at: "2024-01-02", size: 4000000000, digest: "def456" },
          ],
        }),
      });

      const provider = createOllamaProvider({ model: "llama3.2" });
      const models = await provider.listModels();

      expect(models).toHaveLength(2);
      expect(models[0].id).toBe("llama3.2:latest");
      expect(models[0].name).toBe("llama3.2:latest");
      expect(models[0].size).toBe(2000000000);
    });

    it("should throw OllamaConnectionError when not running", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Connection refused"));

      const provider = createOllamaProvider({ model: "llama3.2" });

      await expect(provider.listModels()).rejects.toThrow(OllamaConnectionError);
    });
  });

  describe("chat", () => {
    it("should send chat completion request", async () => {
      // Mock availability check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock model check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock chat response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          model: "llama3.2",
          message: { role: "assistant", content: "Hello! How can I help you?" },
          done: true,
          prompt_eval_count: 10,
          eval_count: 8,
        }),
      });

      const provider = createOllamaProvider({ model: "llama3.2" });
      const result = await provider.chat([{ role: "user", content: "Hello" }]);

      expect(result.content).toBe("Hello! How can I help you?");
      expect(result.provider).toBe("ollama");
      expect(result.model).toBe("llama3.2");
      expect(result.usage?.totalTokens).toBe(18);
    });

    it("should throw OllamaConnectionError when not running", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Connection refused"));

      const provider = createOllamaProvider({ model: "llama3.2" });

      await expect(provider.chat([{ role: "user", content: "Hello" }])).rejects.toThrow(
        OllamaConnectionError
      );
    });

    it("should throw OllamaModelError when model not found and autoPull is false", async () => {
      // Mock availability check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [] }),
      });

      // Mock model check - no models
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [] }),
      });

      const provider = createOllamaProvider({ model: "nonexistent", autoPull: false });

      await expect(provider.chat([{ role: "user", content: "Hello" }])).rejects.toThrow(
        OllamaModelError
      );
    });
  });

  describe("chatStream", () => {
    it("should handle streaming responses", async () => {
      // Mock availability check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock model check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response chunks
      const streamChunks = [
        { model: "llama3.2", message: { role: "assistant", content: "Hello" }, done: false },
        { model: "llama3.2", message: { role: "assistant", content: " there" }, done: false },
        { model: "llama3.2", message: { role: "assistant", content: "!" }, done: true, prompt_eval_count: 5, eval_count: 3 },
      ];

      const encoder = new TextEncoder();
      const streamBody = streamChunks.map((chunk) => encoder.encode(JSON.stringify(chunk) + "\n"));

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: false, value: streamBody[1] })
          .mockResolvedValueOnce({ done: false, value: streamBody[2] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const provider = createOllamaProvider({ model: "llama3.2" });
      const chunks: Array<{ content: string; done: boolean }> = [];

      const result = await provider.chatStream(
        [{ role: "user", content: "Hello" }],
        (chunk) => {
          chunks.push({ content: chunk.content, done: chunk.done });
        }
      );

      expect(result.content).toBe("Hello there!");
      expect(result.usage?.totalTokens).toBe(8);
      expect(chunks.length).toBeGreaterThan(0);
    });
  });

  describe("pullModel", () => {
    it("should pull a model", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        text: async () => "success",
      });

      const provider = createOllamaProvider({ model: "llama3.2" });
      await provider.pullModel("llama3.2");

      expect(mockFetch).toHaveBeenCalledWith(
        "http://localhost:11434/api/pull",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ name: "llama3.2", stream: false }),
        })
      );
    });

    it("should throw OllamaModelError on pull failure", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        text: async () => "Model not found",
      });

      const provider = createOllamaProvider({ model: "llama3.2" });

      await expect(provider.pullModel("nonexistent")).rejects.toThrow(OllamaModelError);
    });
  });
});

describe("OpenClawdRunner with Ollama", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("Ollama provider routing", () => {
    it("should create runner with Ollama provider", () => {
      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      expect(runner).toBeDefined();
      expect(runner.hasCredentials()).toBe(true);
    });

    it("should route requests to Ollama when configured", async () => {
      // Mock availability check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock model check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock chat response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          model: "llama3.2",
          message: { role: "assistant", content: "Response from Ollama" },
          done: true,
        }),
      });

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      const response = await runner.request("Hello");

      expect(response.accountId).toBe("ollama");
      expect(response.content).toBe("Response from Ollama");
    });

    it("should route streaming requests to Ollama", async () => {
      // Mock availability check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Mock model check
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: "llama3.2:latest" }] }),
      });

      // Create streaming response
      const encoder = new TextEncoder();
      const streamBody = [
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Hi" }, done: false }) + "\n"),
        encoder.encode(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "!" }, done: true }) + "\n"),
      ];

      const mockReader = {
        read: vi.fn()
          .mockResolvedValueOnce({ done: false, value: streamBody[0] })
          .mockResolvedValueOnce({ done: false, value: streamBody[1] })
          .mockResolvedValueOnce({ done: true, value: undefined }),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => mockReader },
      });

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      const chunks: Array<{ delta: string; accumulated: string }> = [];
      const response = await runner.requestStream("Hello", (chunk) => {
        chunks.push(chunk);
      });

      expect(response.accountId).toBe("ollama");
      expect(response.content).toBe("Hi!");
    });
  });

  describe("listModels via runner", () => {
    it("should list models when using Ollama", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          models: [
            { name: "llama3.2:latest", modified_at: "2024-01-01", size: 2000000000, digest: "abc" },
          ],
        }),
      });

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      const models = await runner.listModels();

      expect(models).toHaveLength(1);
      expect(models[0].id).toBe("llama3.2:latest");
    });

    it("should throw error for non-Ollama providers", async () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test-key",
      });

      await expect(runner.listModels()).rejects.toThrow(
        "listModels is only supported for the 'ollama' provider"
      );
    });
  });

  describe("isProviderAvailable", () => {
    it("should check Ollama availability", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [] }),
      });

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      const available = await runner.isProviderAvailable();
      expect(available).toBe(true);
    });

    it("should return false when Ollama is not running", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Connection refused"));

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      const available = await runner.isProviderAvailable();
      expect(available).toBe(false);
    });
  });

  describe("pullModel via runner", () => {
    it("should pull model via runner", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        text: async () => "success",
      });

      const runner = createRunner({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      await runner.pullModel("mistral");

      expect(mockFetch).toHaveBeenCalledWith(
        "http://localhost:11434/api/pull",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ name: "mistral", stream: false }),
        })
      );
    });
  });

  describe("reloadConfig", () => {
    it("should switch to Ollama provider", async () => {
      const runner = createRunner({
        provider: "openai",
        model: "gpt-4",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test-key",
      });

      expect(runner.hasCredentials()).toBe(true);

      runner.reloadConfig({
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://localhost:11434",
        ollama: { model: "llama3.2" },
      });

      expect(runner.hasCredentials()).toBe(true);
    });
  });
});

describe("Error Handling", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("should provide clear error message when Ollama is not running", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Connection refused"));

    const provider = createOllamaProvider({ model: "llama3.2" });

    await expect(provider.chat([{ role: "user", content: "Hello" }])).rejects.toThrow(
      "Ollama is not running"
    );
  });

  it("should provide clear error when model not found", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] }),
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] }),
    });

    const provider = createOllamaProvider({ model: "nonexistent", autoPull: false });

    await expect(provider.chat([{ role: "user", content: "Hello" }])).rejects.toThrow(
      "is not available"
    );
  });
});
