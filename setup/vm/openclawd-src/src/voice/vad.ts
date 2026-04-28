// ─── OpenClawd: Voice Activity Detection (VAD) ───────────────────────────────────────────
// Energy-based VAD for speech detection

import type { TTSConfig } from "../config.js";

/** Audio format for VAD processing */
export interface VADConfig {
  /** Sample rate (Hz) */
  sampleRate: number;
  /** Frame size in samples */
  frameSize: number;
  /** Energy threshold for speech detection (0-1) */
  energyThreshold: number;
  /** Minimum silence duration to consider speech ended (ms) */
  silenceThresholdMs: number;
  /** Minimum speech duration to consider speech started (ms) */
  speechThresholdMs: number;
  /** Smoothing factor for energy calculation (0-1) */
  smoothingFactor: number;
}

/** VAD detection result */
export interface VADResult {
  /** Whether speech is detected in current frame */
  isSpeech: boolean;
  /** Energy level (0-1) */
  energy: number;
  /** Frame index in the audio stream */
  frameIndex: number;
  /** Timestamp in milliseconds */
  timestamp: number;
}

/** Speech segment detected by VAD */
export interface SpeechSegment {
  /** Audio data (16-bit PCM) */
  audio: Int16Array;
  /** Start time in milliseconds */
  startTime: number;
  /** End time in milliseconds */
  endTime: number;
  /** Duration in milliseconds */
  duration: number;
}

/** Default VAD configuration */
export const DEFAULT_VAD_CONFIG: VADConfig = {
  sampleRate: 16000,
  frameSize: 480, // 30ms at 16kHz
  energyThreshold: 0.01,
  silenceThresholdMs: 500,
  speechThresholdMs: 150,
  smoothingFactor: 0.3,
};

/**
 * Energy-based Voice Activity Detector
 * This is a lightweight VAD implementation that uses energy thresholds
 * to detect speech activity without heavy ML models.
 */
export class VoiceActivityDetector {
  private config: VADConfig
  private audioBuffer: Int16Array[] = []
  private totalSamples: number = 0
  private frameIndex: number = 0
  private speechStartTime: number | null = null
  private lastSpeechTime: number = 0
  private lastEnergy: number = 0
  private currentSegment: SpeechSegment | null = null
  private speechSegments: SpeechSegment[] = []
  private lastSpeechEndTime: number = 0

  constructor(config: Partial<VADConfig> = {}) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config }
  }

  /**
   * Check if VAD is initialized
   */
  isInitialized(): boolean {
    return true
  }

  /**
   * Process an audio chunk (16-bit PCM)
   * @returns VAD result
   */
  async process(audioChunk: Int16Array): Promise<VADResult> {
    // Ensure frame size compatibility
    const expectedSamples = this.config.frameSize
    if (audioChunk.length !== expectedSamples) {
      // Resample or pad if needed
      const paddedChunk = new Int16Array(expectedSamples)
      paddedChunk.set(audioChunk.slice(0, expectedSamples))
      audioChunk = paddedChunk
    }

    // Add to buffer
    this.audioBuffer.push(audioChunk)
    this.totalSamples += audioChunk.length

    // Calculate audio energy ( RMS)
    let sumSquares = 0
    for (let i = 0; i < audioChunk.length; i++) {
      sumSquares += audioChunk[i] * audioChunk[i]
    }
    const rawEnergy = Math.sqrt(sumSquares / audioChunk.length)

    // Normalize to 0-1 range based on 16-bit max
    const normalizedEnergy = rawEnergy / 32768

    // Apply smoothing
    const energy =
      this.lastEnergy * this.config.smoothingFactor +
      normalizedEnergy * (1 - this.config.smoothingFactor)
    this.lastEnergy = energy

    const timestamp = Date.now()
    const isSpeech = energy > this.config.energyThreshold

    // Track speech timing
    if (isSpeech) {
      this.lastSpeechTime = timestamp
      if (this.speechStartTime === null) {
        this.speechStartTime = timestamp
      }
    }

    // Update frame index
    this.frameIndex++

    return {
      isSpeech,
      energy,
      frameIndex: this.frameIndex - 1,
      timestamp,
    }
  }

  /**
   * Process complete audio buffer and detect speech segments
   */
  async processBuffer(): Promise<SpeechSegment[]> {
    const segments: SpeechSegment[] = []
    let currentSegment: SpeechSegment | null = null

    // Process all buffered chunks
    for (let i = 0; i < this.audioBuffer.length; i++) {
      const chunk = this.audioBuffer[i]
      const result = await this.process(chunk)

      if (result.isSpeech) {
        const timestamp = Date.now()
        this.lastSpeechTime = timestamp

        if (!currentSegment) {
          // Start new segment
          currentSegment = {
            audio: new Int16Array(chunk),
            startTime: timestamp,
            endTime: timestamp,
            duration: 0,
          }
        } else {
          // Extend existing segment
          const mergedAudio = new Int16Array(
            currentSegment.audio.length + chunk.length
          )
          mergedAudio.set(currentSegment.audio)
          mergedAudio.set(chunk, currentSegment.audio.length)
          currentSegment.audio = mergedAudio
          currentSegment.endTime = timestamp
          currentSegment.duration = timestamp - currentSegment.startTime
        }
      } else {
        // Check if silence indicates end of speech
        if (currentSegment) {
          const silence = Date.now() - this.lastSpeechTime
          if (silence >= this.config.silenceThresholdMs) {
            // Finalize the segment
            currentSegment.endTime = this.lastSpeechTime
            currentSegment.duration =
              currentSegment.endTime - currentSegment.startTime
            segments.push(currentSegment)
            currentSegment = null
            this.speechStartTime = null
          }
        }
      }
    }

    // Don't forget the segment in progress
    if (currentSegment && currentSegment.duration >= this.config.speechThresholdMs) {
      currentSegment.endTime = this.lastSpeechTime
      currentSegment.duration =
        currentSegment.endTime - currentSegment.startTime
      segments.push(currentSegment)
    }

    // Reset buffer
    this.audioBuffer = []
    this.totalSamples = 0

    return segments
  }

  /**
   * Get current speech segment (ongoing)
   */
  getCurrentSegment(): SpeechSegment | null {
    return this.currentSegment
  }

  /**
   * Get all completed speech segments
   */
  getSegments(): SpeechSegment[] {
    return [...this.speechSegments]
  }

  /**
   * Clear all segments
   */
  clearSegments(): void {
    this.speechSegments = []
    this.currentSegment = null
    this.speechStartTime = null
    this.audioBuffer = []
    this.totalSamples = 0
  }

  /**
   * Check if currently in speech
   */
  isInSpeech(): boolean {
    return (
      this.speechStartTime !== null &&
      Date.now() - this.lastSpeechTime < this.config.silenceThresholdMs
    )
  }

  /**
   * Get time since last speech ended
   */
  getSilenceDuration(): number {
    if (this.speechStartTime === null) {
      return 0
    }
    return Date.now() - this.lastSpeechTime
  }

  /**
   * Get speech duration if currently speaking
   */
  getSpeechDuration(): number {
    if (this.speechStartTime === null) {
      return 0
    }
    return Date.now() - this.speechStartTime
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    this.audioBuffer = []
    this.speechSegments = []
    this.currentSegment = null
  }
}

/**
 * Factory function to create a VAD instance
 */
export function createVAD(config?: Partial<VADConfig>): VoiceActivityDetector {
  return new VoiceActivityDetector(config)
}
