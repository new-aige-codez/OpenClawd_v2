// ─── ClaudeClaw OS: Schedule CLI ─────────────────────────────────────────────
// Telegram commands for managing the cron scheduler.
// Commands: /schedule_list, /schedule_create, /schedule_pause, /schedule_resume,
//           /schedule_delete, /schedule_run

import { getDefaultScheduler, parseCronExpression, type JobDefinition } from "./cron/scheduler.js";
import { getScheduledTaskStore } from "./mission.js";
import { CronExpressionParser } from "cron-parser";

export interface ScheduleCommandResult {
  text: string;
  handled: boolean;
}

/**
 * Handle schedule-related Telegram commands.
 * Returns { handled: true, text } if the command was recognized.
 */
export function handleScheduleCommand(text: string): ScheduleCommandResult {
  const trimmed = text.trim();
  const scheduler = getDefaultScheduler();

  // /schedule_list
  if (trimmed === "/schedule_list" || trimmed === "/schedules") {
    const jobs = scheduler.getAllJobs();
    if (jobs.length === 0) {
      return { handled: true, text: "No scheduled jobs." };
    }

    const lines = ["*Scheduled Jobs*", ""];
    for (const job of jobs) {
      const status = job.enabled ? "ON" : "PAUSED";
      const next = job.state.nextRun
        ? job.state.nextRun.toISOString().slice(11, 16) + " UTC"
        : "—";
      const runs = job.state.runCount;
      lines.push(
        `\`${status}\` *${job.name}* — \`${job.schedule}\``
      );
      lines.push(
        `  Next: ${next} | Runs: ${runs}${job.description ? ` | ${job.description}` : ""}`
      );
    }

    return { handled: true, text: lines.join("\n") };
  }

  // /schedule_create <name> <cron> [description]
  if (trimmed.startsWith("/schedule_create ")) {
    const args = trimmed.slice(17).trim();
    const match = args.match(/^(\S+)\s+((?:\S+\s+){4}\S+)(?:\s+(.+))?$/);
    if (!match) {
      return {
        handled: true,
        text: "Usage: /schedule\\_create <name> <min hour dom mon dow> [description]\n\nExample: `/schedule_create daily-report 0 9 * * * Morning status report`",
      };
    }

    const [, name, cron, description] = match;

    // Validate cron expression
    try {
      parseCronExpression(cron);
    } catch (err) {
      return { handled: true, text: `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Check for duplicate
    if (scheduler.getJob(name)) {
      return { handled: true, text: `Job "${name}" already exists. Delete it first.` };
    }

    // Register with a placeholder handler (actual execution logic is wired in server)
    scheduler.registerJob({
      name,
      schedule: cron,
      enabled: true,
      description: description || undefined,
      handler: async (ctx) => {
        ctx.log(`Placeholder handler for ${name} — configure a real handler in code`);
        return { message: `Job ${name} executed (placeholder)` };
      },
    });

    const parsed = parseCronExpression(cron);
    const next = parsed.estimateNextRun(new Date()).toISOString().slice(0, 16) + " UTC";

    return {
      handled: true,
      text: `Job "${name}" created.\nSchedule: \`${cron}\`\nNext run: ${next}`,
    };
  }

  // /schedule_pause <name>
  if (trimmed.startsWith("/schedule_pause ")) {
    const name = trimmed.slice(16).trim();
    if (scheduler.disableJob(name)) {
      return { handled: true, text: `Job "${name}" paused.` };
    }
    return { handled: true, text: `Job "${name}" not found.` };
  }

  // /schedule_resume <name>
  if (trimmed.startsWith("/schedule_resume ")) {
    const name = trimmed.slice(17).trim();
    if (scheduler.enableJob(name)) {
      return { handled: true, text: `Job "${name}" resumed.` };
    }
    return { handled: true, text: `Job "${name}" not found.` };
  }

  // /schedule_delete <name>
  if (trimmed.startsWith("/schedule_delete ")) {
    const name = trimmed.slice(17).trim();
    if (scheduler.unregisterJob(name)) {
      return { handled: true, text: `Job "${name}" deleted.` };
    }
    return { handled: true, text: `Job "${name}" not found.` };
  }

  // /schedule_run <name>
  if (trimmed.startsWith("/schedule_run ")) {
    const name = trimmed.slice(14).trim();
    const job = scheduler.getJob(name);
    if (!job) {
      return { handled: true, text: `Job "${name}" not found.` };
    }

    // Run async — don't block the command response
    scheduler.runJobNow(name).then((result) => {
      // Result will be logged by the scheduler
    }).catch(() => {});

    return { handled: true, text: `Job "${name}" triggered. Check logs for result.` };
  }

  return { handled: false, text: "" };
}

/** Check if a command is a schedule command */
export function isScheduleCommand(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed === "/schedule_list" ||
    trimmed === "/schedules" ||
    trimmed.startsWith("/schedule_create ") ||
    trimmed.startsWith("/schedule_pause ") ||
    trimmed.startsWith("/schedule_resume ") ||
    trimmed.startsWith("/schedule_delete ") ||
    trimmed.startsWith("/schedule_run ")
  );
}

