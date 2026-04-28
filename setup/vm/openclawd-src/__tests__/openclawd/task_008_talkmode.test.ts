// ─── OpenClawd: Continuous Talk Mode Tests ─────────────────────────────────
// Tests for VAD and TalkMode functionality

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  VoiceActivityDetector,
  createVAD,
  DEFAULT_VAD_CONFIG,
  type VADConfig,
  type VADResult,
  type SpeechSegment,
} from "../../src/voice/vad.js";
import {
  TalkModeManager,
  TalkModeState,
  createTalkModeManager,
  DEFAULT_TALK_MODE_CONFIG,
  type TalkModeConfig,
  type WSMessage,
  type WSResponse,
} from "../../src/voice/talkMode.js";
import type { OpenClawdRunner } from "../../src/runner.js";
import type { TTSManager } from "../../src/tts/index.js";
import WebSocket from "ws";

// Mock runner
const mockRunner = {
  request: vi.fn(),
  requestStream: vi.fn(),
} as unknown as OpenClawdRunner;

// Mock TTS Manager
const mockTTSManager = {
  isEnabled: vi.fn().mockReturnValue(true),
  speak: vi.fn().mockResolvedValue({
    audio: Buffer.from("mock audio"),
    contentType: "audio/mpeg",
    extension: "mp3",
    cacheKey: "test-key",
    fromCache: false,
  }),
} as unknown as TTSManager;

describe("VAD Configuration", () => {
  describe("DEFAULT_VAD_CONFIG", () => {
    it("should have valid default values", () => {
      expect(DEFAULT_VAD_CONFIG.sampleRate).toBe(16000);
      expect(DEFAULT_VAD_CONFIG.frameSize).toBe(480);
      expect(DEFAULT_VAD_CONFIG.energyThreshold).toBe(0.01);
      expect(DEFAULT_VAD_CONFIG.silenceThresholdMs).toBe(500);
      expect(DEFAULT_VAD_CONFIG.speechThresholdMs).toBe(150);
      expect(DEFAULT_VAD_CONFIG.smoothingFactor).toBe(0.3);
    });
  });

  describe("createVAD", () => {
    it("should create VAD with default config", () => {
      const vad = createVAD();
      expect(vad).toBeInstanceOf(VoiceActivityDetector);
      expect(vad.isInitialized()).toBe(true);
    });

    it("should create VAD with custom config", () => {
      const customConfig: Partial<VADConfig> = {
        energyThreshold: 0.02,
        silenceThresholdMs: 300,
      };
      const vad = createVAD(customConfig);
      expect(vad).toBeInstanceOf(VoiceActivityDetector);
    });
  });
});

describe("VoiceActivityDetector", () => {
  let vad: VoiceActivityDetector;

  beforeEach(() => {
    vad = createVAD();
  });

  afterEach(() => {
    vad.destroy();
  });

  describe("process", () => {
    it("should process silence and return isSpeech=false", async () => {
      // Create a silent audio chunk (all zeros)
      const silentChunk = new Int16Array(480);

      const result = await vad.process(silentChunk);

      expect(result.isSpeech).toBe(false);
      expect(result.energy).toBe(0);
      expect(result.frameIndex).toBe(0);
    });

    it("should process loud audio and return isSpeech=true", async () => {
      // Create a loud audio chunk (high values)
      const loudChunk = new Int16Array(480);
      loudChunk.fill(20000);

      const result = await vad.process(loudChunk);

      expect(result.isSpeech).toBe(true);
      expect(result.energy).toBeGreaterThan(0);
    });

    it("should handle frame size mismatch by padding", async () => {
      // Create a smaller chunk
      const smallChunk = new Int16Array(240);
      smallChunk.fill(10000);

      // Should not throw
      const result = await vad.process(smallChunk);
      expect(result).toBeDefined();
    });
  });

  describe("speech detection", () => {
    it("should track speech state with isInSpeech", async () => {
      const loudChunk = new Int16Array(480);
      loudChunk.fill(20000);

      // Not in speech initially
      expect(vad.isInSpeech()).toBe(false);

      // Process loud audio
      await vad.process(loudChunk);

      // Now in speech
      expect(vad.isInSpeech()).toBe(true);
    });

    it("should clear segments correctly", async () => {
      const loudChunk = new Int16Array(480);
      loudChunk.fill(20000);

      await vad.process(loudChunk);
      expect(vad.isInSpeech()).toBe(true);

      vad.clearSegments();
      expect(vad.isInSpeech()).toBe(false);
    });

    it("should return speech duration", async () => {
      const loudChunk = new Int16Array(480);
      loudChunk.fill(20000);

      await vad.process(loudChunk);
      const duration = vad.getSpeechDuration();

      expect(duration).toBeGreaterThanOrEqual(0);
    });
  });

  describe("cleanup", () => {
    it("should destroy without errors", () => {
      const vadInstance = createVAD();
      expect(() => vadInstance.destroy()).not.toThrow();
    });
  });
});

