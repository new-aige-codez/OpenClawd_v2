// ─── OpenClawd: MCP Server Manager ─────────────────────────────────────────────────
// Manages multiple MCP servers with lifecycle, crash recovery, and hot-reload.
//
// Features:
// - Start/stop multiple MCP servers
// - Automatic restart on crash with exponential backoff
// - Hot-reload server configuration without downtime
// - Tool registration and routing to servers
// - Health monitoring and status reporting

import { EventEmitter } from "events";
import { MCPClient, type MCPServerConfig, type AnthropicCompatibleTool } from "./mcp-client.js";
import { type AnthropicTool } from "../providers/provider-types.js";

/** Status of an MCP server */
export type MCPServerStatus =
  | "stopped"     // Not running
  | "starting"    // Currently starting
  | "running"     // Running and healthy
  | "crashed"     // Crashed, waiting for restart
  | "disabled";   // Disabled by configuration

/** Health status of an MCP server */
export interface MCPServerHealth {
  status: MCPServerStatus;
  pid: number | null;
  uptime: number;        // ms since start
  lastError?: string;
  restartCount: number;
  nextRestartAt?: number; // timestamp
}

/** Statistics for an MCP server */
export interface MCPServerStats {
  name: string;
  health: MCPServerHealth;
  tools: AnthropicCompatibleTool[];
  toolCallCount: number;
  lastToolCallAt?: number;
}

/** Configuration for MCP server manager */
export interface MCPManagerConfig {
  /** List of MCP servers to manage */
  servers: MCPServerConfig[];
  /** Enable automatic restart on crash */
  autoRestart: boolean;
  /** Maximum restart attempts before giving up (0 = infinite) */
  maxRestartAttempts: number;
  /** Initial restart delay in ms */
  restartDelayMs: number;
  /** Maximum restart delay in ms (exponential backoff cap) */
  maxRestartDelayMs: number;
  /** Backoff multiplier for restarts */
  restartBackoffMultiplier: number;
  /** Health check interval in ms */
  healthCheckIntervalMs: number;
  /** Enable hot-reload when configuration changes */
  hotReloadEnabled: boolean;
}

/** Default MCP manager configuration */
export const DEFAULT_MCP_MANAGER_CONFIG: Partial<MCPManagerConfig> = {
  autoRestart: true,
  maxRestartAttempts: 0, // infinite restarts
  restartDelayMs: 1000,
  maxRestartDelayMs: 60000,
  restartBackoffMultiplier: 2,
  healthCheckIntervalMs: 30000,
  hotReloadEnabled: true,
};

/** Managed MCP server instance with lifecycle */
interface ManagedMCPServer {
  config: MCPServerConfig;
  client: MCPClient | null;
  status: MCPServerStatus;
  startTime: number | null;
  pid: number | null;
  lastError: string | null;
  restartCount: number;
  restartTimer: ReturnType<typeof setTimeout> | null;
  toolCallCount: number;
  lastToolCallAt: number | null;
  tools: AnthropicCompatibleTool[];
}

/** Event types emitted by MCPManager */
export interface MCPManagerEvents {
  "server:start": { name: string; pid: number };
  "server:stop": { name: string; reason: string };
  "server:crash": { name: string; error: string; restartScheduled: boolean };
  "server:restart": { name: string; attempt: number };
  "server:ready": { name: string; toolCount: number };
  "tools:update": { tools: AnthropicTool[] };
  "config:reload": { oldServerCount: number; newServerCount: number };
}

/**
 * MCPManager — manages multiple MCP servers with lifecycle.
 *
 * Usage:
 *   const manager = new MCPManager({
 *     servers: [
 *       { name: "fs", command: "node", args: ["./mcp-server-fs.js"] },
 *       { name: "git", command: "node", args: ["./mcp-server-git.js"] },
 *     ],
 *   });
 *   await manager.start();
 *   const tools = await manager.getAllTools(); // Anthropic-formatted
 *   const result = await manager.callTool("fs_read_file", { path: "./foo.txt" });
 *   await manager.stop();
 */
export class MCPManager extends EventEmitter {
  private config: MCPManagerConfig;
  private servers = new Map<string, ManagedMCPServer>();
  private healthCheckTimer: ReturnType<typeof setInterval> | null = null;
  private isStarted = false;
  private allToolsCache: AnthropicTool[] | null = null;

  constructor(config: MCPManagerConfig) {
    super();
    this.config = { ...DEFAULT_MCP_MANAGER_CONFIG, ...config };
    this.validateConfig();
  }

