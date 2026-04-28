// ─── OpenClawd: Interrupt Handling Tests ──────────────────────────────────────
// Tests for TTS interruption during voice conversation

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  TalkModeManager,
  TalkModeState,
  createTalkModeManager,
  DEFAULT_TALK_MODE_CONFIG,
  type TalkModeConfig,
  type WSResponse,
} from "../../src/voice/talkMode.js";
import type { OpenClawdRunner } from "../../src/runner.js";
import type { TTSManager } from "../../src/tts/index.js";
import WebSocket from "ws";

// ─── Mock helpers ─────────────────────────────────────────────────────────────

function createMockWS(): WebSocket & { sentMessages: WSResponse[] } {
  const sentMessages: WSResponse[] = [];
  const mockWS = {
    on: vi.fn(),
    send: vi.fn((data: string) => {
      sentMessages.push(JSON.parse(data) as WSResponse);
    }),
    close: vi.fn(),
    readyState: WebSocket.OPEN,
    sentMessages,
  } as unknown as WebSocket & { sentMessages: WSResponse[] };
  return mockWS;
}

/** Get the WS message handler registered via ws.on("message", ...) */
function getMessageHandler(mockWS: WebSocket): (data: Buffer | string) => void {
  const onCall = (mockWS.on as ReturnType<typeof vi.fn>).mock.calls.find(
    ([event]: [string]) => event === "message"
  );
  return onCall?.[1] as (data: Buffer | string) => void;
}

/**
 * Encode PCM Int16Array to base64 — copies into a fresh buffer to avoid
 * Node.js shared-pool alignment issues when decoding Int16Array on the other end.
 */
function encodeAudio(samples: Int16Array): string {
  const buf = Buffer.allocUnsafe(samples.byteLength);
  buf.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  return buf.toString("base64");
}

function createLoudAudio(amplitude = 20000, size = 480): string {
  const chunk = new Int16Array(size);
  chunk.fill(amplitude);
  return encodeAudio(chunk);
}

function createSilentAudio(size = 480): string {
  return encodeAudio(new Int16Array(size)); // all zeros
}

/** Wait for at least one message of a given type to appear, up to maxWaitMs */
async function waitForMessage(
  sentMessages: WSResponse[],
  type: string,
  maxWaitMs = 500
): Promise<WSResponse | null> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const found = sentMessages.find((m) => m.type === type);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 10));
  }
  return null;
}

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockRunner = {
  request: vi.fn().mockResolvedValue({ content: "Hello there!" }),
  requestStream: vi.fn(),
} as unknown as OpenClawdRunner;

/** TTS mock that delays and supports cancellation via AbortSignal */
function createSlowTTSMock(delayMs = 200): TTSManager {
  return {
    isEnabled: vi.fn().mockReturnValue(true),
    speak: vi.fn().mockImplementation(
      (_text: string, signal?: AbortSignal) =>
        new Promise<{ audio: Buffer; contentType: string; extension: string; cacheKey: string; fromCache: boolean }>(
          (resolve, reject) => {
            const timer = setTimeout(() => {
              resolve({
                audio: Buffer.from("mock audio"),
                contentType: "audio/mpeg",
                extension: "mp3",
                cacheKey: "test-key",
                fromCache: false,
              });
            }, delayMs);

            if (signal) {
              signal.addEventListener("abort", () => {
                clearTimeout(timer);
                reject(new DOMException("TTS aborted", "AbortError"));
              });
            }
          }
        )
    ),
  } as unknown as TTSManager;
}

const mockTTSInstant = {
  isEnabled: vi.fn().mockReturnValue(true),
  speak: vi.fn().mockResolvedValue({
    audio: Buffer.from("mock audio"),
    contentType: "audio/mpeg",
    extension: "mp3",
    cacheKey: "test-key",
    fromCache: false,
  }),
} as unknown as TTSManager;

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("TalkModeConfig — interruption sensitivity", () => {
  it("DEFAULT_TALK_MODE_CONFIG should not define interruptionSensitivity (optional)", () => {
    expect(DEFAULT_TALK_MODE_CONFIG.interruptionSensitivity).toBeUndefined();
  });

  it("should accept interruptionSensitivity in config", () => {
    const config: TalkModeConfig = {
      ...DEFAULT_TALK_MODE_CONFIG,
      interruptionSensitivity: 0.3,
    };
    expect(config.interruptionSensitivity).toBe(0.3);
  });
});

