// ─── OpenClawd: Pairing/Authorization Manager ─────────────────────────────────────
// Handles user authorization via pairing codes for DM channels.

import type { PairingConfig, AuthorizedUser } from "../config.js";
import { DEFAULT_PAIRING_CONFIG } from "../config.js";
import { readFile, writeFile, access } from "fs/promises";
import { join } from "path";

/** Platform type for pairing */
export type PairingPlatform = "telegram" | "discord" | "slack" | "whatsapp";

/** Pending pairing request */
export interface PendingPairing {
  /** 6-digit pairing code */
  code: string;
  /** Platform-specific user ID */
  userId: string;
  /** Platform this pairing is for */
  platform: PairingPlatform;
  /** Display name of the user (if available) */
  displayName?: string;
  /** Chat/channel ID where the pairing was requested */
  chatId: string;
  /** Timestamp when the pairing was created */
  createdAt: number;
  /** Whether admin has approved this pairing */
  approved: boolean;
  /** Admin user ID who approved (if applicable) */
  approvedBy?: string;
}

/** Result of checking authorization */
export interface AuthorizationResult {
  /** Whether the user is authorized */
  authorized: boolean;
  /** Whether a pairing is pending for this user */
  pendingPairing?: PendingPairing;
  /** Message to send to the user (if not authorized) */
  message?: string;
  /** Pairing code if a new one was generated */
  code?: string;
}

/** Result of code submission */
export interface CodeSubmissionResult {
  /** Whether the code was valid and user is now authorized */
  success: boolean;
  /** Error message if failed */
  error?: string;
  /** Whether admin approval is still needed */
  pendingApproval?: boolean;
  /** Message to send to the user */
  message: string;
}

/** Callback for notifying admins of pending pairings */
export type AdminNotificationCallback = (pairing: PendingPairing) => Promise<void>;

/**
 * PairingManager - Handles user authorization via pairing codes
 *
 * Features:
 * - Generate 6-digit pairing codes for new users
 * - Track pending pairing requests with expiry
 * - Support admin approval workflow
 * - Persist authorized users to file (optional)
 * - Platform-agnostic design
 */
export class PairingManager {
  private config: PairingConfig & typeof DEFAULT_PAIRING_CONFIG;
  private pendingPairings: Map<string, PendingPairing> = new Map();
  private authorizedUsers: Map<string, AuthorizedUser> = new Map();
  private adminNotifier?: AdminNotificationCallback;
  private cleanupInterval?: ReturnType<typeof setInterval>;

  constructor(config: Partial<PairingConfig> = {}, adminNotifier?: AdminNotificationCallback) {
    this.config = {
      ...DEFAULT_PAIRING_CONFIG,
      ...config,
    };
    this.adminNotifier = adminNotifier;

    // Start periodic cleanup of expired pairings
    this.cleanupInterval = setInterval(() => this.cleanupExpiredPairings(), 60000);
  }

  /**
   * Stop the cleanup interval and cleanup resources
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = undefined;
    }
  }

  /**
   * Generate a unique 6-digit pairing code
   */
  private generateCode(): string {
    let code: string;
    let attempts = 0;
    const maxAttempts = 100;

    do {
      // Generate 6-digit code
      code = Math.floor(100000 + Math.random() * 900000).toString();
      attempts++;
    } while (this.pendingPairings.has(code) && attempts < maxAttempts);

    if (attempts >= maxAttempts) {
      // Fallback: use timestamp-based code
      code = (Date.now() % 1000000).toString().padStart(6, "0");
    }

    return code;
  }

  /**
   * Build a composite key for tracking pending pairings by user
   */
  private getUserKey(userId: string, platform: PairingPlatform): string {
    return `${platform}:${userId}`;
  }

  /**
   * Check if a user is authorized
   */
  isAuthorized(userId: string, platform: PairingPlatform): boolean {
    const key = this.getUserKey(userId, platform);
    return this.authorizedUsers.has(key);
  }

  /**
   * Get authorized user info
   */
  getAuthorizedUser(userId: string, platform: PairingPlatform): AuthorizedUser | undefined {
    const key = this.getUserKey(userId, platform);
    return this.authorizedUsers.get(key);
  }

