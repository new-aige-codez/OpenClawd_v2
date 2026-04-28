// ─── ClaudeClaw OS: Speech-to-Text Provider Interface & Cascade ──────────────
// STT cascade: Groq Whisper (fast, API) -> whisper-cpp (local fallback).
// Automatic failover between providers.

import { GroqWhisperProvider } from "./groq-whisper.js";
import { WhisperCppProvider } from "./whisper-cpp.js";

// ─── Provider Interface ──────────────────────────────────────────────────────

export interface STTResult {
  text: string;
  language?: string;
  durationMs?: number;
  provider: string;
}

export interface STTProvider {
  readonly name: string;
  transcribe(audio: Buffer, options?: {
    language?: string;
    format?: string;
  }): Promise<STTResult>;
  isAvailable(): Promise<boolean>;
}

// ─── Configuration ───────────────────────────────────────────────────────────

export interface STTConfig {
  enabled: boolean;
  /** Provider priority order (first available wins) */
  providers: STTProviderType[];
  groq?: {
    apiKey: string;
    model?: string;     // default: whisper-large-v3-turbo
    language?: string;
  };
  whisperCpp?: {
    executable?: string; // default: whisper-cpp
    modelPath: string;   // path to .bin model file
    language?: string;
    threads?: number;    // CPU threads (default: 4)
  };
}

export type STTProviderType = "groq" | "whisper-cpp";

// ─── STT Cascade Manager ────────────────────────────────────────────────────

export class STTManager {
  private providers: STTProvider[] = [];
  private config: STTConfig;
  private lastUsedProvider: string | null = null;

  constructor(config: STTConfig) {
    this.config = config;
  }

  /** Initialize providers in priority order */
  async initialize(): Promise<void> {
    for (const type of this.config.providers) {
      const provider = this.createProvider(type);
      if (provider) {
        this.providers.push(provider);
      }
    }

    if (this.providers.length === 0) {
      console.warn("[stt] No STT providers configured");
    } else {
      console.log(`[stt] Initialized ${this.providers.length} provider(s): ${this.providers.map((p) => p.name).join(", ")}`);
    }
  }

  private createProvider(type: STTProviderType): STTProvider | null {
    switch (type) {
      case "groq":
        if (!this.config.groq?.apiKey) return null;
        return new GroqWhisperProvider(this.config.groq);
      case "whisper-cpp":
        if (!this.config.whisperCpp?.modelPath) return null;
        return new WhisperCppProvider(this.config.whisperCpp);
      default:
        return null;
    }
  }

  /**
   * Transcribe audio using the cascade — tries each provider in order,
   * falls back to the next on failure.
   */
  async transcribe(audio: Buffer, options?: {
    language?: string;
    format?: string;
  }): Promise<STTResult> {
    if (this.providers.length === 0) {
      throw new Error("No STT providers available");
    }

    let lastError: Error | null = null;

    for (const provider of this.providers) {
      try {
        const available = await provider.isAvailable();
        if (!available) {
          console.warn(`[stt] ${provider.name} unavailable, trying next`);
          continue;
        }

        const result = await provider.transcribe(audio, options);
        this.lastUsedProvider = provider.name;
        return result;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        console.warn(`[stt] ${provider.name} failed: ${lastError.message}, trying next`);
      }
    }

    throw lastError ?? new Error("All STT providers failed");
  }

  /** Get the name of the last successfully used provider */
  getLastProvider(): string | null {
    return this.lastUsedProvider;
  }

  /** Get provider names in cascade order */
  getProviderNames(): string[] {
    return this.providers.map((p) => p.name);
  }

  /** Check if any provider is available */
  async isAvailable(): Promise<boolean> {
    for (const provider of this.providers) {
      if (await provider.isAvailable()) return true;
    }
    return false;
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultSTTManager: STTManager | null = null;

export function createSTTManager(config: STTConfig): STTManager {
  return new STTManager(config);
}

export function getSTTManager(): STTManager | null {
  return defaultSTTManager;
}

export function initSTTManager(config: STTConfig): STTManager {
  defaultSTTManager = new STTManager(config);
  return defaultSTTManager;
}

export { GroqWhisperProvider } from "./groq-whisper.js";
export { WhisperCppProvider } from "./whisper-cpp.js";
