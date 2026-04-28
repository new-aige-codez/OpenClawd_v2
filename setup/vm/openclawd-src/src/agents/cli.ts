// ─── OpenClawd: Agent Management CLI Commands ───────────────────────────────────────
// Slash commands for managing multi-agent configuration at runtime.

import type { CommandHandler, CommandContext } from "../commands/command-dispatcher.js";
import { getAgentManager } from "./manager.js";
import { getAgentSessionManager } from "./sessions.js";
import { getChannelRouter } from "./routing.js";
import { buildSystemPrompt } from "./persona.js";
import type { AgentConfig, AgentPersonality, AgentStatus } from "./config.js";

/**
 * Register all agent management commands with the dispatcher
 */
export function registerAgentCommands(dispatcher: { register(name: string, description: string, handler: CommandHandler): void }): void {
  // List all agents
  dispatcher.register(
    "/agents",
    "List all configured agents with their status",
    listAgentsCommand
  );

  // Show agent details
  dispatcher.register(
    "/agent",
    "Show details for a specific agent (usage: /agent <id>)",
    showAgentCommand
  );

  // Create a new agent
  dispatcher.register(
    "/agent-create",
    "Create a new agent (usage: /agent-create <id> <name> <personality>)",
    createAgentCommand
  );

  // Update an agent
  dispatcher.register(
    "/agent-update",
    "Update agent properties (usage: /agent-update <id> <field> <value>)",
    updateAgentCommand
  );

  // Set agent status
  dispatcher.register(
    "/agent-status",
    "Set agent status (usage: /agent-status <id> <active|paused|archived>)",
    setAgentStatusCommand
  );

  // Delete an agent
  dispatcher.register(
    "/agent-delete",
    "Delete an agent (usage: /agent-delete <id>)",
    deleteAgentCommand
  );

  // Show agent usage stats
  dispatcher.register(
    "/agent-stats",
    "Show usage statistics for an agent (usage: /agent-stats <id>)",
    agentStatsCommand
  );

  // Test channel routing
  dispatcher.register(
    "/route-test",
    "Test which agent handles a channel (usage: /route-test <channel>)",
    routeTestCommand
  );

  // Show agent sessions
  dispatcher.register(
    "/agent-sessions",
    "Show active sessions for an agent (usage: /agent-sessions <id>)",
    agentSessionsCommand
  );

  // Reload agent configuration
  dispatcher.register(
    "/agents-reload",
    "Reload agent configuration from file",
    reloadAgentsCommand
  );
}

/**
 * List all agents
 */
const listAgentsCommand: CommandHandler = async (ctx: CommandContext) => {
  const manager = getAgentManager();
  const agents = manager.getAgents();

  if (agents.length === 0) {
    await ctx.sendReply("No agents configured. Use /agent-create to create one.");
    return;
  }

  const lines = ["📋 Configured Agents:", ""];
  const activeCount = agents.filter((a) => a.status === "active").length;

  for (const agent of agents) {
    const statusIcon = agent.status === "active" ? "🟢" : agent.status === "paused" ? "⏸️" : "📦";
    const routeCount = agent.channelRoutes.length;
    lines.push(
      `${statusIcon} **${agent.name}** (\`${agent.id}\`)`
    );
    lines.push(`   Status: ${agent.status} | Routes: ${routeCount} | Model: ${agent.model}`);
    if (agent.description) {
      lines.push(`   ${agent.description}`);
    }
    lines.push("");
  }

  lines.push(`Total: ${agents.length} agents (${activeCount} active)`);
  await ctx.sendReply(lines.join("\n"));
};

/**
 * Show agent details
 */
