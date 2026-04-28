// ─── OpenClawd: Ollama Integration Tests ────────────────────────────────────────

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  OllamaProvider,
  OllamaConnectionError,
  OllamaModelError,
  createOllamaProvider,
  DEFAULT_OLLAMA_CONFIG,
  createOllamaConfig,
  validateOllamaConfig,
} from "../src/index.js";

// Test constants
const TEST_MODEL = "llama3.2";
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";

// Skip integration tests if Ollama is not running
const shouldRunIntegrationTests = process.env.RUN_OLLAMA_TESTS === "true";

describe("OllamaConfig", () => {
  it("should create config with defaults", () => {
    const config = createOllamaConfig(TEST_MODEL);
    expect(config.model).toBe(TEST_MODEL);
    expect(config.baseUrl).toBe(DEFAULT_OLLAMA_CONFIG.baseUrl);
    expect(config.keepAlive).toBe(DEFAULT_OLLAMA_CONFIG.keepAlive);
    expect(config.autoPull).toBe(DEFAULT_OLLAMA_CONFIG.autoPull);
  });

  it("should allow overriding defaults", () => {
    const config = createOllamaConfig(TEST_MODEL, {
      baseUrl: "http://custom:11434",
      keepAlive: "10m",
      autoPull: false,
    });
    expect(config.baseUrl).toBe("http://custom:11434");
    expect(config.keepAlive).toBe("10m");
    expect(config.autoPull).toBe(false);
  });

  it("should validate required fields", () => {
    expect(validateOllamaConfig(createOllamaConfig(TEST_MODEL))).toBeNull();

    expect(
      validateOllamaConfig(createOllamaConfig(""))
    ).toBe("Ollama model is required");

    expect(
      validateOllamaConfig(createOllamaConfig(TEST_MODEL, { baseUrl: "" }))
    ).toBe("Ollama base URL is required");
  });

  it("should validate URL format", () => {
    expect(
      validateOllamaConfig(createOllamaConfig(TEST_MODEL, { baseUrl: "not-a-url" }))
    ).toBe("Invalid Ollama base URL");
  });
});

describe("OllamaProvider", () => {
  describe("factory function", () => {
    it("should create provider instance", () => {
      const provider = createOllamaProvider({ model: TEST_MODEL });
      expect(provider).toBeInstanceOf(OllamaProvider);
      expect(provider.name).toBe("ollama");
    });

    it("should accept partial config", () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: OLLAMA_BASE_URL,
        keepAlive: "30m",
      });
      expect(provider).toBeInstanceOf(OllamaProvider);
    });
  });

  describe("isAvailable", () => {
    it("should return false when Ollama is not running", async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: "http://localhost:59999", // Non-existent port
        timeout: 1000,
      });

      const available = await provider.isAvailable();
      expect(available).toBe(false);
    });

    it.skipIf(!shouldRunIntegrationTests)(
      "should return true when Ollama is running",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
        });

        const available = await provider.isAvailable();
        expect(available).toBe(true);
      }
    );
  });

  describe("listModels", () => {
    it("should throw connection error when Ollama is not running", async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: "http://localhost:59999",
        timeout: 1000,
      });

      await expect(provider.listModels()).rejects.toThrow(OllamaConnectionError);
    });

    it.skipIf(!shouldRunIntegrationTests)(
      "should list available models when Ollama is running",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
        });

        const models = await provider.listModels();
        expect(Array.isArray(models)).toBe(true);

        // Each model should have required fields
        for (const model of models) {
          expect(model).toHaveProperty("id");
          expect(model).toHaveProperty("name");
        }
      }
    );
  });

  describe("chat", () => {
    it("should throw connection error when Ollama is not running", async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: "http://localhost:59999",
        timeout: 1000,
      });

      await expect(
        provider.chat([{ role: "user", content: "Hello" }])
      ).rejects.toThrow(OllamaConnectionError);
    });

    it.skipIf(!shouldRunIntegrationTests)(
      "should send chat and receive response",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
          autoPull: true,
        });

        const result = await provider.chat([
          { role: "user", content: "Say 'hello world' and nothing else." },
        ]);

        expect(result).toHaveProperty("content");
        expect(result.content.length).toBeGreaterThan(0);
        expect(result.provider).toBe("ollama");
        expect(result.model).toContain("llama");
      }
    );

    it.skipIf(!shouldRunIntegrationTests)(
      "should respect temperature and maxTokens options",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
        });

        const result = await provider.chat(
          [{ role: "user", content: "Count from 1 to 10." }],
          { temperature: 0.1, maxTokens: 50 }
        );

        expect(result).toHaveProperty("content");
      }
    );
  });

  describe("chatStream", () => {
    it("should throw connection error when Ollama is not running", async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: "http://localhost:59999",
        timeout: 1000,
      });

      await expect(
        provider.chatStream([{ role: "user", content: "Hello" }], () => {})
      ).rejects.toThrow(OllamaConnectionError);
    });

    it.skipIf(!shouldRunIntegrationTests)(
      "should stream response chunks",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
        });

        const chunks: string[] = [];
        const result = await provider.chatStream(
          [{ role: "user", content: "Say 'streaming works' and nothing else." }],
          (chunk) => {
            if (chunk.content) {
              chunks.push(chunk.content);
            }
          }
        );

        expect(chunks.length).toBeGreaterThan(0);
        expect(result.content).toContain("streaming");
      }
    );

    it.skipIf(!shouldRunIntegrationTests)(
      "should call done callback on completion",
      async () => {
        const provider = createOllamaProvider({
          model: TEST_MODEL,
          baseUrl: OLLAMA_BASE_URL,
        });

        let doneCalled = false;
        await provider.chatStream(
          [{ role: "user", content: "Say hello." }],
          (chunk) => {
            if (chunk.done) {
              doneCalled = true;
            }
          }
        );

        expect(doneCalled).toBe(true);
      }
    );
  });

  describe("error handling", () => {
    it("should provide helpful error message when Ollama not running", async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: "http://localhost:59999",
        timeout: 1000,
      });

      try {
        await provider.chat([{ role: "user", content: "Hello" }]);
        expect.fail("Should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(OllamaConnectionError);
        expect((error as Error).message).toContain("not running");
      }
    });

    it("should throw model error when model not available and autoPull disabled", async () => {
      // This test requires Ollama to be running but with a non-existent model
      const provider = createOllamaProvider({
        model: "nonexistent-model-xyz-123",
        baseUrl: OLLAMA_BASE_URL,
        autoPull: false,
        timeout: 5000,
      });

      // Skip if Ollama is not running
      const available = await provider.isAvailable();
      if (!available) {
        return; // Skip test silently
      }

      await expect(
        provider.chat([{ role: "user", content: "Hello" }])
      ).rejects.toThrow(OllamaModelError);
    }, 10000);
  });
});

describe("Model Management", () => {
  it.skipIf(!shouldRunIntegrationTests)(
    "should check if a model is available",
    async () => {
      const provider = createOllamaProvider({
        model: TEST_MODEL,
        baseUrl: OLLAMA_BASE_URL,
      });

      // Check for a model that should exist after pulling
      const available = await provider.isAvailable();
      if (!available) {
        return; // Skip if Ollama not running
      }

      const models = await provider.listModels();
      if (models.length > 0) {
        const firstModel = models[0].id.split(":")[0]; // Remove version tag
        const isAvailable = await provider.isModelAvailable(firstModel);
        expect(isAvailable).toBe(true);
      }
    }
  );
});
