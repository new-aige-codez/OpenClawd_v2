// ─── OpenClawd: Approval Gating System Tests ──────────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  ApprovalGate,
  createApprovalGate,
  type PendingApproval,
  type ApprovalLogEvent,
  type ApprovalLogger,
} from "../../src/approval/gate.js";
import {
  validateApprovalConfig,
  DEFAULT_APPROVAL_CONFIG,
} from "../../src/config.js";
import type { ApprovalConfig } from "../../src/config.js";
import { createTelegramStreamer } from "../../src/commands/telegram.js";
import { createDiscordStreamer } from "../../src/commands/discord.js";

function createMockLogger(): { logger: ApprovalLogger; events: ApprovalLogEvent[] } {
  const events: ApprovalLogEvent[] = [];
  return {
    logger: {
      log(event: ApprovalLogEvent): void {
        events.push(event);
      },
    },
    events,
  };
}

describe("Approval Configuration Validation", () => {
  describe("validateApprovalConfig", () => {
    it("should accept valid approval config", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: ["^rm\\s"],
      };
      expect(validateApprovalConfig(config)).toBeNull();
    });

    it("should return null when disabled", () => {
      const config: ApprovalConfig = {
        enabled: false,
        requireApprovalFor: [],
      };
      expect(validateApprovalConfig(config)).toBeNull();
    });

    it("should reject empty requireApprovalFor when enabled", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: [],
      };
      expect(validateApprovalConfig(config)).toBe(
        "At least one requireApprovalFor pattern is required when approval is enabled"
      );
    });

    it("should reject invalid regex patterns in requireApprovalFor", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: ["[invalid"],
      };
      expect(validateApprovalConfig(config)).toBe(
        "Invalid regex pattern at requireApprovalFor[0]: [invalid"
      );
    });

    it("should reject invalid regex patterns in autoApproveFor", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: ["^test"],
        autoApproveFor: ["[invalid"],
      };
      expect(validateApprovalConfig(config)).toBe(
        "Invalid regex pattern at autoApproveFor[0]: [invalid"
      );
    });

    it("should reject timeout less than 1000ms", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: ["^rm\\s"],
        timeoutMs: 500,
      };
      expect(validateApprovalConfig(config)).toBe(
        "Approval timeoutMs must be at least 1000ms"
      );
    });

    it("should accept valid autoApproveFor patterns", () => {
      const config: ApprovalConfig = {
        enabled: true,
        requireApprovalFor: ["^rm\\s"],
        autoApproveFor: ["^rm\\s+-i\\s"],
      };
      expect(validateApprovalConfig(config)).toBeNull();
    });
  });
});

describe("DEFAULT_APPROVAL_CONFIG", () => {
  it("should have sensible defaults", () => {
    expect(DEFAULT_APPROVAL_CONFIG.enabled).toBe(false);
    expect(DEFAULT_APPROVAL_CONFIG.requireApprovalFor.length).toBeGreaterThan(0);
    expect(DEFAULT_APPROVAL_CONFIG.timeoutMs).toBe(60000);
  });

  it("should include rm command patterns", () => {
    expect(
      DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("rm"))
    ).toBe(true);
  });

  it("should include sudo/su patterns", () => {
    expect(
      DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("sudo"))
    ).toBe(true);
  });

  describe("High-Risk Command Patterns", () => {
    it("should include file write patterns", () => {
      expect(
        DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes(">"))
      ).toBe(true);
    });

    it("should include chmod/chown patterns", () => {
      const hasChmod = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("chmod"));
      const hasChown = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("chown"));
      expect(hasChmod || hasChown).toBe(true);
    });

    it("should include disk operation patterns", () => {
      const hasDd = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("dd"));
      const hasFdisk = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("fdisk"));
      expect(hasDd || hasFdisk).toBe(true);
    });

    it("should include Windows command patterns", () => {
      const hasDel = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("del"));
      const hasRmdir = DEFAULT_APPROVAL_CONFIG.requireApprovalFor.some((p) => p.includes("rmdir"));
      expect(hasDel).toBe(true);
      expect(hasRmdir).toBe(true);
    });
  });
});