describe("TalkModeSession — ttsAbortController", () => {
  let manager: TalkModeManager;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = createTalkModeManager(mockRunner, mockTTSInstant);
  });

  afterEach(() => {
    manager.destroy();
  });

  it("should initialize ttsAbortController as null", () => {
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sessions = (manager as unknown as { sessions: Map<string, { ttsAbortController: null }> }).sessions;
    const session = [...sessions.values()][0];
    expect(session?.ttsAbortController).toBeNull();
  });
});

describe("WSResponse — new message types", () => {
  it("should accept clear_audio type", () => {
    const response: WSResponse = { type: "clear_audio" };
    expect(response.type).toBe("clear_audio");
  });

  it("should accept interrupted type", () => {
    const response: WSResponse = { type: "interrupted", metadata: { timestamp: Date.now() } };
    expect(response.type).toBe("interrupted");
  });
});

describe("Interrupt — explicit client interrupt message", () => {
  let manager: TalkModeManager;
  let mockWS: ReturnType<typeof createMockWS>;
  let sendMessage: ReturnType<typeof getMessageHandler>;

  beforeEach(async () => {
    vi.clearAllMocks();
    manager = createTalkModeManager(mockRunner, mockTTSInstant);
    mockWS = createMockWS();
    manager.handleConnection(mockWS);
    sendMessage = getMessageHandler(mockWS);

    // Start listening
    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));
  });

  afterEach(() => {
    manager.destroy();
  });

  it("should handle interrupt message without errors", () => {
    expect(() => sendMessage(JSON.stringify({ type: "interrupt" }))).not.toThrow();
  });

  it("should send clear_audio and interrupted messages on interrupt", async () => {
    sendMessage(JSON.stringify({ type: "interrupt" }));
    await new Promise((r) => setTimeout(r, 20));

    const types = mockWS.sentMessages.map((m) => m.type);
    expect(types).toContain("clear_audio");
    expect(types).toContain("interrupted");
  });

  it("should not double-interrupt when interrupt called twice", async () => {
    sendMessage(JSON.stringify({ type: "interrupt" }));
    sendMessage(JSON.stringify({ type: "interrupt" }));
    await new Promise((r) => setTimeout(r, 20));

    const interruptedMessages = mockWS.sentMessages.filter((m) => m.type === "interrupted");
    // Only one interruption should be processed (guard prevents double)
    expect(interruptedMessages.length).toBe(1);
  });
});

describe("Interrupt — VAD detection during SPEAKING state", () => {
  it("should not trigger interruption when state is LISTENING (not SPEAKING)", async () => {
    vi.clearAllMocks();
    const manager = createTalkModeManager(mockRunner, mockTTSInstant, { vadSensitivity: 0.3 });
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));
    mockWS.sentMessages.length = 0;

    // Loud audio while LISTENING — should NOT interrupt (no TTS running)
    sendMessage(JSON.stringify({ type: "audio", data: createLoudAudio() }));
    await new Promise((r) => setTimeout(r, 20));

    const types = mockWS.sentMessages.map((m) => m.type);
    expect(types).not.toContain("clear_audio");
    expect(types).not.toContain("interrupted");

    manager.destroy();
  });

  it("should not trigger interruption from silent audio during SPEAKING", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(500);
    const manager = createTalkModeManager(mockRunner, slowTTS, { vadSensitivity: 0.3 });
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    // Trigger TTS (starts SPEAKING after response)
    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));

    // Wait for SPEAKING state
    const speakingMsg = await waitForMessage(mockWS.sentMessages, "state");
    // Wait until we're definitely in SPEAKING
    await new Promise((r) => setTimeout(r, 30));
    mockWS.sentMessages.length = 0;

    // Send silent audio during SPEAKING — should NOT interrupt
    sendMessage(JSON.stringify({ type: "audio", data: createSilentAudio() }));
    await new Promise((r) => setTimeout(r, 20));

    const types = mockWS.sentMessages.map((m) => m.type);
    expect(types).not.toContain("clear_audio");
    expect(types).not.toContain("interrupted");

    manager.destroy();
    void speakingMsg;
  });

  it("should detect interruption from loud audio during SPEAKING state", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(500);
    const manager = createTalkModeManager(mockRunner, slowTTS, { vadSensitivity: 0.3 });
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    // Trigger TTS
    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));

    // Wait for SPEAKING state
    await waitForMessage(mockWS.sentMessages, "state");
    await new Promise((r) => setTimeout(r, 30));
    mockWS.sentMessages.length = 0;

    // Send loud audio during SPEAKING — should trigger interruption
    sendMessage(JSON.stringify({ type: "audio", data: createLoudAudio(25000) }));
    await new Promise((r) => setTimeout(r, 30));

    const types = mockWS.sentMessages.map((m) => m.type);
    expect(types).toContain("speech_start");
    expect(types).toContain("clear_audio");
    expect(types).toContain("interrupted");

    manager.destroy();
  });
});

