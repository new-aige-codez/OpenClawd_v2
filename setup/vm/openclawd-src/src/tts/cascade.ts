// ─── ClaudeClaw OS: TTS Cascade ──────────────────────────────────────────────
// Automatic failover across TTS providers in priority order.
// Default cascade: ElevenLabs -> OpenAI -> Kokoro -> Piper -> macOS say

import type { TTSProvider } from "./index.js";
import { ElevenLabsTTSProvider } from "./elevenlabs.js";
import { OpenAITTSProvider } from "./openai.js";
import { PiperTTSProvider } from "./piper.js";
import { KokoroTTSProvider, type KokoroTTSConfig } from "./kokoro.js";
import { MacOSSayProvider, type MacOSSayConfig } from "./macos-say.js";

// ─── Configuration ───────────────────────────────────────────────────────────

export type CascadeTTSProviderType = "elevenlabs" | "openai" | "kokoro" | "piper" | "macos-say";

export interface TTSCascadeConfig {
  enabled: boolean;
  /** Provider priority order (first available wins) */
  providers: CascadeTTSProviderType[];
  /** ElevenLabs config */
  elevenlabs?: {
    apiKey: string;
    voiceId: string;
    modelId?: string;
  };
  /** OpenAI TTS config */
  openai?: {
    apiKey: string;
    voice?: string;
    model?: string;
  };
  /** Kokoro local TTS config */
  kokoro?: KokoroTTSConfig;
  /** Piper local TTS config */
  piper?: {
    executable?: string;
    modelPath: string;
    noiseScale?: number;
    lengthScale?: number;
  };
  /** macOS say config */
  macosSay?: MacOSSayConfig;
}

// ─── Cascade Manager ─────────────────────────────────────────────────────────

export class TTSCascade {
  private providers: TTSProvider[] = [];
  private config: TTSCascadeConfig;
  private lastUsedProvider: string | null = null;

  constructor(config: TTSCascadeConfig) {
    this.config = config;
  }

  /** Initialize providers in cascade order */
  async initialize(): Promise<void> {
    for (const type of this.config.providers) {
      const provider = this.createProvider(type);
      if (provider) {
        this.providers.push(provider);
      }
    }

    // Check availability and log
    const available: string[] = [];
    for (const p of this.providers) {
      if (await p.isAvailable()) {
        available.push(p.name);
      }
    }

    console.log(`[tts-cascade] ${this.providers.length} provider(s) configured, ${available.length} available: ${available.join(" -> ") || "none"}`);
  }

  private createProvider(type: CascadeTTSProviderType): TTSProvider | null {
    switch (type) {
      case "elevenlabs":
        if (!this.config.elevenlabs?.apiKey) return null;
        return new ElevenLabsTTSProvider(this.config.elevenlabs);

      case "openai":
        if (!this.config.openai?.apiKey) return null;
        return new OpenAITTSProvider(this.config.openai.apiKey, {
          voice: this.config.openai.voice as any,
          model: this.config.openai.model as any,
        });

      case "kokoro":
        return new KokoroTTSProvider(this.config.kokoro);

      case "piper":
        if (!this.config.piper?.modelPath) return null;
        return new PiperTTSProvider(this.config.piper);

      case "macos-say":
        return new MacOSSayProvider(this.config.macosSay);

      default:
        return null;
    }
  }

  /**
   * Synthesize speech using the cascade — tries each provider in order,
   * falls back to the next on failure.
   */
  async speak(text: string, signal?: AbortSignal): Promise<{
    audio: Buffer;
    contentType: string;
    extension: string;
    provider: string;
  }> {
    if (this.providers.length === 0) {
      throw new Error("No TTS providers configured");
    }

    let lastError: Error | null = null;

    for (const provider of this.providers) {
      try {
        const available = await provider.isAvailable();
        if (!available) {
          console.warn(`[tts-cascade] ${provider.name} unavailable, trying next`);
          continue;
        }

        const result = await provider.speak(text, signal);
        this.lastUsedProvider = provider.name;
        return { ...result, provider: provider.name };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        console.warn(`[tts-cascade] ${provider.name} failed: ${lastError.message}, trying next`);
      }
    }

    throw lastError ?? new Error("All TTS providers failed");
  }

  /** Get the last successfully used provider */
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

let defaultCascade: TTSCascade | null = null;

export function createTTSCascade(config: TTSCascadeConfig): TTSCascade {
  return new TTSCascade(config);
}

export function getTTSCascade(): TTSCascade | null {
  return defaultCascade;
}

export function initTTSCascade(config: TTSCascadeConfig): TTSCascade {
  defaultCascade = new TTSCascade(config);
  return defaultCascade;
}
