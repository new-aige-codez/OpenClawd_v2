// ─── Minimal Frontmatter Parser ──────────────────────────────────────────────
// Parses/serializes key: value frontmatter for file-view round-trips.
// Not a full YAML parser — handles the subset used by OpenClawd memory entries.

export interface FrontmatterFields {
  id?: string;
  importance?: number;
  pinned?: boolean;
  type?: string;
  tags?: string[];
  source?: string;
  created?: string;
  [key: string]: unknown;
}

/**
 * Parse a block that starts with zero or more `key: value` lines,
 * followed by a blank line, followed by body content.
 */
export function parseBlock(block: string): { fields: FrontmatterFields; body: string } {
  const lines = block.split("\n");
  const fields: FrontmatterFields = {};
  let bodyStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") {
      bodyStart = i + 1;
      break;
    }
    const colon = line.indexOf(": ");
    if (colon <= 0) {
      // Not a key:value line — treat everything from here as body
      bodyStart = i;
      break;
    }
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 2).trim();
    if (key === "importance") {
      fields.importance = parseFloat(val);
    } else if (key === "pinned") {
      fields.pinned = val === "true";
    } else if (key === "tags") {
      const inner = val.replace(/^\[/, "").replace(/\]$/, "");
      fields.tags = inner ? inner.split(",").map((s) => s.trim()).filter(Boolean) : [];
    } else {
      fields[key] = val;
    }
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  return { fields, body };
}

/** Serialize fields + body as a frontmatter block (key: value lines, blank line, body). */
export function serializeBlock(fields: FrontmatterFields, body: string): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      lines.push(`${k}: [${(v as unknown[]).join(", ")}]`);
    } else {
      lines.push(`${k}: ${v}`);
    }
  }
  lines.push("");
  lines.push(body.trim());
  return lines.join("\n");
}
