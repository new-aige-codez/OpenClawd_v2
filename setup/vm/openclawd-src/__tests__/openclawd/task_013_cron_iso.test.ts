/**
 * Tests for OpenClawd Cron Job Isolated Sessions
 * Tests session isolation, reuse, and cleanup functionality
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  SessionManager,
  createSessionManager,
  resetSessionManager,
  type CronSession,
  type ChatSession,
} from "../../src/sessions.js";
import {
  CronScheduler,
  createCronScheduler,
  parseCronExpression,
  resetDefaultScheduler,
  type JobContext,
  type JobResult,
} from "../../src/cron/scheduler.js";

describe("Session Manager", () => {
  let sessionManager: SessionManager;

  beforeEach(() => {
    sessionManager = createSessionManager();
  });

  describe("Session ID Generation", () => {
    it("should generate regular session IDs with correct format", () => {
      const id = sessionManager.generateSessionId("regular", "sess");
      expect(id).toMatch(/^sess:\d+_[a-z0-9]+$/);
    });

    it("should generate cron session IDs with job name and date", () => {
      const date = new Date("2026-03-15T12:00:00Z");
      const id = sessionManager.generateCronSessionId("test-job", date);
      expect(id).toMatch(/^cron:test-job:2026-03-15:[a-z0-9]+$/);
    });

    it("should generate unique session IDs", () => {
      const ids = new Set<string>();
      for (let i = 0; i < 100; i++) {
        ids.add(sessionManager.generateSessionId("regular"));
      }
      expect(ids.size).toBe(100);
    });
  });

  describe("Session Creation", () => {
    it("should create a regular session", () => {
      const session = sessionManager.createRegularSession("gpt-4");
      expect(session.type).toBe("regular");
      expect(session.model).toBe("gpt-4");
      expect(session.status).toBe("active");
    });

    it("should create a cron session with job metadata", () => {
      const session = sessionManager.createCronSession(
        "daily-report",
        "gpt-4",
        1,
        undefined
      );
      expect(session.type).toBe("cron");
      expect(session.jobName).toBe("daily-report");
      expect(session.runNumber).toBe(1);
      expect(session.reused).toBe(false);
    });

    it("should create a webhook session", () => {
      const session = sessionManager.createWebhookSession(
        "/webhooks/github",
        "gpt-4"
      );
      expect(session.type).toBe("webhook");
      expect(session.endpoint).toBe("/webhooks/github");
    });

    it("should create a chat session with empty messages", () => {
      const session = sessionManager.createChatSession("gpt-4");
      expect(session.type).toBe("chat");
      expect(session.messages).toEqual([]);
    });
  });

  describe("Session Retrieval", () => {
    it("should get session by ID", () => {
      const created = sessionManager.createRegularSession("gpt-4");
      const retrieved = sessionManager.getSession(created.id);
      expect(retrieved).toEqual(created);
    });

    it("should return undefined for non-existent session", () => {
      const retrieved = sessionManager.getSession("non-existent");
      expect(retrieved).toBeUndefined();
    });

    it("should get latest cron session for a job", () => {
      sessionManager.createCronSession("job1", "gpt-4", 1, undefined);
      sessionManager.createCronSession("job1", "gpt-4", 2, undefined);
      sessionManager.createCronSession("job2", "gpt-4", 1, undefined);

      const latest = sessionManager.getLatestCronSession("job1");
      expect(latest?.runNumber).toBe(2);
    });

    it("should get all sessions for a specific job", () => {
      sessionManager.createCronSession("job1", "gpt-4", 1, undefined);
      sessionManager.createCronSession("job1", "gpt-4", 2, undefined);
      sessionManager.createCronSession("job2", "gpt-4", 1, undefined);

      const job1Sessions = sessionManager.getJobSessions("job1");
      expect(job1Sessions.length).toBe(2);
    });
  });

  describe("Session Updates", () => {
    it("should update session status", () => {
      const session = sessionManager.createRegularSession("gpt-4");
      const updated = sessionManager.updateSession(session.id, {
        status: "completed",
      });
      expect(updated?.status).toBe("completed");
    });

    it("should update session tokens", () => {
      const session = sessionManager.createRegularSession("gpt-4");
      sessionManager.updateSession(session.id, { tokensUsed: 100 });
      const retrieved = sessionManager.getSession(session.id);
      expect(retrieved?.tokensUsed).toBe(100);
    });

    it("should add chat messages", () => {
      const session = sessionManager.createChatSession("gpt-4");
      sessionManager.addChatMessage(session.id, "user", "Hello");
      sessionManager.addChatMessage(session.id, "assistant", "Hi there!");

      const retrieved = sessionManager.getSession(session.id) as ChatSession;
      expect(retrieved.messages.length).toBe(2);
      expect(retrieved.messages[0].role).toBe("user");
      expect(retrieved.messages[1].content).toBe("Hi there!");
    });

    it("should mark session as completed", () => {
      const session = sessionManager.createRegularSession("gpt-4");
      sessionManager.completeSession(session.id, 500);
      const retrieved = sessionManager.getSession(session.id);
      expect(retrieved?.status).toBe("completed");
      expect(retrieved?.tokensUsed).toBe(500);
    });

    it("should mark session as errored", () => {
      const session = sessionManager.createRegularSession("gpt-4");
      sessionManager.errorSession(session.id);
      const retrieved = sessionManager.getSession(session.id);
      expect(retrieved?.status).toBe("error");
    });
  });

  describe("Session Cleanup", () => {
    it("should cleanup old job sessions when limit exceeded", () => {
      // Create more sessions than the default limit (10)
      for (let i = 0; i < 15; i++) {
        sessionManager.createCronSession("test-job", "gpt-4", i + 1, undefined);
      }

      const remaining = sessionManager.getJobSessions("test-job");
      expect(remaining.length).toBe(10);
      // Should keep the most recent ones
      expect(Math.min(...remaining.map((s) => s.runNumber))).toBe(6);
    });

    it("should cleanup expired sessions", async () => {
      const sm = createSessionManager({ sessionExpiryMs: 10 }); // 10ms expiry
      const session = sm.createRegularSession("gpt-4");

      // Wait for session to expire
      await new Promise((resolve) => setTimeout(resolve, 50));

      const removed = sm.cleanupExpiredSessions();
      expect(removed).toBe(1);
      expect(sm.getSession(session.id)).toBeUndefined();
    });
  });

  describe("Session Type Filtering", () => {
    it("should get sessions by type", () => {
      sessionManager.createRegularSession("gpt-4");
      sessionManager.createCronSession("job", "gpt-4", 1, undefined);
      sessionManager.createWebhookSession("/hook", "gpt-4");

      const regular = sessionManager.getSessionsByType("regular");
      const cron = sessionManager.getSessionsByType("cron");
      const webhook = sessionManager.getSessionsByType("webhook");

      expect(regular.length).toBe(1);
      expect(cron.length).toBe(1);
      expect(webhook.length).toBe(1);
    });

    it("should clear sessions by type", () => {
      sessionManager.createRegularSession("gpt-4");
      sessionManager.createCronSession("job", "gpt-4", 1, undefined);
      sessionManager.createCronSession("job2", "gpt-4", 1, undefined);

      const removed = sessionManager.clearByType("cron");
      expect(removed).toBe(2);
      expect(sessionManager.getSessionsByType("cron").length).toBe(0);
      expect(sessionManager.getSessionsByType("regular").length).toBe(1);
    });
  });

  describe("Session Import/Export", () => {
    it("should export and import sessions", () => {
      sessionManager.createRegularSession("gpt-4");
      sessionManager.createCronSession("job", "gpt-4", 1, undefined);

      const exported = sessionManager.exportSessions();
      expect(exported.length).toBe(2);

      const newManager = createSessionManager();
      newManager.importSessions(exported);
      expect(newManager.getSessionCount()).toBe(2);
    });
  });
});

describe("Cron Expression Parser", () => {
  describe("Validation", () => {
    it("should reject invalid cron expressions", () => {
      expect(() => parseCronExpression("invalid")).toThrow();
      expect(() => parseCronExpression("* * *")).toThrow();
      expect(() => parseCronExpression("* * * * * *")).toThrow();
    });

    it("should accept valid cron expressions", () => {
      expect(() => parseCronExpression("* * * * *")).not.toThrow();
      expect(() => parseCronExpression("0 * * * *")).not.toThrow();
      expect(() => parseCronExpression("*/5 * * * *")).not.toThrow();
      expect(() => parseCronExpression("0 0 * * *")).not.toThrow();
    });
  });

  describe("Schedule Matching", () => {
    it("should match every minute with * * * * *", () => {
      const { shouldRun } = parseCronExpression("* * * * *");
      const date = new Date("2026-03-15T12:34:00Z");
      expect(shouldRun(date)).toBe(true);
    });

    it("should match specific minute", () => {
      const { shouldRun } = parseCronExpression("30 * * * *");
      const matchDate = new Date("2026-03-15T12:30:00Z");
      const noMatchDate = new Date("2026-03-15T12:45:00Z");
      expect(shouldRun(matchDate)).toBe(true);
      expect(shouldRun(noMatchDate)).toBe(false);
    });

    it("should match specific hour", () => {
      const { shouldRun } = parseCronExpression("0 9 * * *");
      const matchDate = new Date("2026-03-15T09:00:00Z");
      const noMatchDate = new Date("2026-03-15T10:00:00Z");
      expect(shouldRun(matchDate)).toBe(true);
      expect(shouldRun(noMatchDate)).toBe(false);
    });

    it("should match step values", () => {
      const { shouldRun } = parseCronExpression("*/15 * * * *");
      expect(shouldRun(new Date("2026-03-15T12:00:00Z"))).toBe(true);
      expect(shouldRun(new Date("2026-03-15T12:15:00Z"))).toBe(true);
      expect(shouldRun(new Date("2026-03-15T12:30:00Z"))).toBe(true);
      expect(shouldRun(new Date("2026-03-15T12:45:00Z"))).toBe(true);
      expect(shouldRun(new Date("2026-03-15T12:07:00Z"))).toBe(false);
    });

    it("should match daily at midnight", () => {
      const { shouldRun } = parseCronExpression("0 0 * * *");
      expect(shouldRun(new Date("2026-03-15T00:00:00Z"))).toBe(true);
      expect(shouldRun(new Date("2026-03-15T12:00:00Z"))).toBe(false);
    });
  });

  describe("Next Run Estimation", () => {
    it("should estimate next run for daily job", () => {
      const { estimateNextRun } = parseCronExpression("0 0 * * *");
      const from = new Date("2026-03-15T12:00:00Z");
      const next = estimateNextRun(from);
      expect(next.getUTCHours()).toBe(0);
      expect(next.getUTCMinutes()).toBe(0);
      expect(next.getTime()).toBeGreaterThan(from.getTime());
    });

    it("should estimate next run for interval job", () => {
      const { estimateNextRun, shouldRun } = parseCronExpression("*/5 * * * *");
      const from = new Date("2026-03-15T12:03:00Z");
      const next = estimateNextRun(from);
      expect(next.getUTCMinutes() % 5).toBe(0);
      expect(shouldRun(next)).toBe(true);
    });
  });
});

