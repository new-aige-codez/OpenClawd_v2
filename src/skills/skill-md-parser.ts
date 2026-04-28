// ─── SKILL.md Parser ──────────────────────────────────────────────────────────
// Hand-rolled YAML-like frontmatter parser for procedural skill documents.
// No js-yaml dependency — parses the subset used by skill files.

export interface SkillFrontmatter {
  id?: string;
  name?: string;
  description?: string;
  tags?: string[];
  created?: string;
  quality?: number;
  [key: string]: unknown;
}

export interface ParsedSkill {
  frontmatter: SkillFrontmatter;
  body: string;
}

/**
 * Parse a SKILL.md document into frontmatter + body.
 * Frontmatter is the YAML-like block between the two `---` markers.
 */
export function parseSkillMd(content: string): ParsedSkill {
  const lines = content.split("\n");

  if (lines[0]?.trim() !== "---") {
    return { frontmatter: {}, body: content };
  }

  let closeIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      closeIdx = i;
      break;
    }
  }

  if (closeIdx === -1) {
    return { frontmatter: {}, body: content };
  }

  const frontmatter = parseFrontmatterLines(lines.slice(1, closeIdx));
  const body = lines.slice(closeIdx + 1).join("\n").trim();
  return { frontmatter, body };
}

function parseFrontmatterLines(lines: string[]): SkillFrontmatter {
  const result: SkillFrontmatter = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) {
      i++;
      continue;
    }

    const key = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();

    // Inline array: key: [a, b, c]
    if (value.startsWith("[") && value.endsWith("]")) {
      result[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
      i++;
      continue;
    }

    // Block list (next lines start with "- ")
    if (value === "") {
      const items: string[] = [];
      i++;
      while (i < lines.length && lines[i].trimStart().startsWith("- ")) {
        items.push(lines[i].trim().slice(2).replace(/^["']|["']$/g, ""));
        i++;
      }
      result[key] = items;
      continue;
    }

    // Number
    if (/^-?[\d.]+$/.test(value)) {
      result[key] = parseFloat(value);
    } else {
      result[key] = value.replace(/^["']|["']$/g, "");
    }
    i++;
  }

  return result;
}

/** Serialize frontmatter + body back to SKILL.md format. Preserves `id` on round-trip. */
export function serializeSkillMd(frontmatter: SkillFrontmatter, body: string): string {
  const lines: string[] = ["---"];

  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map((v) => `"${v}"`).join(", ")}]`);
    } else if (typeof value === "number") {
      lines.push(`${key}: ${value}`);
    } else {
      lines.push(`${key}: "${String(value).replace(/"/g, '\\"')}"`);
    }
  }

  lines.push("---", "", body.trim());
  return lines.join("\n");
}
