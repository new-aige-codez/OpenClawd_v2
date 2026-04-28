// ─── OpenClawd Sentinel: Task Handoff to Workstation ─────────────────────────
// Formats and sends a structured task brief to the workstation OpenClawd instance.
// Packages relevant memory context so the workstation doesn't re-ask questions.
// Active only when OPENCLAWD_MODE=sentinel.

export interface MemorySnippet {
  id: string;
  content: string;
  source: string;
  similarity?: number;
}

export interface TaskBrief {
  /** Original user message */
  message: string;
  /** Escalation reason from classifier */
  classificationReason: string;
  /** Top-N relevant memories from local DB (pre-fetched) */
  memoryContext: Array<{
    id: string;
    content: string;
    source: string;
    similarity?: number;
  }>;
  /** Channel/session to reply to (workstation echoes this back) */
  replyChannel: "telegram";
  replyTarget: string; // Telegram chat ID as string
  /** Bot token so workstation can reply directly to user */
  replyBotToken: string;
  /** Whether memory sync with workstation is stale */
  requestFullSync: boolean;
  /** ISO timestamp */
  sentAt: string;
  /** Source identifier */
  source: "openclawd-sentinel";
}

export interface HandoffResult {
  accepted: boolean;
  taskId?: string;
  error?: string;
}

/**
 * Send a task brief to the workstation OpenClawd instance.
 * Workstation will execute the task and reply directly to the Telegram chat.
 */
export async function sendTaskBrief(
  workstationUrl: string,
  syncSecret: string,
  params: {
    message: string;
    classificationReason: string;
    memorySnippets: MemorySnippet[];
    telegramChatId: string;
    telegramBotToken: string;
    syncIsStale?: boolean;
  }
): Promise<HandoffResult> {
  const brief: TaskBrief = {
    message: params.message,
    classificationReason: params.classificationReason,
    memoryContext: params.memorySnippets.slice(0, 8).map((m) => ({
      id: m.id,
      content: m.content,
      source: m.source,
    })),
    replyChannel: "telegram",
    replyTarget: params.telegramChatId,
    replyBotToken: params.telegramBotToken,
    requestFullSync: params.syncIsStale ?? false,
    sentAt: new Date().toISOString(),
    source: "openclawd-sentinel",
  };

  try {
    const res = await fetch(`${workstationUrl}/api/sentinel/task`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${syncSecret}`,
      },
      body: JSON.stringify(brief),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const text = await res.text();
      return { accepted: false, error: `Workstation returned ${res.status}: ${text}` };
    }

    const data = (await res.json()) as { taskId?: string };
    return { accepted: true, taskId: data.taskId };
  } catch (err) {
    return { accepted: false, error: String(err) };
  }
}

/**
 * Format memory snippets as a concise context block for inclusion in prompts.
 */
export function formatMemoryContext(snippets: MemorySnippet[]): string {
  if (!snippets.length) return "";
  const lines = snippets
    .slice(0, 8)
    .map((s, i) => `${i + 1}. [${s.source}] ${s.content}`);
  return `\n\n## Relevant Context from Sentinel Memory\n${lines.join("\n")}`;
}
