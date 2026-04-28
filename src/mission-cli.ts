// ─── ClaudeClaw OS: Mission CLI ──────────────────────────────────────────────
// Telegram commands for managing the mission task queue.
// Commands: /tasks, /task_add, /task_info, /task_start, /task_complete,
//           /task_fail, /task_cancel, /task_retry, /task_delete, /task_assign,
//           /task_priority, /task_stats

import { getMissionQueue, type TaskPriority, type MissionTask } from "./mission.js";

export interface MissionCommandResult {
  text: string;
  handled: boolean;
}

const PRIORITY_EMOJI: Record<string, string> = {
  critical: "!!",
  high: "!",
  normal: "-",
  low: ".",
};

const STATUS_LABEL: Record<string, string> = {
  pending: "PEND",
  running: "RUN",
  completed: "DONE",
  failed: "FAIL",
  cancelled: "CANC",
  stuck: "STCK",
};

function formatTaskShort(t: MissionTask): string {
  const p = PRIORITY_EMOJI[t.priority] ?? "-";
  const s = STATUS_LABEL[t.status] ?? t.status;
  const assignee = t.assignee ? ` @${t.assignee}` : "";
  return `\`${s}\` [${p}] *${t.title}*${assignee}\n  ID: \`${t.id}\``;
}

/**
 * Handle mission-related Telegram commands.
 */
