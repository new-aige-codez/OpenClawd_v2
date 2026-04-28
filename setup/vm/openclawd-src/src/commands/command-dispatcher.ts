// ─── OpenClawd: Shared Command Dispatcher ─────────────────────────────────────
// Routes slash-commands from any channel adapter before they reach the LLM.

/** Context passed to every command handler */
export interface CommandContext {
  /** Namespaced channel identifier e.g. "whatsapp:15551234567" */
  channelKey: string;
  /** Send a reply back to the originating channel */
  sendReply: (text: string) => Promise<void>;
  /** Raw arguments string after the command name (trimmed) */
  args: string;
}

/** A command handler function */
export type CommandHandler = (ctx: CommandContext) => Promise<void>;

/** Registration entry */
interface CommandEntry {
  handler: CommandHandler;
  description: string;
}

/**
 * CommandDispatcher — shared slash-command router for all channel adapters.
 *
 * Usage:
 *   const dispatcher = createCommandDispatcher();
 *   dispatcher.register("/flush", "Clear memory for this channel", myFlushHandler);
 *
 *   // In channel handler, before calling the LLM:
 *   if (await dispatcher.dispatch(text, context)) return; // command was handled
 */
export class CommandDispatcher {
  private commands: Map<string, CommandEntry> = new Map();

  constructor() {
    // Register built-in /help command
    this.register("/help", "List available commands", async (ctx) => {
      const lines = [
        "Available commands:",
        ...Array.from(this.commands.entries()).map(
          ([cmd, entry]) => `  ${cmd} — ${entry.description}`
        ),
      ];
      await ctx.sendReply(lines.join("\n"));
    });
  }

  /**
   * Register a command handler.
   * @param command  Slash-command string, must start with "/"
   * @param description  Short description shown in /help
   * @param handler  Async handler function
   */
  register(command: string, description: string, handler: CommandHandler): void {
    if (!command.startsWith("/")) {
      throw new Error(`Command must start with "/": ${command}`);
    }
    this.commands.set(command.toLowerCase(), { handler, description });
  }

  /**
   * Attempt to dispatch a message as a slash-command.
   * @returns true if the message was a known command (handled); false otherwise.
   */
  async dispatch(text: string, ctx: Omit<CommandContext, "args">): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return false;

    // Split on first whitespace to separate command name from arguments
    const spaceIdx = trimmed.indexOf(" ");
    const cmdName = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const args = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

    const entry = this.commands.get(cmdName);
    if (!entry) {
      // Unknown command — let the caller decide whether to forward to LLM or reject
      return false;
    }

    try {
      await entry.handler({ ...ctx, args });
    } catch (err) {
      console.error(`[CommandDispatcher] Error in handler for ${cmdName}:`, err);
      await ctx.sendReply(`❌ Command failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    return true;
  }

  /**
   * List all registered commands and their descriptions.
   */
  list(): Array<{ command: string; description: string }> {
    return Array.from(this.commands.entries()).map(([command, entry]) => ({
      command,
      description: entry.description,
    }));
  }
}

/** Create a new CommandDispatcher instance */
export function createCommandDispatcher(): CommandDispatcher {
  return new CommandDispatcher();
}

// Singleton for use across channel adapters
let defaultDispatcher: CommandDispatcher | null = null;

/** Get the shared (singleton) CommandDispatcher */
export function getCommandDispatcher(): CommandDispatcher {
  if (!defaultDispatcher) {
    defaultDispatcher = createCommandDispatcher();
  }
  return defaultDispatcher;
}
