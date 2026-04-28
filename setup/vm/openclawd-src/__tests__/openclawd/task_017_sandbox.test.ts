// ─── OpenClawd: Sandbox Container Isolation Tests ───────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createSandboxExecutor,
  SandboxExecutor,
  type SandboxEvent,
} from "../../src/sandbox/docker.js";
import { validateSandboxConfig, DEFAULT_SANDBOX_CONFIG } from "../../src/config.js";
import type { SandboxConfig } from "../../src/config.js";

// Mock Dockerode
vi.mock("dockerode", () => {
  const mockContainer = {
    id: "test-container-id",
    start: vi.fn().mockResolvedValue(undefined),
    wait: vi.fn().mockImplementation((callback) => {
      callback(null, { StatusCode: 0 });
    }),
    logs: vi.fn().mockResolvedValue(Buffer.from([
      1, 0, 0, 0, 0, 0, 0, 5, // stdout header
      ...Buffer.from("hello"), // stdout content
      2, 0, 0, 0, 0, 0, 0, 5, // stderr header
      ...Buffer.from("error"), // stderr content
    ])),
    kill: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  };

  const mockDocker = vi.fn().mockImplementation(() => ({
    ping: vi.fn().mockResolvedValue("OK"),
    listImages: vi.fn().mockResolvedValue([
      { RepoTags: ["openclawd-sandbox:latest"], Id: "sha256:test" },
    ]),
    pull: vi.fn().mockImplementation((image, callback) => {
      callback(null, {
        on: vi.fn(),
      });
    }),
    modem: {
      followProgress: vi.fn().mockImplementation((stream, callback) => {
        callback(null);
      }),
    },
    createContainer: vi.fn().mockResolvedValue(mockContainer),
  }));

  return { default: mockDocker };
});

describe("Sandbox Configuration Validation", () => {
  describe("validateSandboxConfig", () => {
    it("should accept valid sandbox config", () => {
      const config: SandboxConfig = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "0.5",
      };
      expect(validateSandboxConfig(config)).toBeNull();
    });

    it("should return null when disabled", () => {
      const config: SandboxConfig = {
        enabled: false,
        image: "",
        timeoutMs: 0,
        memoryLimit: "",
        cpuLimit: "",
      };
      expect(validateSandboxConfig(config)).toBeNull();
    });

    it("should reject empty image when enabled", () => {
      const config = {
        enabled: true,
        image: "",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "0.5",
      } as SandboxConfig;
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox image is required when sandbox is enabled"
      );
    });

    it("should reject timeout less than 1000ms", () => {
      const config = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 500,
        memoryLimit: "512m",
        cpuLimit: "0.5",
      } as SandboxConfig;
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox timeoutMs must be at least 1000ms"
      );
    });

    it("should reject invalid memory limit format", () => {
      const config = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "invalid",
        cpuLimit: "0.5",
      } as SandboxConfig;
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox memoryLimit must be in format like '512m', '1g', '1024k'"
      );
    });

    it("should accept various valid memory limit formats", () => {
      const formats = ["512m", "1g", "1024k", "2G", "512M"];
      for (const format of formats) {
        const config: SandboxConfig = {
          enabled: true,
          image: "openclawd-sandbox:latest",
          timeoutMs: 60000,
          memoryLimit: format,
          cpuLimit: "0.5",
        };
        expect(validateSandboxConfig(config)).toBeNull();
      }
    });

    it("should reject invalid CPU limit", () => {
      const config = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "invalid",
      } as SandboxConfig;
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox cpuLimit must be a positive number"
      );
    });

    it("should reject zero CPU limit", () => {
      const config = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "0",
      } as SandboxConfig;
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox cpuLimit must be a positive number"
      );
    });

    it("should validate extra mounts", () => {
      const config: SandboxConfig = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "0.5",
        extraMounts: [
          { hostPath: "", containerPath: "/data" },
        ],
      };
      expect(validateSandboxConfig(config)).toBe(
        "Sandbox extraMounts[0].hostPath is required"
      );
    });

    it("should accept extra mounts with all required fields", () => {
      const config: SandboxConfig = {
        enabled: true,
        image: "openclawd-sandbox:latest",
        timeoutMs: 60000,
        memoryLimit: "512m",
        cpuLimit: "0.5",
        extraMounts: [
          { hostPath: "/host/path", containerPath: "/container/path" },
          { hostPath: "/host/data", containerPath: "/data", readOnly: true },
        ],
      };
      expect(validateSandboxConfig(config)).toBeNull();
    });
  });
});