  /**
   * Check authorization and generate pairing code if needed
   */
  async checkAuthorization(
    userId: string,
    platform: PairingPlatform,
    chatId: string,
    displayName?: string
  ): Promise<AuthorizationResult> {
    // If pairing is disabled, all users are authorized
    if (!this.config.enabled) {
      return { authorized: true };
    }

    // Check if user is already authorized
    const key = this.getUserKey(userId, platform);
    if (this.authorizedUsers.has(key)) {
      return { authorized: true };
    }

    // Check if there's already a pending pairing for this user
    for (const [code, pairing] of this.pendingPairings) {
      if (pairing.userId === userId && pairing.platform === platform) {
        // Check if the existing pairing has expired
        if (Date.now() - pairing.createdAt > this.config.codeExpiryMs) {
          // Remove expired pairing
          this.pendingPairings.delete(code);
          break;
        }

        // Return existing pending pairing with the code
        return {
          authorized: false,
          pendingPairing: pairing,
          code: pairing.code,
          message: this.getPendingMessage(pairing),
        };
      }
    }

    // Generate a new pairing code
    const code = this.generateCode();
    const pairing: PendingPairing = {
      code,
      userId,
      platform,
      displayName,
      chatId,
      createdAt: Date.now(),
      approved: !this.config.adminApprovalRequired,
    };

    this.pendingPairings.set(code, pairing);

    // Notify admin if approval is required
    if (this.config.adminApprovalRequired && this.adminNotifier) {
      await this.adminNotifier(pairing);
    }

    return {
      authorized: false,
      pendingPairing: pairing,
      code,
      message: this.getUnauthorizedMessage(),
    };
  }

  /**
   * Submit a pairing code for authorization
   */
  async submitCode(
    code: string,
    userId: string,
    platform: PairingPlatform
  ): Promise<CodeSubmissionResult> {
    if (!this.config.enabled) {
      return {
        success: true,
        message: "Authorization not required.",
      };
    }

    const pairing = this.pendingPairings.get(code);

    if (!pairing) {
      return {
        success: false,
        error: "invalid_code",
        message: "Invalid pairing code. Please check and try again.",
      };
    }

    // Check if code has expired
    if (Date.now() - pairing.createdAt > this.config.codeExpiryMs) {
      this.pendingPairings.delete(code);
      return {
        success: false,
        error: "expired",
        message: "Pairing code has expired. Please request a new code.",
      };
    }

    // Verify the user matches
    if (pairing.userId !== userId || pairing.platform !== platform) {
      return {
        success: false,
        error: "user_mismatch",
        message: "This pairing code is for a different user.",
      };
    }

    // Check if admin approval is required and pending
    if (this.config.adminApprovalRequired && !pairing.approved) {
      return {
        success: false,
        pendingApproval: true,
        message: "Your pairing code is valid but pending admin approval. Please wait.",
      };
    }

    // Authorize the user
    const key = this.getUserKey(userId, platform);
    const authorizedUser: AuthorizedUser = {
      userId,
      platform,
      displayName: pairing.displayName,
      authorizedAt: Date.now(),
      authorizedBy: pairing.approvedBy ?? "self",
    };

    this.authorizedUsers.set(key, authorizedUser);
    this.pendingPairings.delete(code);

    // Persist if storage path is configured
    if (this.config.storagePath) {
      await this.saveAuthorizedUsers();
    }

    return {
      success: true,
      message: "You are now authorized to use this bot!",
    };
  }

  /**
   * Approve a pending pairing (admin action)
   * This will immediately authorize the user upon approval.
   */
  async approvePairing(code: string, adminUserId: string): Promise<CodeSubmissionResult> {
    // Check if the approver is an admin
    if (!this.isAdmin(adminUserId)) {
      return {
        success: false,
        error: "unauthorized",
        message: "You are not authorized to approve pairings.",
      };
    }

    const pairing = this.pendingPairings.get(code);

    if (!pairing) {
      return {
        success: false,
        error: "invalid_code",
        message: "Invalid pairing code.",
      };
    }

    // Check if code has expired
    if (Date.now() - pairing.createdAt > this.config.codeExpiryMs) {
      this.pendingPairings.delete(code);
      return {
        success: false,
        error: "expired",
        message: "Pairing code has expired.",
      };
    }

    // Mark as approved and immediately authorize the user
    pairing.approved = true;
    pairing.approvedBy = adminUserId;

    // Authorize the user
    const key = this.getUserKey(pairing.userId, pairing.platform);
    const authorizedUser: AuthorizedUser = {
      userId: pairing.userId,
      platform: pairing.platform,
      displayName: pairing.displayName,
      authorizedAt: Date.now(),
      authorizedBy: adminUserId,
    };

    this.authorizedUsers.set(key, authorizedUser);
    this.pendingPairings.delete(code);

    // Persist if storage path is configured
    if (this.config.storagePath) {
      await this.saveAuthorizedUsers();
    }

    return {
      success: true,
      message: `Pairing approved for user ${pairing.displayName ?? pairing.userId}. They are now authorized.`,
    };
  }

