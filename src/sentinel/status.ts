// ─── PiClawd: ThinkStation Status ─────────────────────────────────────────────
// Checks if ThinkStation is reachable and if OpenClawd is responding.

import { checkThinkStationStatus } from "./wol-client.js";

export interface ThinkStationStatus {
  /** Is the machine reachable (network ping) */
  networkReachable: boolean;
  /** Is OpenClawd HTTP server responding */
  openClawdReady: boolean;
  /** Latency to ThinkStation in ms */
  latencyMs?: number;
  /** Timestamp of last check */
  checkedAt: string;
}

let _lastStatus: ThinkStationStatus = {
  networkReachable: false,
  openClawdReady: false,
  checkedAt: new Date(0).toISOString(),
};

/**
 * Full status check: network ping via bridge + OpenClawd HTTP health check.
 */
export async function checkStatus(
  ip: string,
  thinkstationUrl: string,
  bridgeUrl: string
): Promise<ThinkStationStatus> {
  const now = new Date().toISOString();

  // 1. Network ping via bridge (with direct HTTP fallback)
  const ping = await checkThinkStationStatus(ip, bridgeUrl, thinkstationUrl);

  if (!ping.awake) {
    _lastStatus = { networkReachable: false, openClawdReady: false, latencyMs: ping.latencyMs, checkedAt: now };
    return _lastStatus;
  }

  // 2. OpenClawd health check
  let openClawdReady = false;
  try {
    const res = await fetch(`${thinkstationUrl}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    openClawdReady = res.ok;
  } catch {
    openClawdReady = false;
  }

  _lastStatus = {
    networkReachable: true,
    openClawdReady,
    latencyMs: ping.latencyMs,
    checkedAt: now,
  };
  return _lastStatus;
}

/** Get the last known status without re-checking */
export function getLastStatus(): ThinkStationStatus {
  return _lastStatus;
}

/** Format a human-readable status string for Telegram */
export function formatStatusMessage(status: ThinkStationStatus): string {
  if (!status.networkReachable) {
    return "🔴 ThinkStation is **offline** (sleeping or OpenClawd not started)";
  }
  if (!status.openClawdReady) {
    return `🟡 ThinkStation is **online** but OpenClawd isn't responding yet (${status.latencyMs}ms)`;
  }
  return `🟢 ThinkStation is **online** and OpenClawd is ready (${status.latencyMs}ms)`;
}
