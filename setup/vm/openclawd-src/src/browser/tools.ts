// ─── OpenClawd: Browser Tool Definitions ───────────────────────────────────────
// Anthropic-compatible tool definitions for the Playwright-backed browser module.
// Exposed to the AI agent via runner.getBrowserTools() / runner.getBrowserHandlers().

import type { AnthropicTool } from "../providers/anthropic.js";
import type { BrowserConfig } from "../config.js";
import {
  navigateViaPlaywright,
  snapshotRoleViaPlaywright,
  takeScreenshotViaPlaywright,
  clickViaPlaywright,
  typeViaPlaywright,
  hoverViaPlaywright,
  fillFormViaPlaywright,
  pressKeyViaPlaywright,
  evaluateViaPlaywright,
  waitForViaPlaywright,
  resizeViewportViaPlaywright,
  scrollIntoViewViaPlaywright,
  dragViaPlaywright,
  closePageViaPlaywright,
  getPageInfoViaPlaywright,
  listTabsViaPlaywright,
  switchTabViaPlaywright,
  createNewTabViaPlaywright,
  type FormField,
} from "./pw-tools.js";
import { closePlaywrightBrowserConnection } from "./pw-session.js";
import { runComputerUseLoop } from "./computer-use.js";

// ── Config Type ───────────────────────────────────────────────────────────────

/** Extra config passed from server to support vision tools */
export type BrowserToolConfig = BrowserConfig & {
  visionModel?: string;
  baseUrl?: string;
  apiKey?: string;
};

// ── Tool Definitions ──────────────────────────────────────────────────────────