describe("ApprovalGate", () => {
  let gate: ApprovalGate;
  let loggedEvents: ApprovalLogEvent[];

  beforeEach(() => {
    loggedEvents = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    if (gate) {
      gate.destroy();
    }
    vi.useRealTimers();
  });

  describe("Initialization", () => {
    it("should initialize with config", () => {
      gate = createApprovalGate({
        enabled: true,
        requireApprovalFor: ["^rm\\s"],
      });
      expect(gate.isEnabled()).toBe(true);
    });

    it("should be disabled when enabled=false", () => {
      gate = createApprovalGate({
        enabled: false,
        requireApprovalFor: [],
      });
      expect(gate.isEnabled()).toBe(false);
    });

    it("should use custom logger", () => {
      const { logger, events } = createMockLogger();
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s"],
        },
        logger
      );
      gate.checkCommand("rm file.txt", "telegram", "123");
      expect(events.length).toBe(1);
      expect(events[0].type).toBe("requested");
    });
  });

  describe("Command Checking", () => {
    beforeEach(() => {
      const { logger } = createMockLogger();
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s", "^sudo\\s"],
          autoApproveFor: ["^rm\\s+-i\\s"],
          timeoutMs: 60000,
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should not require approval when disabled", () => {
      gate.destroy();
      gate = createApprovalGate({
        enabled: false,
        requireApprovalFor: [],
      });
      const result = gate.checkCommand("rm -rf /", "telegram", "123");
      expect(result.requiresApproval).toBe(false);
      expect(result.autoApproved).toBe(false);
    });

    it("should intercept high-risk commands", () => {
      const result = gate.checkCommand("rm -rf /home/user", "telegram", "123");
      expect(result.requiresApproval).toBe(true);
      expect(result.pendingApproval).toBeDefined();
      expect(result.pendingApproval?.command).toBe("rm -rf /home/user");
      expect(result.pendingApproval?.channel).toBe("telegram");
      expect(result.pendingApproval?.channelId).toBe("123");
    });

    it("should return pending approval with correct fields", () => {
      const result = gate.checkCommand("sudo apt-get update", "discord", "456");
      const approval = result.pendingApproval;
      expect(approval).toBeDefined();
      expect(approval?.id).toMatch(/^apr_/);
      expect(approval?.command).toBe("sudo apt-get update");
      expect(approval?.channel).toBe("discord");
      expect(approval?.channelId).toBe("456");
      expect(approval?.status).toBe("pending");
      expect(approval?.requestedAt).toBeDefined();
    });

    it("should auto-approve matched patterns", () => {
      const result = gate.checkCommand("rm -i important.txt", "telegram", "123");
      expect(result.requiresApproval).toBe(false);
      expect(result.autoApproved).toBe(true);
    });

    it("should not require approval for safe commands", () => {
      const result = gate.checkCommand("ls -la", "telegram", "123");
      expect(result.requiresApproval).toBe(false);
      expect(result.autoApproved).toBe(false);
    });

    it("should include user ID in pending approval", () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123", {
        userId: "user-456",
      });
      expect(result.pendingApproval?.userId).toBe("user-456");
    });
  });

  describe("Approval Flow", () => {
    beforeEach(() => {
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s", "^sudo\\s", "^chmod\\s", "^chown\\s"],
          timeoutMs: 5000,
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should approve a pending command", async () => {
      const result = gate.checkCommand("rm important.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      // Start waiting first, then approve
      const waitPromise = gate.waitForApproval(approvalId);
      gate.approve(approvalId, "admin-1");

      const waitResult = await waitPromise;
      expect(waitResult).toBe("approved");
    });

    it("should deny a pending command", async () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      // Start waiting first, then deny
      const waitPromise = gate.waitForApproval(approvalId);
      gate.deny(approvalId, "admin-1", "Too dangerous");

      const waitResult = await waitPromise;
      expect(waitResult).toBe("denied");
    });

    it("should auto-deny on timeout", async () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      const waitPromise = gate.waitForApproval(approvalId);

      // Advance timers past timeout
      await vi.advanceTimersByTimeAsync(6000);

      const waitResult = await waitPromise;
      expect(waitResult).toBe("timeout");
    });

    it("should not allow approval of already resolved command", async () => {
      const result = gate.checkCommand("rm file1.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      // Start waiting and approve
      const waitPromise = gate.waitForApproval(approvalId);
      gate.approve(approvalId, "admin-1");
      await waitPromise;

      // Second approve should fail (already resolved and removed)
      expect(gate.approve(approvalId, "admin-2")).toBe(false);
    });
  });

  describe("Logging", () => {
    beforeEach(() => {
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s"],
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should log command that requires approval", () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      expect(loggedEvents.length).toBe(1);
      expect(loggedEvents[0]).toMatchObject({
        type: "requested",
        approvalId: result.pendingApproval!.id,
      });
    });

    it("should log approval", () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      gate.approve(approvalId, "admin-1");
      const logEvent = loggedEvents.find((e) => e.type === "approved");
      expect(logEvent).toBeDefined();
      expect(logEvent?.userId).toBe("admin-1");
    });

    it("should log denial with reason", () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;
      gate.deny(approvalId, "admin-1", "Testing denial reason");
      const logEvent = loggedEvents.find((e) => e.type === "denied");
      expect(logEvent).toBeDefined();
      expect(logEvent?.userId).toBe("admin-1");
    });
  });

  describe("Timeout Handling", () => {
    beforeEach(() => {
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s"],
          timeoutMs: 1000,
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should auto-deny after timeout", async () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      // Start waiting first, then advance timers
      const waitPromise = gate.waitForApproval(approvalId);
      await vi.advanceTimersByTimeAsync(1500);

      const waitResult = await waitPromise;
      expect(waitResult).toBe("timeout");
    });

    it("should log timeout event", async () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      const approvalId = result.pendingApproval!.id;

      const waitPromise = gate.waitForApproval(approvalId);
      await vi.advanceTimersByTimeAsync(1500);
      await waitPromise;

      const logEvent = loggedEvents.find((e) => e.type === "timeout");
      expect(logEvent).toBeDefined();
    });
  });

  describe("Pattern Matching", () => {
    beforeEach(() => {
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s", "^sudo\\s", "^chmod\\s"],
          autoApproveFor: ["^rm\\s+-i\\s"],
          timeoutMs: 60000,
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should match rm commands", () => {
      const result = gate.checkCommand("rm file.txt", "telegram", "123");
      expect(result.requiresApproval).toBe(true);
    });

    it("should match rm -rf commands", () => {
      const result = gate.checkCommand("rm -rf /home", "telegram", "123");
      expect(result.requiresApproval).toBe(true);
    });

    it("should match sudo commands", () => {
      const result = gate.checkCommand("sudo apt-get update", "telegram", "123");
      expect(result.requiresApproval).toBe(true);
    });

    it("should match chmod commands", () => {
      const result = gate.checkCommand("chmod 777 file.sh", "telegram", "123");
      expect(result.requiresApproval).toBe(true);
    });

    it("should not match safe commands", () => {
      const result = gate.checkCommand("ls -la", "telegram", "123");
      expect(result.requiresApproval).toBe(false);
    });

    it("should match rm -i in auto-approve patterns", () => {
      const result = gate.checkCommand("rm -i file.txt", "telegram", "123");
      expect(result.requiresApproval).toBe(false);
      expect(result.autoApproved).toBe(true);
    });
  });

  describe("Multiple Approvals", () => {
    beforeEach(() => {
      gate = createApprovalGate(
        {
          enabled: true,
          requireApprovalFor: ["^rm\\s"],
          timeoutMs: 60000,
        },
        { log: (event) => loggedEvents.push(event) }
      );
    });

    it("should manage multiple pending approvals", () => {
      gate.checkCommand("rm file1.txt", "telegram", "123");
      gate.checkCommand("rm file2.txt", "telegram", "123");
      gate.checkCommand("rm file3.txt", "telegram", "123");

      const allPending = gate.getAllPending();
      expect(allPending.length).toBe(3);
    });

    it("should get pending approvals by channel", () => {
      gate.checkCommand("rm file1.txt", "telegram", "123");
      gate.checkCommand("rm file2.txt", "telegram", "123");
      gate.checkCommand("rm file3.txt", "discord", "456");

      const pendingByChannel = gate.getPendingForChannel("telegram", "123");
      expect(pendingByChannel.length).toBe(2);
    });
  });

  describe("wouldRequireApproval", () => {
    beforeEach(() => {
      gate = createApprovalGate({
        enabled: true,
        requireApprovalFor: ["^rm\\s"],
        autoApproveFor: ["^rm\\s+-i\\s"],
      });
    });

    it("should return true for commands matching require patterns", () => {
      const result = gate.wouldRequireApproval("rm file.txt");
      expect(result.requiresApproval).toBe(true);
    });

    it("should return false for commands matching auto-approve patterns", () => {
      const result = gate.wouldRequireApproval("rm -i file.txt");
      expect(result.requiresApproval).toBe(false);
    });

    it("should return false for safe commands", () => {
      const result = gate.wouldRequireApproval("ls -la");
      expect(result.requiresApproval).toBe(false);
    });
  });
});

