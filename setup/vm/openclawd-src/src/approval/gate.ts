// ─── OpenClawd: Approval Gating System ──────────────────────────────────────────
// Require explicit user confirmation before executing high-risk commands.

import type { ApprovalConfig } from "../config.js";
import { DEFAULT_APPROVAL_CONFIG } from "../config.js";

/** A pending approval request */
export interface PendingApproval {
  /** Unique identifier for this approval request */
  id: string;
  /** The command that requires approval */
  command: string;
  /** When the request was created (timestamp) */
  requestedAt: number;
  /** Source channel type */
  channel: "telegram" | "discord" | "api" | "web" | "slack";
  /** Channel-specific ID (chat ID, channel ID, etc.) */
  channelId: string;
  /** Optional user who initiated the command */
  userId?: string;
  /** Current status of the approval */
  status: "pending" | "approved" | "denied" | "timeout";
  /** When the approval was resolved (timestamp) */
  resolvedAt?: number;
  /** Who approved/denied (if available) */
  resolvedBy?: string;
  /** Reason for denial (if denied with reason) */
  denialReason?: string;
  /** Optional context for the command */
  context?: Record<string, unknown>;
}

/** Result of an approval check */
export interface ApprovalCheckResult {
  /** Whether the command requires approval */
  requiresApproval: boolean;
  /** Whether the command is auto-approved */
  autoApproved: boolean;
  /** The pending approval if approval is required */
  pendingApproval?: PendingApproval;
  /** Reason why approval is required */
  reason?: string;
}

/** Callback when an approval is resolved */
export type ApprovalResolvedCallback = (
  approval: PendingApproval,
  action: "approved" | "denied" | "timeout"
) => void | Promise<void>;

/** Logger interface for approval events */
export interface ApprovalLogger {
  log(event: ApprovalLogEvent): void;
}

/** Log event for approval actions */
export interface ApprovalLogEvent {
  /** Type of event */
  type: "requested" | "approved" | "denied" | "timeout" | "expired";
  /** The approval ID */
  approvalId: string;
  /** The command that was evaluated */
  command: string;
  /** Channel where the request originated */
  channel: string;
  /** Channel ID */
  channelId: string;
  /** Timestamp of the event */
  timestamp: number;
  /** User who approved/denied (if applicable) */
  userId?: string;
  /** Additional context */
  context?: Record<string, unknown>;
}

/** Default console logger for approval events */
const consoleLogger: ApprovalLogger = {
  log(event: ApprovalLogEvent): void {
    const prefix = "[ApprovalGate]";
    const details = `id=${event.approvalId} channel=${event.channel}`;
    switch (event.type) {
      case "requested":
        console.log(`${prefix} Requested: ${event.command} (${details})`);
        break;
      case "approved":
        console.log(`${prefix} Approved: ${event.command} (${details}) by ${event.userId ?? "unknown"}`);
        break;
      case "denied":
        console.log(`${prefix} Denied: ${event.command} (${details}) by ${event.userId ?? "unknown"}`);
        break;
      case "timeout":
        console.log(`${prefix} Timeout: ${event.command} (${details})`);
        break;
      case "expired":
        console.log(`${prefix} Expired: ${event.command} (${details})`);
        break;
    }
  },
};

/** Internal config type with defaults applied */
type ResolvedApprovalConfig = {
  enabled: boolean;
  requireApprovalFor: string[];
  autoApproveFor: string[];
  timeoutMs: number;
  defaultChannel?: "telegram" | "discord";
};

/**
 * Approval Gate - intercepts and queues high-risk commands for approval.
 */
export class ApprovalGate {
  private config: ResolvedApprovalConfig;
  private pendingApprovals: Map<string, PendingApproval> = new Map();
  private requirePatterns: RegExp[] = [];
  private autoApprovePatterns: RegExp[] = [];
  private logger: ApprovalLogger;
  private callbacks: Map<string, ApprovalResolvedCallback[]> = new Map();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor(config: ApprovalConfig, logger?: ApprovalLogger) {
    // Apply defaults for optional fields
    const autoApproveFor = config.autoApproveFor ?? [];
    const timeoutMs = config.timeoutMs ?? 60000;

    this.config = {
      enabled: config.enabled,
      requireApprovalFor: config.requireApprovalFor,
      autoApproveFor,
      timeoutMs,
      defaultChannel: config.defaultChannel,
    };

    this.logger = logger ?? consoleLogger;

    // Compile regex patterns
    this.requirePatterns = this.config.requireApprovalFor.map((p) => new RegExp(p, "i"));
    this.autoApprovePatterns = this.config.autoApproveFor.map((p) => new RegExp(p, "i"));

    // Start cleanup interval (every 30 seconds)
    this.cleanupInterval = setInterval(() => this.cleanupExpired(), 30000);
  }

