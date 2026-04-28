// ─── OpenClawd: Pairing/Authorization Tests ─────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPairingManager, PairingManager } from "../../src/auth/pairing.js";
import type { PairingConfig, AuthorizedUser } from "../../src/config.js";
import { DEFAULT_PAIRING_CONFIG, validatePairingConfig } from "../../src/config.js";

describe("Pairing Configuration Validation", () => {
  describe("validatePairingConfig", () => {
    it("should accept valid pairing config", () => {
      const config: PairingConfig = {
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
        adminUserIds: ["admin123"],
      };
      expect(validatePairingConfig(config)).toBeNull();
    });

    it("should return null when disabled", () => {
      const config: PairingConfig = {
        enabled: false,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
      };
      expect(validatePairingConfig(config)).toBeNull();
    });

    it("should reject codeExpiryMs less than 60000", () => {
      const config: PairingConfig = {
        enabled: true,
        codeExpiryMs: 30000, // 30 seconds
        adminApprovalRequired: false,
      };
      expect(validatePairingConfig(config)).toBe(
        "Pairing codeExpiryMs must be at least 60000ms (1 minute)"
      );
    });

    it("should reject adminApprovalRequired without adminUserIds", () => {
      const config: PairingConfig = {
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
        adminUserIds: [],
      };
      expect(validatePairingConfig(config)).toBe(
        "Pairing adminUserIds is required when adminApprovalRequired is true"
      );
    });

    it("should allow adminApprovalRequired false without adminUserIds", () => {
      const config: PairingConfig = {
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      };
      expect(validatePairingConfig(config)).toBeNull();
    });
  });
});

