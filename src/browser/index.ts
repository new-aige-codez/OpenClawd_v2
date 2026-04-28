// ─── Browser stubs for PiClawd ────────────────────────────────────────────────
// The Pi does not run browser automation — these are empty stubs so runner.ts
// and other modules compile cleanly without the Playwright browser modules.
// Phase 9 adds an explicit guard via isBrowserEnabled() in mcp-adapter.ts.

import type { AnthropicTool } from "../providers/anthropic.js";
import type { BrowserToolConfig } from "./tools.js";
import { isBrowserEnabled } from "./mcp-adapter.js";

export const BROWSER_TOOLS: AnthropicTool[] = [];

export function getBrowserToolHandlers(
  _config: BrowserToolConfig
): Record<string, (input: unknown) => Promise<string>> {
  if (!isBrowserEnabled()) return {};
  return {};
}

export async function closePlaywrightBrowserConnection(): Promise<void> {
  // No-op on Pi / when BROWSER_ENABLED=false
}

export { isBrowserEnabled } from "./mcp-adapter.js";