export function handleMissionCommand(
  text: string,
  userId?: string
): MissionCommandResult {
  const trimmed = text.trim();
  const queue = getMissionQueue();

  // /tasks [status]
  if (trimmed === "/tasks" || trimmed.startsWith("/tasks ")) {
    const statusArg = trimmed.slice(6).trim() || undefined;
    const tasks = queue.list({
      status: statusArg as any,
      limit: 20,
    });

    if (tasks.length === 0) {
      return { handled: true, text: statusArg ? `No ${statusArg} tasks.` : "No tasks in queue." };
    }

    const lines = [
      `*Mission Queue${statusArg ? ` (${statusArg})` : ""}*`,
      "",
      ...tasks.map(formatTaskShort),
    ];

    return { handled: true, text: lines.join("\n") };
  }

  // /task_add <title> [| description] [--priority=high] [--assign=local]
  if (trimmed.startsWith("/task_add ")) {
    const args = trimmed.slice(10).trim();
    if (!args) {
      return {
        handled: true,
        text: "Usage: /task\\_add <title> [| description] [--priority=high] [--assign=local]",
      };
    }

    // Parse flags
    let priority: TaskPriority = "normal";
    let assignee: string | undefined;
    let rest = args;

    const priorityMatch = rest.match(/--priority=(\w+)/);
    if (priorityMatch) {
      const val = priorityMatch[1].toLowerCase();
      if (["critical", "high", "normal", "low"].includes(val)) {
        priority = val as TaskPriority;
      }
      rest = rest.replace(priorityMatch[0], "").trim();
    }

    const assignMatch = rest.match(/--assign=(\w+)/);
    if (assignMatch) {
      assignee = assignMatch[1];
      rest = rest.replace(assignMatch[0], "").trim();
    }

    // Split title | description
    const parts = rest.split("|").map((s) => s.trim());
    const title = parts[0];
    const description = parts[1] || "";

    if (!title) {
      return { handled: true, text: "Task title is required." };
    }

    const task = queue.create({
      title,
      description,
      priority,
      assignee,
      createdBy: userId,
    });

    return {
      handled: true,
      text: `Task created: \`${task.id}\`\n*${task.title}* [${task.priority}]${assignee ? ` @${assignee}` : ""}`,
    };
  }

  // /task_info <id>
  if (trimmed.startsWith("/task_info ")) {
    const id = trimmed.slice(11).trim();
    const task = queue.get(id);
    if (!task) {
      return { handled: true, text: `Task not found: \`${id}\`` };
    }

    const lines = [
      `*${task.title}*`,
      "",
      `ID: \`${task.id}\``,
      `Status: ${task.status}`,
      `Priority: ${task.priority}`,
      `Assignee: ${task.assignee ?? "unassigned"}`,
      `Created: ${task.createdAt.slice(0, 16)}`,
      task.startedAt ? `Started: ${task.startedAt.slice(0, 16)}` : null,
      task.completedAt ? `Completed: ${task.completedAt.slice(0, 16)}` : null,
      task.description ? `\nDescription: ${task.description}` : null,
      task.result ? `\nResult: ${task.result.slice(0, 300)}` : null,
      task.error ? `\nError: ${task.error}` : null,
    ].filter(Boolean);

    return { handled: true, text: lines.join("\n") };
  }

  // /task_start <id>
  if (trimmed.startsWith("/task_start ")) {
    const id = trimmed.slice(12).trim();
    if (queue.start(id)) {
      return { handled: true, text: `Task \`${id}\` started.` };
    }
    return { handled: true, text: `Cannot start task \`${id}\` (not found or not pending).` };
  }

  // /task_complete <id> [result]
  if (trimmed.startsWith("/task_complete ")) {
    const args = trimmed.slice(15).trim();
    const spaceIdx = args.indexOf(" ");
    const id = spaceIdx >= 0 ? args.slice(0, spaceIdx) : args;
    const result = spaceIdx >= 0 ? args.slice(spaceIdx + 1).trim() : undefined;

    if (queue.complete(id, result)) {
      return { handled: true, text: `Task \`${id}\` completed.` };
    }
    return { handled: true, text: `Cannot complete task \`${id}\`.` };
  }

  // /task_fail <id> <error>
  if (trimmed.startsWith("/task_fail ")) {
    const args = trimmed.slice(11).trim();
    const spaceIdx = args.indexOf(" ");
    if (spaceIdx < 0) {
      return { handled: true, text: "Usage: /task\\_fail <id> <error message>" };
    }
    const id = args.slice(0, spaceIdx);
    const error = args.slice(spaceIdx + 1).trim();

    if (queue.fail(id, error)) {
      return { handled: true, text: `Task \`${id}\` marked as failed.` };
    }
    return { handled: true, text: `Cannot fail task \`${id}\`.` };
  }

  // /task_cancel <id>
  if (trimmed.startsWith("/task_cancel ")) {
    const id = trimmed.slice(13).trim();
    if (queue.cancel(id)) {
      return { handled: true, text: `Task \`${id}\` cancelled.` };
    }
    return { handled: true, text: `Cannot cancel task \`${id}\`.` };
  }

  // /task_retry <id>
  if (trimmed.startsWith("/task_retry ")) {
    const id = trimmed.slice(12).trim();
    if (queue.retry(id)) {
      return { handled: true, text: `Task \`${id}\` reset to pending.` };
    }
    return { handled: true, text: `Cannot retry task \`${id}\`.` };
  }

  // /task_delete <id>
  if (trimmed.startsWith("/task_delete ")) {
    const id = trimmed.slice(13).trim();
    if (queue.delete(id)) {
      return { handled: true, text: `Task \`${id}\` deleted.` };
    }
    return { handled: true, text: `Task \`${id}\` not found.` };
  }

  // /task_assign <id> <assignee>
  if (trimmed.startsWith("/task_assign ")) {
    const args = trimmed.slice(13).trim().split(/\s+/);
    if (args.length < 2) {
      return { handled: true, text: "Usage: /task\\_assign <id> <assignee>" };
    }
    const [id, assignee] = args;
    if (queue.assign(id, assignee)) {
      return { handled: true, text: `Task \`${id}\` assigned to @${assignee}.` };
    }
    return { handled: true, text: `Task \`${id}\` not found.` };
  }

  // /task_auto_assign <id>
  if (trimmed.startsWith("/task_auto_assign ")) {
    const id = trimmed.slice(18).trim();
    // Run async
    queue.autoAssign(id).then((assignee) => {
      // Result logged by the queue
    }).catch(() => {});
    return { handled: true, text: `Auto-assigning task \`${id}\`...` };
  }

  // /task_priority <id> <priority>
  if (trimmed.startsWith("/task_priority ")) {
    const args = trimmed.slice(15).trim().split(/\s+/);
    if (args.length < 2) {
      return { handled: true, text: "Usage: /task\\_priority <id> <critical|high|normal|low>" };
    }
    const [id, priority] = args;
    if (!["critical", "high", "normal", "low"].includes(priority)) {
      return { handled: true, text: "Priority must be: critical, high, normal, or low" };
    }
    if (queue.setPriority(id, priority as TaskPriority)) {
      return { handled: true, text: `Task \`${id}\` priority set to ${priority}.` };
    }
    return { handled: true, text: `Task \`${id}\` not found.` };
  }

  // /task_stats
  if (trimmed === "/task_stats") {
    const stats = queue.getStats();
    const lines = [
      "*Mission Queue Stats*",
      "",
      `Total: ${stats.total}`,
      `Pending: ${stats.pending}`,
      `Running: ${stats.running}`,
      `Completed today: ${stats.completedToday}`,
      "",
      "*By status:*",
      ...Object.entries(stats.byStatus).map(([k, v]) => `  ${k}: ${v}`),
      "",
      "*By priority:*",
      ...Object.entries(stats.byPriority).map(([k, v]) => `  ${k}: ${v}`),
    ];
    return { handled: true, text: lines.join("\n") };
  }

  return { handled: false, text: "" };
}

