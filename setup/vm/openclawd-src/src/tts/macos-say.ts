// ─── macOS `say` TTS Provider ────────────────────────────────────────────────
// Last-resort fallback using the built-in macOS `say` command.
// Zero dependencies, always available on macOS. Outputs AIFF converted to WAV.

import { spawn } from "child_process";
import { writeFile, readFile, unlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { platform } from "process";
import type { TTSProvider } from "./index.js";

export interface MacOSSayConfig {
  /** Voice name (default: system default, e.g. "Samantha") */
  voice?: string;
  /** Speech rate in words per minute (default: system default, ~175) */
  rate?: number;
}

export class MacOSSayProvider implements TTSProvider {
  readonly name = "macos-say";
  private config: MacOSSayConfig;

  constructor(config: MacOSSayConfig = {}) {
    this.config = config;
  }

  async speak(text: string, signal?: AbortSignal): Promise<{
    audio: Buffer;
    contentType: string;
    extension: string;
  }> {
    const outPath = join(tmpdir(), `say_${Date.now()}.aiff`);

    try {
      await this.runSay(text, outPath, signal);
      const audio = await readFile(outPath);

      return {
        audio,
        contentType: "audio/aiff",
        extension: "aiff",
      };
    } finally {
      await unlink(outPath).catch(() => {});
    }
  }

  private runSay(text: string, outPath: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const args = ["-o", outPath];

      if (this.config.voice) {
        args.push("-v", this.config.voice);
      }
      if (this.config.rate) {
        args.push("-r", String(this.config.rate));
      }

      // Pass text via stdin to avoid shell escaping issues
      const proc = spawn("say", args, {
        stdio: ["pipe", "ignore", "pipe"],
        timeout: 30_000,
      });

      if (signal) {
        signal.addEventListener("abort", () => proc.kill(), { once: true });
      }

      proc.stdin.write(text);
      proc.stdin.end();

      let stderr = "";
      proc.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

      proc.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`say exited ${code}: ${stderr.slice(0, 200)}`));
      });

      proc.on("error", (err) => reject(new Error(`say spawn error: ${err.message}`)));
    });
  }

  async isAvailable(): Promise<boolean> {
    // Only available on macOS
    if (platform !== "darwin") return false;

    return new Promise((resolve) => {
      const proc = spawn("say", ["--version"], { stdio: "ignore", timeout: 3000 });
      // `say --version` may not exist, but `say` itself should succeed
      proc.on("close", () => resolve(true));
      proc.on("error", () => resolve(false));
    });
  }
}