// ─── process.argv CLI (npm run schedule <subcommand>) ─────────────────────────

function padEnd(str: string, len: number): string {
  return str.length >= len ? str : str + " ".repeat(len - str.length);
}

function cliSchedule(): void {
  const args = process.argv.slice(2);
  const sub = args[0];

  if (!sub || sub === "help") {
    console.log([
      "Usage: npm run schedule <subcommand> [options]",
      "",
      "Subcommands:",
      "  list                          List all scheduled tasks",
      "  create --prompt \"...\" --schedule \"0 9 * * *\" [--agent main] [--chat-id 0]",
      "  delete --id <task-id>",
      "  pause  --id <task-id>",
      "  resume --id <task-id>",
    ].join("\n"));
    process.exit(0);
  }

  const store = getScheduledTaskStore();

  if (sub === "list") {
    const tasks = store.list();
    if (!tasks.length) {
      console.log("No scheduled tasks.");
      return;
    }
    const header = [
      padEnd("ID", 26),
      padEnd("Agent", 10),
      padEnd("Prompt", 52),
      padEnd("Schedule", 14),
      padEnd("Next Run", 20),
      "Status",
    ].join(" ");
    console.log(header);
    console.log("-".repeat(header.length));
    for (const t of tasks) {
      console.log([
        padEnd(t.id, 26),
        padEnd(t.agentId || "-", 10),
        padEnd(t.prompt.slice(0, 50), 52),
        padEnd(t.schedule, 14),
        padEnd(t.nextRun.slice(0, 19), 20),
        t.status,
      ].join(" "));
    }
    return;
  }

  // Parse --key value flags
  const flags: Record<string, string> = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith("--") && i + 1 < args.length) {
      flags[args[i].slice(2)] = args[++i];
    }
  }

  if (sub === "create") {
    const { prompt, schedule, agent = "main", "chat-id": chatId = "0" } = flags;
    if (!prompt || !schedule) {
      console.error("Error: --prompt and --schedule are required");
      process.exit(1);
    }
    let nextRun: string;
    try {
      nextRun = CronExpressionParser.parse(schedule).next().toISOString() ?? new Date(Date.now() + 60_000).toISOString();
    } catch (e) {
      console.error(`Invalid cron expression: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
      nextRun = ""; // unreachable, satisfies type checker
    }
    const task = store.insert({ agentId: agent, chatId, prompt, schedule, nextRun });
    console.log(`Created: ${task.id}`);
    console.log(`Schedule: ${schedule} | Next run: ${nextRun}`);
    return;
  }

  if (sub === "delete") {
    const { id } = flags;
    if (!id) { console.error("Error: --id is required"); process.exit(1); }
    console.log(store.delete(id) ? `Deleted: ${id}` : `Not found: ${id}`);
    return;
  }

  if (sub === "pause") {
    const { id } = flags;
    if (!id) { console.error("Error: --id is required"); process.exit(1); }
    console.log(store.pause(id) ? `Paused: ${id}` : `Not found or not active: ${id}`);
    return;
  }

  if (sub === "resume") {
    const { id } = flags;
    if (!id) { console.error("Error: --id is required"); process.exit(1); }
    const task = store.get(id);
    if (!task) { console.error(`Not found: ${id}`); process.exit(1); }
    const nextRun = CronExpressionParser.parse(task.schedule).next().toISOString() ?? new Date(Date.now() + 60_000).toISOString();
    console.log(store.resume(id, nextRun) ? `Resumed: ${id} — next run: ${nextRun}` : `Not paused: ${id}`);
    return;
  }

  console.error(`Unknown subcommand: ${sub}. Run 'npm run schedule help' for usage.`);
  process.exit(1);
}

// Only run CLI when executed directly (not when imported as a module)
if (process.argv[1] && process.argv[1].endsWith("schedule-cli.ts")) {
  cliSchedule();
}
