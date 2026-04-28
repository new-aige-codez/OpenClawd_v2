// ─── PiClawd: WoL Client ───────────────────────────────────────────────────────
// Calls the host bridge service to fire a Wake-on-LAN magic packet.
// The bridge runs outside Docker (on Pi host) to bypass Docker bridge network
// limitations that block UDP broadcast required for WoL.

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
 * Wake the ThinkStation by calling the host bridge.
 * The bridge fires a UDP magic packet to the ThinkStation MAC.
 */
export async function wakeThinkStation(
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
 * Check if ThinkStation is currently awake.
 * Primary: asks the host bridge service (needed on Pi for UDP WoL).
 * Fallback: direct HTTP health check against the ThinkStation URL
 *           (works on dev/Windows where the bridge isn't installed yet).
 */
export async function checkThinkStationStatus(
  ip: string,
  bridgeUrl: string = DEFAULT_BRIDGE_URL,
  thinkstationUrl?: string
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
    if (thinkstationUrl) {
      try {
        const before = Date.now();
        const res = await fetch(`${thinkstationUrl}/health`, {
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
 * Wake ThinkStation and poll until it responds (or timeout).
 * Returns true if ThinkStation came online within the timeout window.
 */
export async function wakeAndWait(
  mac: string,
  ip: string,
  bridgeUrl: string = DEFAULT_BRIDGE_URL,
  timeoutMs = 90000,
  pollIntervalMs = 5000
): Promise<boolean> {
  const wolResult = await wakeThinkStation(mac, bridgeUrl);
  if (!wolResult.success) {
    console.error("[wol] Failed to send magic packet:", wolResult.error);
    return false;
  }

  console.log("[wol] Magic packet sent — polling for ThinkStation to wake...");
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await delay(pollIntervalMs);
    const status = await checkThinkStationStatus(ip, bridgeUrl);
    if (status.awake) {
      console.log(`[wol] ThinkStation online (${status.latencyMs}ms)`);
      return true;
    }
  }

  console.warn("[wol] ThinkStation did not respond within timeout");
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
