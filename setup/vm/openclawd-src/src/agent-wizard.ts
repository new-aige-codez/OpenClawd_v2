// ─── ClaudeClaw OS: Agent Wizard ─────────────────────────────────────────────
// Telegram commands for creating/managing agents, validating tokens,
// and generating systemd services.

import { getOrchestrator, type AgentYamlConfig } from "./orchestrator.js";

export interface WizardCommandResult {
  text: string;
  handled: boolean;
}

/** Validate a Telegram bot token by calling getMe */
async function validateTelegramToken(token: string): Promise<{ valid: boolean; botName?: string; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { valid: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { ok: boolean; result?: { username?: string } };
    if (data.ok && data.result?.username) {
      return { valid: true, botName: data.result.username };
    }
    return { valid: false, error: "Invalid response" };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Handle agent wizard Telegram commands.
 */
export async function handleWizardCommand(
  text: string,
  userId?: string
): Promise<WizardCommandResult> {
  const trimmed = text.trim();
  const orchestrator = getOrchestrator();

  // /agent_list
  if (trimmed === "/agent_list" || trimmed === "/agents_v2") {
    const agents = orchestrator.getAgents();
    if (agents.length === 0) {
      return { handled: true, text: "No agents configured. Use /agent\\_create to add one." };
    }

    const lines = ["*Agents*", ""];
    for (const a of agents) {
      const status = a.status === "active" ? "ON" : a.status?.toUpperCase() ?? "?";
      const mcp = a.mcpServers?.length ? ` | ${a.mcpServers.length} MCP` : "";
      lines.push(`\`${status}\` *${a.name}* (\`${a.id}\`)${mcp}`);
      if (a.description) lines.push(`  ${a.description}`);
    }

    return { handled: true, text: lines.join("\n") };
  }

  // /agent_create <id> <name> [--model=X] [--personality=X] [--token=X]
  if (trimmed.startsWith("/agent_create ")) {
    const args = trimmed.slice(14).trim();
    const parts = args.split(/\s+/);

    if (parts.length < 2) {
      return {
        handled: true,
        text: [
          "Usage: /agent\\_create <id> <name> [options]",
          "",
          "Options:",
          "  --model=claude-haiku-4-5",
          "  --personality=professional",
          "  --token=<telegram\\_bot\\_token>",
          "  --desc=<description>",
          "",
          "Example:",
          "`/agent_create research-bot ResearchBot --personality=technical --model=claude-sonnet-4-5`",
        ].join("\n"),
      };
    }

    const id = parts[0];
    // Collect non-flag parts as name
    const nameParts: string[] = [];
    let model = "claude-haiku-4-5";
    let personality = "professional";
    let telegramToken: string | undefined;
    let description: string | undefined;

    for (let i = 1; i < parts.length; i++) {
      if (parts[i].startsWith("--model=")) {
        model = parts[i].slice(8);
      } else if (parts[i].startsWith("--personality=")) {
        personality = parts[i].slice(14);
      } else if (parts[i].startsWith("--token=")) {
        telegramToken = parts[i].slice(8);
      } else if (parts[i].startsWith("--desc=")) {
        description = parts[i].slice(7);
      } else {
        nameParts.push(parts[i]);
      }
    }

    const name = nameParts.join(" ") || id;

    // Validate ID
    if (!/^[a-z0-9][\w-]*$/.test(id)) {
      return { handled: true, text: "Agent ID must be a URL-safe slug (lowercase, hyphens, no spaces)." };
    }

    // Check duplicate
    if (orchestrator.getAgent(id)) {
      return { handled: true, text: `Agent \`${id}\` already exists. Delete it first.` };
    }

    // Validate Telegram token if provided
    let botName: string | undefined;
    if (telegramToken) {
      const validation = await validateTelegramToken(telegramToken);
      if (!validation.valid) {
        return { handled: true, text: `Invalid Telegram token: ${validation.error}` };
      }
      botName = validation.botName;
    }

    const config: AgentYamlConfig = {
      id,
      name,
      description,
      personality,
      model,
      provider: "anthropic",
      status: "active",
      telegramToken,
      tags: [],
    };

    await orchestrator.saveAgent(config);

    const lines = [
      `Agent created: *${name}* (\`${id}\`)`,
      `Model: ${model}`,
      `Personality: ${personality}`,
    ];
    if (botName) lines.push(`Telegram bot: @${botName}`);
    lines.push(`\nConfig saved to \`agents/${id}.yaml\``);

    return { handled: true, text: lines.join("\n") };
  }

  // /agent_info <id>
  if (trimmed.startsWith("/agent_info ")) {
    const id = trimmed.slice(12).trim();
    const agent = orchestrator.getAgent(id);
    if (!agent) {
      return { handled: true, text: `Agent \`${id}\` not found.` };
    }

    const lines = [
      `*${agent.name}* (\`${agent.id}\`)`,
      "",
      `Status: ${agent.status}`,
      `Model: ${agent.model ?? "default"}`,
      `Personality: ${agent.personality ?? "default"}`,
      `Provider: ${agent.provider ?? "anthropic"}`,
      agent.description ? `Description: ${agent.description}` : null,
      agent.telegramToken ? `Telegram: configured` : null,
      agent.tags?.length ? `Tags: ${agent.tags.join(", ")}` : null,
      agent.mcpServers?.length ? `MCP Servers: ${agent.mcpServers.map((m) => m.name).join(", ")}` : null,
      agent.channels?.length ? `Channels: ${agent.channels.map((c) => `${c.platform}:${c.chatId}`).join(", ")}` : null,
    ].filter(Boolean);

    return { handled: true, text: lines.join("\n") };
  }

  // /agent_delete <id>
  if (trimmed.startsWith("/agent_delete ")) {
    const id = trimmed.slice(14).trim();
    const deleted = await orchestrator.deleteAgent(id);
    if (deleted) {
      return { handled: true, text: `Agent \`${id}\` deleted.` };
    }
    return { handled: true, text: `Agent \`${id}\` not found.` };
  }

  // /agent_service <id>
  if (trimmed.startsWith("/agent_service ")) {
    const id = trimmed.slice(15).trim();
    try {
      const service = orchestrator.generateSystemdService(id, "/home/pi/openclawd");
      return {
        handled: true,
        text: `Systemd service for \`${id}\`:\n\n\`\`\`\n${service}\n\`\`\`\n\nSave as \`/etc/systemd/system/openclawd-${id}.service\``,
      };
    } catch (err) {
      return { handled: true, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // /agent_reload
  if (trimmed === "/agent_reload") {
    const count = await orchestrator.loadAgents();
    return { handled: true, text: `Reloaded ${count} agent(s) from YAML configs.` };
  }

  // /agent_delegate @agent message (alternative to inline @agent syntax)
  if (trimmed.startsWith("/agent_delegate ")) {
    const rest = trimmed.slice(16).trim();
    const delegation = orchestrator.parseDelegation(rest, userId);
    if (!delegation) {
      return { handled: true, text: "Usage: /agent\\_delegate @agent\\_id <message>" };
    }

    const result = await orchestrator.delegate(delegation);
    if (result.success) {
      return { handled: true, text: `Delegated to @${result.agentId} (task: \`${result.taskId}\`)` };
    }
    return { handled: true, text: `Delegation failed: ${result.error}` };
  }

  return { handled: false, text: "" };
}

/** Check if a command is an agent wizard command */
export function isWizardCommand(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed === "/agent_list" ||
    trimmed === "/agents_v2" ||
    trimmed.startsWith("/agent_create ") ||
    trimmed.startsWith("/agent_info ") ||
    trimmed.startsWith("/agent_delete ") ||
    trimmed.startsWith("/agent_service ") ||
    trimmed === "/agent_reload" ||
    trimmed.startsWith("/agent_delegate ")
  );
}