describe("Interrupt — TTS cancellation with AbortController", () => {
  it("should transition to LISTENING after TTS is interrupted", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(300);
    const manager = createTalkModeManager(mockRunner, slowTTS);
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    // Trigger TTS
    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));

    // Wait for SPEAKING state
    await waitForMessage(mockWS.sentMessages, "state");
    await new Promise((r) => setTimeout(r, 30));

    // Trigger interrupt
    sendMessage(JSON.stringify({ type: "interrupt" }));

    // Wait for TTS abort + finally block to propagate
    await new Promise((r) => setTimeout(r, 100));

    const lastStateMsg = [...mockWS.sentMessages]
      .reverse()
      .find((m) => m.type === "state");
    expect(lastStateMsg?.state).toBe(TalkModeState.LISTENING);

    manager.destroy();
  });

  it("should not send audio chunk after TTS is aborted", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(300);
    const manager = createTalkModeManager(mockRunner, slowTTS);
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));

    // Wait for SPEAKING, then interrupt
    await waitForMessage(mockWS.sentMessages, "state");
    await new Promise((r) => setTimeout(r, 30));

    sendMessage(JSON.stringify({ type: "interrupt" }));

    // Wait for abort to propagate
    await new Promise((r) => setTimeout(r, 100));

    // No audio message after the interrupted event
    const interruptIdx = mockWS.sentMessages.findIndex((m) => m.type === "interrupted");
    const audioAfterInterrupt = mockWS.sentMessages.filter(
      (m, i) => m.type === "audio" && i > interruptIdx
    );
    expect(audioAfterInterrupt.length).toBe(0);

    manager.destroy();
  });
});

describe("Interrupt — interruptionSensitivity config", () => {
  it("should not interrupt when energy is below interruptionSensitivity", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(500);
    // Threshold effectively requires max energy — nothing will trigger it
    const manager = createTalkModeManager(mockRunner, slowTTS, {
      vadSensitivity: 0.5,
      interruptionSensitivity: 0.99,
    });
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));

    await waitForMessage(mockWS.sentMessages, "state");
    await new Promise((r) => setTimeout(r, 30));
    mockWS.sentMessages.length = 0;

    // Even loud audio won't exceed 0.99 threshold
    sendMessage(JSON.stringify({ type: "audio", data: createLoudAudio(20000) }));
    await new Promise((r) => setTimeout(r, 20));

    const types = mockWS.sentMessages.map((m) => m.type);
    expect(types).not.toContain("interrupted");

    manager.destroy();
  });
});

describe("Interrupt — logging", () => {
  it("should log interruption events to console", async () => {
    vi.clearAllMocks();
    const slowTTS = createSlowTTSMock(300);
    const manager = createTalkModeManager(mockRunner, slowTTS);
    const mockWS = createMockWS();
    manager.handleConnection(mockWS);
    const sendMessage = getMessageHandler(mockWS);

    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    sendMessage(JSON.stringify({ type: "start" }));
    await new Promise((r) => setTimeout(r, 10));

    sendMessage(JSON.stringify({ type: "text", text: "Hello" }));
    await waitForMessage(mockWS.sentMessages, "state");
    await new Promise((r) => setTimeout(r, 30));

    sendMessage(JSON.stringify({ type: "interrupt" }));
    await new Promise((r) => setTimeout(r, 100));

    const logCalls = consoleSpy.mock.calls.map((args) => args.join(" "));
    const hasInterruptLog = logCalls.some(
      (msg) => msg.includes("[TalkMode]") && msg.toLowerCase().includes("interrupt")
    );
    expect(hasInterruptLog).toBe(true);

    consoleSpy.mockRestore();
    manager.destroy();
  });
});