const showAgentCommand: CommandHandler = async (ctx: CommandContext) => {
  const args = ctx.args.trim();
  if (!args) {
    await ctx.sendReply("Usage: /agent <agent-id>\n\nExample: /agent support-bot");
    return;
  }

  const manager = getAgentManager();
  const agent = manager.getAgent(args);

  if (!agent) {
    await ctx.sendReply(`❌ Agent not found: \`${args}\`\n\nUse /agents to list all agents.`);
    return;
  }

  const lines = [
    `🤖 **${agent.name}**`,
    "",
    `**ID:** \`${agent.id}\``,
    `**Status:** ${agent.status}`,
    `**Personality:** ${agent.personality}`,
    `**Model:** ${agent.model}`,
    `**Provider:** ${agent.provider}`,
  ];

  if (agent.description) {
    lines.push(`**Description:** ${agent.description}`);
  }

  if (agent.systemPrompt) {
    lines.push(`**Custom Prompt:** ${agent.systemPrompt.slice(0, 100)}...`);
  }

  lines.push("");
  lines.push("**Channel Routes:**");

  if (agent.channelRoutes.length === 0) {
    lines.push("  (none configured)");
  } else {
    for (const route of agent.channelRoutes.sort((a, b) => b.priority - a.priority)) {
      lines.push(`  - Priority ${route.priority}: ${route.strategy} = \`${route.pattern}\``);
    }
  }

  if (agent.tags.length > 0) {
    lines.push("");
    lines.push(`**Tags:** ${agent.tags.join(", ")}`);
  }

  // Get session stats
  const sessionManager = getAgentSessionManager();
  const sessionCount = sessionManager.getAgentSessionCount(agent.id);
  lines.push("");
  lines.push(`**Active Sessions:** ${sessionCount}`);

  await ctx.sendReply(lines.join("\n"));
};

/**
 * Create a new agent
 */