  /** Validate configuration */
  private validateConfig(): void {
    const names = new Set<string>();
    for (const server of this.config.servers) {
      if (!server.name || server.name.trim() === "") {
        throw new Error("MCP server name is required");
      }
      if (names.has(server.name)) {
        throw new Error(`Duplicate MCP server name: ${server.name}`);
      }
      names.add(server.name);
      if (!server.command || server.command.trim() === "") {
        throw new Error(`MCP server "${server.name}" missing command`);
      }
      if (!Array.isArray(server.args)) {
        throw new Error(`MCP server "${server.name}" args must be an array`);
      }
    }
  }

  /** Start all configured MCP servers */
  async start(): Promise<void> {
    if (this.isStarted) {
      return;
    }

    this.isStarted = true;

    // Initialize all servers
    for (const serverConfig of this.config.servers) {
      this.initializeServer(serverConfig);
    }

    // Start all servers
    const startPromises = Array.from(this.servers.values())
      .filter(s => s.status !== "disabled")
      .map(s => this.startServer(s.config.name));

    await Promise.allSettled(startPromises);

    // Start health check timer
    if (this.config.healthCheckIntervalMs > 0) {
      this.healthCheckTimer = setInterval(() => {
        this.performHealthCheck();
      }, this.config.healthCheckIntervalMs);
    }

    this.emit("tools:update", { tools: await this.getAllTools() });
  }

  /** Initialize a server entry (without starting) */
  private initializeServer(config: MCPServerConfig): void {
    this.servers.set(config.name, {
      config,
      client: null,
      status: "stopped",
      startTime: null,
      pid: null,
      lastError: null,
      restartCount: 0,
      restartTimer: null,
      toolCallCount: 0,
      lastToolCallAt: null,
      tools: [],
    });
  }

  /** Start a specific server */
  private async startServer(name: string): Promise<void> {
    const server = this.servers.get(name);
    if (!server) {
      throw new Error(`Server "${name}" not found`);
    }

    if (server.status === "running" || server.status === "starting") {
      return;
    }

    server.status = "starting";
    server.lastError = null;

    try {
      // Create and connect the client
      const client = new MCPClient(server.config);
      await client.connect();

      server.client = client;
      server.status = "running";
      server.startTime = Date.now();
      server.restartCount = 0;

      // Get the process PID if available
      const pid = this.extractPid(client);
      server.pid = pid;

      // Fetch and cache tools
      server.tools = await client.listTools();

      this.emit("server:start", { name: server.config.name, pid: pid ?? 0 });
      this.emit("server:ready", { name: server.config.name, toolCount: server.tools.length });

      // Invalidate tools cache
      this.allToolsCache = null;
      this.emit("tools:update", { tools: await this.getAllTools() });

    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      server.status = "crashed";
      server.lastError = message;
      server.client = null;

      this.emit("server:crash", {
        name: server.config.name,
        error: message,
        restartScheduled: this.config.autoRestart,
      });

      // Schedule restart if enabled
      if (this.config.autoRestart) {
        this.scheduleRestart(server);
      } else {
        this.emit("server:stop", {
          name: server.config.name,
          reason: `Failed to start: ${message}`,
        });
      }
    }
  }

  /** Extract PID from MCP client (if available) */
  private extractPid(client: MCPClient): number | null {
    // Access the internal process if available
    return (client as unknown as { process?: { pid?: number } }).process?.pid ?? null;
  }

  /** Schedule a restart for a crashed server */
  private scheduleRestart(server: ManagedMCPServer): void {
    if (!this.isStarted) {
      return;
    }

    const maxAttempts = this.config.maxRestartAttempts;
    if (maxAttempts > 0 && server.restartCount >= maxAttempts) {
      server.status = "stopped";
      this.emit("server:stop", {
        name: server.config.name,
        reason: `Max restart attempts (${maxAttempts}) reached`,
      });
      return;
    }

    server.restartCount++;
    server.status = "crashed";

    // Calculate delay with exponential backoff
    const baseDelay = this.config.restartDelayMs;
    const multiplier = this.config.restartBackoffMultiplier;
    const delay = Math.min(
      baseDelay * Math.pow(multiplier, server.restartCount - 1),
      this.config.maxRestartDelayMs
    );

    const nextRestartAt = Date.now() + delay;

    this.emit("server:restart", {
      name: server.config.name,
      attempt: server.restartCount,
    });

    server.restartTimer = setTimeout(async () => {
      server.restartTimer = null;
      await this.startServer(server.config.name);
    }, delay);
  }

