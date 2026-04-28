// ─── Syncthing REST API Client ────────────────────────────────────────────────
// Wraps the Syncthing HTTP API for folder status checks and rescan triggers.
// Used by PiClawd to verify project files are current before agent task execution.
// Syncthing runs in host network mode on port 8384 — reachable at 172.17.0.1:8384
// from inside the PiClawd container.

export interface SyncthingConfig {
  url: string;    // e.g. http://172.17.0.1:8384
  apiKey: string; // X-API-Key header value
}

export interface FolderStatus {
  state: string;        // "idle" | "syncing" | "scanning" | "error"
  inSyncFiles: number;
  needFiles: number;    // files still needed from peers (0 = fully synced)
  pullErrors: number;
}

export interface FolderInfo {
  id: string;
  label: string;
  path: string;
}

function headers(cfg: SyncthingConfig): Record<string, string> {
  return { "X-API-Key": cfg.apiKey };
}

/** Get sync status for a specific folder ID. */
export async function stGetFolderStatus(
  cfg: SyncthingConfig,
  folderId: string
): Promise<FolderStatus> {
  const res = await fetch(`${cfg.url}/rest/db/status?folder=${encodeURIComponent(folderId)}`, {
    headers: headers(cfg),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`stGetFolderStatus failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  return {
    state: String(data.state ?? "unknown"),
    inSyncFiles: Number(data.inSyncFiles ?? 0),
    needFiles: Number(data.needFiles ?? 0),
    pullErrors: Number(data.pullErrors ?? 0),
  };
}

/**
 * Trigger an immediate rescan of a folder (or all folders if folderId omitted).
 * Returns once the request is accepted — scan runs asynchronously in Syncthing.
 */
export async function stTriggerScan(
  cfg: SyncthingConfig,
  folderId?: string
): Promise<void> {
  const query = folderId ? `?folder=${encodeURIComponent(folderId)}` : "";
  const res = await fetch(`${cfg.url}/rest/db/scan${query}`, {
    method: "POST",
    headers: headers(cfg),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`stTriggerScan failed: ${res.status} ${await res.text()}`);
  }
}

/** List all folders configured in this Syncthing instance. */
export async function stListFolders(cfg: SyncthingConfig): Promise<FolderInfo[]> {
  const res = await fetch(`${cfg.url}/rest/config/folders`, {
    headers: headers(cfg),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`stListFolders failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as Array<Record<string, unknown>>;
  return data.map((f) => ({
    id: String(f.id ?? ""),
    label: String(f.label ?? f.id ?? ""),
    path: String(f.path ?? ""),
  }));
}

/** Get this device's Syncthing device ID (needed when pairing with other nodes). */
export async function stGetMyDeviceId(cfg: SyncthingConfig): Promise<string> {
  const res = await fetch(`${cfg.url}/rest/system/status`, {
    headers: headers(cfg),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`stGetMyDeviceId failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  return String(data.myID ?? "");
}

/** Returns true if Syncthing is reachable and the API key is valid. */
export async function stHealthCheck(cfg: SyncthingConfig): Promise<boolean> {
  try {
    const res = await fetch(`${cfg.url}/rest/system/ping`, {
      headers: headers(cfg),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
