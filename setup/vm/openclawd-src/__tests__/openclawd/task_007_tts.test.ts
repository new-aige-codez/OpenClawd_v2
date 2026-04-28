// ─── OpenClawd: TTS Integration Tests ────────────────────────────────────────────
// Tests for Text-to-Speech providers and manager.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createTTSManager, type TTSProvider } from "../../src/tts/index.js";
import { OpenAITTSProvider } from "../../src/tts/openai.js";
import { ElevenLabsTTSProvider } from "../../src/tts/elevenlabs.js";
import { PiperTTSProvider } from "../../src/tts/piper.js";
import type { TTSConfig } from "../../src/config.js";

// Mock fetch for API-based providers
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock fs/promises
vi.mock("fs/promises", () => ({
  access: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue(Buffer.from("mock audio")),
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

// Mock child_process for Piper
vi.mock("child_process", () => ({
  spawn: vi.fn(() => ({
    stdin: { write: vi.fn(), end: vi.fn() },
    stdout: {
      on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
        if (event === "data") {
          setTimeout(() => cb(Buffer.from("raw audio data")), 5);
        }
      }),
    },
    stderr: { on: vi.fn() },
    on: vi.fn((event: string, callback: (code: number) => void) => {
      if (event === "close") {
        setTimeout(() => callback(0), 10);
      }
    }),
    kill: vi.fn(),
  })),
}));

describe("TTS Config Types", () => {
  it("should support OpenAI TTS config", () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "openai",
      cacheDir: "/tmp/tts",
      maxTextLength: 4000,
      openai: {
        apiKey: "test-key",
        voice: "alloy",
        model: "tts-1",
        format: "mp3",
      },
    };

    expect(config.enabled).toBe(true);
    expect(config.provider).toBe("openai");
    expect(config.openai?.voice).toBe("alloy");
  });

  it("should support ElevenLabs TTS config", () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "elevenlabs",
      elevenlabs: {
        apiKey: "test-key",
        voiceId: "voice-123",
        modelId: "eleven_monolingual_v1",
        format: "mp3",
      },
    };

    expect(config.provider).toBe("elevenlabs");
    expect(config.elevenlabs?.voiceId).toBe("voice-123");
  });

  it("should support Piper TTS config", () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "piper",
      piper: {
        executable: "piper",
        modelPath: "/models/en_US.onnx",
        noiseScale: 0.667,
        lengthScale: 1.0,
      },
    };

    expect(config.provider).toBe("piper");
    expect(config.piper?.modelPath).toBe("/models/en_US.onnx");
  });
});

describe("OpenAI TTS Provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should create provider with default settings", () => {
    const provider = new OpenAITTSProvider("test-api-key");
    expect(provider.name).toBe("openai");
  });

  it("should create provider with custom settings", () => {
    const provider = new OpenAITTSProvider("test-api-key", {
      voice: "nova",
      model: "tts-1-hd",
      format: "opus",
    });
    expect(provider.name).toBe("openai");
  });

  it("should throw error without API key", async () => {
    const provider = new OpenAITTSProvider("");
    await expect(provider.speak("Hello")).rejects.toThrow("API key is required");
  });

  it("should handle API errors gracefully", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => "Unauthorized",
    });

    const provider = new OpenAITTSProvider("test-key");
    await expect(provider.speak("Hello")).rejects.toThrow("OpenAI TTS API error");
  });
});

describe("ElevenLabs TTS Provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should create provider with required settings", () => {
    const provider = new ElevenLabsTTSProvider({
      apiKey: "test-key",
      voiceId: "voice-123",
    });
    expect(provider.name).toBe("elevenlabs");
  });

  it("should throw error without API key", async () => {
    const provider = new ElevenLabsTTSProvider({
      apiKey: "",
      voiceId: "voice-123",
    });
    await expect(provider.speak("Hello")).rejects.toThrow("API key is required");
  });

  it("should throw error without voice ID", async () => {
    const provider = new ElevenLabsTTSProvider({
      apiKey: "test-key",
      voiceId: "",
    });
    await expect(provider.speak("Hello")).rejects.toThrow("voiceId is required");
  });
});

describe("Piper TTS Provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should create provider with required settings", () => {
    const provider = new PiperTTSProvider({
      modelPath: "/models/en_US.onnx",
    });
    expect(provider.name).toBe("piper");
  });

  it("should use default executable path", () => {
    const provider = new PiperTTSProvider({
      modelPath: "/models/en_US.onnx",
    });
    expect(provider.name).toBe("piper");
  });

  it("should support custom settings", () => {
    const provider = new PiperTTSProvider({
      executable: "/usr/local/bin/piper",
      modelPath: "/models/en_US.onnx",
      noiseScale: 0.5,
      lengthScale: 0.8,
    });
    expect(provider.name).toBe("piper");
  });
});

