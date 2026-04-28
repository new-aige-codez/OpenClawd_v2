// ─── OpenClawd: Failover Manager ─────────────────────────────────────────────────
// Automatic failover between model providers when errors occur.

import type {
  FailoverConfig,
  FailoverProviderConfig,
  FailoverReason,
} from "../config.js";
import { DEFAULT_FAILOVER_CONFIG, validateFailoverConfig } from "../config.js";

/** State for a single provider in the failover chain */
interface ProviderState {
  config: FailoverProviderConfig;
  failedAt: Date | null;
  failureReason: FailoverReason | null;
  consecutiveFailures: number;
  lastSuccessAt: Date | null;
  isAvailable: boolean;
}

/** Event types for failover manager listeners */
export type FailoverManagerEvent =
  | { type: "provider_failed"; providerId: string; reason: FailoverReason; attempt: number }
  | { type: "provider_switched"; fromProviderId: string | null; toProviderId: string; reason: FailoverReason }
  | { type: "provider_recovered"; providerId: string }
  | { type: "all_providers_failed"; attempts: number }
  | { type: "request_succeeded"; providerId: string }
  | { type: "backoff_delay"; providerId: string; delayMs: number; attempt: number }
  | { type: "config_reloaded"; providerCount: number };

/** Listener type for failover manager events */
export type FailoverManagerListener = (event: FailoverManagerEvent) => void;

/** Result of a failover request attempt */
export interface FailoverResult<T> {
  /** The successful result */
  result: T;
  /** Provider that handled the request */
  providerId: string;
  /** Total attempts made */
  attempts: number;
  /** Whether failover occurred */
  failedOver: boolean;
}

/** Options for creating a failover manager */
export interface FailoverManagerOptions {
  /** Initial failover configuration */
  config: FailoverConfig;
  /** Callback for events */
  onEvent?: FailoverManagerListener;
}

/** Error with attached failover context */
export class FailoverError extends Error {
  constructor(
    message: string,
    public readonly reason: FailoverReason,
    public readonly providerId: string,
    public readonly statusCode?: number,
    public readonly originalError?: Error
  ) {
    super(message);
    this.name = "FailoverError";
  }
}

/**
 * Determine the failover reason from an error
 */
export function classifyError(error: unknown, statusCode?: number): FailoverReason {
  // Rate limit
  if (statusCode === 429) {
    return "rate_limit";
  }

  // Server errors (5xx)
  if (statusCode && statusCode >= 500 && statusCode < 600) {
    return "server_error";
  }

  // Timeout
  if (error instanceof Error) {
    const name = error.name.toLowerCase();
    const message = error.message.toLowerCase();

    if (
      name === "timeouterror" ||
      name === "aborterror" ||
      message.includes("timeout") ||
      message.includes("timed out") ||
      message.includes("aborted")
    ) {
      return "timeout";
    }

    // Network errors
    if (
      name === "typeerror" && message.includes("fetch") ||
      message.includes("econnrefused") ||
      message.includes("enotfound") ||
      message.includes("network") ||
      message.includes("dns")
    ) {
      return "network_error";
    }

    // Invalid response
    if (
      message.includes("json") ||
      message.includes("parse") ||
      message.includes("unexpected token") ||
      message.includes("invalid response")
    ) {
      return "invalid_response";
    }
  }

  return "unknown";
}

/**
 * Failover Manager handles automatic switching between providers.
 *
 * Features:
 * - Automatic failover on rate limit (429)
 * - Automatic failover on server errors (5xx)
 * - Automatic failover on timeout
 * - Automatic failover on network errors
 * - Exponential backoff between retries
 * - Recovery period before returning to primary
 * - Logging of all failover events
 */
export class FailoverManager {
  private providers: Map<string, ProviderState> = new Map();
  private providerOrder: string[] = [];
  private currentIndex: number = 0;
  private config: FailoverConfig;
  private listeners: FailoverManagerListener[] = [];

