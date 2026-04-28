// ─── ClaudeClaw OS: Orchestrator ─────────────────────────────────────────────
// Multi-agent orchestration with @agent delegation syntax, YAML config loading,
// inter-agent task system, and hive mind integration.

import { readFile, readdir, writeFile } from "fs/promises";
import { join, extname } from "path";
import { existsSync, mkdirSync } from "fs";
import { getMemoryStore } from "./memory/index.js";
import { getMissionQueue, type CreateTaskOptions } from "./mission.js";
import { getSecurityManager } from "./security.js";
import { flags } from "./feature-flags.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AgentYamlConfig {
  id: string;
  name: string;
  description?: string;
  personality?: string;
  systemPrompt?: string;
  model?: string;
  provider?: string;
  status?: "active" | "paused" | "archived";
  channels?: Array<{ platform: string; chatId: string }>;
  tags?: string[];
  /** MCP servers this agent has access to (inline, not separate JSON) */
  mcpServers?: Array<{
    name: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  }>;
  /** Telegram bot token for this agent (if it has its own bot) */
  telegramToken?: string;
  metadata?: Record<string, unknown>;
}

export interface DelegationRequest {
  /** Source agent or user who is delegating */
  fromAgent: string;
  /** Target agent ID (parsed from @agent syntax) */
  toAgent: string;
  /** The message/task to delegate */
  message: string;
  /** Chat context */
  chatId: string;
  /** Priority for the delegation */
  priority?: "critical" | "high" | "normal" | "low";
}

export interface DelegationResult {
  success: boolean;
  agentId: string;
  response?: string;
  taskId?: string;
  error?: string;
}

export interface InterAgentTask {
  fromAgent: string;
  toAgent: string;
  message: string;
  chatId: string;
  taskId: string;
}

// ─── YAML Parser (minimal, no dependency) ────────────────────────────────────
// Handles the subset of YAML needed for agent configs:
// key: value, lists with -, nested objects with indentation

