// ─── Hermes Files Routes ───────────────────────────────────────────────────────
// Exposes GET /api/files and POST /api/files for hermes-workspace's Files panel.
// Base directory defaults to ~/openclawd-files or HERMES_FILES_DIR env var.
// All paths are validated against the base dir to prevent traversal attacks.

import type { IncomingMessage, ServerResponse } from "http";
import {
  readdirSync, statSync, readFileSync, writeFileSync,
  mkdirSync, renameSync, rmSync, existsSync,
} from "fs";
import { join, resolve, relative, extname, dirname } from "path";
import { homedir } from "os";
import { isHermesModeEnabled } from "./settings.js";

const BASE_DIR = resolve(process.env.HERMES_FILES_DIR ?? join(homedir(), "openclawd-files"));

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rej);
  });
}

function json(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(data));
}

function hermesUnavailable(res: ServerResponse): void {
  json(res, { error: "Hermes Mode is disabled" }, 503);
}

/** Resolve a user-supplied path safely inside BASE_DIR. Throws on traversal. */
function safePath(rel: string): string {
  mkdirSync(BASE_DIR, { recursive: true });
  const abs = resolve(join(BASE_DIR, rel || ""));
  if (!abs.startsWith(BASE_DIR)) throw new Error("Path traversal denied");
  return abs;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico"]);

interface DirEntry {
  name: string;
  path: string;
  type: "file" | "folder";
  size?: number;
  modifiedAt?: string;
  children?: DirEntry[];
}

function listDir(abs: string, rel: string, depth: number, maxDepth: number): DirEntry[] {
  if (depth > maxDepth) return [];
  const entries: DirEntry[] = [];
  let names: string[];
  try { names = readdirSync(abs); } catch { return []; }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const childAbs = join(abs, name);
    const childRel = rel ? `${rel}/${name}` : name;
    try {
      const st = statSync(childAbs);
      if (st.isDirectory()) {
        entries.push({
          name,
          path: childRel,
          type: "folder",
          modifiedAt: st.mtime.toISOString(),
          children: depth < maxDepth ? listDir(childAbs, childRel, depth + 1, maxDepth) : [],
        });
      } else {
        entries.push({ name, path: childRel, type: "file", size: st.size, modifiedAt: st.mtime.toISOString() });
      }
    } catch { /* skip unreadable */ }
  }
  return entries;
}

export async function handleFilesGet(
  _req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams
): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);

  const action = query.get("action") ?? "list";
  const relPath = query.get("path") ?? "";
  const maxDepth = Math.min(parseInt(query.get("maxDepth") ?? "3", 10), 3);

  try {
    const abs = safePath(relPath);

    if (action === "list" || (!existsSync(abs) || statSync(abs).isDirectory())) {
      const entries = listDir(abs, relPath, 0, maxDepth);
      json(res, { root: relPath || ".", base: BASE_DIR, entries });
      return;
    }

    if (action === "read") {
      const ext = extname(abs).toLowerCase();
      if (IMAGE_EXTS.has(ext)) {
        const buf = readFileSync(abs);
        const mime = ext === ".svg" ? "image/svg+xml" : `image/${ext.slice(1)}`;
        json(res, { type: "image", path: relPath, content: `data:${mime};base64,${buf.toString("base64")}` });
      } else {
        const content = readFileSync(abs, "utf8");
        json(res, { type: "text", path: relPath, content });
      }
      return;
    }

    if (action === "download") {
      const buf = readFileSync(abs);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${relPath.split("/").pop() ?? "file"}"`,
        "Access-Control-Allow-Origin": "*",
      });
      res.end(buf);
      return;
    }

    json(res, { error: `Unknown action: ${action}` }, 400);
  } catch (e) {
    json(res, { error: (e as Error).message }, e instanceof RangeError ? 400 : 404);
  }
}

export async function handleFilesPost(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isHermesModeEnabled()) return hermesUnavailable(res);

  let body: string;
  try { body = await readBody(req); } catch { return json(res, { error: "Failed to read body" }, 400); }
  let data: { action?: string; path?: string; content?: string; from?: string; to?: string };
  try { data = JSON.parse(body) as typeof data; } catch { return json(res, { error: "Invalid JSON" }, 400); }

  const action = data.action ?? "write";

  try {
    if (action === "write") {
      if (!data.path) return json(res, { error: "path is required" }, 400);
      const abs = safePath(data.path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, data.content ?? "", "utf8");
      json(res, { ok: true, path: data.path });

    } else if (action === "mkdir") {
      if (!data.path) return json(res, { error: "path is required" }, 400);
      mkdirSync(safePath(data.path), { recursive: true });
      json(res, { ok: true, path: data.path });

    } else if (action === "rename") {
      if (!data.from || !data.to) return json(res, { error: "from and to are required" }, 400);
      renameSync(safePath(data.from), safePath(data.to));
      json(res, { ok: true, path: data.to });

    } else if (action === "delete") {
      if (!data.path) return json(res, { error: "path is required" }, 400);
      rmSync(safePath(data.path), { recursive: true, force: true });
      json(res, { ok: true });

    } else {
      json(res, { error: `Unknown action: ${action}` }, 400);
    }
  } catch (e) {
    json(res, { error: (e as Error).message }, 400);
  }
}
