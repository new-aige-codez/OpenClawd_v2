// ─── OpenClawd Sentinel: WoL Client ──────────────────────────────────────────
// Calls the host bridge service to fire a Wake-on-LAN magic packet.
// The bridge runs outside Docker on the Pi host to bypass Docker bridge network
// limitations that block UDP broadcast required for WoL.
// Active only when OPENCLAWD_MODE=sentinel.

const DEFAULT_BRIDGE_URL = "http://172.17.0.1:7755";

export interface WolResult {
  success: boolean;
  error?: string;
}

export interface StatusResult {
  awake: boolean;
  latencyMs?: number;
  error?: string;
}

/**
 * Wake the workstation by calling the host bridge.
 * The bridge fires a UDP magic packet to the workstation MAC.
 */
export async function wakeWorkstation(
  mac: string,
  bridgeUrl: string = DEFAULT_BRIDGE_URL
): Promise<WolResult> {
  try {
    const res = await fetch(`${bridgeUrl}/wakelan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mac }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const text = await res.text();
      return { success: false, error: `Bridge returned ${res.status}: ${text}` };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

/**
 * Check if workstation is currently awake.
 * Primary: asks the host bridge service (needed for UDP WoL).
 * Fallback: direct HTTP health check against the workstation URL
 *           (works on dev/Windows where the bridge isn't installed yet).
 */
export async function checkWorkstationStatus(
  ip: string,
  bridgeUrl: string = DEFAULT_BRIDGE_URL,
  workstationUrl?: string
): Promise<StatusResult> {
  try {
    const before = Date.now();
    const res = await fetch(`${bridgeUrl}/status?ip=${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(3000),
    });
    const latencyMs = Date.now() - before;
    if (!res.ok) {
      return { awake: false, latencyMs, error: `Bridge returned ${res.status}` };
    }
    const data = (await res.json()) as { awake: boolean };
    return { awake: data.awake, latencyMs };
  } catch {
    // Bridge unreachable — fall back to direct HTTP health check
    if (workstationUrl) {
      try {
        const before = Date.now();
        const res = await fetch(`${workstationUrl}/health`, {
          signal: AbortSignal.timeout(4000),
        });
        const latencyMs = Date.now() - before;
        return { awake: res.ok, latencyMs };
      } catch {
        return { awake: false };
      }
    }
    return { awake: false };
  }
}

/**
 * Wake workstation and poll until it responds (or timeout).
 * Returns true if workstation came online within the timeout window.
 */
export async function wakeAndWait(
  mac: string,
  ip: string,
  bridgeUrl: string = DEFAULT_BRIDGE_URL,
  timeoutMs = 90000,
  pollIntervalMs = 5000
): Promise<boolean> {
  const wolResult = await wakeWorkstation(mac, bridgeUrl);
  if (!wolResult.success) {
    console.error("[sentinel:wol] Failed to send magic packet:", wolResult.error);
    return false;
  }

  console.log("[sentinel:wol] Magic packet sent — polling for workstation to wake...");
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await delay(pollIntervalMs);
    const status = await checkWorkstationStatus(ip, bridgeUrl);
    if (status.awake) {
      console.log(`[sentinel:wol] Workstation online (${status.latencyMs}ms)`);
      return true;
    }
  }

  console.warn("[sentinel:wol] Workstation did not respond within timeout");
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
