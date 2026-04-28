// ─── OpenClawd Sentinel: Workstation Status ───────────────────────────────────
// Checks if the workstation is reachable and if OpenClawd is responding.
// Active only when OPENCLAWD_MODE=sentinel.

import { checkWorkstationStatus } from "./wol-client.js";

export interface WorkstationStatus {
  /** Is the machine reachable (network ping via bridge) */
  networkReachable: boolean;
  /** Is OpenClawd HTTP server responding */
  openClawdReady: boolean;
  /** Latency to workstation in ms */
  latencyMs?: number;
  /** Timestamp of last check */
  checkedAt: string;
}

let _lastStatus: WorkstationStatus = {
  networkReachable: false,
  openClawdReady: false,
  checkedAt: new Date(0).toISOString(),
};

/**
 * Full status check: network ping via bridge + OpenClawd HTTP health check.
 */
export async function checkStatus(
  ip: string,
  workstationUrl: string,
  bridgeUrl: string
): Promise<WorkstationStatus> {
  const now = new Date().toISOString();

  // 1. Network ping via bridge (with direct HTTP fallback)
  const ping = await checkWorkstationStatus(ip, bridgeUrl, workstationUrl);

  if (!ping.awake) {
    _lastStatus = { networkReachable: false, openClawdReady: false, latencyMs: ping.latencyMs, checkedAt: now };
    return _lastStatus;
  }

  // 2. OpenClawd health check
  let openClawdReady = false;
  try {
    const res = await fetch(`${workstationUrl}/health`, {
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
export function getLastStatus(): WorkstationStatus {
  return _lastStatus;
}

/** Format a human-readable status string for Telegram */
export function formatStatusMessage(status: WorkstationStatus): string {
  if (!status.networkReachable) {
    return "🔴 Workstation is **offline** (sleeping or OpenClawd not started)";
  }
  if (!status.openClawdReady) {
    return `🟡 Workstation is **online** but OpenClawd isn't responding yet (${status.latencyMs}ms)`;
  }
  return `🟢 Workstation is **online** and OpenClawd is ready (${status.latencyMs}ms)`;
}
