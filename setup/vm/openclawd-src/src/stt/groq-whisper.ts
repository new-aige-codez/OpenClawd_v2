// ─── Groq Whisper STT Provider ───────────────────────────────────────────────
// Uses Groq's ultra-fast Whisper API for speech-to-text transcription.
// Endpoint: https://api.groq.com/openai/v1/audio/transcriptions

import type { STTProvider, STTResult } from "./index.js";

const DEFAULT_MODEL = "whisper-large-v3-turbo";
const GROQ_API_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const TIMEOUT_MS = 30_000;

export interface GroqWhisperConfig {
  apiKey: string;
  model?: string;
  language?: string;
}

export class GroqWhisperProvider implements STTProvider {
  readonly name = "groq-whisper";
  private config: GroqWhisperConfig;

  constructor(config: GroqWhisperConfig) {
    this.config = config;
  }

  async transcribe(audio: Buffer, options?: {
    language?: string;
    format?: string;
  }): Promise<STTResult> {
    const startMs = Date.now();
    const format = options?.format ?? "wav";

    // Build multipart form data
    const boundary = `----FormBoundary${Date.now()}`;
    const parts: Buffer[] = [];

    // File part
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${format}"\r\nContent-Type: audio/${format}\r\n\r\n`
    ));
    parts.push(audio);
    parts.push(Buffer.from("\r\n"));

    // Model part
    const model = this.config.model ?? DEFAULT_MODEL;
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`
    ));

    // Language part
    const language = options?.language ?? this.config.language;
    if (language) {
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${language}\r\n`
      ));
    }

    // Response format
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n`
    ));

    parts.push(Buffer.from(`--${boundary}--\r\n`));

    const body = Buffer.concat(parts);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
        },
        body,
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        throw new Error(`Groq API HTTP ${response.status}: ${errBody.slice(0, 200)}`);
      }

      const result = (await response.json()) as { text: string; language?: string };

      return {
        text: result.text,
        language: result.language ?? language,
        durationMs: Date.now() - startMs,
        provider: this.name,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async isAvailable(): Promise<boolean> {
    return !!this.config.apiKey;
  }
}