describe("SandboxExecutor", () => {
  let executor: SandboxExecutor;
  let events: SandboxEvent[] = [];

  beforeEach(() => {
    events = [];
    vi.clearAllMocks();
  });

  afterEach(async () => {
    if (executor) {
      await executor.destroy();
    }
  });

  describe("Initialization", () => {
    it("should initialize with default config", () => {
      executor = createSandboxExecutor({ enabled: true });
      expect(executor.isEnabled()).toBe(true);
      expect(executor.getConfig().image).toBe(DEFAULT_SANDBOX_CONFIG.image);
    });

    it("should accept custom config", () => {
      executor = createSandboxExecutor({
        enabled: true,
        image: "custom-image:latest",
        timeoutMs: 30000,
        memoryLimit: "1g",
        cpuLimit: "1.0",
      });
      const config = executor.getConfig();
      expect(config.image).toBe("custom-image:latest");
      expect(config.timeoutMs).toBe(30000);
      expect(config.memoryLimit).toBe("1g");
      expect(config.cpuLimit).toBe("1.0");
    });

    it("should be disabled when enabled=false", () => {
      executor = createSandboxExecutor({ enabled: false });
      expect(executor.isEnabled()).toBe(false);
    });
  });

  describe("Docker Availability", () => {
    it("should check Docker availability", async () => {
      executor = createSandboxExecutor({ enabled: true });
      const available = await executor.isAvailable();
      expect(available).toBe(true);
    });

    it("should check if image exists", async () => {
      executor = createSandboxExecutor({ enabled: true });
      const hasImage = await executor.hasImage();
      expect(hasImage).toBe(true);
    });
  });

  describe("Execution", () => {
    it("should execute command and return result", async () => {
      executor = createSandboxExecutor({ enabled: true }, (event) => {
        events.push(event);
      });

      const result = await executor.execute("echo hello", "/workspace");

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("hello");
      expect(result.stderr).toBe("error");
      expect(result.timedOut).toBe(false);
      expect(result.containerId).toBe("test-container-id");
    });

    it("should emit execution events", async () => {
      executor = createSandboxExecutor({ enabled: true }, (event) => {
        events.push(event);
      });

      await executor.execute("echo hello", "/workspace");

      expect(events).toContainEqual({
        type: "execution_started",
        containerId: "test-container-id",
        command: "echo hello",
      });

      expect(events.find(e => e.type === "execution_completed")).toBeDefined();
      expect(events.find(e => e.type === "container_removed")).toBeDefined();
    });

    it("should track active containers", async () => {
      executor = createSandboxExecutor({ enabled: true });
      expect(executor.getActiveCount()).toBe(0);
    });
  });

  describe("Resource Limits", () => {
    it("should parse memory limits correctly", () => {
      // These are internal tests - we verify via execution
      executor = createSandboxExecutor({
        enabled: true,
        memoryLimit: "1g",
      });
      expect(executor.getConfig().memoryLimit).toBe("1g");
    });

    it("should parse CPU limits correctly", () => {
      executor = createSandboxExecutor({
        enabled: true,
        cpuLimit: "2.0",
      });
      expect(executor.getConfig().cpuLimit).toBe("2.0");
    });
  });

  describe("Hot Reload", () => {
    it("should reload configuration", () => {
      executor = createSandboxExecutor({ enabled: true });
      executor.reloadConfig({
        enabled: true,
        image: "new-image:latest",
        timeoutMs: 120000,
        memoryLimit: "2g",
        cpuLimit: "1.5",
      });

      const config = executor.getConfig();
      expect(config.image).toBe("new-image:latest");
      expect(config.timeoutMs).toBe(120000);
      expect(config.memoryLimit).toBe("2g");
      expect(config.cpuLimit).toBe("1.5");
    });
  });

  describe("Cleanup", () => {
    it("should clean up resources on destroy", async () => {
      executor = createSandboxExecutor({ enabled: true });
      await executor.destroy();
      expect(executor.getActiveCount()).toBe(0);
    });
  });
});

describe("DEFAULT_SANDBOX_CONFIG", () => {
  it("should have sensible defaults", () => {
    expect(DEFAULT_SANDBOX_CONFIG.enabled).toBe(false);
    expect(DEFAULT_SANDBOX_CONFIG.image).toBe("openclawd-sandbox:latest");
    expect(DEFAULT_SANDBOX_CONFIG.timeoutMs).toBe(60000);
    expect(DEFAULT_SANDBOX_CONFIG.memoryLimit).toBe("512m");
    expect(DEFAULT_SANDBOX_CONFIG.cpuLimit).toBe("0.5");
    expect(DEFAULT_SANDBOX_CONFIG.readOnlyWorkspace).toBe(true);
    expect(DEFAULT_SANDBOX_CONFIG.allowNetwork).toBe(false);
  });
});
