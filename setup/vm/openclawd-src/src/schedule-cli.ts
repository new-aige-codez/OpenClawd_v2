// ─── ClaudeClaw OS: Schedule CLI ─────────────────────────────────────────────
// Telegram commands for managing the cron scheduler.
// Commands: /schedule_list, /schedule_create, /schedule_pause, /schedule_resume,
//           /schedule_delete, /schedule_run

import { getDefaultScheduler, parseCronExpression, type JobDefinition } from "./cron/scheduler.js";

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
