// ─── Browser tool config stub for PiClawd ────────────────────────────────────
// Empty types — Pi does not use browser automation.

export interface BrowserToolConfig {
  enabled: boolean;
  cdpUrl?: string;
  baseUrl?: string;
  apiKey?: string;
  visionModel?: string;
  [key: string]: unknown;
}