const createAgentCommand: CommandHandler = async (ctx: CommandContext) => {
  const parts = ctx.args.trim().split(/\s+/);
  if (parts.length < 3) {
    await ctx.sendReply(
      "Usage: /agent-create <id> <name> <personality>\n" +
      "\n" +
      "Personalities: professional, friendly, technical, creative, concise, custom\n" +
      "\n" +
      "Example: /agent-create support \"Support Bot\" friendly"
    );
    return;
  }

  const [id, name, personalityStr] = parts;
  const personality = personalityStr.toLowerCase() as AgentPersonality;

  const validPersonalities: AgentPersonality[] = [
    "professional",
    "friendly",
    "technical",
    "creative",
    "concise",
    "custom",
  ];

  if (!validPersonalities.includes(personality)) {
    await ctx.sendReply(
      `❌ Invalid personality: \`${personalityStr}\`\n\n` +
      `Valid personalities: ${validPersonalities.join(", ")}`
    );
    return;
  }

  const manager = getAgentManager();

  try {
    const newAgent: AgentConfig = {
      id,
      name: name.replace(/^["']|["']$/g, ""), // Remove quotes
      description: `Agent created via CLI`,
      status: "active",
      personality,
      model: "claude-sonnet-4-20250514",
      provider: "claude-runner",
      channelRoutes: [
        {
          strategy: "prefix",
          pattern: `${id}:`,
          priority: 100,
        },
      ],
      sharedMemory: false,
      tags: ["cli-created"],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await manager.createAgent(newAgent);

    await ctx.sendReply(
      `✅ Agent created!\n\n` +
      `**ID:** \`${id}\`\n` +
      `**Name:** ${name}\n` +
      `**Personality:** ${personality}\n\n` +
      `Configure routes with: /agent-update ${id} routes ...`
    );
  } catch (error) {
    await ctx.sendReply(
      `❌ Failed to create agent: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

/**
 * Update an agent
 */
const updateAgentCommand: CommandHandler = async (ctx: CommandContext) => {
  const parts = ctx.args.trim().split(/\s+/);
  if (parts.length < 3) {
    await ctx.sendReply(
      "Usage: /agent-update <id> <field> <value>\n" +
      "\n" +
      "Fields: name, description, model, provider, status, tags, route\n" +
      "\n" +
      "Examples:\n" +
      "  /agent-update support name \"Customer Support\"\n" +
      "  /agent-update support model gpt-4-turbo\n" +
      "  /agent-update support tags support,customers\n" +
      "  /agent-update support route prefix telegram: 100"
    );
    return;
  }

  const [id, field, ...valueParts] = parts;
  const value = valueParts.join(" ");

  const manager = getAgentManager();
  const agent = manager.getAgent(id);

  if (!agent) {
    await ctx.sendReply(`❌ Agent not found: \`${id}\``);
    return;
  }

  try {
    switch (field.toLowerCase()) {
      case "name": {
        await manager.updateAgent(id, { name: value.replace(/^["']|["']$/g, "") });
        await ctx.sendReply(`✅ Updated agent name to: ${value}`);
        break;
      }
      case "description": {
        await manager.updateAgent(id, { description: value.replace(/^["']|["']$/g, "") });
        await ctx.sendReply(`✅ Updated agent description`);
        break;
      }
      case "model": {
        await manager.updateAgent(id, { model: value });
        await ctx.sendReply(`✅ Updated model to: ${value}`);
        break;
      }
      case "provider": {
        const validProviders = ["anthropic", "ollama", "openai", "claude-runner"];
        if (!validProviders.includes(value)) {
          await ctx.sendReply(`❌ Invalid provider. Valid: ${validProviders.join(", ")}`);
          return;
        }
        await manager.updateAgent(id, { provider: value as any });
        await ctx.sendReply(`✅ Updated provider to: ${value}`);
        break;
      }
      case "tags": {
        const tags = value.split(",").map((t) => t.trim());
        await manager.updateAgent(id, { tags });
        await ctx.sendReply(`✅ Updated tags: ${tags.join(", ")}`);
        break;
      }
      case "route": {
        // Usage: /agent-update <id> route <strategy> <pattern> <priority>
        const routeParts = ctx.args.trim().split(/\s+/).slice(2);
        if (routeParts.length < 3) {
          await ctx.sendReply(
            "Usage: /agent-update <id> route <strategy> <pattern> <priority>\n" +
            "\n" +
            "Strategies: prefix, regex, exact, default\n" +
            "\n" +
            "Example: /agent-update support route prefix telegram: 100"
          );
          return;
        }
        const [strategy, pattern, priorityStr] = routeParts;
        const priority = parseInt(priorityStr, 10);
        if (isNaN(priority)) {
          await ctx.sendReply(`❌ Invalid priority: ${priorityStr}`);
          return;
        }
        const updatedRoutes = [...agent.channelRoutes, { strategy: strategy as any, pattern, priority }];
        await manager.updateAgent(id, { channelRoutes: updatedRoutes });
        await ctx.sendReply(`✅ Added route: ${strategy} \`${pattern}\` (priority ${priority})`);
        break;
      }
      default: {
        await ctx.sendReply(`❌ Unknown field: ${field}\n\nValid fields: name, description, model, provider, tags, route`);
        return;
      }
    }
  } catch (error) {
    await ctx.sendReply(`❌ Failed to update agent: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/**
 * Set agent status
 */
const setAgentStatusCommand: CommandHandler = async (ctx: CommandContext) => {
  const parts = ctx.args.trim().split(/\s+/);
  if (parts.length < 2) {
    await ctx.sendReply("Usage: /agent-status <id> <active|paused|archived>");
    return;
  }

  const [id, statusStr] = parts;
  const status = statusStr.toLowerCase() as AgentStatus;

  const validStatuses: AgentStatus[] = ["active", "paused", "archived"];

  if (!validStatuses.includes(status)) {
    await ctx.sendReply(`❌ Invalid status: ${statusStr}\n\nValid statuses: ${validStatuses.join(", ")}`);
    return;
  }

  const manager = getAgentManager();

  try {
    await manager.setAgentStatus(id, status);
    await ctx.sendReply(`✅ Agent \`${id}\` status set to: ${status}`);
  } catch (error) {
    await ctx.sendReply(`❌ Failed to set status: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/**
 * Delete an agent
 */
const deleteAgentCommand: CommandHandler = async (ctx: CommandContext) => {
  const id = ctx.args.trim();
  if (!id) {
    await ctx.sendReply("Usage: /agent-delete <id>");
    return;
  }

  const manager = getAgentManager();

  try {
    await manager.deleteAgent(id);
    await ctx.sendReply(`✅ Agent deleted: \`${id}\``);
  } catch (error) {
    await ctx.sendReply(`❌ Failed to delete agent: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/**
 * Show agent usage statistics
 */
const agentStatsCommand: CommandHandler = async (ctx: CommandContext) => {
  const id = ctx.args.trim();
  if (!id) {
    await ctx.sendReply("Usage: /agent-stats <id>");
    return;
  }

  const manager = getAgentManager();
  const agent = manager.getAgent(id);
  const usage = manager.getAgentUsage(id);
  const runtime = manager.getAgentRuntime(id);

  if (!agent || !runtime) {
    await ctx.sendReply(`❌ Agent not found: \`${id}\``);
    return;
  }

  const sessionManager = getAgentSessionManager();
  const sessions = sessionManager.getAgentSessions(id);

  const lines = [
    `📊 **Usage Statistics for ${agent.name}** (\`${id}\`)`,
    "",
    `**Tokens Used:**`,
    `  Input: ${usage.inputTokens.toLocaleString()}`,
    `  Output: ${usage.outputTokens.toLocaleString()}`,
    `  Total: ${(usage.inputTokens + usage.outputTokens).toLocaleString()}`,
    "",
    `**Requests:** ${usage.requestCount.toLocaleString()}`,
    "",
    `**Sessions:**`,
    `  Total: ${sessions.length}`,
    `  Active: ${sessions.filter((s) => s.status === "active").length}`,
    "",
    `**Last Activity:** ${new Date(runtime.lastActivity).toLocaleString()}`,
  ];

  await ctx.sendReply(lines.join("\n"));
};

/**
 * Test channel routing
 */
const routeTestCommand: CommandHandler = async (ctx: CommandContext) => {
  const channel = ctx.args.trim();
  if (!channel) {
    await ctx.sendReply("Usage: /route-test <channel>\n\nExample: /route-test telegram:123456789");
    return;
  }

  const router = getChannelRouter();
  const result = router.route(channel);

  if (!result) {
    await ctx.sendReply(`❌ No agent matched for channel: \`${channel}\`\n\nCheck your agent routing configurations.`);
    return;
  }

  const lines = [
    `🔀 **Routing Result for:** \`${channel}\``,
    "",
    `**Agent:** ${result.agent.name} (\`${result.agent.id}\`)`,
    `**Route:** ${result.route.strategy} = \`${result.route.pattern}\``,
    `**Priority:** ${result.route.priority}`,
    `**System Prompt:** ${result.systemPrompt.slice(0, 100)}...`,
  ];

  await ctx.sendReply(lines.join("\n"));
};

/**
 * Show agent sessions
 */
const agentSessionsCommand: CommandHandler = async (ctx: CommandContext) => {
  const id = ctx.args.trim();
  if (!id) {
    await ctx.sendReply("Usage: /agent-sessions <id>");
    return;
  }

  const manager = getAgentManager();
  const agent = manager.getAgent(id);

  if (!agent) {
    await ctx.sendReply(`❌ Agent not found: \`${id}\``);
    return;
  }

  const sessionManager = getAgentSessionManager();
  const sessions = sessionManager.getAgentSessions(id);

  if (sessions.length === 0) {
    await ctx.sendReply(`No sessions found for agent: ${agent.name}`);
    return;
  }

  const lines = [
    `💬 **Sessions for ${agent.name}** (\`${id}\`)`,
    "",
    `Total: ${sessions.length}`,
    "",
  ];

  const activeSessions = sessions.filter((s) => s.status === "active").slice(0, 10);
  if (activeSessions.length > 0) {
    lines.push("**Active Sessions:**");
    for (const session of activeSessions) {
      lines.push(
        `  \`${session.channelKey}\` — ${session.messageCount} messages, ${session.tokensUsed || 0} tokens`
      );
    }
  }

  await ctx.sendReply(lines.join("\n"));
};

/**
 * Reload agent configuration
 */
const reloadAgentsCommand: CommandHandler = async (ctx: CommandContext) => {
  const manager = getAgentManager();

  try {
    await manager.loadAgents();
    const agentCount = manager.getAgents().length;
    await ctx.sendReply(`✅ Agent configuration reloaded\n\n${agentCount} agents loaded.`);
  } catch (error) {
    await ctx.sendReply(`❌ Failed to reload: ${error instanceof Error ? error.message : String(error)}`);
  }
};
