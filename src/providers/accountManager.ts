// ─── OpenClawd: Account Manager ───────────────────────────────────────────────
// Multi-account credential management with rotation strategies.
// Supports round-robin, least-used, and random rotation.

import type { AccountConfig, MultiAccountConfig, RotationStrategy } from "../config";
import { validateMultiAccountConfig } from "../config";

/** Account state with usage tracking */
interface AccountState {
  config: AccountConfig;
  usedToday: number;
  lastUsed: Date | null;
}

/** Event types for account manager listeners */
export type AccountManagerEvent = 
  | { type: "account_selected"; accountId: string }
  | { type: "account_rotated"; fromAccountId: string | null; toAccountId: string }
  | { type: "usage_recorded"; accountId: string; tokens: number; totalUsed: number }
  | { type: "counters_reset"; accountsReset: number }
  | { type: "config_reloaded"; accountCount: number }
  | { type: "account_limit_reached"; accountId: string; limit: number };

/** Listener type for account manager events */
export type AccountManagerListener = (event: AccountManagerEvent) => void;

/** Options for creating an account manager */
export interface AccountManagerOptions {
  /** Initial multi-account configuration */
  config: MultiAccountConfig;
  /** Whether to auto-reset counters at midnight UTC */
  autoResetAtMidnight?: boolean;
  /** Callback for events */
  onEvent?: AccountManagerListener;
}

/**
 * Account Manager handles multi-account credential rotation.
 * 
 * Features:
 * - Round-robin rotation (circular through accounts)
 * - Least-used rotation (pick account with lowest usage)
 * - Random rotation (pick random available account)
 * - Per-account daily limits
 * - Automatic midnight UTC counter reset
 * - Hot-reload of account configuration
 */
export class AccountManager {
  private accounts: Map<string, AccountState> = new Map();
  private accountOrder: string[] = [];
  private currentIndex: number = 0;
  private config: MultiAccountConfig;
  private autoReset: boolean;
  private resetTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners: AccountManagerListener[] = [];
  private lastResetDate: string;

  constructor(options: AccountManagerOptions) {
    this.config = options.config;
    this.autoReset = options.autoResetAtMidnight ?? true;
    this.lastResetDate = this.getCurrentUTCDate();
    
    if (options.onEvent) {
      this.listeners.push(options.onEvent);
    }
    
    // Initialize accounts
    this.initializeAccounts(this.config.accounts);
    
    // Start midnight reset timer if enabled
    if (this.autoReset) {
      this.scheduleMidnightReset();
    }
  }

  /**
   * Initialize internal account state from configuration
   */
  private initializeAccounts(accounts: AccountConfig[]): void {
    this.accounts.clear();
    this.accountOrder = [];
    
    for (const account of accounts) {
      const state: AccountState = {
        config: { ...account },
        usedToday: account.usedToday ?? 0,
        lastUsed: null,
      };
      this.accounts.set(account.id, state);
      this.accountOrder.push(account.id);
    }
    
    this.currentIndex = 0;
  }

  /**
   * Get current UTC date as YYYY-MM-DD string
   */
  private getCurrentUTCDate(): string {
    const now = new Date();
    return now.toISOString().split("T")[0];
  }