describe("Cron Scheduler", () => {
  let scheduler: CronScheduler;

  beforeEach(() => {
    scheduler = createCronScheduler({ enabled: false });
  });

  afterEach(() => {
    scheduler.stop();
  });

  describe("Job Registration", () => {
    it("should register a job", () => {
      scheduler.registerJob({
        name: "test-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      const job = scheduler.getJob("test-job");
      expect(job).toBeDefined();
      expect(job?.name).toBe("test-job");
    });

    it("should reject duplicate job names", () => {
      scheduler.registerJob({
        name: "test-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      expect(() =>
        scheduler.registerJob({
          name: "test-job",
          schedule: "* * * * *",
          enabled: true,
          handler: async () => "done",
        })
      ).toThrow("Job already registered: test-job");
    });

    it("should reject invalid cron expressions", () => {
      expect(() =>
        scheduler.registerJob({
          name: "bad-job",
          schedule: "invalid",
          enabled: true,
          handler: async () => "done",
        })
      ).toThrow();
    });

    it("should unregister a job", () => {
      scheduler.registerJob({
        name: "test-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      const removed = scheduler.unregisterJob("test-job");
      expect(removed).toBe(true);
      expect(scheduler.getJob("test-job")).toBeUndefined();
    });

    it("should list all jobs with state", () => {
      scheduler.registerJob({
        name: "job1",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });
      scheduler.registerJob({
        name: "job2",
        schedule: "*/5 * * * *",
        enabled: false,
        handler: async () => "done",
      });

      const jobs = scheduler.getAllJobs();
      expect(jobs.length).toBe(2);
      expect(jobs[0].state.runCount).toBe(0);
    });
  });

  describe("Job Execution", () => {
    it("should run a job immediately", async () => {
      const handler = vi.fn().mockResolvedValue("result");
      scheduler.registerJob({
        name: "test-job",
        schedule: "0 * * * *",
        enabled: true,
        handler,
      });

      const result = await scheduler.runJobNow("test-job");

      expect(handler).toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(result.data).toBe("result");
      expect(result.sessionReused).toBe(false);
    });

    it("should create isolated session for each run", async () => {
      scheduler.registerJob({
        name: "isolated-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async (ctx: JobContext) => {
          return ctx.session.id;
        },
      });

      const result1 = await scheduler.runJobNow("isolated-job");
      const result2 = await scheduler.runJobNow("isolated-job");

      expect(result1.sessionId).not.toBe(result2.sessionId);
      expect(result1.sessionReused).toBe(false);
      expect(result2.sessionReused).toBe(false);
    });

    it("should handle job errors", async () => {
      scheduler.registerJob({
        name: "failing-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => {
          throw new Error("Job failed!");
        },
      });

      const result = await scheduler.runJobNow("failing-job");

      expect(result.success).toBe(false);
      expect(result.error).toBe("Job failed!");
    });

    it("should pass correct context to handler", async () => {
      let capturedContext: JobContext | null = null;

      scheduler.registerJob({
        name: "context-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async (ctx: JobContext) => {
          capturedContext = ctx;
          return "done";
        },
      });

      await scheduler.runJobNow("context-job");

      expect(capturedContext).not.toBeNull();
      expect(capturedContext!.job.name).toBe("context-job");
      expect(capturedContext!.session.type).toBe("cron");
      expect(capturedContext!.session.jobName).toBe("context-job");
      expect(capturedContext!.runNumber).toBe(1);
    });
  });

  describe("Session Reuse", () => {
    it("should reuse session when configured", async () => {
      const reuseScheduler = createCronScheduler({
        enabled: false,
        defaultSessionConfig: { reuseSessions: true },
      });

      reuseScheduler.registerJob({
        name: "reuse-job",
        schedule: "0 * * * *",
        enabled: true,
        sessionConfig: { reuseSessions: true },
        handler: async (ctx: JobContext) => ctx.session.id,
      });

      const result1 = await reuseScheduler.runJobNow("reuse-job");
      const result2 = await reuseScheduler.runJobNow("reuse-job");

      expect(result1.sessionReused).toBe(false); // First run is not reused
      expect(result2.sessionReused).toBe(true); // Second run reuses

      reuseScheduler.stop();
    });

    it("should not reuse session when disabled", async () => {
      scheduler.registerJob({
        name: "no-reuse-job",
        schedule: "0 * * * *",
        enabled: true,
        sessionConfig: { reuseSessions: false },
        handler: async (ctx: JobContext) => ctx.session.id,
      });

      const result1 = await scheduler.runJobNow("no-reuse-job");
      const result2 = await scheduler.runJobNow("no-reuse-job");

      expect(result1.sessionReused).toBe(false);
      expect(result2.sessionReused).toBe(false);
    });
  });

  describe("Job State Tracking", () => {
    it("should track run count", async () => {
      scheduler.registerJob({
        name: "counter-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      await scheduler.runJobNow("counter-job");
      await scheduler.runJobNow("counter-job");
      await scheduler.runJobNow("counter-job");

      const jobs = scheduler.getAllJobs();
      const job = jobs.find((j) => j.name === "counter-job");
      expect(job?.state.runCount).toBe(3);
    });

    it("should track last run time", async () => {
      scheduler.registerJob({
        name: "timed-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      await scheduler.runJobNow("timed-job");

      const jobs = scheduler.getAllJobs();
      const job = jobs.find((j) => j.name === "timed-job");
      expect(job?.state.lastRun).toBeDefined();
    });

    it("should estimate next run time", async () => {
      scheduler.registerJob({
        name: "scheduled-job",
        schedule: "0 0 * * *", // Daily at midnight
        enabled: true,
        handler: async () => "done",
      });

      const jobs = scheduler.getAllJobs();
      const job = jobs.find((j) => j.name === "scheduled-job");
      expect(job?.state.nextRun).toBeDefined();
    });

    it("should not estimate next run for disabled jobs", async () => {
      scheduler.registerJob({
        name: "disabled-job",
        schedule: "0 0 * * *",
        enabled: false,
        handler: async () => "done",
      });

      const jobs = scheduler.getAllJobs();
      const job = jobs.find((j) => j.name === "disabled-job");
      expect(job?.state.nextRun).toBeUndefined();
    });
  });

  describe("Enable/Disable", () => {
    it("should enable a job", () => {
      scheduler.registerJob({
        name: "togglable-job",
        schedule: "0 * * * *",
        enabled: false,
        handler: async () => "done",
      });

      scheduler.enableJob("togglable-job");
      expect(scheduler.getJob("togglable-job")?.enabled).toBe(true);
    });

    it("should disable a job", () => {
      scheduler.registerJob({
        name: "togglable-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      scheduler.disableJob("togglable-job");
      expect(scheduler.getJob("togglable-job")?.enabled).toBe(false);
    });
  });

  describe("Session Cleanup", () => {
    it("should cleanup job sessions", async () => {
      scheduler.registerJob({
        name: "cleanup-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      // Run job multiple times
      for (let i = 0; i < 15; i++) {
        await scheduler.runJobNow("cleanup-job");
      }

      const sessions = scheduler.getJobSessions("cleanup-job");
      expect(sessions.length).toBeLessThanOrEqual(10);
    });
  });

  describe("Logging", () => {
    it("should log job registration", () => {
      scheduler.registerJob({
        name: "logged-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      const logs = scheduler.getLogs();
      expect(logs.some((l) => l.message.includes("Registered job: logged-job"))).toBe(true);
    });

    it("should log job execution", async () => {
      scheduler.registerJob({
        name: "logged-job",
        schedule: "0 * * * *",
        enabled: true,
        handler: async () => "done",
      });

      await scheduler.runJobNow("logged-job");

      const logs = scheduler.getLogs();
      expect(
        logs.some((l) => l.message.includes("Starting job: logged-job"))
      ).toBe(true);
      expect(
        logs.some((l) => l.message.includes("Job completed: logged-job"))
      ).toBe(true);
    });

    it("should log job failures", async () => {
      scheduler.registerJob({
        name: "failing-job",
        schedule: "0 * * * *",
        enabled: true,
        retryPolicy: { maxAttempts: 0 }, // Disable retries to test error logging
        handler: async () => {
          throw new Error("Intentional failure");
        },
      });

      await scheduler.runJobNow("failing-job");

      const logs = scheduler.getLogs();
      expect(
        logs.some(
          (l) =>
            l.level === "error" && l.message.includes("Job failed: failing-job")
        )
      ).toBe(true);
    });
  });
});

describe("Session Isolation", () => {
  it("should isolate cron sessions from regular sessions", async () => {
    const sessionManager = createSessionManager();
    const scheduler = createCronScheduler({ enabled: false }, sessionManager);

    // Create a regular session
    const regularSession = sessionManager.createRegularSession("gpt-4");

    // Run a cron job
    scheduler.registerJob({
      name: "isolated-job",
      schedule: "0 * * * *",
      enabled: true,
      handler: async (ctx: JobContext) => {
        // Verify the job session is different from regular session
        expect(ctx.session.id).not.toBe(regularSession.id);
        expect(ctx.session.type).toBe("cron");
        return "done";
      },
    });

    await scheduler.runJobNow("isolated-job");

    // Verify regular session still exists
    expect(sessionManager.getSession(regularSession.id)).toBeDefined();

    scheduler.stop();
  });

  it("should isolate sessions between different jobs", async () => {
    const sessionManager = createSessionManager();
    const scheduler = createCronScheduler({ enabled: false }, sessionManager);

    const job1Sessions: string[] = [];
    const job2Sessions: string[] = [];

    scheduler.registerJob({
      name: "job1",
      schedule: "0 * * * *",
      enabled: true,
      handler: async (ctx: JobContext) => {
        job1Sessions.push(ctx.session.id);
        return "done";
      },
    });

    scheduler.registerJob({
      name: "job2",
      schedule: "0 * * * *",
      enabled: true,
      handler: async (ctx: JobContext) => {
        job2Sessions.push(ctx.session.id);
        return "done";
      },
    });

    await scheduler.runJobNow("job1");
    await scheduler.runJobNow("job2");

    // No session IDs should overlap
    const intersection = job1Sessions.filter((id) => job2Sessions.includes(id));
    expect(intersection.length).toBe(0);

    scheduler.stop();
  });

  it("should not affect regular sessions when clearing cron sessions", async () => {
    const sessionManager = createSessionManager();

    // Create regular and cron sessions
    const regular = sessionManager.createRegularSession("gpt-4");
    sessionManager.createCronSession("job", "gpt-4", 1, undefined);
    sessionManager.createCronSession("job", "gpt-4", 2, undefined);

    // Clear cron sessions
    const removed = sessionManager.clearByType("cron");
    expect(removed).toBe(2);

    // Regular session should still exist
    expect(sessionManager.getSession(regular.id)).toBeDefined();
  });
});