  /** Stop a specific server */
  private async stopServer(name: string, reason = "manual"): Promise<void> {
    const server = this.servers.get(name);
    if (!server) {
      return;
    }

    // Clear restart timer
    if (server.restartTimer) {
      clearTimeout(server.restartTimer);
      server.restartTimer = null;
    }

    // Disconnect client
    if (server.client) {
      try {
        await server.client.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      server.client = null;
    }

    server.status = "stopped";
    server.startTime = null;
    server.pid = null;

    this.emit("server:stop", { name: server.config.name, reason });
  }

  /** Stop all MCP servers */
  async stop(): Promise<void> {
    this.isStarted = false;

    // Clear health check timer
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }

    // Stop all servers
    const stopPromises = Array.from(this.servers.values()).map(s =>
      this.stopServer(s.config.name, "manager stopped")
    );

    await Promise.allSettled(stopPromises);
  }

  /** Perform health check on all servers */
  private performHealthCheck(): void {
    for (const server of this.servers.values()) {
      if (server.status !== "running") {
        continue;
      }

      // Check if client is still connected
      if (!server.client) {
        this.handleServerCrash(server, "Client is null");
        continue;
      }

      // TODO: Add ping/pong health check when MCP protocol supports it
      // For now, we rely on process exit detection in the client
    }
  }

  /** Handle server crash */
  private handleServerCrash(server: ManagedMCPServer, error: string): void {
    if (server.status !== "running") {
      return;
    }

    server.status = "crashed";
    server.lastError = error;

    this.emit("server:crash", {
      name: server.config.name,
      error,
      restartScheduled: this.config.autoRestart,
    });

    // Schedule restart if enabled
    if (this.config.autoRestart) {
      this.scheduleRestart(server);
    }
  }

  /** Get all tools from all servers in Anthropic format */
  async getAllTools(): Promise<AnthropicTool[]> {
    if (this.allToolsCache) {
      return this.allToolsCache;
    }

    const allTools: AnthropicTool[] = [];

    for (const server of this.servers.values()) {
      if (server.status === "running" && server.tools.length > 0) {
        // Add server name prefix to tool names for routing
        for (const tool of server.tools) {
          allTools.push({
            name: `${server.config.name}:${tool.name}`,
            description: `[${server.config.name}] ${tool.description}`,
            input_schema: tool.input_schema,
          });
        }
      }
    }

    this.allToolsCache = allTools;
    return allTools;
  }