export const BROWSER_TOOLS: AnthropicTool[] = [
  {
    name: "browser_navigate",
    description:
      "Navigate the browser to a URL. Waits for the page to load before returning. IMPORTANT: this replaces the current tab. If the current tab is your chat UI, call browser_new_tab first to open a fresh tab, then navigate.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to navigate to." },
        timeoutMs: {
          type: "number",
          description: "Navigation timeout in milliseconds (default 20000).",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_snapshot",
    description:
      "Get an ARIA accessibility snapshot of the current page. Returns a text representation of all interactive and visible elements with their roles, names, and CSS selectors to use for interaction.",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description:
            "Optional CSS selector to snapshot a specific part of the page.",
        },
      },
      required: [],
    },
  },
  {
    name: "browser_screenshot",
    description:
      "Take a screenshot of the current page or a specific element. Returns a base64-encoded image.",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "Optional CSS selector to screenshot a specific element.",
        },
        fullPage: {
          type: "boolean",
          description:
            "Whether to capture the full scrollable page (default false).",
        },
        type: {
          type: "string",
          enum: ["png", "jpeg"],
          description: "Image format (default png).",
        },
      },
      required: [],
    },
  },
  {
    name: "browser_click",
    description:
      "Click an element on the page. Automatically waits for the element to be actionable.",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description:
            "CSS selector of the element to click (e.g. 'button[type=submit]', '#login-btn', 'text=Sign In').",
        },
        doubleClick: {
          type: "boolean",
          description: "Whether to double-click instead of single-click.",
        },
        button: {
          type: "string",
          enum: ["left", "right", "middle"],
          description: "Mouse button to use (default left).",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds (default 8000).",
        },
      },
      required: ["selector"],
    },
  },
  {
    name: "browser_type",
    description:
      "Type text into an input field or text area. Clears the field first by default (use slowly for human-like typing).",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "CSS selector of the input field.",
        },
        text: { type: "string", description: "Text to type." },
        submit: {
          type: "boolean",
          description: "Whether to press Enter after typing (default false).",
        },
        slowly: {
          type: "boolean",
          description:
            "Whether to type character-by-character with 75ms delay (human-like, default false).",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds (default 8000).",
        },
      },
      required: ["selector", "text"],
    },
  },
  {
    name: "browser_hover",
    description:
      "Hover over an element (triggers tooltips, dropdown menus, hover states).",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "CSS selector of the element to hover.",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds (default 8000).",
        },
      },
      required: ["selector"],
    },
  },
  {
    name: "browser_fill_form",
    description:
      "Fill multiple form fields in a single operation. Supports text inputs, checkboxes, radio buttons, and select dropdowns.",
    input_schema: {
      type: "object",
      properties: {
        fields: {
          type: "array",
          description: "List of form fields to fill.",
          items: {
            type: "object",
            properties: {
              selector: {
                type: "string",
                description: "CSS selector of the form field.",
              },
              value: {
                description:
                  "Value to set. Use boolean for checkboxes/radios, string for text/select.",
              },
              type: {
                type: "string",
                enum: ["text", "checkbox", "radio", "select"],
                description: "Field type (default text).",
              },
            },
            required: ["selector", "value"],
          },
        },
        timeoutMs: {
          type: "number",
          description: "Timeout per field in milliseconds (default 8000).",
        },
      },
      required: ["fields"],
    },
  },
  {
    name: "browser_press_key",
    description:
      "Press a keyboard key. Supports Enter, Escape, Tab, ArrowDown, ArrowUp, Backspace, Delete, F1-F12, and key combinations like 'Control+A'.",
    input_schema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Key name (e.g. 'Enter', 'Escape', 'Tab', 'Control+A').",
        },
        delayMs: {
          type: "number",
          description:
            "Delay between keydown and keyup in milliseconds (default 0).",
        },
      },
      required: ["key"],
    },
  },
  {
    name: "browser_evaluate",
    description:
      "Execute JavaScript in the browser page context and return the result. Useful for reading DOM state, triggering custom events, or extracting data.",
    input_schema: {
      type: "object",
      properties: {
        fn: {
          type: "string",
          description:
            "JavaScript expression or function body to evaluate in the page. Can be an arrow function like '() => document.title' or an expression like 'window.location.href'.",
        },
        timeoutMs: {
          type: "number",
          description: "Evaluation timeout in milliseconds (default 20000).",
        },
      },
      required: ["fn"],
    },
  },
  {
    name: "browser_wait",
    description:
      "Wait for a specific condition before proceeding. Supports waiting for text, selectors, URL changes, or page load states.",
    input_schema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "Wait until this text is visible on the page.",
        },
        textGone: {
          type: "string",
          description: "Wait until this text is no longer visible (e.g. loading spinner).",
        },
        selector: {
          type: "string",
          description: "Wait until this CSS selector is visible.",
        },
        url: {
          type: "string",
          description:
            "Wait until the URL matches this pattern (supports glob patterns).",
        },
        loadState: {
          type: "string",
          enum: ["load", "domcontentloaded", "networkidle"],
          description: "Wait for a page load state.",
        },
        timeMs: {
          type: "number",
          description: "Simply wait this many milliseconds (max 30000).",
        },
        timeoutMs: {
          type: "number",
          description: "Maximum wait time in milliseconds (default 20000).",
        },
      },
      required: [],
    },
  },
  {
    name: "browser_scroll_into_view",
    description: "Scroll an element into the visible viewport.",
    input_schema: {
      type: "object",
      properties: {
        selector: {
          type: "string",
          description: "CSS selector of the element to scroll into view.",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds (default 20000).",
        },
      },
      required: ["selector"],
    },
  },
  {
    name: "browser_drag",
    description: "Drag an element from one location to another.",
    input_schema: {
      type: "object",
      properties: {
        fromSelector: {
          type: "string",
          description: "CSS selector of the element to drag.",
        },
        toSelector: {
          type: "string",
          description: "CSS selector of the drop target.",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds (default 8000).",
        },
      },
      required: ["fromSelector", "toSelector"],
    },
  },
  {
    name: "browser_resize",
    description: "Resize the browser viewport.",
    input_schema: {
      type: "object",
      properties: {
        width: { type: "number", description: "New viewport width in pixels." },
        height: {
          type: "number",
          description: "New viewport height in pixels.",
        },
      },
      required: ["width", "height"],
    },
  },
  {
    name: "browser_page_info",
    description:
      "Get the current URL, title, and viewport size of the page. Useful for confirming navigation succeeded.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "browser_close_page",
    description: "Close the current browser page/tab.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "browser_list_tabs",
    description:
      "List all open tabs in the connected Chrome browser. Returns index, title, URL, and which tab is currently active. Use this first to orient yourself before switching.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "browser_switch_tab",
    description:
      "Switch to a specific tab so all subsequent browser actions target it. Use browser_list_tabs first to see available tabs.",
    input_schema: {
      type: "object",
      properties: {
        index: {
          type: "number",
          description: "0-based tab index from browser_list_tabs.",
        },
        match: {
          type: "string",
          description:
            "Alternatively, a URL or title substring to match (case-insensitive). index takes priority if both are given.",
        },
      },
      required: [],
    },
  },
  {
    name: "browser_new_tab",
    description:
      "Open a new browser tab and make it the active tab for all subsequent actions. Optionally navigate it to a URL immediately. Use this first when you need to automate a site without replacing the current tab (e.g., the chat UI). Example: call browser_new_tab with a url, then use browser tools normally.",
    input_schema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Optional URL to navigate the new tab to immediately.",
        },
      },
      required: [],
    },
  },
  {
    name: "browser_computer_use",
    description:
      "Autonomously complete a multi-step browser task by visually interpreting screenshots and acting like a human. The AI takes screenshots, reads them, clicks by pixel position, types naturally, and loops until the task is done or it gives up. Use this for any complex interaction: logging in, filling forms across pages, navigating dynamic UIs, etc.",
    input_schema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Plain English description of what to accomplish.",
        },
        maxSteps: {
          type: "number",
          description: "Maximum number of visual steps before giving up (default 20).",
        },
      },
      required: ["task"],
    },
  },
];