// ─── process.argv CLI (npm run mission <subcommand>) ─────────────────────────

function padEnd(str: string, len: number): string {
  return str.length >= len ? str : str + " ".repeat(len - str.length);
}

function cliMission(): void {
  const args = process.argv.slice(2);
  const sub = args[0];

  if (!sub || sub === "help") {
    console.log([
      "Usage: npm run mission <subcommand> [options]",
      "",
      "Subcommands:",
      "  list                                       List all mission tasks",
      "  create --title \"...\" [--priority 1-4] [--agent local]",
      "  result --id <task-id>                      Show full result of a completed task",
      "  cancel --id <task-id>",
    ].join("\n"));
    process.exit(0);
  }

  const queue = getMissionQueue();

  if (sub === "list") {
    const tasks = queue.list({ limit: 100 });
    if (!tasks.length) {
      console.log("No tasks in queue.");
      return;
    }
    const header = [
      padEnd("ID", 26),
      padEnd("Title", 40),
      padEnd("Agent", 12),
      padEnd("Priority", 10),
      padEnd("Status", 10),
      "Created",
    ].join(" ");
    console.log(header);
    console.log("-".repeat(header.length));
    for (const t of tasks) {
      console.log([
        padEnd(t.id, 26),
        padEnd(t.title.slice(0, 38), 40),
        padEnd(t.assignee || "-", 12),
        padEnd(t.priority, 10),
        padEnd(t.status, 10),
        t.createdAt.slice(0, 19),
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
    const { title, priority, agent } = flags;
    if (!title) { console.error("Error: --title is required"); process.exit(1); }
    const priorities: Record<string, TaskPriority> = { "1": "critical", "2": "high", "3": "normal", "4": "low" };
    const p: TaskPriority = (priority && priorities[priority]) ? priorities[priority] : "normal";
    const task = queue.create({ title, priority: p, assignee: agent });
    console.log(`Created: ${task.id}`);
    console.log(`Title: ${task.title} | Priority: ${task.priority} | Assignee: ${task.assignee ?? "unassigned"}`);
    return;
  }

  if (sub === "result") {
    const { id } = flags;
    if (!id) { console.error("Error: --id is required"); process.exit(1); }
    const task = queue.get(id);
    if (!task) { console.error(`Not found: ${id}`); process.exit(1); }
    console.log(`Status: ${task.status}`);
    if (task.result) console.log(`\nResult:\n${task.result}`);
    if (task.error) console.log(`\nError:\n${task.error}`);
    if (!task.result && !task.error) console.log("No result yet.");
    return;
  }

  if (sub === "cancel") {
    const { id } = flags;
    if (!id) { console.error("Error: --id is required"); process.exit(1); }
    console.log(queue.cancel(id) ? `Cancelled: ${id}` : `Cannot cancel: ${id} (not found or wrong status)`);
    return;
  }

  console.error(`Unknown subcommand: ${sub}. Run 'npm run mission help' for usage.`);
  process.exit(1);
}

// Only run CLI when executed directly (not when imported as a module)
if (process.argv[1] && process.argv[1].endsWith("mission-cli.ts")) {
  cliMission();
}

/** Check if a command is a mission command */
export function isMissionCommand(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed === "/tasks" ||
    trimmed.startsWith("/tasks ") ||
    trimmed.startsWith("/task_add ") ||
    trimmed.startsWith("/task_info ") ||
    trimmed.startsWith("/task_start ") ||
    trimmed.startsWith("/task_complete ") ||
    trimmed.startsWith("/task_fail ") ||
    trimmed.startsWith("/task_cancel ") ||
    trimmed.startsWith("/task_retry ") ||
    trimmed.startsWith("/task_delete ") ||
    trimmed.startsWith("/task_assign ") ||
    trimmed.startsWith("/task_auto_assign ") ||
    trimmed.startsWith("/task_priority ") ||
    trimmed === "/task_stats"
  );
}