describe("Integration with Platforms", () => {
  it("should have sendApprovalRequest method in TelegramStreamer", () => {
    const streamer = createTelegramStreamer({
      botToken: "test-token",
      chatId: 123,
    });
    expect(typeof streamer.sendApprovalRequest).toBe("function");
  });

  it("should have updateApprovalMessage method in TelegramStreamer", () => {
    const streamer = createTelegramStreamer({
      botToken: "test-token",
      chatId: 123,
    });
    expect(typeof streamer.updateApprovalMessage).toBe("function");
  });

  it("should have sendApprovalRequest method in DiscordStreamer", () => {
    const streamer = createDiscordStreamer({
      botToken: "test-token",
      channelId: "456",
    });
    expect(typeof streamer.sendApprovalRequest).toBe("function");
  });

  it("should have updateApprovalMessage method in DiscordStreamer", () => {
    const streamer = createDiscordStreamer({
      botToken: "test-token",
      channelId: "456",
    });
    expect(typeof streamer.updateApprovalMessage).toBe("function");
  });
});

describe("getTimeout", () => {
  it("should return the configured timeout", () => {
    const gate = createApprovalGate({
      enabled: true,
      requireApprovalFor: ["^rm\\s"],
      timeoutMs: 30000,
    });
    expect(gate.getTimeout()).toBe(30000);
    gate.destroy();
  });

  it("should return default timeout when not specified", () => {
    const gate = createApprovalGate({
      enabled: true,
      requireApprovalFor: ["^rm\\s"],
    });
    expect(gate.getTimeout()).toBe(60000);
    gate.destroy();
  });
});
