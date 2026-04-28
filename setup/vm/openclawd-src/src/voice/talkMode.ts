// ─── OpenClawd: Continuous Talk Mode ────────────────────────────────────────
// Hands-free voice conversation with continuous listening, VAD, and turn-taking.

import WebSocket from "ws"
import type { OpenClawdRunner } from "../runner.js"
import type { ChatMessage } from "../types.js"
import { VoiceActivityDetector, createVAD, type VADConfig, type SpeechSegment } from "./vad.js"
import type { TTSManager } from "../tts/index.js"

/** Talk mode states */
export enum TalkModeState {
  /** Idle - not listening, waiting for wake word oractivation */
  IDLE = "idle",
  /** Listening - actively receiving audio */
  LISTENING = "listening",
  /** Processing - transcribing and generating response */
  PROCESSING = "processing",
  /** Speaking - streaming TTS audio */
  SPEAKING = "speaking",
  /** Interrupted - speech was interrupted */
  INTERRUPTED = "interrupted",
}

/** Talk mode configuration */
export interface TalkModeConfig {
  /** Enable continuous talk mode */
  enabled: boolean
  /** VAD sensitivity (0-1, lower = more sensitive) */
  vadSensitivity: number
  /** Silence duration to consider speech ended (ms) */
  silenceThresholdMs: number
  /** Speech duration to consider speech started (ms) */
  speechThresholdMs: number
  /** Optional wake word to activate listening */
  wakeWord?: string
  /** Enable wake word detection */
  wakeWordEnabled: boolean
  /** Timeout for the entire session (ms) */
  sessionTimeoutMs: number
  /** Maximum consecutive turns before stopping */
  maxTurns: number
  /** Energy threshold for detecting interruption during TTS (0-1). Defaults to vadSensitivity. */
  interruptionSensitivity?: number
}

/** Default talk mode configuration */
export const DEFAULT_TALK_MODE_CONFIG: TalkModeConfig = {
  enabled: true,
  vadSensitivity: 0.5,
  silenceThresholdMs: 500,
  speechThresholdMs: 150,
  wakeWordEnabled: false,
  sessionTimeoutMs: 300000, // 5 minutes
  maxTurns: 100,
}

/** WebSocket message types */
export type WSMessageType =
  | "audio"
  | "start"
  | "stop"
  | "interrupt"
  | "config"
  | "text"

/** WebSocket message from client */
export interface WSMessage {
  /** Message type */
  type: WSMessageType
  /** Audio data (base64 for "audio" type) */
  data?: string
  /** Configuration updates */
  config?: Partial<TalkModeConfig>
  /** Text content */
  text?: string
}

/** WebSocket message to client */
export interface WSResponse {
  /** Message type */
  type:
    | "state" // State change
    | "audio" // Audio data to play
    | "transcript" // Transcribed text
    | "reply" // Assistant reply text
    | "error" // Error occurred
    | "speech_start" // Speech detected
    | "speech_end" // Speech ended
    | "turn_start" // New turn starting
    | "turn_end" // Turn ended
    | "clear_audio" // Client should clear audio playback buffer
    | "interrupted" // TTS was interrupted by user speech
  /** State (for state messages) */
  state?: TalkModeState
  /** Audio data (base64) */
  audio?: string
  /** Text content */
  text?: string
  /** Error message */
  error?: string
  /** Additional data */
  metadata?: Record<string, unknown>
}

/** Turn tracking */
export interface ConversationTurn {
  /** Turn index */
  index: number
  /** Role (user or assistant) */
  role: "user" | "assistant"
  /** Content */
  content: string
  /** Audio segment (for user turns) */
  audioSegment?: SpeechSegment
  /** Timestamp */
  timestamp: number
}

/** Active talk mode session */
export interface TalkModeSession {
  /** Session ID */
  id: string
  /** WebSocket connection */
  ws: WebSocket
  /** Current state */
  state: TalkModeState
  /** VAD instance */
  vad: VoiceActivityDetector
  /** Configuration */
  config: TalkModeConfig
  /** Conversation history */
  history: ChatMessage[]
  /** Turn history */
  turns: ConversationTurn[]
  /** Current turn index */
  currentTurn: number
  /** Created at */
  createdAt: number
  /** Last activity */
  lastActivity: number
  /** Is interrupted flag */
  isInterrupted: boolean
  /** AbortController for cancelling ongoing TTS synthesis */
  ttsAbortController: AbortController | null
}

