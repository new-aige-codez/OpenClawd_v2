// ─── Provider Registry ────────────────────────────────────────────────────────
// Central factory for LLMProvider instances. Reads PROVIDER_PRIORITY to
// determine the ordered chain; respects DEPLOYMENT_MODE=airgapped to suppress
// all cloud providers. Exposes a singleton accessible system-wide.
//
// Provider IDs (used in PROVIDER_PRIORITY):
//   anthropic-oauth  — Claude Code OAuth CLI (default, flat-rate Pro)
//   anthropic-api    — Anthropic API via ANTHROPIC_API_KEY
//   ollama           — Local Ollama server
//   gemini           — Google Gemini via GEMINI_API_KEY
//   glm              — Z.AI GLM via GLM_API_KEY

import type { LLMProvider, ChatMessage, ChatOptions, ChatResult, StreamCallback } from "../types.js";
import { flags } from "../feature-flags.js";
import { AnthropicOAuthProvider } from "./anthropic-oauth.js";
import { AnthropicApiProvider } from "./anthropic-api.js";
import { OllamaProvider } from "./ollama.js";
import { GeminiProvider } from "./gemini-provider.js";
import { GlmProvider } from "./glm-provider.js";
import { getRateLimitCoordinator, RateLimitCoordinator } from "./rate-limits.js";

export type ProviderId = "anthropic-oauth" | "anthropic-api" | "ollama" | "gemini" | "glm";

const CLOUD_PROVIDERS: Set<ProviderId> = new Set(["anthropic-oauth", "anthropic-api", "gemini", "glm"]);

const DEFAULT_PRIORITY: ProviderId[] = ["anthropic-oauth", "anthropic-api", "ollama", "gemini", "glm"];

function parsePriority(raw: string | undefined): ProviderId[] {
  if (!raw) return DEFAULT_PRIORITY;
  return raw
    .split(",")
    .map((s) => s.trim() as ProviderId)
    .filter(Boolean);
}

export class ProviderRegistry {
  private providers: Map<ProviderId, LLMProvider> = new Map();
  private chain: ProviderId[] = [];

  constructor() {
    this.rebuild();
  }

  private rebuild(): void {
    const requestedChain = parsePriority(process.env.PROVIDER_PRIORITY);
    const airgapped = flags.DEPLOYMENT_MODE === "airgapped";

    // Instantiate each requested provider (lazy — only builds what's in the chain)
    for (const id of requestedChain) {
      if (airgapped && CLOUD_PROVIDERS.has(id)) continue;
      if (!this.providers.has(id)) {
        const p = this.createProvider(id);
        if (p) this.providers.set(id, p);
      }
    }

    this.chain = requestedChain.filter(
      (id) => this.providers.has(id) && !(airgapped && CLOUD_PROVIDERS.has(id))
    );

    console.log(`[registry] Provider chain: [${this.chain.join(", ")}]${airgapped ? " (airgapped)" : ""}`);
  }

  private createProvider(id: ProviderId): LLMProvider | null {
    switch (id) {
      case "anthropic-oauth":
        return new AnthropicOAuthProvider();
      case "anthropic-api":
        return process.env.ANTHROPIC_API_KEY ? new AnthropicApiProvider() : null;
      case "ollama":
        return new OllamaProvider({
          model: process.env.OLLAMA_MODEL ?? "llama3.2",
          baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
        });
      case "gemini":
        return process.env.GEMINI_API_KEY ? new GeminiProvider() : null;
      case "glm":
        return process.env.GLM_API_KEY ? new GlmProvider() : null;
      default:
        console.warn(`[registry] Unknown provider id: ${id}`);
        return null;
    }
  }

  /** Returns the first provider in the chain that reports itself as available. */
  async getPrimaryProvider(): Promise<LLMProvider | null> {
    for (const id of this.chain) {
      const p = this.providers.get(id);
      if (!p) continue;
      try {
        if (await p.isAvailable()) return p;
      } catch {
        // provider health check failed — skip
      }
    }
    return null;
  }

  /** Returns the full ordered chain of providers (may include unavailable ones). */
  getProviderChain(): LLMProvider[] {
    return this.chain
      .map((id) => this.providers.get(id))
      .filter((p): p is LLMProvider => p !== undefined);
  }

  /** Call chat with automatic failover down the chain. Suppresses rate-limited providers. */
  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const rl = flags.CREDENTIAL_POOLS ? getRateLimitCoordinator() : null;
    let lastError: unknown;
    for (const id of this.chain) {
      if (rl?.isSuppressed(id)) {
        console.log(`[registry] Skipping ${id} (rate-limited)`);
        continue;
      }
      const p = this.providers.get(id);
      if (!p) continue;
      try {
        const available = await p.isAvailable();
        if (!available) continue;
        const result = await p.chat(messages, options);
        rl?.clear(id); // clear on success
        return result;
      } catch (err) {
        console.warn(`[registry] Provider ${id} failed: ${(err as Error).message?.slice(0, 200)}`);
        if (rl && RateLimitCoordinator.is429(err)) {
          rl.suppress(id);
        }
        lastError = err;
      }
    }
    throw lastError ?? new Error("All providers in the chain failed");
  }

  /** Call chatStream with automatic failover down the chain. Suppresses rate-limited providers. */
  async chatStream(
    messages: ChatMessage[],
    onChunk: StreamCallback,
    options?: ChatOptions
  ): Promise<ChatResult> {
    const rl = flags.CREDENTIAL_POOLS ? getRateLimitCoordinator() : null;
    let lastError: unknown;
    for (const id of this.chain) {
      if (rl?.isSuppressed(id)) {
        console.log(`[registry] Skipping ${id} (rate-limited)`);
        continue;
      }
      const p = this.providers.get(id);
      if (!p) continue;
      try {
        const available = await p.isAvailable();
        if (!available) continue;
        const result = await p.chatStream(messages, onChunk, options);
        rl?.clear(id);
        return result;
      } catch (err) {
        console.warn(`[registry] Provider ${id} stream failed: ${(err as Error).message?.slice(0, 200)}`);
        if (rl && RateLimitCoordinator.is429(err)) {
          rl.suppress(id);
        }
        lastError = err;
      }
    }
    throw lastError ?? new Error("All providers in the chain failed");
  }

  /** Aggregate model list from all providers in the chain. */
  async listAllModels() {
    const results = await Promise.allSettled(
      this.getProviderChain().map((p) => p.listModels())
    );
    return results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<LLMProvider["listModels"]>>> =>
        r.status === "fulfilled"
      )
      .flatMap((r) => r.value);
  }

  getProvider(id: ProviderId): LLMProvider | undefined {
    return this.providers.get(id);
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let _registry: ProviderRegistry | null = null;

export function getProviderRegistry(): ProviderRegistry {
  if (!_registry) _registry = new ProviderRegistry();
  return _registry;
}

/** Reset the singleton (used in tests to pick up env changes). */
export function resetProviderRegistry(): void {
  _registry = null;
}