// ── Handler Factory ───────────────────────────────────────────────────────────

/**
 * Returns a map of tool name → async handler, with cdpUrl pre-bound from config.
 */
export function getBrowserToolHandlers(
  config: BrowserToolConfig
): Record<string, (input: unknown) => Promise<string>> {
  const cdpUrl = config.cdpUrl ?? "http://localhost:9222";

  const json = (val: unknown): string => JSON.stringify(val, null, 2);

  return {
    browser_navigate: async (input) => {
      const i = input as { url: string; timeoutMs?: number };
      const result = await navigateViaPlaywright({ cdpUrl, url: i.url, timeoutMs: i.timeoutMs });
      return `Navigated to: ${result.url}`;
    },

    browser_snapshot: async (input) => {
      const i = input as { selector?: string };
      const result = await snapshotRoleViaPlaywright({ cdpUrl, selector: i.selector });
      return result.snapshot || "(empty snapshot — page may be loading)";
    },

    browser_screenshot: async (input) => {
      const i = input as { selector?: string; fullPage?: boolean; type?: "png" | "jpeg" };
      const result = await takeScreenshotViaPlaywright({
        cdpUrl,
        selector: i.selector,
        fullPage: i.fullPage,
        type: i.type,
      });
      return json({ base64: result.base64, mimeType: result.mimeType });
    },

    browser_click: async (input) => {
      const i = input as {
        selector: string;
        doubleClick?: boolean;
        button?: "left" | "right" | "middle";
        timeoutMs?: number;
      };
      await clickViaPlaywright({ cdpUrl, ...i });
      return `Clicked: ${i.selector}`;
    },

    browser_type: async (input) => {
      const i = input as {
        selector: string;
        text: string;
        submit?: boolean;
        slowly?: boolean;
        timeoutMs?: number;
      };
      await typeViaPlaywright({ cdpUrl, ...i });
      return `Typed into ${i.selector}${i.submit ? " and pressed Enter" : ""}`;
    },

    browser_hover: async (input) => {
      const i = input as { selector: string; timeoutMs?: number };
      await hoverViaPlaywright({ cdpUrl, ...i });
      return `Hovered: ${i.selector}`;
    },

    browser_fill_form: async (input) => {
      const i = input as { fields: FormField[]; timeoutMs?: number };
      await fillFormViaPlaywright({ cdpUrl, ...i });
      return `Filled ${i.fields.length} form field(s)`;
    },

    browser_press_key: async (input) => {
      const i = input as { key: string; delayMs?: number };
      await pressKeyViaPlaywright({ cdpUrl, ...i });
      return `Pressed key: ${i.key}`;
    },

    browser_evaluate: async (input) => {
      const i = input as { fn: string; timeoutMs?: number };
      const result = await evaluateViaPlaywright({ cdpUrl, fn: i.fn, timeoutMs: i.timeoutMs });
      return json(result);
    },

    browser_wait: async (input) => {
      const i = input as {
        text?: string;
        textGone?: string;
        selector?: string;
        url?: string;
        loadState?: "load" | "domcontentloaded" | "networkidle";
        timeMs?: number;
        timeoutMs?: number;
      };
      await waitForViaPlaywright({ cdpUrl, ...i });
      return "Wait condition satisfied";
    },

    browser_scroll_into_view: async (input) => {
      const i = input as { selector: string; timeoutMs?: number };
      await scrollIntoViewViaPlaywright({ cdpUrl, ...i });
      return `Scrolled into view: ${i.selector}`;
    },

    browser_drag: async (input) => {
      const i = input as {
        fromSelector: string;
        toSelector: string;
        timeoutMs?: number;
      };
      await dragViaPlaywright({ cdpUrl, ...i });
      return `Dragged ${i.fromSelector} → ${i.toSelector}`;
    },

    browser_resize: async (input) => {
      const i = input as { width: number; height: number };
      await resizeViewportViaPlaywright({ cdpUrl, ...i });
      return `Viewport resized to ${i.width}x${i.height}`;
    },

    browser_page_info: async (_input) => {
      const result = await getPageInfoViaPlaywright({ cdpUrl });
      return json(result);
    },

    browser_close_page: async (_input) => {
      await closePageViaPlaywright({ cdpUrl });
      return "Page closed";
    },

    browser_list_tabs: async (_input) => {
      const tabs = await listTabsViaPlaywright({ cdpUrl });
      return tabs
        .map((t) => `[${t.index}]${t.active ? " ★" : ""} ${t.title || "(no title)"} — ${t.url}`)
        .join("\n");
    },

    browser_switch_tab: async (input) => {
      const i = input as { index?: number; match?: string };
      const result = await switchTabViaPlaywright({ cdpUrl, index: i.index, match: i.match });
      return `Switched to tab [${result.index}]: ${result.title} — ${result.url}`;
    },

    browser_new_tab: async (input) => {
      const i = input as { url?: string };
      const result = await createNewTabViaPlaywright({ cdpUrl, url: i.url });
      return `Opened new tab [${result.index}]${i.url ? ` and navigated to ${result.url}` : " (blank)"}. This tab is now active.`;
    },

    browser_computer_use: async (input) => {
      const i = input as { task: string; maxSteps?: number };
      if (!i.task?.trim()) throw new Error("task is required");

      const baseUrl = config.baseUrl ?? "http://localhost:11434/v1";
      const apiKey = config.apiKey ?? "no-key";
      const visionModel = config.visionModel ?? "glm-4v-flash";

      const result = await runComputerUseLoop(
        { cdpUrl, baseUrl, apiKey, visionModel, maxSteps: i.maxSteps },
        i.task,
      );

      const historyText = result.history
        .map((h) => `  Step ${h.step}: [${h.action}] ${h.reason}`)
        .join("\n");

      return `Computer use completed in ${result.steps} step(s).\n\nResult: ${result.result}\n\nSteps taken:\n${historyText}`;
    },
  };
}

// ── Cleanup ───────────────────────────────────────────────────────────────────

export { closePlaywrightBrowserConnection };