  /**
   * Calculate milliseconds until next midnight UTC
   */
  private msUntilMidnightUTC(): number {
    const now = new Date();
    const midnight = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0, 0, 0, 0
    ));
    return midnight.getTime() - now.getTime();
  }

  /**
   * Schedule automatic reset at next midnight UTC
   */
  private scheduleMidnightReset(): void {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer);
    }
    
    const msUntilMidnight = this.msUntilMidnightUTC();
    
    this.resetTimer = setTimeout(() => {
      this.resetDailyCounters();
      this.scheduleMidnightReset(); // Schedule next reset
    }, msUntilMidnight);
  }

  /**
   * Emit an event to all listeners
   */
  private emit(event: AccountManagerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Add an event listener
   */
  addListener(listener: AccountManagerListener): void {
    this.listeners.push(listener);
  }

  /**
   * Remove an event listener
   */
  removeListener(listener: AccountManagerListener): void {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }

  /**
   * Get the next available account based on rotation strategy.
   * Skips accounts that have reached their daily limit.
   * Returns null if no accounts are available.
   */
  getNextAccount(): AccountConfig | null {
    // Check if we need to reset counters (crossed midnight)
    this.checkAndResetIfNeeded();
    
    if (!this.config.enabled || this.accounts.size === 0) {
      return null;
    }
    
    const availableIds = this.getAvailableAccountIds();
    
    if (availableIds.length === 0) {
      return null; // All accounts at limit
    }
    
    let selectedId: string;
    
    switch (this.config.rotationStrategy) {
      case "round-robin":
        selectedId = this.selectRoundRobin(availableIds);
        break;
      case "least-used":
        selectedId = this.selectLeastUsed(availableIds);
        break;
      case "random":
        selectedId = this.selectRandom(availableIds);
        break;
      default:
        selectedId = availableIds[0];
    }
    
    this.emit({ type: "account_selected", accountId: selectedId });
    
    const state = this.accounts.get(selectedId);
    return state?.config ?? null;
  }

  /**
   * Get list of account IDs that havent reached their daily limit
   */
  private getAvailableAccountIds(): string[] {
    const available: string[] = [];
    
    for (const [id, state] of this.accounts) {
      const limit = state.config.dailyLimit;
      if (limit === undefined || state.usedToday < limit) {
        available.push(id);
      }
    }
    
    return available;
  }

  /**
   * Round-robin selection: cycle through accounts in order
   */
  private selectRoundRobin(availableIds: string[]): string {
    // Find next available account starting from current index
    const startIndex = this.currentIndex;
    
    for (let i = 0; i < this.accountOrder.length; i++) {
      const index = (startIndex + i) % this.accountOrder.length;
      const id = this.accountOrder[index];
      
      if (availableIds.includes(id)) {
        // Move to next index for subsequent calls
        this.currentIndex = (index + 1) % this.accountOrder.length;
        return id;
      }
    }
    
    // Fallback to first available
    return availableIds[0];
  }

  /**
   * Least-used selection: pick account with lowest usage count
   */
  private selectLeastUsed(availableIds: string[]): string {
    let selectedId = availableIds[0];
    let lowestUsage = Infinity;
    
    for (const id of availableIds) {
      const state = this.accounts.get(id);
      if (state && state.usedToday < lowestUsage) {
        lowestUsage = state.usedToday;
        selectedId = id;
      }
    }
    
    return selectedId;
  }

  /**
   * Random selection: pick a random available account
   */
  private selectRandom(availableIds: string[]): string {
    const index = Math.floor(Math.random() * availableIds.length);
    return availableIds[index];
  }

  /**
   * Record usage for an account.
   * Call this after making an API request.
   */
  recordUsage(accountId: string, tokens: number = 1): void {
    const state = this.accounts.get(accountId);
    if (state) {
      state.usedToday += tokens;
      state.lastUsed = new Date();
      
      this.emit({ 
        type: "usage_recorded", 
        accountId, 
        tokens, 
        totalUsed: state.usedToday 
      });
      
      // Check if limit was just reached
      const limit = state.config.dailyLimit;
      if (limit !== undefined && state.usedToday >= limit) {
        this.emit({ 
          type: "account_limit_reached", 
          accountId, 
          limit 
        });
      }
    }
  }

  /**
   * Get current usage for a specific account
   */
  getUsage(accountId: string): number {
    return this.accounts.get(accountId)?.usedToday ?? 0;
  }

  /**
   * Get usage for all accounts
   */
  getAllUsage(): Map<string, number> {
    const usage = new Map<string, number>();
    for (const [id, state] of this.accounts) {
      usage.set(id, state.usedToday);
    }
    return usage;
  }

  /**
   * Check if midnight has passed and reset counters if needed
   */
  private checkAndResetIfNeeded(): void {
    const currentDate = this.getCurrentUTCDate();
    if (currentDate !== this.lastResetDate) {
      this.resetDailyCounters();
      this.lastResetDate = currentDate;
    }
  }

  /**
   * Reset all daily usage counters to zero.
   * Called automatically at midnight UTC.
   */
  resetDailyCounters(): number {
    let accountsReset = 0;
    
    for (const [id, state] of this.accounts) {
      if (state.usedToday > 0) {
        state.usedToday = 0;
        accountsReset++;
      }
    }
    
    this.lastResetDate = this.getCurrentUTCDate();
    
    if (accountsReset > 0) {
      this.emit({ type: "counters_reset", accountsReset });
    }
    
    return accountsReset;
  }

  /**
   * Hot-reload account configuration.
   * Adds new accounts, removes deleted ones, updates existing.
   * Preserves usage counters for accounts that still exist.
   */
  reloadConfig(newConfig: MultiAccountConfig): void {
    // Validate new config
    const error = validateMultiAccountConfig(newConfig);
    if (error) {
      throw new Error("Invalid configuration: " + error);
    }
    
    // Preserve usage for accounts that still exist
    const preservedUsage = new Map<string, number>();
    for (const [id, state] of this.accounts) {
      preservedUsage.set(id, state.usedToday);
    }
    
    // Reinitialize accounts
    this.config = newConfig;
    this.initializeAccounts(newConfig.accounts);
    
    // Restore preserved usage
    for (const [id, usage] of preservedUsage) {
      const state = this.accounts.get(id);
      if (state) {
        state.usedToday = usage;
      }
    }
    
    this.emit({ 
      type: "config_reloaded", 
      accountCount: this.accounts.size 
    });
  }

  /**
   * Get current configuration
   */
  getConfig(): MultiAccountConfig {
    return { ...this.config };
  }

  /**
   * Get all configured accounts with their current usage
   */
  getAccounts(): AccountConfig[] {
    return Array.from(this.accounts.values()).map(state => ({
      ...state.config,
      usedToday: state.usedToday,
    }));
  }

  /**
   * Check if multi-account mode is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Get number of configured accounts
   */
  getAccountCount(): number {
    return this.accounts.size;
  }

  /**
   * Get number of available accounts (not at limit)
   */
  getAvailableCount(): number {
    return this.getAvailableAccountIds().length;
  }

  /**
   * Check if any accounts are available
   */
  hasAvailableAccounts(): boolean {
    return this.getAvailableAccountIds().length > 0;
  }

  /**
   * Cleanup resources (stop timers)
   */
  destroy(): void {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    this.listeners = [];
  }
}

/**
 * Factory function to create an AccountManager
 */
export function createAccountManager(options: AccountManagerOptions): AccountManager {
  return new AccountManager(options);
}
