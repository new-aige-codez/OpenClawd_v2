// ─── OpenClawd: Text-to-Speech Module ───────────────────────────────────────────
// Provides TTS capability through multiple providers (OpenAI, ElevenLabs, Piper).

import { mkdir, readFile, writeFile, access } from "fs/promises";
import { createHash } from "crypto";
import { join } from "path";
import type { TTSConfig, TTSProviderType } from "../config.js";
import { OpenAITTSProvider } from "./openai.js";
import { ElevenLabsTTSProvider } from "./elevenlabs.js";
import { PiperTTSProvider } from "./piper.js";

/** Result from TTS synthesis */
export interface TTSSynthesisResult {
  /** Audio data as Buffer */
  audio: Buffer;
  /** Content type (e.g., "audio/mpeg") */
  contentType: string;
  /** File extension (e.g., "mp3") */
  extension: string;
  /** Cache key used for storage */
  cacheKey: string;
  /** Whether the result was from cache */
  fromCache: boolean;
}

/** Abstract TTS Provider interface */
export interface TTSProvider {
  /** Provider name */
  readonly name: string;

  /** Synthesize text to audio
   * @param text Text to synthesize
   * @param signal Optional AbortSignal to cancel synthesis
   * @returns Audio buffer and metadata
   */
  speak(text: string, signal?: AbortSignal): Promise<{ audio: Buffer; contentType: string; extension: string }>;

  /** Check if the provider is available and configured correctly */
  isAvailable(): Promise<boolean>;
}

/** TTS Manager - handles provider selection, caching, and synthesis */
export class TTSManager {
  private config: TTSConfig;
  private mainApiKey?: string;
  private provider: TTSProvider | null = null;
  private cacheDir: string;

  constructor(config: TTSConfig, mainApiKey?: string, basePath?: string) {
    this.config = config;
    this.mainApiKey = mainApiKey;
    this.cacheDir = config.cacheDir || join(basePath || process.cwd(), ".claude", "claudeclaw", "tts");
  }

  /** Initialize the TTS manager (creates cache dir and provider) */
  async initialize(): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    // Ensure cache directory exists
    try {
      await mkdir(this.cacheDir, { recursive: true });
    } catch (error) {
      // Directory might already exist
    }

    // Create provider instance
    this.provider = this.createProvider();
  }

  /** Create the appropriate provider based on config */
  private createProvider(): TTSProvider | null {
    switch (this.config.provider) {
      case "openai":
        return new OpenAITTSProvider(
          this.config.openai?.apiKey || this.mainApiKey || "",
          this.config.openai
        );
      case "elevenlabs":
        if (!this.config.elevenlabs) return null;
        return new ElevenLabsTTSProvider(this.config.elevenlabs);
      case "piper":
        if (!this.config.piper) return null;
        return new PiperTTSProvider(this.config.piper);
      default:
        return null;
    }
  }

  /** Check if TTS is enabled and available */
  isEnabled(): boolean {
    return this.config.enabled && this.provider !== null;
  }

  /** Get the current provider name */
  getProviderName(): string | null {
    return this.provider?.name || null;
  }

  /** Check if the provider is available */
  async isAvailable(): Promise<boolean> {
    if (!this.provider) return false;
    return this.provider.isAvailable();
  }

  /** Generate a cache key for text */
  private getCacheKey(text: string, provider: string): string {
    const hash = createHash("sha256")
      .update(provider)
      .update(":")
      .update(text)
      .digest("hex")
      .slice(0, 32);
    return hash;
  }

  /** Get cached audio if available */
  private async getCached(cacheKey: string, extension: string): Promise<Buffer | null> {
    const cachePath = join(this.cacheDir, `${cacheKey}.${extension}`);
    try {
      await access(cachePath);
      return await readFile(cachePath);
    } catch {
      return null;
    }
  }

  /** Save audio to cache */
  private async setCached(cacheKey: string, extension: string, audio: Buffer): Promise<void> {
    const cachePath = join(this.cacheDir, `${cacheKey}.${extension}`);
    await writeFile(cachePath, audio);
  }

  /** Synthesize text to speech
   * @param text Text to synthesize
   * @param signal Optional AbortSignal to cancel synthesis
   * @returns Synthesis result with audio data and metadata
   */
  async speak(text: string, signal?: AbortSignal): Promise<TTSSynthesisResult> {
    if (!this.provider) {
      throw new Error("TTS is not enabled or provider not available");
    }

    if (signal?.aborted) {
      throw new DOMException("TTS synthesis aborted", "AbortError");
    }

    // Truncate text if needed
    const maxLength = this.config.maxTextLength || 4000;
    const truncatedText = text.length > maxLength ? text.slice(0, maxLength) + "..." : text;

    // Check cache first
    const cacheKey = this.getCacheKey(truncatedText, this.provider.name);
    const providerResult = await this.provider.speak(truncatedText, signal);

    const cached = await this.getCached(cacheKey, providerResult.extension);
    if (cached) {
      return {
        audio: cached,
        contentType: providerResult.contentType,
        extension: providerResult.extension,
        cacheKey,
        fromCache: true,
      };
    }

    // Synthesize new audio
    const audio = providerResult.audio;

    // Cache the result
    await this.setCached(cacheKey, providerResult.extension, audio);

    return {
      audio,
      contentType: providerResult.contentType,
      extension: providerResult.extension,
      cacheKey,
      fromCache: false,
    };
  }

  /** Get the cache file path for a cache key */
  getCachePath(cacheKey: string, extension: string): string {
    return join(this.cacheDir, `${cacheKey}.${extension}`);
  }
}

/** Create a TTS manager instance */
export function createTTSManager(
  config: TTSConfig,
  mainApiKey?: string,
  basePath?: string
): TTSManager {
  return new TTSManager(config, mainApiKey, basePath);
}

/** Re-export provider implementations */
export { OpenAITTSProvider } from "./openai.js";
export { ElevenLabsTTSProvider } from "./elevenlabs.js";
export { PiperTTSProvider } from "./piper.js";
