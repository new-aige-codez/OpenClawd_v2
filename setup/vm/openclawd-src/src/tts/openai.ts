// ─── OpenClawd: OpenAI TTS Provider ─────────────────────────────────────────────
// Text-to-Speech using OpenAI's TTS API (tts-1, tts-1-hd).

import type { TTSProvider } from "./index.js";
import type { OpenAITTSConfig } from "../config.js";

const OPENAI_TTS_URL = "https://api.openai.com/v1/audio/speech";

/** Content type mapping for OpenAI formats */
const FORMAT_CONTENT_TYPES: Record<string, { contentType: string; extension: string }> = {
  mp3: { contentType: "audio/mpeg", extension: "mp3" },
  opus: { contentType: "audio/opus", extension: "opus" },
  aac: { contentType: "audio/aac", extension: "aac" },
  flac: { contentType: "audio/flac", extension: "flac" },
};

/** OpenAI TTS Provider implementation */
export class OpenAITTSProvider implements TTSProvider {
  readonly name = "openai";
  private apiKey: string;
  private voice: string;
  private model: string;
  private format: string;

  constructor(apiKey: string, config?: OpenAITTSConfig) {
    this.apiKey = apiKey;
    this.voice = config?.voice || "alloy";
    this.model = config?.model || "tts-1";
    this.format = config?.format || "mp3";
  }

  async speak(text: string, signal?: AbortSignal): Promise<{ audio: Buffer; contentType: string; extension: string }> {
    if (!this.apiKey) {
      throw new Error("OpenAI API key is required for TTS");
    }

    const response = await fetch(OPENAI_TTS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        input: text,
        voice: this.voice,
        response_format: this.format,
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`OpenAI TTS API error: ${response.status} - ${errorText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const audio = Buffer.from(arrayBuffer);

    const formatInfo = FORMAT_CONTENT_TYPES[this.format] || FORMAT_CONTENT_TYPES.mp3;

    return {
      audio,
      contentType: formatInfo.contentType,
      extension: formatInfo.extension,
    };
  }

  async isAvailable(): Promise<boolean> {
    if (!this.apiKey) {
      return false;
    }

    // Try a minimal request to check availability
    try {
      const response = await fetch(OPENAI_TTS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          input: "test",
          voice: this.voice,
          response_format: this.format,
        }),
      });

      // Consider available if we get any response (even rate limited)
      return response.status !== 401 && response.status !== 403;
    } catch {
      return false;
    }
  }
}