  constructor(options: FailoverManagerOptions) {
    this.config = {
      ...DEFAULT_FAILOVER_CONFIG,
      ...options.config,
    };

    if (options.onEvent) {
      this.listeners.push(options.onEvent);
    }

    // Initialize providers
    this.initializeProviders(this.config.providers);
  }

  /**
   * Initialize internal provider state from configuration
   */
  private initializeProviders(providers: FailoverProviderConfig[]): void {
    this.providers.clear();
    this.providerOrder = [];

    for (const provider of providers) {
      const state: ProviderState = {
        config: { ...provider },
        failedAt: null,
        failureReason: null,
        consecutiveFailures: 0,
        lastSuccessAt: null,
        isAvailable: true,
      };
      this.providers.set(provider.id, state);
      if (!provider.backupOnly) {
        this.providerOrder.push(provider.id);
      }
    }

    // If no primary providers, use all as primaries
    if (this.providerOrder.length === 0) {
      this.providerOrder = Array.from(this.providers.keys());
    }

    this.currentIndex = 0;
  }

  /**
   * Emit an event to all listeners
   */
  private emit(event: FailoverManagerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Log a failover event (console output for monitoring)
   */
  private log(
    level: "info" | "warn" | "error",
    message: string,
    data?: Record<string, unknown>
  ): void {
    const timestamp = new Date().toISOString();
    const prefix = `[FAILOVER ${level.toUpperCase()}] ${timestamp}`;
    const dataStr = data ? ` ${JSON.stringify(data)}` : "";
    console.log(`${prefix} ${message}${dataStr}`);
  }

  /**
   * Add an event listener
   */
  addListener(listener: FailoverManagerListener): void {
    this.listeners.push(listener);
  }

  /**
   * Remove an event listener
   */
  removeListener(listener: FailoverManagerListener): void {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }

  /**
   * Check if failover is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled && this.providers.size > 0;
  }

  /**
   * Get the current active provider configuration
   */
  getCurrentProvider(): FailoverProviderConfig | null {
    if (!this.isEnabled()) {
      return null;
    }

    // Find first available provider
    for (let i = 0; i < this.providerOrder.length; i++) {
      const index = (this.currentIndex + i) % this.providerOrder.length;
      const id = this.providerOrder[index];
      const state = this.providers.get(id);

      if (state && state.isAvailable && this.isProviderRecovered(state)) {
        return state.config;
      }
    }

    return null;
  }

  /**
   * Check if a provider has recovered from failure
   */
  private isProviderRecovered(state: ProviderState): boolean {
    if (!state.failedAt) {
      return true;
    }

    const recoveryMs = this.config.recoveryPeriodMs;
    const elapsed = Date.now() - state.failedAt.getTime();
    return elapsed >= recoveryMs;
  }

  /**
   * Calculate exponential backoff delay
   */
  private calculateBackoff(attempt: number): number {
    // delay = baseDelay * 2^attempt, capped at maxDelay
    const delay = Math.min(
      this.config.baseDelayMs * Math.pow(2, attempt),
      this.config.maxDelayMs
    );
    // Add jitter (±10%) to prevent thundering herd
    const jitter = delay * 0.1 * (Math.random() * 2 - 1);
    return Math.round(delay + jitter);
  }

  /**
   * Sleep for a specified duration
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Mark a provider as failed and move to the next
   */
  private markProviderFailed(
    providerId: string,
    reason: FailoverReason,
    attempt: number
  ): void {
    const state = this.providers.get(providerId);
    if (!state) return;

    state.failedAt = new Date();
    state.failureReason = reason;
    state.consecutiveFailures++;
    state.isAvailable = false;

    this.emit({
      type: "provider_failed",
      providerId,
      reason,
      attempt,
    });

    this.log("warn", `Provider ${providerId} failed`, {
      reason,
      attempt,
      consecutiveFailures: state.consecutiveFailures,
    });

    // Move to next provider
    const previousId = providerId;
    this.moveToNextProvider();

    const nextProvider = this.getCurrentProvider();
    if (nextProvider && nextProvider.id !== previousId) {
      this.emit({
        type: "provider_switched",
        fromProviderId: previousId,
        toProviderId: nextProvider.id,
        reason,
      });

      this.log("info", `Switching from ${previousId} to ${nextProvider.id}`, {
        reason,
      });
    }
  }

  /**
   * Mark a provider as successful
   */
  private markProviderSuccess(providerId: string): void {
    const state = this.providers.get(providerId);
    if (!state) return;

    const wasFailed = state.failedAt !== null;

    state.failedAt = null;
    state.failureReason = null;
    state.consecutiveFailures = 0;
    state.lastSuccessAt = new Date();
    state.isAvailable = true;

    this.emit({
      type: "request_succeeded",
      providerId,
    });

    if (wasFailed) {
      this.emit({
        type: "provider_recovered",
        providerId,
      });

      this.log("info", `Provider ${providerId} recovered`);
    }

    // Reset to primary if recovered
    if (wasFailed && this.providerOrder[0] === providerId) {
      this.currentIndex = 0;
    }
  }

  /**
   * Move to the next available provider
   */
  private moveToNextProvider(): void {
    for (let i = 1; i < this.providerOrder.length; i++) {
      const nextIndex = (this.currentIndex + i) % this.providerOrder.length;
      const id = this.providerOrder[nextIndex];
      const state = this.providers.get(id);

      if (state && state.isAvailable) {
        this.currentIndex = nextIndex;
        return;
      }
    }

    // No available providers, check if any have recovered
    for (let i = 0; i < this.providerOrder.length; i++) {
      const id = this.providerOrder[i];
      const state = this.providers.get(id);

      if (state && this.isProviderRecovered(state)) {
        state.isAvailable = true;
        this.currentIndex = i;
        return;
      }
    }
  }

  /**
   * Execute a request with automatic failover.
   * The executor function should throw a FailoverError on failure
   * to trigger failover to the next provider.
   */
  async executeWithFailover<T>(
    executor: (provider: FailoverProviderConfig) => Promise<T>,
    signal?: AbortSignal
  ): Promise<FailoverResult<T>> {
    if (!this.isEnabled()) {
      throw new Error("Failover is not enabled");
    }

    const maxAttempts = this.config.maxRetries + 1; // Initial + retries
    let attempts = 0;
    let lastError: FailoverError | null = null;
    let failedOver = false;
    const startProviderId = this.getCurrentProvider()?.id;

    while (attempts < maxAttempts) {
      // Check for abort
      if (signal?.aborted) {
        throw new Error("Request aborted");
      }

      const provider = this.getCurrentProvider();
      if (!provider) {
        // All providers failed, emit event
        this.emit({
          type: "all_providers_failed",
          attempts,
        });

        this.log("error", "All providers failed", { attempts });

        throw new FailoverError(
          `All providers failed after ${attempts} attempts. Last error: ${lastError?.message || "unknown"}`,
          lastError?.reason || "unknown",
          lastError?.providerId || "unknown"
        );
      }

      attempts++;

      try {
        // Apply backoff if this is a retry
        if (attempts > 1 && lastError) {
          const delay = this.calculateBackoff(attempts - 1);
          this.emit({
            type: "backoff_delay",
            providerId: provider.id,
            delayMs: delay,
            attempt: attempts,
          });

          this.log("info", `Backoff delay`, {
            providerId: provider.id,
            delayMs: delay,
            attempt: attempts,
          });

          await this.sleep(delay);
        }

        // Execute the request
        const result = await executor(provider);

        // Success
        this.markProviderSuccess(provider.id);

        return {
          result,
          providerId: provider.id,
          attempts,
          failedOver,
        };
      } catch (error) {
        // Classify the error
        let reason: FailoverReason;
        let statusCode: number | undefined;

        if (error instanceof FailoverError) {
          reason = error.reason;
          statusCode = error.statusCode;
        } else {
          reason = classifyError(error);
        }

        lastError = new FailoverError(
          error instanceof Error ? error.message : "Unknown error",
          reason,
          provider.id,
          statusCode,
          error instanceof Error ? error : undefined
        );

        // Mark as failed and try next provider
        this.markProviderFailed(provider.id, reason, attempts);
        failedOver = true;
      }
    }

    // All attempts exhausted
    this.emit({
      type: "all_providers_failed",
      attempts,
    });

    throw new FailoverError(
      `Max retries (${maxAttempts}) exceeded. Last error: ${lastError?.message || "unknown"}`,
      lastError?.reason || "unknown",
      lastError?.providerId || "unknown"
    );
  }

  /**
   * Hot-reload failover configuration
   */
  reloadConfig(newConfig: FailoverConfig): void {
    // Validate new config
    const error = validateFailoverConfig(newConfig);
    if (error) {
      throw new Error("Invalid failover configuration: " + error);
    }

    // Preserve state for providers that still exist
    const preservedState = new Map<string, Partial<ProviderState>>();
    for (const [id, state] of this.providers) {
      if (state.failedAt || state.lastSuccessAt) {
        preservedState.set(id, {
          failedAt: state.failedAt,
          failureReason: state.failureReason,
          consecutiveFailures: state.consecutiveFailures,
          lastSuccessAt: state.lastSuccessAt,
        });
      }
    }

    // Reinitialize
    this.config = {
      ...DEFAULT_FAILOVER_CONFIG,
      ...newConfig,
    };
    this.initializeProviders(newConfig.providers);

    // Restore preserved state
    for (const [id, partialState] of preservedState) {
      const state = this.providers.get(id);
      if (state) {
        Object.assign(state, partialState);
      }
    }

    this.emit({
      type: "config_reloaded",
      providerCount: this.providers.size,
    });

    this.log("info", "Configuration reloaded", {
      providerCount: this.providers.size,
    });
  }

  /**
   * Get current configuration
   */
  getConfig(): FailoverConfig {
    return { ...this.config };
  }

  /**
   * Get all provider statuses
   */
  getProviderStatuses(): Array<{
    id: string;
    provider: string;
    model: string;
    isAvailable: boolean;
    consecutiveFailures: number;
    failedAt: Date | null;
    failureReason: FailoverReason | null;
  }> {
    return Array.from(this.providers.values()).map((state) => ({
      id: state.config.id,
      provider: state.config.provider,
      model: state.config.model,
      isAvailable: state.isAvailable,
      consecutiveFailures: state.consecutiveFailures,
      failedAt: state.failedAt,
      failureReason: state.failureReason,
    }));
  }

  /**
   * Get the current provider index
   */
  getCurrentProviderIndex(): number {
    return this.currentIndex;
  }

  /**
   * Get number of configured providers
   */
  getProviderCount(): number {
    return this.providers.size;
  }

  /**
   * Manually mark a provider as available (for admin use)
   */
  forceRecover(providerId: string): void {
    const state = this.providers.get(providerId);
    if (state) {
      state.failedAt = null;
      state.failureReason = null;
      state.consecutiveFailures = 0;
      state.isAvailable = true;

      this.emit({
        type: "provider_recovered",
        providerId,
      });

      this.log("info", `Provider ${providerId} force recovered`);
    }
  }

  /**
   * Manually mark a provider as unavailable (for admin use)
   */
  forceFail(providerId: string, reason: FailoverReason = "unknown"): void {
    const state = this.providers.get(providerId);
    if (state) {
      state.failedAt = new Date();
      state.failureReason = reason;
      state.consecutiveFailures++;
      state.isAvailable = false;

      this.emit({
        type: "provider_failed",
        providerId,
        reason,
        attempt: 0,
      });

      this.log("warn", `Provider ${providerId} force failed`, { reason });

      // Move to next provider if this was current
      if (this.providerOrder[this.currentIndex] === providerId) {
        this.moveToNextProvider();
      }
    }
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    this.listeners = [];
    this.providers.clear();
    this.providerOrder = [];
  }
}

/**
 * Factory function to create a FailoverManager
 */
export function createFailoverManager(
  options: FailoverManagerOptions
): FailoverManager {
  return new FailoverManager(options);
}