  /**
   * Check if a command requires approval.
   * Returns the result with pending approval if needed.
   */
  checkCommand(
    command: string,
    channel: PendingApproval["channel"],
    channelId: string,
    options?: { userId?: string; context?: Record<string, unknown> }
  ): ApprovalCheckResult {
    if (!this.config.enabled) {
      return { requiresApproval: false, autoApproved: false };
    }

    // Check for auto-approve first
    for (const pattern of this.autoApprovePatterns) {
      if (pattern.test(command)) {
        return {
          requiresApproval: false,
          autoApproved: true,
          reason: "Matched auto-approve pattern",
        };
      }
    }

    // Check for require-approval patterns
    for (const pattern of this.requirePatterns) {
      if (pattern.test(command)) {
        // Create pending approval
        const approval: PendingApproval = {
          id: this.generateId(),
          command,
          requestedAt: Date.now(),
          channel,
          channelId,
          userId: options?.userId,
          status: "pending",
          context: options?.context,
        };

        this.pendingApprovals.set(approval.id, approval);
        this.logger.log({
          type: "requested",
          approvalId: approval.id,
          command,
          channel,
          channelId,
          timestamp: approval.requestedAt,
          userId: options?.userId,
          context: options?.context,
        });

        return {
          requiresApproval: true,
          autoApproved: false,
          pendingApproval: approval,
          reason: `Matched high-risk pattern: ${pattern.source}`,
        };
      }
    }

    // No patterns matched, command is allowed
    return { requiresApproval: false, autoApproved: false };
  }

  /**
   * Check if a command requires approval synchronously (without creating pending approval).
   * Useful for UI to show warning before command is submitted.
   */
  wouldRequireApproval(command: string): { requiresApproval: boolean; reason?: string } {
    if (!this.config.enabled) {
      return { requiresApproval: false };
    }

    // Check for auto-approve first
    for (const pattern of this.autoApprovePatterns) {
      if (pattern.test(command)) {
        return { requiresApproval: false };
      }
    }

    // Check for require-approval patterns
    for (const pattern of this.requirePatterns) {
      if (pattern.test(command)) {
        return {
          requiresApproval: true,
          reason: `Matched high-risk pattern: ${pattern.source}`,
        };
      }
    }

    return { requiresApproval: false };
  }

  /**
   * Approve a pending command.
   * Returns true if approval was successful.
   */
  approve(approvalId: string, approvedBy?: string): boolean {
    const approval = this.pendingApprovals.get(approvalId);
    if (!approval || approval.status !== "pending") {
      return false;
    }

    approval.status = "approved";
    approval.resolvedAt = Date.now();
    approval.resolvedBy = approvedBy;

    this.logger.log({
      type: "approved",
      approvalId: approval.id,
      command: approval.command,
      channel: approval.channel,
      channelId: approval.channelId,
      timestamp: approval.resolvedAt,
      userId: approvedBy,
    });

    // Notify callbacks
    this.notifyCallbacks(approval, "approved");

    // Remove from pending (after callback notification)
    this.pendingApprovals.delete(approvalId);

    return true;
  }

  /**
   * Deny a pending command.
   * Returns true if denial was successful.
   */
  deny(approvalId: string, deniedBy?: string, reason?: string): boolean {
    const approval = this.pendingApprovals.get(approvalId);
    if (!approval || approval.status !== "pending") {
      return false;
    }

    approval.status = "denied";
    approval.resolvedAt = Date.now();
    approval.resolvedBy = deniedBy;
    approval.denialReason = reason;

    this.logger.log({
      type: "denied",
      approvalId: approval.id,
      command: approval.command,
      channel: approval.channel,
      channelId: approval.channelId,
      timestamp: approval.resolvedAt,
      userId: deniedBy,
      context: reason ? { denialReason: reason } : undefined,
    });

    // Notify callbacks
    this.notifyCallbacks(approval, "denied");

    // Remove from pending
    this.pendingApprovals.delete(approvalId);

    return true;
  }

