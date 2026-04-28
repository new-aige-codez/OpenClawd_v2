// ─── OpenClawd: ElevenLabs TTS Provider ──────────────────────────────────────────
// Text-to-Speech using ElevenLabs API for premium voice synthesis.

import type { TTSProvider } from "./index.js";
import type { ElevenLabsTTSConfig } from "../config.js";

const ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech";

/** Content type mapping for ElevenLabs formats */
const FORMAT_CONTENT_TYPES: Record<string, { contentType: string; extension: string }> = {
  mp3: { contentType: "audio/mpeg", extension: "mp3" },
  pcm: { contentType: "audio/pcm", extension: "pcm" },
  ulaw: { contentType: "audio/basic", extension: "ulaw" },
  alaw: { contentType: "audio/basic", extension: "alaw" },
};

/** ElevenLabs TTS Provider implementation */
export class ElevenLabsTTSProvider implements TTSProvider {
  readonly name = "elevenlabs";
  private apiKey: string;
  private voiceId: string;
  private modelId: string;
  private format: string;

  constructor(config: ElevenLabsTTSConfig) {
    this.apiKey = config.apiKey;
    this.voiceId = config.voiceId;
    this.modelId = config.modelId || "eleven_monolingual_v1";
    this.format = config.format || "mp3";
  }

  async speak(text: string, signal?: AbortSignal): Promise<{ audio: Buffer; contentType: string; extension: string }> {
    if (!this.apiKey) {
      throw new Error("ElevenLabs API key is required for TTS");
    }

    if (!this.voiceId) {
      throw new Error("ElevenLabs voiceId is required for TTS");
    }

    const url = `${ELEVENLABS_TTS_URL}/${this.voiceId}`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: this.modelId,
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
        },
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`ElevenLabs TTS API error: ${response.status} - ${errorText}`);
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
    if (!this.apiKey || !this.voiceId) {
      return false;
    }

    // Try to get user info to validate API key
    try {
      const response = await fetch("https://api.elevenlabs.io/v1/user", {
        method: "GET",
        headers: {
          "xi-api-key": this.apiKey,
        },
      });

      return response.ok;
    } catch {
      return false;
    }
  }
}