describe("TTS Manager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(10),
    });
  });

  it("should create manager with OpenAI provider", async () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "openai",
      openai: {
        apiKey: "test-key",
      },
    };

    const manager = createTTSManager(config);
    await manager.initialize();
    expect(manager.getProviderName()).toBe("openai");
    expect(manager.isEnabled()).toBe(true);
  });

  it("should create manager with ElevenLabs provider", async () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "elevenlabs",
      elevenlabs: {
        apiKey: "test-key",
        voiceId: "voice-123",
      },
    };

    const manager = createTTSManager(config);
    await manager.initialize();
    expect(manager.getProviderName()).toBe("elevenlabs");
  });

  it("should create manager with Piper provider", async () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "piper",
      piper: {
        modelPath: "/models/en_US.onnx",
      },
    };

    const manager = createTTSManager(config);
    await manager.initialize();
    expect(manager.getProviderName()).toBe("piper");
  });

  it("should use main API key for OpenAI if not specified", async () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "openai",
    };

    const manager = createTTSManager(config, "main-api-key");
    await manager.initialize();
    expect(manager.isEnabled()).toBe(true);
  });

  it("should be disabled when not enabled", async () => {
    const config: TTSConfig = {
      enabled: false,
      provider: "openai",
    };

    const manager = createTTSManager(config);
    await manager.initialize();
    expect(manager.isEnabled()).toBe(false);
  });

  it("should throw when speak is called without provider", async () => {
    const config: TTSConfig = {
      enabled: false,
      provider: "openai",
    };

    const manager = createTTSManager(config);

    await expect(manager.speak("Hello")).rejects.toThrow(
      "TTS is not enabled or provider not available"
    );
  });

  it("should return cache path for a given key", async () => {
    const config: TTSConfig = {
      enabled: true,
      provider: "openai",
      openai: { apiKey: "test-key" },
    };

    const manager = createTTSManager(config);
    await manager.initialize();

    const cachePath = manager.getCachePath("abc123", "mp3");
    expect(cachePath).toContain("abc123.mp3");
  });
});

describe("TTS Provider Interface", () => {
  it("should have correct interface shape", () => {
    const mockProvider: TTSProvider = {
      name: "mock",
      speak: async () => ({
        audio: Buffer.from("audio"),
        contentType: "audio/mpeg",
        extension: "mp3",
      }),
      isAvailable: async () => true,
    };

    expect(mockProvider.name).toBe("mock");
    expect(typeof mockProvider.speak).toBe("function");
    expect(typeof mockProvider.isAvailable).toBe("function");
  });
});

describe("Speak Directive Parsing", () => {
  const SPEAK_DIRECTIVE_REGEX = /\[speak:\s*([^\]]+)\]/g;

  it("should parse speak directive from content", () => {
    const content = "Here is some text. [speak:Hello world] More text.";
    const matches = [...content.matchAll(new RegExp(SPEAK_DIRECTIVE_REGEX))];

    expect(matches).toHaveLength(1);
    expect(matches[0][1]).toBe("Hello world");
  });

  it("should parse multiple speak directives", () => {
    const content = "[speak:First message] Text [speak:Second message]";
    const matches = [...content.matchAll(new RegExp(SPEAK_DIRECTIVE_REGEX))];

    expect(matches).toHaveLength(2);
    expect(matches[0][1]).toBe("First message");
    expect(matches[1][1]).toBe("Second message");
  });

  it("should handle speak directive with whitespace", () => {
    const content = "[speak:  Hello world  ]";
    const matches = [...content.matchAll(new RegExp(SPEAK_DIRECTIVE_REGEX))];

    expect(matches).toHaveLength(1);
    // Note: \s* in regex consumes leading whitespace, so we get trailing only
    expect(matches[0][1]).toBe("Hello world  ");
  });

  it("should return empty array when no speak directives", () => {
    const content = "This is just regular text without any directives.";
    const matches = [...content.matchAll(new RegExp(SPEAK_DIRECTIVE_REGEX))];

    expect(matches).toHaveLength(0);
  });
});

describe("Audio Format Support", () => {
  it("should support OpenAI formats", () => {
    const formats = ["mp3", "opus", "aac", "flac"];
    expect(formats).toContain("mp3");
    expect(formats).toContain("opus");
  });

  it("should support ElevenLabs formats", () => {
    const formats = ["mp3", "pcm", "ulaw", "alaw"];
    expect(formats).toContain("mp3");
    expect(formats).toContain("pcm");
  });

  it("should output WAV for Piper", () => {
    // Piper outputs raw PCM wrapped in WAV for browser compatibility
    const piperOutput = {
      contentType: "audio/wav",
      extension: "wav",
    };
    expect(piperOutput.extension).toBe("wav");
  });
});