describe("PairingManager", () => {
  let manager: PairingManager;
  let notifiedPairings: Array<{ code: string; userId: string }> = [];

  beforeEach(() => {
    notifiedPairings = [];
  });

  afterEach(() => {
    manager?.destroy();
  });

  describe("Configuration", () => {
    it("should use default config when not provided", () => {
      manager = createPairingManager();
      expect(manager.isAdmin("anyone")).toBe(false);
    });

    it("should accept partial config", () => {
      manager = createPairingManager({
        adminUserIds: ["admin1", "admin2"],
      });
      expect(manager.isAdmin("admin1")).toBe(true);
      expect(manager.isAdmin("admin2")).toBe(true);
      expect(manager.isAdmin("unknown")).toBe(false);
    });
  });

  describe("Authorization Check", () => {
    it("should generate pairing code for unauthorized users", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      const result = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456",
        "TestUser"
      );

      expect(result.authorized).toBe(false);
      expect(result.code).toBeDefined();
      expect(result.code).toMatch(/^\d{6}$/);
    });

    it("should not generate code when pairing is disabled", async () => {
      manager = createPairingManager({
        enabled: false,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      const result = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      expect(result.authorized).toBe(true);
      expect(result.code).toBeUndefined();
    });

    it("should return existing pending pairing", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      // First request generates code
      const result1 = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );
      expect(result1.code).toBeDefined();

      // Second request returns same code
      const result2 = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );
      expect(result2.code).toBe(result1.code);
    });
  });

  describe("Code Submission", () => {
    it("should authorize user with valid code", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      // Generate code
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Submit code
      const submitResult = await manager.submitCode(
        authResult.code!,
        "user123",
        "telegram"
      );

      expect(submitResult.success).toBe(true);
      expect(submitResult.message).toContain("authorized");
    });

    it("should reject invalid code", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      const result = await manager.submitCode("999999", "user123", "telegram");

      expect(result.success).toBe(false);
      expect(result.error).toBe("invalid_code");
    });

    it("should reject wrong user for code", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      // Generate code for user123
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Try to submit as user456
      const submitResult = await manager.submitCode(
        authResult.code!,
        "user456",
        "telegram"
      );

      expect(submitResult.success).toBe(false);
      expect(submitResult.error).toBe("user_mismatch");
    });

    it("should require admin approval when configured", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
        adminUserIds: ["admin1"],
      });

      // Generate code
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Submit code - should be pending
      const submitResult = await manager.submitCode(
        authResult.code!,
        "user123",
        "telegram"
      );

      expect(submitResult.success).toBe(false);
      expect(submitResult.pendingApproval).toBe(true);
    });
  });

  describe("Admin Approval", () => {
    beforeEach(() => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
        adminUserIds: ["admin1"],
      });
    });

    it("should approve pending pairing", async () => {
      // Generate pending pairing
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Approve as admin
      const approveResult = await manager.approvePairing(
        authResult.code!,
        "admin1"
      );

      expect(approveResult.success).toBe(true);

      // User should now be authorized
      const isAuth = manager.isAuthorized("user123", "telegram");
      expect(isAuth).toBe(true);
    });

    it("should reject pending pairing", async () => {
      // Generate pending pairing
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Reject as admin
      const rejectResult = await manager.rejectPairing(authResult.code!);

      expect(rejectResult.success).toBe(true);

      // User should not be authorized
      const isAuth = manager.isAuthorized("user123", "telegram");
      expect(isAuth).toBe(false);
    });

    it("should reject non-admin approval", async () => {
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      const approveResult = await manager.approvePairing(
        authResult.code!,
        "notadmin"
      );

      expect(approveResult.success).toBe(false);
      expect(approveResult.message).toContain("not authorized");
    });
  });

  describe("Code Expiry", () => {
    it("should expire codes after configured time", async () => {
      vi.useFakeTimers();

      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 60000, // 1 minute
        adminApprovalRequired: false,
      });

      // Generate code
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );

      // Advance time past expiry
      vi.advanceTimersByTime(61000);

      // Code should be expired
      const submitResult = await manager.submitCode(
        authResult.code!,
        "user123",
        "telegram"
      );

      expect(submitResult.success).toBe(false);
      expect(submitResult.error).toBe("expired");

      vi.useRealTimers();
    });
  });

  describe("Admin Notification", () => {
    it("should notify admin when new pairing is created", async () => {
      let notifiedPairing: any = null;

      manager = createPairingManager(
        {
          enabled: true,
          codeExpiryMs: 300000,
          adminApprovalRequired: true,
          adminUserIds: ["admin1"],
        },
        async (pairing) => {
          notifiedPairing = pairing;
        }
      );

      await manager.checkAuthorization("user123", "telegram", "chat456", "TestUser");

      expect(notifiedPairing).not.toBeNull();
      expect(notifiedPairing.userId).toBe("user123");
      expect(notifiedPairing.platform).toBe("telegram");
      expect(notifiedPairing.displayName).toBe("TestUser");
    });
  });

  describe("User Management", () => {
    it("should list authorized users", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      // Authorize a user
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );
      await manager.submitCode(authResult.code!, "user123", "telegram");

      const users = manager.getAuthorizedUsers();
      expect(users).toHaveLength(1);
      expect(users[0].userId).toBe("user123");
      expect(users[0].platform).toBe("telegram");
    });

    it("should list pending pairings", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: true,
        adminUserIds: ["admin1"],
      });

      await manager.checkAuthorization("user123", "telegram", "chat456");
      await manager.checkAuthorization("user456", "discord", "chat789");

      const pending = manager.getPendingPairings();
      expect(pending).toHaveLength(2);
    });

    it("should revoke authorization", async () => {
      manager = createPairingManager({
        enabled: true,
        codeExpiryMs: 300000,
        adminApprovalRequired: false,
      });

      // Authorize a user
      const authResult = await manager.checkAuthorization(
        "user123",
        "telegram",
        "chat456"
      );
      await manager.submitCode(authResult.code!, "user123", "telegram");

      // Revoke
      const revoked = await manager.revokeAuthorization("user123", "telegram");
      expect(revoked).toBe(true);

      // Should no longer be authorized
      expect(manager.isAuthorized("user123", "telegram")).toBe(false);
    });
  });
});
