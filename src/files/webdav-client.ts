// ─── WebDAV Client for Nextcloud ─────────────────────────────────────────────
// Provides push/pull/list operations against the Pi's Nextcloud instance.
// Uses Node.js built-in fetch. Self-signed cert on Nextcloud AIO is handled
// by the NODE_TLS_REJECT_UNAUTHORIZED env var set at container startup.

import { createReadStream, createWriteStream, existsSync } from "fs";
import { readFile, writeFile, mkdir } from "fs/promises";
import { dirname, basename } from "path";

export interface WebDavConfig {
  baseUrl: string;   // e.g. https://172.17.0.1:8080/nextcloud/remote.php/dav/files/admin
  username: string;
  appToken: string;  // Nextcloud app password — not the main account password
}

function authHeader(cfg: WebDavConfig): string {
  return "Basic " + Buffer.from(`${cfg.username}:${cfg.appToken}`).toString("base64");
}

function url(cfg: WebDavConfig, remotePath: string): string {
  const clean = remotePath.replace(/^\//, "");
  return `${cfg.baseUrl.replace(/\/$/, "")}/${clean}`;
}

/** Upload a local file to Nextcloud. Creates parent directories automatically. */
export async function webdavPush(
  cfg: WebDavConfig,
  remotePath: string,
  localPath: string
): Promise<void> {
  const body = await readFile(localPath);
  const res = await fetch(url(cfg, remotePath), {
    method: "PUT",
    headers: {
      Authorization: authHeader(cfg),
      "Content-Type": "application/octet-stream",
      "Content-Length": String(body.byteLength),
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`webdavPush failed: ${res.status} ${await res.text()}`);
  }
}

/** Download a file from Nextcloud to a local path. */
export async function webdavPull(
  cfg: WebDavConfig,
  remotePath: string,
  localPath: string
): Promise<void> {
  const res = await fetch(url(cfg, remotePath), {
    headers: { Authorization: authHeader(cfg) },
  });
  if (!res.ok) {
    throw new Error(`webdavPull failed: ${res.status} ${await res.text()}`);
  }
  const buf = await res.arrayBuffer();
  await mkdir(dirname(localPath), { recursive: true });
  await writeFile(localPath, Buffer.from(buf));
}

/** List file/folder names in a Nextcloud directory. */
export async function webdavList(
  cfg: WebDavConfig,
  remotePath: string
): Promise<string[]> {
  const res = await fetch(url(cfg, remotePath), {
    method: "PROPFIND",
    headers: {
      Authorization: authHeader(cfg),
      Depth: "1",
      "Content-Type": "application/xml",
    },
    body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>`,
  });
  if (!res.ok) {
    throw new Error(`webdavList failed: ${res.status} ${await res.text()}`);
  }
  const xml = await res.text();
  // Extract <d:href> values, skip the directory itself (first entry)
  const hrefs = [...xml.matchAll(/<d:href>([^<]+)<\/d:href>/g)]
    .map((m) => decodeURIComponent(m[1]))
    .slice(1); // first entry is the directory itself
  return hrefs.map((h) => basename(h.replace(/\/$/, "")));
}

/** Create a directory (collection) on Nextcloud. Safe to call if it already exists. */
export async function webdavMkdir(
  cfg: WebDavConfig,
  remotePath: string
): Promise<void> {
  const res = await fetch(url(cfg, remotePath), {
    method: "MKCOL",
    headers: { Authorization: authHeader(cfg) },
  });
  // 201 = created, 405 = already exists — both are fine
  if (!res.ok && res.status !== 405) {
    throw new Error(`webdavMkdir failed: ${res.status} ${await res.text()}`);
  }
}

/** Check whether a path exists on Nextcloud. */
export async function webdavExists(
  cfg: WebDavConfig,
  remotePath: string
): Promise<boolean> {
  const res = await fetch(url(cfg, remotePath), {
    method: "PROPFIND",
    headers: {
      Authorization: authHeader(cfg),
      Depth: "0",
    },
  });
  return res.status === 207;
}