  /**
   * Reject/deny a pending pairing (admin action)
   */
  rejectPairing(code: string): CodeSubmissionResult {
    const pairing = this.pendingPairings.get(code);

    if (!pairing) {
      return {
        success: false,
        error: "invalid_code",
        message: "Invalid pairing code.",
      };
    }

    this.pendingPairings.delete(code);

    return {
      success: true,
      message: `Pairing request from ${pairing.displayName ?? pairing.userId} has been rejected.`,
    };
  }

  /**
   * Revoke a user's authorization
   */
  async revokeAuthorization(userId: string, platform: PairingPlatform): Promise<boolean> {
    const key = this.getUserKey(userId, platform);
    const removed = this.authorizedUsers.delete(key);

    if (removed && this.config.storagePath) {
      await this.saveAuthorizedUsers();
    }

    return removed;
  }

  /**
   * Get all pending pairings (for admin view)
   */
  getPendingPairings(): PendingPairing[] {
    return Array.from(this.pendingPairings.values())
      .filter((p) => Date.now() - p.createdAt <= this.config.codeExpiryMs);
  }

  /**
   * Get all authorized users
   */
  getAuthorizedUsers(): AuthorizedUser[] {
    return Array.from(this.authorizedUsers.values());
  }

  /**
   * Check if a user is an admin
   */
  isAdmin(userId: string): boolean {
    return this.config.adminUserIds?.includes(userId) ?? false;
  }

  /**
   * Get the pending pairing message
   */
  private getPendingMessage(pairing: PendingPairing): string {
    const timeLeft = Math.max(
      0,
      Math.ceil((this.config.codeExpiryMs - (Date.now() - pairing.createdAt)) / 60000)
    );

    if (this.config.adminApprovalRequired && !pairing.approved) {
      return `Your pairing request is pending admin approval. Code: \`${pairing.code}\` (expires in ${timeLeft} minutes). You will be notified once approved.`;
    }

    return `You have a pending pairing. Enter code \`${pairing.code}\` to authorize. (Expires in ${timeLeft} minutes)`;
  }

  /**
   * Get the unauthorized message
   */
  private getUnauthorizedMessage(): string {
    return (
      this.config.unauthorizedMessage ??
      "You are not authorized to use this bot. A pairing code has been generated for you. Please contact the administrator."
    );
  }

  /**
   * Clean up expired pairing requests
   */
  private cleanupExpiredPairings(): void {
    const now = Date.now();
    for (const [code, pairing] of this.pendingPairings) {
      if (now - pairing.createdAt > this.config.codeExpiryMs) {
        this.pendingPairings.delete(code);
      }
    }
  }

  /**
   * Load authorized users from storage
   */
  async loadAuthorizedUsers(): Promise<void> {
    if (!this.config.storagePath) {
      return;
    }

    try {
      const filePath = join(this.config.storagePath, "authorized-users.json");
      const exists = await access(filePath).then(() => true, () => false);

      if (!exists) {
        return;
      }

      const data = await readFile(filePath, "utf-8");
      const users = JSON.parse(data) as AuthorizedUser[];

      this.authorizedUsers.clear();
      for (const user of users) {
        const key = this.getUserKey(user.userId, user.platform);
        this.authorizedUsers.set(key, user);
      }

      console.log(`[Pairing] Loaded ${users.length} authorized users from storage`);
    } catch (error) {
      console.error("[Pairing] Failed to load authorized users:", error);
    }
  }

  /**
   * Save authorized users to storage
   */
  private async saveAuthorizedUsers(): Promise<void> {
    if (!this.config.storagePath) {
      return;
    }

    try {
      const filePath = join(this.config.storagePath, "authorized-users.json");
      const users = Array.from(this.authorizedUsers.values());
      await writeFile(filePath, JSON.stringify(users, null, 2), "utf-8");
    } catch (error) {
      console.error("[Pairing] Failed to save authorized users:", error);
    }
  }
}

/**
 * Create a pairing manager instance
 */
export function createPairingManager(
  config: Partial<PairingConfig> = {},
  adminNotifier?: AdminNotificationCallback
): PairingManager {
  return new PairingManager(config, adminNotifier);
}