  /** Call a tool on the appropriate server */
  async callTool(toolName: string, input: unknown): Promise<string> {
    // Parse server name from tool name (format: "server:tool")
    const colonIndex = toolName.indexOf(":");
    if (colonIndex === -1) {
      throw new Error(`Invalid tool name format: "${toolName}". Expected "server:tool"`);
    }

    const serverName = toolName.slice(0, colonIndex);
    const actualToolName = toolName.slice(colonIndex + 1);

    const server = this.servers.get(serverName);
    if (!server) {
      throw new Error(`Server "${serverName}" not found`);
    }

    if (server.status !== "running" || !server.client) {
      throw new Error(`Server "${serverName}" is not running (status: ${server.status})`);
    }

    // Record tool call statistics
    server.toolCallCount++;
    server.lastToolCallAt = Date.now();

    try {
      return await server.client.callTool(actualToolName, input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      server.lastError = message;

      // Check if server crashed
      if (message.includes("exited") || message.includes("closed")) {
        this.handleServerCrash(server, message);
      }

      throw error;
    }
  }

  /** Get health status of all servers */
  getHealthStatus(): Record<string, MCPServerHealth> {
    const result: Record<string, MCPServerHealth> = {};

    for (const [name, server] of this.servers) {
      result[name] = {
        status: server.status,
        pid: server.pid,
        uptime: server.startTime ? Date.now() - server.startTime : 0,
        lastError: server.lastError ?? undefined,
        restartCount: server.restartCount,
        nextRestartAt: server.restartTimer
          ? Date.now() + (server as any).restartDelayMs
          : undefined,
      };
    }

    return result;
  }

  /** Get statistics for all servers */
  getStats(): MCPServerStats[] {
    const stats: MCPServerStats[] = [];

    for (const server of this.servers.values()) {
      stats.push({
        name: server.config.name,
        health: {
          status: server.status,
          pid: server.pid,
          uptime: server.startTime ? Date.now() - server.startTime : 0,
          lastError: server.lastError ?? undefined,
          restartCount: server.restartCount,
        },
        tools: server.tools,
        toolCallCount: server.toolCallCount,
        lastToolCallAt: server.lastToolCallAt ?? undefined,
      });
    }

    return stats;
  }

  /** Get tool handlers for use with requestWithTools */
  getToolHandlers(): Record<string, (input: unknown) => Promise<string>> {
    const handlers: Record<string, (input: unknown) => Promise<string>> = {};

    for (const server of this.servers.values()) {
      for (const tool of server.tools) {
        const fullToolName = `${server.config.name}:${tool.name}`;
        handlers[fullToolName] = async (input: unknown) => {
          return this.callTool(fullToolName, input);
        };
      }
    }

    return handlers;
  }

  /** Hot-reload configuration */
  async reloadConfig(newConfig: MCPManagerConfig): Promise<void> {
    const oldServerCount = this.servers.size;

    // Validate new config
    const tempManager = { config: { ...DEFAULT_MCP_MANAGER_CONFIG, ...newConfig } };
    const names = new Set<string>();
    for (const server of newConfig.servers) {
      if (names.has(server.name)) {
        throw new Error(`Duplicate MCP server name: ${server.name}`);
      }
      names.add(server.name);
    }

    // Stop and remove servers that are no longer in config
    for (const [name, server] of this.servers) {
      const stillExists = newConfig.servers.some(s => s.name === name);
      if (!stillExists) {
        await this.stopServer(name, "removed from config");
        this.servers.delete(name);
      }
    }

    // Update config
    this.config = { ...DEFAULT_MCP_MANAGER_CONFIG, ...newConfig };

    // Add or update servers
    for (const serverConfig of newConfig.servers) {
      const existing = this.servers.get(serverConfig.name);

      if (!existing) {
        // New server
        this.initializeServer(serverConfig);
        if (this.isStarted) {
          await this.startServer(serverConfig.name);
        }
      } else if (
        existing.config.command !== serverConfig.command ||
        JSON.stringify(existing.config.args) !== JSON.stringify(serverConfig.args) ||
        JSON.stringify(existing.config.env) !== JSON.stringify(serverConfig.env)
      ) {
        // Server config changed - restart it
        await this.stopServer(serverConfig.name, "config changed");
        this.initializeServer(serverConfig);
        if (this.isStarted) {
          await this.startServer(serverConfig.name);
        }
      }
    }

    // Restart health check timer with new interval
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
    }
    if (this.isStarted && this.config.healthCheckIntervalMs > 0) {
      this.healthCheckTimer = setInterval(() => {
        this.performHealthCheck();
      }, this.config.healthCheckIntervalMs);
    }

    // Invalidate tools cache and emit update
    this.allToolsCache = null;
    this.emit("tools:update", { tools: await this.getAllTools() });
    this.emit("config:reload", {
      oldServerCount,
      newServerCount: this.servers.size,
    });
  }

  /** Check if the manager is started */
  isActive(): boolean {
    return this.isStarted;
  }

  /** Get number of running servers */
  getRunningServerCount(): number {
    let count = 0;
    for (const server of this.servers.values()) {
      if (server.status === "running") {
        count++;
      }
    }
    return count;
  }

  /** Get number of available tools */
  async getToolCount(): Promise<number> {
    if (this.allToolsCache) {
      return this.allToolsCache.length;
    }
    const tools = await this.getAllTools();
    return tools.length;
  }

  /** Start a specific server by name (for manual control) */
  async startServerByName(name: string): Promise<void> {
    return this.startServer(name);
  }

  /** Stop a specific server by name (for manual control) */
  async stopServerByName(name: string): Promise<void> {
    return this.stopServer(name, "manual");
  }

  /** Restart a specific server by name */
  async restartServer(name: string): Promise<void> {
    await this.stopServer(name, "restart requested");
    await this.startServer(name);
  }
}

/**
 * Create and start an MCPManager in one call.
 */
export async function createMCPManager(config: MCPManagerConfig): Promise<MCPManager> {
  const manager = new MCPManager(config);
  await manager.start();
  return manager;
}

/** Type guard for checking if a tool name is an MCP tool */
export function isMCPTool(toolName: string): boolean {
  return toolName.includes(":");
}

/** Extract server name from MCP tool name */
export function extractServerName(toolName: string): string {
  const colonIndex = toolName.indexOf(":");
  if (colonIndex === -1) {
    throw new Error(`Not an MCP tool name: "${toolName}"`);
  }
  return toolName.slice(0, colonIndex);
}

/** Extract tool name from MCP tool name */
export function extractToolName(toolName: string): string {
  const colonIndex = toolName.indexOf(":");
  if (colonIndex === -1) {
    throw new Error(`Not an MCP tool name: "${toolName}"`);
  }
  return toolName.slice(colonIndex + 1);
}
