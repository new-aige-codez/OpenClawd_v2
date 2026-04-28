// ─── ClaudeClaw OS: Meet CLI ─────────────────────────────────────────────────
// Telegram commands for meeting management.
// Commands: /meet_join, /meet_brief, /meet_list, /meet_info, /meet_end,
//           /meet_summary, /meet_stats

import { getMeetingManager, type MeetingMode } from "./meeting/index.js";

export interface MeetCommandResult {
  text: string;
  handled: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  scheduled: "SCHED", briefing: "BRIEF", joining: "JOIN",
  active: "LIVE", ended: "DONE", failed: "FAIL",
};

export async function handleMeetCommand(
  text: string,
  userId?: string
): Promise<MeetCommandResult> {
  const trimmed = text.trim();
  const manager = getMeetingManager();

  if (!manager) {
    return { handled: true, text: "Meeting bot not configured. Set RECALL_API_KEY to enable." };
  }

  // /meet_join <url> [title] [--mode=recall|pika|audio-only]
  if (trimmed.startsWith("/meet_join ")) {
    const args = trimmed.slice(11).trim();
    if (!args) {
      return { handled: true, text: "Usage: /meet\\_join <meeting\\_url> [title] [--mode=recall]" };
    }

    let mode: MeetingMode | undefined;
    let rest = args;

    const modeMatch = rest.match(/--mode=(\w+)/);
    if (modeMatch) {
      mode = modeMatch[1] as MeetingMode;
      rest = rest.replace(modeMatch[0], "").trim();
    }

    const parts = rest.split(/\s+/);
    const url = parts[0];
    const title = parts.slice(1).join(" ") || "Meeting";

    // Validate URL
    if (!url.startsWith("http")) {
      return { handled: true, text: "Invalid meeting URL. Must start with http/https." };
    }

    const session = manager.createSession({ title, meetingUrl: url, mode });

    // Generate briefing first
    const briefing = await manager.generateBriefing(session.id);

    // Join via Recall.ai if mode is recall
    if ((mode ?? "recall") === "recall") {
      const result = await manager.joinViaRecall(session.id);
      if ("error" in result) {
        return {
          handled: true,
          text: `Session created: \`${session.id}\`\nBriefing ready.\nJoin failed: ${result.error}`,
        };
      }
      return {
        handled: true,
        text: [
          `Meeting: *${title}*`,
          `Session: \`${session.id}\``,
          `Bot ID: \`${result.botId}\``,
          "",
          "*Pre-flight Briefing:*",
          briefing.slice(0, 500),
        ].join("\n"),
      };
    }

    return {
      handled: true,
      text: [
        `Session created: \`${session.id}\``,
        `Mode: ${mode ?? "recall"}`,
        "",
        "*Pre-flight Briefing:*",
        briefing.slice(0, 500),
      ].join("\n"),
    };
  }

  // /meet_brief <id>
  if (trimmed.startsWith("/meet_brief ")) {
    const id = trimmed.slice(12).trim();
    try {
      const briefing = await manager.generateBriefing(id);
      return { handled: true, text: `*Briefing for \`${id}\`:*\n\n${briefing.slice(0, 800)}` };
    } catch (err) {
      return { handled: true, text: `Error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // /meet_list [status]
  if (trimmed === "/meet_list" || trimmed.startsWith("/meet_list ")) {
    const status = trimmed.slice(10).trim() || undefined;
    const sessions = manager.listSessions(status as any);

    if (sessions.length === 0) {
      return { handled: true, text: status ? `No ${status} meetings.` : "No meetings." };
    }

    const lines = ["*Meetings*", ""];
    for (const s of sessions) {
      const st = STATUS_LABEL[s.status] ?? s.status;
      lines.push(`\`${st}\` *${s.title}*`);
      lines.push(`  ID: \`${s.id}\` | ${s.mode}`);
    }

    return { handled: true, text: lines.join("\n") };
  }

  // /meet_info <id>
  if (trimmed.startsWith("/meet_info ")) {
    const id = trimmed.slice(11).trim();
    const session = manager.getSession(id);
    if (!session) return { handled: true, text: `Session not found: \`${id}\`` };

    const lines = [
      `*${session.title}*`,
      "",
      `ID: \`${session.id}\``,
      `URL: ${session.meetingUrl}`,
      `Status: ${session.status}`,
      `Mode: ${session.mode}`,
      session.scheduledAt ? `Scheduled: ${session.scheduledAt.slice(0, 16)}` : null,
      session.startedAt ? `Started: ${session.startedAt.slice(0, 16)}` : null,
      session.endedAt ? `Ended: ${session.endedAt.slice(0, 16)}` : null,
      session.recallBotId ? `Recall Bot: \`${session.recallBotId}\`` : null,
      session.briefing ? `\n*Briefing:*\n${session.briefing.slice(0, 400)}` : null,
      session.summary ? `\n*Summary:*\n${session.summary.slice(0, 400)}` : null,
      session.error ? `\nError: ${session.error}` : null,
    ].filter(Boolean);

    return { handled: true, text: lines.join("\n") };
  }

  // /meet_end <id>
  if (trimmed.startsWith("/meet_end ")) {
    const id = trimmed.slice(10).trim();
    if (manager.updateStatus(id, "ended")) {
      return { handled: true, text: `Meeting \`${id}\` ended. Use /meet\\_summary ${id} to generate summary.` };
    }
    return { handled: true, text: `Session not found: \`${id}\`` };
  }

  // /meet_summary <id>
  if (trimmed.startsWith("/meet_summary ")) {
    const id = trimmed.slice(14).trim();
    const session = manager.getSession(id);
    if (!session) return { handled: true, text: `Session not found: \`${id}\`` };

    // Try to fetch transcript from Recall.ai if available
    if (session.recallBotId && !session.transcript) {
      const transcript = await manager.getRecallTranscript(session.recallBotId);
      if (transcript) {
        manager.updateStatus(id, session.status, { transcript });
      }
    }

    const summary = await manager.generateSummary(id);
    if (summary) {
      return { handled: true, text: `*Meeting Summary — ${session.title}:*\n\n${summary}` };
    }
    return { handled: true, text: "No transcript available to summarize. Meeting may still be active." };
  }

  // /meet_stats
  if (trimmed === "/meet_stats") {
    const stats = manager.getStats();
    const lines = [
      "*Meeting Stats*", "",
      `Total: ${stats.total}`,
      `Today: ${stats.todayCount}`,
      "",
      ...Object.entries(stats.byStatus).map(([k, v]) => `  ${k}: ${v}`),
    ];
    return { handled: true, text: lines.join("\n") };
  }

  return { handled: false, text: "" };
}

export function isMeetCommand(text: string): boolean {
  const t = text.trim();
  return (
    t.startsWith("/meet_join ") ||
    t.startsWith("/meet_brief ") ||
    t === "/meet_list" || t.startsWith("/meet_list ") ||
    t.startsWith("/meet_info ") ||
    t.startsWith("/meet_end ") ||
    t.startsWith("/meet_summary ") ||
    t === "/meet_stats"
  );
}
