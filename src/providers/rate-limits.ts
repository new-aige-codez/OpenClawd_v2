// ─── Rate Limit Coordinator ───────────────────────────────────────────────────
// Tracks 429 suppression windows per provider. When a provider returns a 429,
// it is suppressed for 60s so the registry skips it before trying the next
// provider in the chain. This avoids thrash when multiple agents run concurrently
// against the same endpoint.
//
// Also provides multi-API-key rotation for the anthropic-api provider:
// reads ANTHROPIC_API_KEY, ANTHROPIC_API_KEY_2 … ANTHROPIC_API_KEY_5 from env
// and round-robins across them, suppressing individual keys on 429.

const DEFAULT_SUPPRESS_MS = 60_000; // 60 seconds

export class RateLimitCoordinator {
  private suppressed = new Map<string, number>(); // key → suppressedUntilMs
  private apiKeyIndex = 0;

  /** Mark a provider/key as rate-limited for `windowMs` milliseconds. */
  suppress(id: string, windowMs = DEFAULT_SUPPRESS_MS): void {
    const until = Date.now() + windowMs;
    const existing = this.suppressed.get(id) ?? 0;
    if (until > existing) {
      this.suppressed.set(id, until);
      console.log(`[rate-limits] Suppressing "${id}" for ${windowMs / 1000}s`);
    }
  }

  /** Return true if this provider/key is currently rate-limited. */
  isSuppressed(id: string): boolean {
    const until = this.suppressed.get(id);
    if (!until) return false;
    if (Date.now() >= until) {
      this.suppressed.delete(id);
      return false;
    }
    return true;
  }

  /** Timestamp (ms) when suppression lifts, or 0 if not suppressed. */
  getSuppressedUntil(id: string): number {
    const until = this.suppressed.get(id);
    if (!until || Date.now() >= until) return 0;
    return until;
  }

  /** Clear suppression for a provider (e.g., on confirmed success). */
  clear(id: string): void {
    this.suppressed.delete(id);
  }

  /** Clear all suppressions (used in tests). */
  clearAll(): void {
    this.suppressed.clear();
    this.apiKeyIndex = 0;
  }

  // ─── Multi-key Anthropic API rotation ──────────────────────────────────────

  /**
   * Return the next available Anthropic API key using round-robin.
   * Reads ANTHROPIC_API_KEY (slot 0), ANTHROPIC_API_KEY_2 … ANTHROPIC_API_KEY_5.
   * Skips keys that are suppressed. Returns null if all keys suppressed.
   */
  getNextAnthropicApiKey(): string | null {
    const keys = this.readApiKeys();
    if (keys.length === 0) return null;

    const start = this.apiKeyIndex;
    for (let i = 0; i < keys.length; i++) {
      const idx = (start + i) % keys.length;
      const { key, id } = keys[idx];
      if (!this.isSuppressed(id)) {
        this.apiKeyIndex = (idx + 1) % keys.length;
        return key;
      }
    }
    return null; // All keys suppressed
  }

  /** Suppress the API key that just received a 429. */
  suppress429ForKey(key: string): void {
    const id = this.keyId(key);
    this.suppress(id);
  }

  /** Whether an error message indicates a 429 rate-limit response. */
  static is429(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const msg = error.message.toLowerCase();
    return msg.includes("429") || msg.includes("rate limit") || msg.includes("too many requests");
  }

  private readApiKeys(): Array<{ key: string; id: string }> {
    const keys: Array<{ key: string; id: string }> = [];
    const k0 = process.env.ANTHROPIC_API_KEY;
    if (k0) keys.push({ key: k0, id: this.keyId(k0) });
    for (let i = 2; i <= 5; i++) {
      const k = process.env[`ANTHROPIC_API_KEY_${i}`];
      if (k) keys.push({ key: k, id: this.keyId(k) });
    }
    return keys;
  }

  private keyId(key: string): string {
    // Use last 8 chars of key as a stable, non-sensitive identifier
    return `api_key_${key.slice(-8)}`;
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let _coordinator: RateLimitCoordinator | null = null;

export function getRateLimitCoordinator(): RateLimitCoordinator {
  if (!_coordinator) _coordinator = new RateLimitCoordinator();
  return _coordinator;
}

export function resetRateLimitCoordinator(): void {
  _coordinator = null;
}