/**
 * Talk Mode Manager - handles continuous voice conversation
 */
export class TalkModeManager {
  private runner: OpenClawdRunner
  private ttsManager: TTSManager | null
  private sessions: Map<string, TalkModeSession> = new Map()
  private defaultConfig: TalkModeConfig

  constructor(
    runner: OpenClawdRunner,
    ttsManager: TTSManager | null,
    config: Partial<TalkModeConfig> = {}
  ) {
    this.runner = runner
    this.ttsManager = ttsManager
    this.defaultConfig = { ...DEFAULT_TALK_MODE_CONFIG, ...config }
  }

  /**
   * Handle WebSocket connection for talk mode
   */
  handleConnection(ws: WebSocket): void {
    const sessionId = `talk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

    const session: TalkModeSession = {
      id: sessionId,
      ws,
      state: TalkModeState.IDLE,
      vad: createVAD({
        energyThreshold: this.defaultConfig.vadSensitivity,
        silenceThresholdMs: this.defaultConfig.silenceThresholdMs,
        speechThresholdMs: this.defaultConfig.speechThresholdMs,
      }),
      config: { ...this.defaultConfig },
      history: [],
      turns: [],
      currentTurn: 0,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      isInterrupted: false,
      ttsAbortController: null,
    }

    this.sessions.set(sessionId, session)

    // Send initial state
    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.IDLE,
    })

    // Set up message handler
    ws.on("message", (data: Buffer | string) => {
      this.handleMessage(session, data).catch((error) => {
        console.error(`Error handling message in session ${sessionId}:`, error)
        this.sendMessage(session, {
          type: "error",
          error: error instanceof Error ? error.message : "Unknown error",
        })
      })
    })

    // Handle close
    ws.on("close", () => {
      this.endSession(sessionId)
    })

    // Handle errors
    ws.on("error", (error) => {
      console.error(`WebSocket error in session ${sessionId}:`, error)
      this.endSession(sessionId)
    })
  }

  /**
   * Handle incoming WebSocket message
   */
  private async handleMessage(session: TalkModeSession, data: Buffer | string): Promise<void> {
    // Update last activity
    session.lastActivity = Date.now()

    // Parse message
    let message: WSMessage
    try {
      message = JSON.parse(data.toString())
    } catch {
      this.sendMessage(session, {
        type: "error",
        error: "Invalid message format",
      })
      return
    }

    switch (message.type) {
      case "start":
        await this.startListening(session)
        break
      case "stop":
        await this.stopListening(session)
        break
      case "audio":
        await this.handleAudio(session, message.data)
        break
      case "interrupt":
        this.interrupt(session)
        break
      case "config":
        this.updateConfig(session, message.config || {})
        break
      case "text":
        await this.handleText(session, message.text || "")
        break
      default:
        this.sendMessage(session, {
          type: "error",
          error: `Unknown message type: ${message.type}`,
        })
    }
  }

  /**
   * Start listening for audio
   */
  private async startListening(session: TalkModeSession): Promise<void> {
    if (
      session.state === TalkModeState.LISTENING ||
      session.state === TalkModeState.PROCESSING ||
      session.state === TalkModeState.SPEAKING
    ) {
      // Already in active state
      return
    }

    session.state = TalkModeState.LISTENING
    session.isInterrupted = false

    // Clear VAD
    session.vad.clearSegments()

    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.LISTENING,
    })

    this.sendMessage(session, {
      type: "turn_start",
      metadata: { turn: session.currentTurn + 1 },
    })
  }

  /**
   * Stop listening
   */
  private async stopListening(session: TalkModeSession): Promise<void> {
    if (session.state === TalkModeState.IDLE) {
      return
    }

    // Process any remaining audio
    if (session.vad.isInSpeech()) {
      await this.processSpeech(session)
    }

    session.state = TalkModeState.IDLE

    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.IDLE,
    })

    this.sendMessage(session, {
      type: "turn_end",
      metadata: {
        turns: session.turns.length,
        duration: Date.now() - session.createdAt,
      },
    })
  }

  /**
   * Handle incoming audio data
   */
  private async handleAudio(session: TalkModeSession, data: string | undefined): Promise<void> {
    if (!data) {
      return
    }

    // During SPEAKING, monitor for user interruption via VAD
    if (session.state === TalkModeState.SPEAKING) {
      try {
        const audioBuffer = Buffer.from(data, "base64")
        // Use byteOffset to avoid Node.js Buffer pool alignment issues
        const audioData = new Int16Array(
          audioBuffer.buffer,
          audioBuffer.byteOffset,
          audioBuffer.byteLength / Int16Array.BYTES_PER_ELEMENT
        )
        const vadResult = await session.vad.process(audioData)

        const interruptThreshold = session.config.interruptionSensitivity ?? session.config.vadSensitivity
        if (vadResult.energy > interruptThreshold && !session.isInterrupted) {
          console.log(
            `[TalkMode] User interruption detected (energy=${vadResult.energy.toFixed(3)}) in session ${session.id}`
          )
          this.sendMessage(session, {
            type: "speech_start",
            metadata: { energy: vadResult.energy, isInterruption: true },
          })
          this.interrupt(session)
        }
      } catch (error) {
        console.error("Error processing audio for interruption detection:", error)
      }
      return
    }

    if (session.state !== TalkModeState.LISTENING) {
      return
    }

    try {
      // Decode base64 to PCM audio (use byteOffset to avoid Node.js Buffer pool alignment issues)
      const audioBuffer = Buffer.from(data, "base64")
      const audioData = new Int16Array(
        audioBuffer.buffer,
        audioBuffer.byteOffset,
        audioBuffer.byteLength / Int16Array.BYTES_PER_ELEMENT
      )

      // Process through VAD
      const vadResult = await session.vad.process(audioData)

      // Notify on speech detection
      if (vadResult.isSpeech && session.state === TalkModeState.LISTENING) {
        this.sendMessage(session, {
          type: "speech_start",
          metadata: {
            energy: vadResult.energy,
            frameIndex: vadResult.frameIndex
          },
        })
      } else if (!vadResult.isSpeech && session.vad.isInSpeech()) {
        // Speech ended
        this.sendMessage(session, {
          type: "speech_end",
          metadata: {
            duration: session.vad.getSpeechDuration()
          },
        })

        // Process the speech segment
        await this.processSpeech(session)
      }
    } catch (error) {
      console.error("Error processing audio:", error)
      this.sendMessage(session, {
        type: "error",
        error: error instanceof Error ? error.message : "Audio processing error",
      })
    }
  }

  /**
   * Process detected speech
   */
  private async processSpeech(session: TalkModeSession): Promise<void> {
    session.state = TalkModeState.PROCESSING

    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.PROCESSING,
    })

    try {
      // Get all speech segments
      const segments = session.vad.getSegments()
      if (segments.length === 0) {
        // No speech detected, return to listening
        session.state = TalkModeState.LISTENING
        this.sendMessage(session, {
          type: "state",
          state: TalkModeState.LISTENING,
        })
        return
      }

      // Merge all segments into one audio buffer
      const totalLength = segments.reduce((sum, s) => sum + s.audio.length, 0)
      const mergedAudio = new Int16Array(totalLength)
      let offset = 0
      for (const segment of segments) {
        mergedAudio.set(segment.audio, offset)
        offset += segment.audio.length
      }

      // For now, we'll simulate transcription
      // In a real implementation, this would use Whisper API
      const userText = await this.transcribe(session, mergedAudio)

      if (userText) {
        // Send transcript
        this.sendMessage(session, {
          type: "transcript",
          text: userText,
        })

        // Add to history
        session.history.push({ role: "user", content: userText })
        session.turns.push({
          index: session.currentTurn,
          role: "user",
          content: userText,
          audioSegment: segments[0],
          timestamp: Date.now(),
        })

        // Generate response
        const response = await this.generateResponse(session, userText)

        // Send reply text
        this.sendMessage(session, {
          type: "reply",
          text: response,
        })

        // Add to history
        session.history.push({ role: "assistant", content: response })
        session.turns.push({
          index: session.currentTurn,
          role: "assistant",
          content: response,
          timestamp: Date.now(),
        })

        // Stream TTS if available
        if (this.ttsManager?.isEnabled()) {
          await this.streamTTS(session, response)
        } else {
          // No TTS, return to listening
          session.currentTurn++
          session.vad.clearSegments()
          session.state = TalkModeState.LISTENING
          this.sendMessage(session, {
            type: "state",
            state: TalkModeState.LISTENING,
          })
        }
      } else {
        // No speech detected, return to listening
        session.state = TalkModeState.LISTENING
        this.sendMessage(session, {
          type: "state",
          state: TalkModeState.LISTENING,
        })
      }
    } catch (error) {
      console.error("Error processing speech:", error)
      session.state = TalkModeState.LISTENING
      this.sendMessage(session, {
        type: "error",
        error: error instanceof Error ? error.message : "Processing error",
      })
    }
  }

  /**
   * Transcribe audio to text
   * In a real implementation, this would use Whisper API
   */
  private async transcribe(_session: TalkModeSession, audio: Int16Array): Promise<string> {
    // Placeholder implementation
    // In a real implementation, this would call OpenAI Whisper API

    // For now, return a placeholder indicating transcription is needed
    console.log("Transcription requested for", audio.length, "samples")

    // Simulate basic transcription by returning placeholder
    // The actual implementation would:
    // 1. Convert Int16Array to WAV format
    // 2. Call OpenAI Whisper API
    // 3. Return transcribed text

    return "[Audio transcription placeholder]"
  }

  /**
   * Generate a response using the LLM
   */
  private async generateResponse(session: TalkModeSession, userText: string): Promise<string> {
    try {
      const response = await this.runner.request(userText)
      return response.content
    } catch (error) {
      console.error("Error generating response:", error)
      throw error
    }
  }

  /**
   * Stream TTS audio back to client
   */
  private async streamTTS(session: TalkModeSession, text: string): Promise<void> {
    session.state = TalkModeState.SPEAKING

    // Create abort controller for this TTS operation
    const abortController = new AbortController()
    session.ttsAbortController = abortController

    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.SPEAKING,
    })

    let wasInterrupted = false

    try {
      if (!this.ttsManager) {
        throw new Error("TTS not available")
      }

      // Synthesize speech (passes abort signal for cancellation)
      const result = await this.ttsManager.speak(text, abortController.signal)

      // If aborted during/after synthesis, don't send audio
      if (abortController.signal.aborted) {
        wasInterrupted = true
        return
      }

      // Convert to base64 and send
      const audioBase64 = result.audio.toString("base64")

      this.sendMessage(session, {
        type: "audio",
        audio: audioBase64,
        metadata: {
          contentType: result.contentType,
          extension: result.extension,
          fromCache: result.fromCache,
        },
      })

      // Wait a moment to simulate streaming
      // In a real implementation, you would chunk the audio
      await new Promise((resolve) => setTimeout(resolve, 100))

    } catch (error) {
      if (error instanceof Error && (error.name === "AbortError" || error.message.includes("aborted"))) {
        wasInterrupted = true
        console.log(`[TalkMode] TTS synthesis cancelled by interruption in session ${session.id}`)
      } else {
        console.error("TTS error:", error)
        this.sendMessage(session, {
          type: "error",
          error: error instanceof Error ? error.message : "TTS error",
        })
      }
    } finally {
      session.ttsAbortController = null

      if (wasInterrupted || session.isInterrupted) {
        // Interrupted — return to LISTENING immediately so user speech is processed right away
        session.isInterrupted = false
        session.currentTurn++
        session.vad.clearSegments()
        session.state = TalkModeState.LISTENING
        this.sendMessage(session, {
          type: "state",
          state: TalkModeState.LISTENING,
        })
        console.log(`[TalkMode] Interruption handled — resumed LISTENING in session ${session.id}`)
      } else {
        // Normal completion: move to next turn
        session.currentTurn++
        session.vad.clearSegments()
        session.state = TalkModeState.LISTENING
        this.sendMessage(session, {
          type: "state",
          state: TalkModeState.LISTENING,
        })
      }
    }
  }

  /**
   * Interrupt current operation (cancels TTS, clears audio buffer, returns to listening)
   */
  private interrupt(session: TalkModeSession): void {
    if (session.isInterrupted) {
      return // Already handling an interruption
    }

    session.isInterrupted = true

    // Cancel ongoing TTS synthesis
    if (session.ttsAbortController) {
      session.ttsAbortController.abort()
      session.ttsAbortController = null
    }

    // Tell client to immediately clear its audio playback buffer
    this.sendMessage(session, {
      type: "clear_audio",
    })

    // Signal the interrupted state briefly
    this.sendMessage(session, {
      type: "interrupted",
      metadata: { timestamp: Date.now() },
    })

    console.log(`[TalkMode] Interruption triggered in session ${session.id} (state: ${session.state})`)
  }

  /**
   * Handle direct text input (for testing)
   */
  private async handleText(session: TalkModeSession, text: string): Promise<void> {
    if (session.state === TalkModeState.PROCESSING || session.state === TalkModeState.SPEAKING) {
      this.sendMessage(session, {
        type: "error",
        error: "Cannot process text while in processing/speaking state",
      })
      return
    }

    session.state = TalkModeState.PROCESSING
    this.sendMessage(session, {
      type: "state",
      state: TalkModeState.PROCESSING,
    })

    try {
      // Add to history
      session.history.push({ role: "user", content: text })

      // Generate response
      const response = await this.generateResponse(session, text)

      // Send reply
      this.sendMessage(session, {
        type: "reply",
        text: response,
      })

      // Add to history
      session.history.push({ role: "assistant", content: response })

      // Stream TTS if available
      if (this.ttsManager?.isEnabled()) {
        await this.streamTTS(session, response)
      } else {
        session.state = TalkModeState.IDLE
        this.sendMessage(session, {
          type: "state",
          state: TalkModeState.IDLE,
        })
      }
    } catch (error) {
      console.error("Error handling text:", error)
      session.state = TalkModeState.IDLE
      this.sendMessage(session, {
        type: "error",
        error: error instanceof Error ? error.message : "Text processing error",
      })
    }
  }

  /**
   * Update session configuration
   */
  private updateConfig(session: TalkModeSession, config: Partial<TalkModeConfig>): void {
    session.config = { ...session.config, ...config }

    // Update VAD if sensitivity changed
    if (config.vadSensitivity !== undefined) {
      session.vad = createVAD({
        energyThreshold: config.vadSensitivity,
        silenceThresholdMs: config.silenceThresholdMs,
        speechThresholdMs: config.speechThresholdMs,
      })
    }

    this.sendMessage(session, {
      type: "state",
      state: session.state,
      metadata: { config: session.config },
    })
  }

  /**
   * Send a message to the client
   */
  private sendMessage(session: TalkModeSession, message: WSResponse): void {
    try {
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(JSON.stringify(message))
      }
    } catch (error) {
      console.error(`Error sending message to session ${session.id}:`, error)
    }
  }

  /**
   * End a talk mode session
   */
  private endSession(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.vad.destroy()
      session.ws.close()
      this.sessions.delete(sessionId)
      console.log(`Talk mode session ended: ${sessionId}`)
    }
  }

  /**
   * Get active session count
   */
  getSessionCount(): number {
    return this.sessions.size
  }

  /**
   * Get session by ID
   */
  getSession(sessionId: string): TalkModeSession | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * Cleanup all sessions
   */
  destroy(): void {
    for (const [sessionId] of this.sessions) {
      this.endSession(sessionId)
    }
  }
}

/**
 * Create a talk mode manager
 */
export function createTalkModeManager(
  runner: OpenClawdRunner,
  ttsManager: TTSManager | null,
  config?: Partial<TalkModeConfig>
): TalkModeManager {
  return new TalkModeManager(runner, ttsManager, config)
}