describe("TalkMode Configuration", () => {
  describe("DEFAULT_TALK_MODE_CONFIG", () => {
    it("should have valid default values", () => {
      expect(DEFAULT_TALK_MODE_CONFIG.enabled).toBe(true);
      expect(DEFAULT_TALK_MODE_CONFIG.vadSensitivity).toBe(0.5);
      expect(DEFAULT_TALK_MODE_CONFIG.silenceThresholdMs).toBe(500);
      expect(DEFAULT_TALK_MODE_CONFIG.speechThresholdMs).toBe(150);
      expect(DEFAULT_TALK_MODE_CONFIG.wakeWordEnabled).toBe(false);
      expect(DEFAULT_TALK_MODE_CONFIG.sessionTimeoutMs).toBe(300000);
      expect(DEFAULT_TALK_MODE_CONFIG.maxTurns).toBe(100);
    });
  });
});

describe("TalkModeManager", () => {
  let manager: TalkModeManager;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createTalkModeManager(
      mockRunner,
      mockTTSManager as unknown as TTSManager,
      DEFAULT_TALK_MODE_CONFIG
    );
  });

  afterEach(() => {
    manager.destroy();
  });

  describe("createTalkModeManager", () => {
    it("should create manager with runner and config", () => {
      expect(manager).toBeInstanceOf(TalkModeManager);
    });

    it("should create manager without TTS", () => {
      const managerNoTTS = createTalkModeManager(mockRunner, null);
      expect(managerNoTTS).toBeInstanceOf(TalkModeManager);
      managerNoTTS.destroy();
    });
  });

  describe("session management", () => {
    it("should return 0 sessions initially", () => {
      expect(manager.getSessionCount()).toBe(0);
    });
  });

  describe("handleConnection", () => {
    it("should handle WebSocket connection without errors", () => {
      const mockWS = {
        on: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
        readyState: WebSocket.OPEN,
      } as unknown as WebSocket;

      expect(() => manager.handleConnection(mockWS)).not.toThrow();
      expect(manager.getSessionCount()).toBe(1);
    });

    it("should send initial state on connection", () => {
      const mockWS = {
        on: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
        readyState: WebSocket.OPEN,
      } as unknown as WebSocket;

      manager.handleConnection(mockWS);

      expect(mockWS.send).toHaveBeenCalled();
      const sendCall = (mockWS.send as vi.Mock).mock.calls[0][0];
      const message = JSON.parse(sendCall);
      expect(message.type).toBe("state");
      expect(message.state).toBe(TalkModeState.IDLE);
    });
  });

  describe("destroy", () => {
    it("should clean up all sessions", () => {
      const mockWS = {
        on: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
        readyState: WebSocket.OPEN,
      } as unknown as WebSocket;

      manager.handleConnection(mockWS);
      expect(manager.getSessionCount()).toBe(1);

      manager.destroy();
      expect(manager.getSessionCount()).toBe(0);
    });
  });
});

describe("TalkModeState", () => {
  it("should have all expected states", () => {
    expect(TalkModeState.IDLE).toBe("idle");
    expect(TalkModeState.LISTENING).toBe("listening");
    expect(TalkModeState.PROCESSING).toBe("processing");
    expect(TalkModeState.SPEAKING).toBe("speaking");
    expect(TalkModeState.INTERRUPTED).toBe("interrupted");
  });
});

describe("Message Types", () => {
  it("should define valid WSMessage types", () => {
    const message: WSMessage = {
      type: "start",
    };
    expect(message.type).toBe("start");
  });

  it("should define valid WSResponse types", () => {
    const response: WSResponse = {
      type: "state",
      state: TalkModeState.IDLE,
    };
    expect(response.type).toBe("state");
    expect(response.state).toBe(TalkModeState.IDLE);
  });
});
