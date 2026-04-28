// ─── whisper-cpp STT Provider ────────────────────────────────────────────────
// Local fallback STT using the whisper.cpp binary.
// Runs entirely on-device — no API key needed, works offline.

import { spawn } from "child_process";
import { writeFile, unlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { existsSync } from "fs";
import type { STTProvider, STTResult } from "./index.js";

const DEFAULT_EXECUTABLE = "whisper-cpp";
const DEFAULT_THREADS = 4;
const TIMEOUT_MS = 60_000; // whisper-cpp can be slow on Pi

export interface WhisperCppConfig {
  executable?: string;
  modelPath: string;
  language?: string;
  threads?: number;
}

export class WhisperCppProvider implements STTProvider {
  readonly name = "whisper-cpp";
  private config: WhisperCppConfig;

  constructor(config: WhisperCppConfig) {
    this.config = config;
  }

  async transcribe(audio: Buffer, options?: {
    language?: string;
    format?: string;
  }): Promise<STTResult> {
    const startMs = Date.now();

    // Write audio to temp file (whisper-cpp reads from file)
    const tempPath = join(tmpdir(), `whisper_${Date.now()}.wav`);
    await writeFile(tempPath, audio);

    try {
      const text = await this.runWhisper(tempPath, options?.language);
      return {
        text: text.trim(),
        language: options?.language ?? this.config.language,
        durationMs: Date.now() - startMs,
        provider: this.name,
      };
    } finally {
      // Clean up temp file
      await unlink(tempPath).catch(() => {});
    }
  }

  private runWhisper(audioPath: string, language?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const exe = this.config.executable ?? DEFAULT_EXECUTABLE;
      const args = [
        "-m", this.config.modelPath,
        "-f", audioPath,
        "-t", String(this.config.threads ?? DEFAULT_THREADS),
        "--no-timestamps",
        "-otxt",
      ];

      const lang = language ?? this.config.language;
      if (lang) {
        args.push("-l", lang);
      }

      const proc = spawn(exe, args, {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: TIMEOUT_MS,
      });

      let stdout = "";
      let stderr = "";

      proc.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });

      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      proc.on("close", (code) => {
        if (code === 0) {
          resolve(stdout);
        } else {
          reject(new Error(`whisper-cpp exited ${code}: ${stderr.slice(0, 200)}`));
        }
      });

      proc.on("error", (err) => {
        reject(new Error(`whisper-cpp spawn error: ${err.message}`));
      });
    });
  }

  async isAvailable(): Promise<boolean> {
    // Check model file exists
    if (!existsSync(this.config.modelPath)) {
      return false;
    }

    // Try running whisper-cpp --help to verify binary is installed
    return new Promise((resolve) => {
      const exe = this.config.executable ?? DEFAULT_EXECUTABLE;
      const proc = spawn(exe, ["--help"], {
        stdio: "ignore",
        timeout: 5000,
      });

      proc.on("close", () => resolve(true));
      proc.on("error", () => resolve(false));
    });
  }
}