  /**
   * Get a pending approval by ID.
   */
  getPendingApproval(approvalId: string): PendingApproval | undefined {
    return this.pendingApprovals.get(approvalId);
  }

  /**
   * Get all pending approvals for a channel.
   */
  getPendingForChannel(channel: string, channelId: string): PendingApproval[] {
    const result: PendingApproval[] = [];
    for (const approval of this.pendingApprovals.values()) {
      if (approval.channel === channel && approval.channelId === channelId) {
        result.push(approval);
      }
    }
    return result;
  }

  /**
   * Get all pending approvals.
   */
  getAllPending(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values());
  }

  /**
   * Register a callback for when an approval is resolved.
   */
  onResolved(approvalId: string, callback: ApprovalResolvedCallback): void {
    const callbacks = this.callbacks.get(approvalId) ?? [];
    callbacks.push(callback);
    this.callbacks.set(approvalId, callbacks);
  }

  /**
   * Wait for an approval to be resolved.
   * Returns the final status.
   */
  async waitForApproval(approvalId: string): Promise<"approved" | "denied" | "timeout"> {
    return new Promise((resolve) => {
      const approval = this.pendingApprovals.get(approvalId);
      if (!approval) {
        resolve("denied");
        return;
      }

      // Check if already resolved
      if (approval.status !== "pending") {
        resolve(approval.status);
        return;
      }

      // Set up timeout
      const timeoutMs = this.config.timeoutMs;
      const timeoutId = setTimeout(() => {
        this.handleTimeout(approvalId);
        resolve("timeout");
      }, timeoutMs);

      // Register callback
      this.onResolved(approvalId, (resolvedApproval, action) => {
        clearTimeout(timeoutId);
        resolve(action);
      });
    });
  }

  /**
   * Handle timeout for an approval.
   */
  private handleTimeout(approvalId: string): void {
    const approval = this.pendingApprovals.get(approvalId);
    if (!approval || approval.status !== "pending") {
      return;
    }

    approval.status = "timeout";
    approval.resolvedAt = Date.now();

    this.logger.log({
      type: "timeout",
      approvalId: approval.id,
      command: approval.command,
      channel: approval.channel,
      channelId: approval.channelId,
      timestamp: approval.resolvedAt,
    });

    // Notify callbacks
    this.notifyCallbacks(approval, "timeout");

    // Remove from pending
    this.pendingApprovals.delete(approvalId);
  }

  /**
   * Notify all registered callbacks for an approval.
   */
  private notifyCallbacks(approval: PendingApproval, action: "approved" | "denied" | "timeout"): void {
    const callbacks = this.callbacks.get(approval.id) ?? [];
    for (const callback of callbacks) {
      try {
        callback(approval, action);
      } catch (error) {
        console.error("Approval callback error:", error);
      }
    }
    // Clean up callbacks
    this.callbacks.delete(approval.id);
  }

  /**
   * Clean up expired approvals that have passed their timeout.
   */
  private cleanupExpired(): void {
    const now = Date.now();
    const timeoutMs = this.config.timeoutMs;

    for (const [id, approval] of this.pendingApprovals.entries()) {
      if (approval.status === "pending" && now - approval.requestedAt > timeoutMs) {
        this.handleTimeout(id);
      }
    }
  }

  /**
   * Generate a unique approval ID.
   */
  private generateId(): string {
    return `apr_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  }

  /**
   * Check if approval gating is enabled.
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Get the approval timeout in milliseconds.
   */
  getTimeout(): number {
    return this.config.timeoutMs;
  }

  /**
   * Cancel all pending approvals for a channel.
   */
  cancelAllForChannel(channel: string, channelId: string): void {
    for (const [id, approval] of this.pendingApprovals.entries()) {
      if (approval.channel === channel && approval.channelId === channelId) {
        approval.status = "denied";
        approval.resolvedAt = Date.now();
        approval.denialReason = "Channel cancelled";
        this.pendingApprovals.delete(id);
        this.callbacks.delete(id);
      }
    }
  }

  /**
   * Cleanup resources.
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.pendingApprovals.clear();
    this.callbacks.clear();
  }
}

/**
 * Factory function to create an approval gate.
 */
export function createApprovalGate(config: ApprovalConfig, logger?: ApprovalLogger): ApprovalGate {
  return new ApprovalGate(config, logger);
}