function parseSimpleYaml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = text.split("\n");
  let currentKey = "";
  let currentList: unknown[] | null = null;
  let currentObj: Record<string, string> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");

    // Skip comments and empty lines
    if (line.trim().startsWith("#") || line.trim() === "") {
      if (currentList && currentObj) {
        currentList.push(currentObj);
        currentObj = null;
      }
      continue;
    }

    // List item
    if (line.match(/^\s+-\s+/)) {
      const content = line.replace(/^\s+-\s+/, "").trim();

      if (!currentList) {
        currentList = [];
      }

      // Flush previous object
      if (currentObj && !content.includes(":")) {
        currentList.push(currentObj);
        currentObj = null;
      }

      if (content.includes(":")) {
        // Object in list: - key: value
        if (!currentObj) currentObj = {};
        const [k, ...vParts] = content.split(":");
        currentObj[k.trim()] = vParts.join(":").trim().replace(/^["']|["']$/g, "");
      } else {
        // Simple list item
        if (currentObj) {
          currentList.push(currentObj);
          currentObj = null;
        }
        currentList.push(content.replace(/^["']|["']$/g, ""));
      }
      continue;
    }

    // Nested object property (indented, within a list item)
    if (line.match(/^\s{4,}\w/) && currentObj) {
      const content = line.trim();
      if (content.includes(":")) {
        const [k, ...vParts] = content.split(":");
        currentObj[k.trim()] = vParts.join(":").trim().replace(/^["']|["']$/g, "");
      }
      continue;
    }

    // Top-level key: value
    const kvMatch = line.match(/^(\w[\w-]*)\s*:\s*(.*)/);
    if (kvMatch) {
      // Flush previous list/obj
      if (currentList) {
        if (currentObj) {
          currentList.push(currentObj);
          currentObj = null;
        }
        result[currentKey] = currentList;
        currentList = null;
      }

      const [, key, rawValue] = kvMatch;
      const value = rawValue.trim().replace(/^["']|["']$/g, "");
      currentKey = key;

      if (value === "" || value === "|" || value === ">") {
        // Next lines might be a list or block
        continue;
      }

      // Parse booleans/numbers
      if (value === "true") result[key] = true;
      else if (value === "false") result[key] = false;
      else if (/^-?\d+$/.test(value)) result[key] = parseInt(value, 10);
      else if (/^-?\d+\.\d+$/.test(value)) result[key] = parseFloat(value);
      else result[key] = value;
    }
  }

  // Flush final list/obj
  if (currentList) {
    if (currentObj) {
      currentList.push(currentObj);
    }
    result[currentKey] = currentList;
  }

  return result;
}

// ─── Orchestrator ────────────────────────────────────────────────────────────

export class Orchestrator {
  private agents = new Map<string, AgentYamlConfig>();
  private configDir: string;

  constructor(configDir?: string) {
    this.configDir = configDir
      ?? process.env.CLAUDECLAW_CONFIG
      ?? join(process.cwd(), "agents");
  }

  /** Load all agent.yaml files from the config directory */
  async loadAgents(): Promise<number> {
    if (!existsSync(this.configDir)) {
      mkdirSync(this.configDir, { recursive: true });
      console.log(`[orchestrator] Created agents directory: ${this.configDir}`);
      return 0;
    }

    const files = await readdir(this.configDir);
    const yamlFiles = files.filter((f) =>
      f.endsWith(".yaml") || f.endsWith(".yml")
    );

    this.agents.clear();

    for (const file of yamlFiles) {
      try {
        const content = await readFile(join(this.configDir, file), "utf-8");
        const parsed = parseSimpleYaml(content) as unknown as AgentYamlConfig;

        if (!parsed.id) {
          // Use filename without extension as ID
          parsed.id = file.replace(/\.(yaml|yml)$/, "");
        }

        if (!parsed.name) parsed.name = parsed.id;
        if (!parsed.status) parsed.status = "active";

        this.agents.set(parsed.id, parsed);
      } catch (err) {
        console.warn(`[orchestrator] Failed to load ${file}:`, err);
      }
    }

    console.log(`[orchestrator] Loaded ${this.agents.size} agent(s) from ${this.configDir}`);
    return this.agents.size;
  }

  /** Get all loaded agents */
  getAgents(): AgentYamlConfig[] {
    return Array.from(this.agents.values());
  }

  /** Get a specific agent by ID */
  getAgent(id: string): AgentYamlConfig | undefined {
    return this.agents.get(id);
  }

  /** Check if a message contains @agent delegation syntax */
  parseDelegation(message: string, fromAgent = "user"): DelegationRequest | null {
    // Match @agentId at the start of the message
    const match = message.match(/^@(\w[\w-]*)\s+([\s\S]+)/);
    if (!match) return null;

    const [, toAgent, text] = match;

    // Verify the target agent exists
    if (!this.agents.has(toAgent)) return null;

    return {
      fromAgent,
      toAgent,
      message: text.trim(),
      chatId: "",
      priority: "normal",
    };
  }

  /** Execute a delegation — creates an inter-agent task */
  async delegate(request: DelegationRequest): Promise<DelegationResult> {
    const targetAgent = this.agents.get(request.toAgent);
    if (!targetAgent) {
      return {
        success: false,
        agentId: request.toAgent,
        error: `Agent "${request.toAgent}" not found`,
      };
    }

    if (targetAgent.status !== "active") {
      return {
        success: false,
        agentId: request.toAgent,
        error: `Agent "${request.toAgent}" is ${targetAgent.status}`,
      };
    }

    // Create a mission task for the delegation
    const queue = getMissionQueue();
    const task = queue.create({
      title: `@${request.toAgent}: ${request.message.slice(0, 60)}`,
      description: request.message,
      priority: request.priority,
      assignee: request.toAgent,
      createdBy: request.fromAgent,
      tags: ["delegation", `from:${request.fromAgent}`, `to:${request.toAgent}`],
      metadata: { chatId: request.chatId, delegationType: "direct" },
    });

    // Log to hive mind
    const memoryStore = getMemoryStore();
    memoryStore.logHiveActivity(
      request.fromAgent,
      task.id,
      "delegate",
      `Delegated to @${request.toAgent}: ${request.message.slice(0, 100)}`
    );

    // Audit
    const sec = getSecurityManager();
    sec?.audit("command_executed", request.fromAgent, request.chatId,
      `Delegation: @${request.toAgent} — ${request.message.slice(0, 60)}`
    );

    return {
      success: true,
      agentId: request.toAgent,
      taskId: task.id,
    };
  }

  /** Get pending tasks delegated to a specific agent */
  getAgentTasks(agentId: string): ReturnType<typeof getMissionQueue.prototype.list> {
    const queue = getMissionQueue();
    return queue.list({ assignee: agentId, status: "pending" });
  }

  /** Save a new agent config as YAML */
  async saveAgent(config: AgentYamlConfig): Promise<void> {
    const filename = `${config.id}.yaml`;
    const filepath = join(this.configDir, filename);

    const lines: string[] = [
      `# Agent: ${config.name}`,
      `id: ${config.id}`,
      `name: ${config.name}`,
    ];

    if (config.description) lines.push(`description: ${config.description}`);
    if (config.personality) lines.push(`personality: ${config.personality}`);
    if (config.model) lines.push(`model: ${config.model}`);
    if (config.provider) lines.push(`provider: ${config.provider}`);
    if (config.status) lines.push(`status: ${config.status}`);
    if (config.telegramToken) lines.push(`telegramToken: ${config.telegramToken}`);

    if (config.systemPrompt) {
      lines.push(`systemPrompt: "${config.systemPrompt.replace(/"/g, '\\"')}"`);
    }

    if (config.tags?.length) {
      lines.push("tags:");
      for (const tag of config.tags) lines.push(`  - ${tag}`);
    }

    if (config.channels?.length) {
      lines.push("channels:");
      for (const ch of config.channels) {
        lines.push(`  - platform: ${ch.platform}`);
        lines.push(`    chatId: ${ch.chatId}`);
      }
    }

    if (config.mcpServers?.length) {
      lines.push("mcpServers:");
      for (const mcp of config.mcpServers) {
        lines.push(`  - name: ${mcp.name}`);
        lines.push(`    command: ${mcp.command}`);
        if (mcp.args?.length) {
          lines.push("    args:");
          for (const arg of mcp.args) lines.push(`      - ${arg}`);
        }
      }
    }

    await writeFile(filepath, lines.join("\n") + "\n", "utf-8");
    this.agents.set(config.id, config);
  }

  /**
   * Decompose and execute a task in parallel across multiple LLM calls.
   * Gated by FEATURE_PARALLEL_ORCHESTRATION — falls through to a single call if off.
   * Returns the synthesized final answer.
   */
  async runInParallel(task: string, fromAgent = "user"): Promise<string> {
    if (!flags.PARALLEL_ORCHESTRATION) {
      // Feature off — single provider call
      const { getProviderRegistry } = await import("./providers/registry.js");
      const registry = getProviderRegistry();
      const result = await registry.chat([{ role: "user", content: task }], { temperature: 0.3 });
      return result.content;
    }

    const { decomposeTask, createParentTask } = await import("./orchestrator/task-decomposer.js");
    const { dispatchParallel } = await import("./orchestrator/parallel-dispatcher.js");

    const parentId = createParentTask(task, fromAgent);
    const plan = await decomposeTask(task, parentId);
    const result = await dispatchParallel(plan);

    // Mark parent task complete
    const queue = getMissionQueue();
    queue.complete(parentId, result.synthesis.slice(0, 500));

    console.log(
      `[orchestrator] Parallel run ${parentId}: ${result.succeeded}/${result.plan.subtasks.length} subtasks, ` +
      `${result.totalDurationMs}ms`
    );

    return result.synthesis;
  }

  /** Delete an agent config file */
  async deleteAgent(id: string): Promise<boolean> {
    const filepath = join(this.configDir, `${id}.yaml`);
    if (!existsSync(filepath)) return false;

    const { unlink } = await import("fs/promises");
    await unlink(filepath);
    this.agents.delete(id);
    return true;
  }

  /** Generate a systemd service file for an agent */
  generateSystemdService(agentId: string, workDir: string): string {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Agent "${agentId}" not found`);

    return [
      `[Unit]`,
      `Description=PiClawd Agent: ${agent.name}`,
      `After=network.target`,
      ``,
      `[Service]`,
      `Type=simple`,
      `User=pi`,
      `WorkingDirectory=${workDir}`,
      `Environment=CLAUDECLAW_AGENT_ID=${agentId}`,
      agent.telegramToken ? `Environment=TELEGRAM_BOT_TOKEN=${agent.telegramToken}` : `# No dedicated Telegram token`,
      `ExecStart=/usr/bin/node --env-file=.env --import tsx src/server.ts`,
      `Restart=always`,
      `RestartSec=5`,
      `StandardOutput=journal`,
      `StandardError=journal`,
      ``,
      `[Install]`,
      `WantedBy=multi-user.target`,
    ].join("\n");
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultOrchestrator: Orchestrator | null = null;

export function getOrchestrator(): Orchestrator {
  if (!defaultOrchestrator) {
    defaultOrchestrator = new Orchestrator();
  }
  return defaultOrchestrator;
}

export function resetOrchestrator(): void {
  defaultOrchestrator = null;
}
