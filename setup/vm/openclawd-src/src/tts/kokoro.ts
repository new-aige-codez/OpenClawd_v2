// ─── Kokoro TTS Provider ─────────────────────────────────────────────────────
// Local neural TTS via Kokoro (ONNX-based). High quality, runs on-device.
// Expects kokoro binary or Python script in PATH.

import { spawn } from "child_process";
import type { TTSProvider } from "./index.js";

export interface KokoroTTSConfig {
  /** Path to kokoro executable or Python script (default: "kokoro") */
  executable?: string;
  /** Voice name (default: "af_heart") */
  voice?: string;
  /** Speech speed multiplier (default: 1.0) */
  speed?: number;
}

export class KokoroTTSProvider implements TTSProvider {
  readonly name = "kokoro";
  private config: KokoroTTSConfig;

  constructor(config: KokoroTTSConfig = {}) {
    this.config = config;
  }

  async speak(text: string, signal?: AbortSignal): Promise<{
    audio: Buffer;
    contentType: string;
    extension: string;
  }> {
    const exe = this.config.executable ?? "kokoro";
    const voice = this.config.voice ?? "af_heart";
    const speed = String(this.config.speed ?? 1.0);

    return new Promise((resolve, reject) => {
      const proc = spawn(exe, [
        "--voice", voice,
        "--speed", speed,
        "--format", "wav",
        "--text", text,
      ], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      });

      if (signal) {
        signal.addEventListener("abort", () => proc.kill(), { once: true });
      }

      const chunks: Buffer[] = [];
      proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));

      let stderr = "";
      proc.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

      proc.on("close", (code) => {
        if (code === 0) {
          resolve({
            audio: Buffer.concat(chunks),
            contentType: "audio/wav",
            extension: "wav",
          });
        } else {
          reject(new Error(`kokoro exited ${code}: ${stderr.slice(0, 200)}`));
        }
      });

      proc.on("error", (err) => reject(new Error(`kokoro spawn error: ${err.message}`)));
    });
  }

  async isAvailable(): Promise<boolean> {
    const exe = this.config.executable ?? "kokoro";
    return new Promise((resolve) => {
      const proc = spawn(exe, ["--help"], { stdio: "ignore", timeout: 5000 });
      proc.on("close", () => resolve(true));
      proc.on("error", () => resolve(false));
    });
  }
}
