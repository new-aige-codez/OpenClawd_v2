// ─── PiClawd: Groq Whisper STT (remote-only, Pi-appropriate) ─────────────────
// Transcribes audio buffers via Groq's Whisper API.
// No local model — just an HTTP call, zero Pi CPU cost.

const GROQ_API_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const DEFAULT_MODEL = "whisper-large-v3-turbo";
const TIMEOUT_MS = 30_000;

export interface STTResult {
  text: string;
  language?: string;
  durationMs: number;
  provider: "groq-whisper";
}

let groqApiKey: string | null = null;

export function initSTT(apiKey: string): void {
  groqApiKey = apiKey;
}

export function isSTTAvailable(): boolean {
  return !!groqApiKey;
}

export async function transcribe(
  audio: Buffer,
  format = "ogg",
  language?: string
): Promise<STTResult> {
  if (!groqApiKey) throw new Error("Groq API key not configured");

  const startMs = Date.now();
  const boundary = `----FormBoundary${Date.now()}`;
  const parts: Buffer[] = [];

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${format}"\r\nContent-Type: audio/${format}\r\n\r\n`
  ));
  parts.push(audio);
  parts.push(Buffer.from("\r\n"));

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${DEFAULT_MODEL}\r\n`
  ));

  if (language) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${language}\r\n`
    ));
  }

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n`
  ));
  parts.push(Buffer.from(`--${boundary}--\r\n`));

  const body = Buffer.concat(parts);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${groqApiKey}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Groq STT HTTP ${res.status}: ${errBody.slice(0, 200)}`);
    }

    const data = (await res.json()) as { text: string; language?: string };
    return {
      text: data.text,
      language: data.language,
      durationMs: Date.now() - startMs,
      provider: "groq-whisper",
    };
  } finally {
    clearTimeout(timer);
  }
}
