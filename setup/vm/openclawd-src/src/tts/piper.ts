// ─── OpenClawd: Piper TTS Provider ──────────────────────────────────────────────
// Local Text-to-Speech using Piper (https://github.com/rhasspy/piper).

import { spawn } from "child_process";
import { access } from "fs/promises";
import type { TTSProvider } from "./index.js";
import type { PiperTTSConfig } from "../config.js";

/** Piper TTS Provider implementation */
export class PiperTTSProvider implements TTSProvider {
  readonly name = "piper";
  private executable: string;
  private modelPath: string;
  private noiseScale: number;
  private lengthScale: number;

  constructor(config: PiperTTSConfig) {
    this.executable = config.executable || "piper";
    this.modelPath = config.modelPath;
    this.noiseScale = config.noiseScale ?? 0.667;
    this.lengthScale = config.lengthScale ?? 1.0;
  }

  async speak(text: string, signal?: AbortSignal): Promise<{ audio: Buffer; contentType: string; extension: string }> {
    // Verify model exists
    try {
      await access(this.modelPath);
    } catch {
      throw new Error(`Piper model not found at: ${this.modelPath}`);
    }

    if (signal?.aborted) {
      throw new DOMException("Piper TTS aborted", "AbortError");
    }

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];

      // Spawn piper process
      // piper --model <model.onnx> --output-raw < text
      // Note: Piper outputs WAV by default when using --output_file -
      // We use output-raw and create WAV header manually, or use WAV output
      const args = [
        "--model", this.modelPath,
        "--noise-scale", String(this.noiseScale),
        "--length-scale", String(this.lengthScale),
        "--output-raw",
      ];

      const piper = spawn(this.executable, args, {
        stdio: ["pipe", "pipe", "pipe"],
      });

      // Handle abort signal by killing the process
      const onAbort = (): void => {
        piper.kill("SIGTERM");
        reject(new DOMException("Piper TTS aborted", "AbortError"));
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      // Handle process errors
      piper.on("error", (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(new Error(`Failed to spawn piper: ${err.message}`));
      });

      // Collect stdout (raw PCM audio)
      piper.stdout.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });

      // Collect stderr for debugging
      let stderr = "";
      piper.stderr.on("data", (data: Buffer) => {
        stderr += data.toString();
      });

      // Handle process completion
      piper.on("close", (code) => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) {
          return; // Already rejected via onAbort
        }
        if (code !== 0) {
          reject(new Error(`Piper exited with code ${code}: ${stderr}`));
          return;
        }

        // Concatenate all chunks
        const rawAudio = Buffer.concat(chunks);

        // Piper outputs raw PCM (signed 16-bit LE, mono, 22050Hz by default)
        // We need to wrap it in a WAV container for browser compatibility
        const wavAudio = this.createWavHeader(rawAudio.length, 22050, 1, 16);
        const audio = Buffer.concat([wavAudio, rawAudio]);

        resolve({
          audio,
          contentType: "audio/wav",
          extension: "wav",
        });
      });

      // Write text to stdin
      piper.stdin.write(text);
      piper.stdin.end();
    });
  }

  /**
   * Create a WAV file header
   * @param dataSize Size of audio data in bytes
   * @param sampleRate Sample rate (e.g., 22050)
   * @param channels Number of channels (1 = mono, 2 = stereo)
   * @param bitsPerSample Bits per sample (usually 16)
   */
  private createWavHeader(
    dataSize: number,
    sampleRate: number,
    channels: number,
    bitsPerSample: number
  ): Buffer {
    const byteRate = (sampleRate * channels * bitsPerSample) / 8;
    const blockAlign = (channels * bitsPerSample) / 8;
    const headerSize = 44;
    const header = Buffer.alloc(headerSize);

    // RIFF chunk descriptor
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + dataSize, 4); // File size - 8
    header.write("WAVE", 8);

    // fmt sub-chunk
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
    header.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);

    // data sub-chunk
    header.write("data", 36);
    header.writeUInt32LE(dataSize, 40);

    return header;
  }

  async isAvailable(): Promise<boolean> {
    // Check if model file exists
    try {
      await access(this.modelPath);
    } catch {
      return false;
    }

    // Check if piper executable is available
    return new Promise((resolve) => {
      const piper = spawn(this.executable, ["--version"], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      piper.on("error", () => resolve(false));
      piper.on("close", (code) => resolve(code === 0));

      // Timeout after 5 seconds
      setTimeout(() => {
        piper.kill();
        resolve(false);
      }, 5000);
    });
  }
}
