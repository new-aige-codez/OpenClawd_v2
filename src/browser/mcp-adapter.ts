// ─── Browser Tools as MCP-Compatible Definitions ─────────────────────────────
// Exposes browser automation as tool definitions that can be passed to any
// LLM provider via ChatOptions.tools[]. Browser is ThinkStation-only — this
// module returns empty tools on the Pi or when BROWSER_ENABLED=false.
//
// Actual browser execution is handled by the full OpenClawd on the ThinkStation.
// On this system (Pi sentinel), tool definitions are surfaced to the LLM but
// execution falls back to a task handoff.

import { hostname } from "os";
import type { ToolDefinition } from "../types.js";

// ─── Guard ────────────────────────────────────────────────────────────────────

const PI_HOSTNAME_PATTERNS = [
  /raspberry/i,
  /^rpi/i,
  /^pi\d*/i,
  /armv[78]/i,
  /aarch64/i,
];

function detectPi(): boolean {
  const h = hostname().toLowerCase();
  return PI_HOSTNAME_PATTERNS.some((re) => re.test(h));
}

export function isBrowserEnabled(): boolean {
  if (process.env.BROWSER_ENABLED === "false" || process.env.BROWSER_ENABLED === "0") {
    return false;
  }
  if (detectPi()) {
    return false;
  }
  return true;
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

const BROWSER_TOOL_DEFS: ToolDefinition[] = [
  {
    name: "browser_navigate",
    description: "Navigate the browser to a URL and return the page title and status.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to navigate to" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_screenshot",
    description: "Take a screenshot of the current browser page. Returns base64 PNG.",
    input_schema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "Optional CSS selector to screenshot a specific element" },
      },
    },
  },
  {
    name: "browser_extract_text",
    description: "Extract all visible text content from the current browser page.",
    input_schema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "Optional CSS selector to limit extraction scope" },
      },
    },
  },
  {
    name: "browser_click",
    description: "Click an element on the current browser page.",
    input_schema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector of the element to click" },
        text: { type: "string", description: "Alternative: find element by visible text" },
      },
    },
  },
  {
    name: "browser_type",
    description: "Type text into a focused input element on the current page.",
    input_schema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector of the input element" },
        text: { type: "string", description: "Text to type" },
      },
      required: ["text"],
    },
  },
];

/**
 * Get browser tool definitions for inclusion in ChatOptions.tools[].
 * Returns empty array when browser is disabled or running on Pi.
 */
export function getBrowserToolDefinitions(): ToolDefinition[] {
  if (!isBrowserEnabled()) return [];
  return BROWSER_TOOL_DEFS;
}
