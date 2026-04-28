// ─── OpenClawd: Vision-Based Computer Use Loop ──────────────────────────────
// Implements a screenshot → vision LLM → structured action → execute loop.
// This is the browser-use / Claude Computer Use pattern:
//   take screenshot → AI sees page visually → AI decides ONE action → execute → repeat
//
// Clicks by pixel coordinates from the screenshot — completely invisible to
// browser-side bot detection (no CSS selectors, no DOM queries).

import { getPageForTargetId } from "./pw-session.js";

// ── Action Types ──────────────────────────────────────────────────────────────

export type ComputerUseAction =
  | { action: "click"; reason: string; params: { x: number; y: number; button?: "left" | "right" } }
  | { action: "double_click"; reason: string; params: { x: number; y: number } }
  | { action: "type"; reason: string; params: { text: string; pressEnter?: boolean } }
  | { action: "key"; reason: string; params: { key: string } }
  | { action: "navigate"; reason: string; params: { url: string } }
  | { action: "scroll"; reason: string; params: { x: number; y: number; direction: "up" | "down"; amount?: number } }
  | { action: "wait"; reason: string; params: { milliseconds: number } }
  | { action: "done"; reason: string; params: { result: string } };

export type ComputerUseConfig = {
  cdpUrl: string;
  baseUrl: string;
  apiKey: string;
  visionModel: string;
  maxSteps?: number;
  /** Minimum delay between actions in ms (default 400) */
  minDelayMs?: number;
  /** Maximum delay between actions in ms (default 1200) */
  maxDelayMs?: number;
};

export type ComputerUseResult = {
  result: string;
  steps: number;
  history: Array<{ step: number; action: string; reason: string }>;
};

// ── System Prompt ─────────────────────────────────────────────────────────────

const COMPUTER_USE_SYSTEM_PROMPT = `You are a precise browser automation agent. You control a real Chrome browser by looking at screenshots and deciding what to do next.

You will receive:
1. A task description
2. A screenshot of the current browser state
3. History of actions taken so far

You must respond with ONLY a valid JSON object, no markdown, no explanation outside JSON:

{
  "action": "click" | "double_click" | "type" | "key" | "navigate" | "scroll" | "wait" | "done",
  "reason": "brief explanation of why",
  "params": { ... action-specific parameters ... }
}

Action params:
- click: { "x": number, "y": number, "button": "left"|"right" }
- double_click: { "x": number, "y": number }
- type: { "text": "string to type", "pressEnter": true|false }
- key: { "key": "Enter"|"Tab"|"Escape"|"ArrowDown"|... }
- navigate: { "url": "https://..." }
- scroll: { "x": number, "y": number, "direction": "up"|"down", "amount": 3 }
- wait: { "milliseconds": 1000 }
- done: { "result": "summary of what was accomplished" }

IMPORTANT RULES:
- Click coordinates (x, y) are PIXEL positions on the screenshot. Be precise.
- Always use "done" when the task is complete or cannot be completed.
- Prefer clicking visible elements by their center pixel position.
- If a page is loading, use "wait" with a short delay.
- Type text AFTER clicking the input field.
- One action at a time — you will see the updated screenshot after each action.`;

// ── Random Human Delay ────────────────────────────────────────────────────────

function randomDelay(min: number, max: number): Promise<void> {
  const ms = min + Math.random() * (max - min);
  return new Promise((r) => setTimeout(r, Math.floor(ms)));
}

// ── Vision API Call ───────────────────────────────────────────────────────────

async function callVisionModel(
  config: ComputerUseConfig,
  task: string,
  screenshotBase64: string,
  history: string,
): Promise<ComputerUseAction> {
  const userContent: unknown[] = [
    { type: "text", text: `Task: ${task}\n\nHistory of actions taken:\n${history || "(none yet)"}\n\nLook at this screenshot and decide the next action:` },
    {
      type: "image_url",
      image_url: {
        url: `data:image/jpeg;base64,${screenshotBase64}`,
        detail: "high",
      },
    },
  ];

  const body = {
    model: config.visionModel,
    messages: [
      { role: "system", content: COMPUTER_USE_SYSTEM_PROMPT },
      { role: "user", content: userContent },
    ],
    max_tokens: 512,
    temperature: 0.1,
  };

  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Vision API error ${res.status}: ${err}`);
  }

  const data = await res.json() as {
    choices: Array<{ message: { content: string } }>;
  };

  const raw = data.choices[0]?.message?.content?.trim() ?? "";

  // Strip markdown fences if present
  const jsonStr = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "").trim();

  try {
    return JSON.parse(jsonStr) as ComputerUseAction;
  } catch {
    throw new Error(`Vision model returned invalid JSON: ${raw.slice(0, 200)}`);
  }
}

// ── Action Executor ───────────────────────────────────────────────────────────

async function executeAction(
  cdpUrl: string,
  action: ComputerUseAction,
): Promise<void> {
  const page = await getPageForTargetId({ cdpUrl });

  switch (action.action) {
    case "click": {
      const { x, y, button } = action.params;
      await page.mouse.click(x, y, { button: button ?? "left" });
      break;
    }
    case "double_click": {
      const { x, y } = action.params;
      await page.mouse.dblclick(x, y);
      break;
    }
    case "type": {
      const { text, pressEnter } = action.params;
      await page.keyboard.type(text, { delay: 40 + Math.random() * 60 });
      if (pressEnter) await page.keyboard.press("Enter");
      break;
    }
    case "key": {
      await page.keyboard.press(action.params.key);
      break;
    }
    case "navigate": {
      await page.goto(action.params.url, { timeout: 30_000 });
      break;
    }
    case "scroll": {
      const { x, y, direction, amount = 3 } = action.params;
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, direction === "down" ? 100 * amount : -100 * amount);
      break;
    }
    case "wait": {
      await new Promise((r) => setTimeout(r, Math.min(10_000, action.params.milliseconds)));
      break;
    }
    case "done":
      // Terminal — no action needed
      break;
  }
}

// ── Main Loop ─────────────────────────────────────────────────────────────────

/**
 * Run the computer use vision loop.
 * Takes screenshots, calls the vision model, and executes actions until done.
 */
export async function runComputerUseLoop(
  config: ComputerUseConfig,
  task: string,
): Promise<ComputerUseResult> {
  const maxSteps = config.maxSteps ?? 20;
  const minDelay = config.minDelayMs ?? 400;
  const maxDelay = config.maxDelayMs ?? 1200;

  const historyLines: string[] = [];
  const historyForDisplay: ComputerUseResult["history"] = [];

  for (let step = 1; step <= maxSteps; step++) {
    // Take screenshot of current state
    const page = await getPageForTargetId({ cdpUrl: config.cdpUrl });
    const screenshotBuf = await page.screenshot({ type: "jpeg", quality: 75 });
    const screenshotB64 = screenshotBuf.toString("base64");

    // Ask vision model what to do
    const action = await callVisionModel(
      config,
      task,
      screenshotB64,
      historyLines.join("\n"),
    );

    // Record history
    const historyLine = `Step ${step}: ${action.action} — ${action.reason}`;
    historyLines.push(historyLine);
    historyForDisplay.push({ step, action: action.action, reason: action.reason });

    // Terminal action
    if (action.action === "done") {
      return {
        result: action.params.result,
        steps: step,
        history: historyForDisplay,
      };
    }

    // Execute the action
    try {
      await executeAction(config.cdpUrl, action);
    } catch (err) {
      historyLines.push(`  ↳ Error: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Human-like delay between actions
    await randomDelay(minDelay, maxDelay);

    // Wait for any navigation/load to settle
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 });
    } catch {
      // Ignore — page may not navigate
    }
  }

  // Reached max steps
  return {
    result: `Reached maximum steps (${maxSteps}) without completing the task. Last actions: ${historyLines.slice(-3).join("; ")}`,
    steps: maxSteps,
    history: historyForDisplay,
  };
}
