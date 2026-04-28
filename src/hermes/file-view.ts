// ─── Memory File-View Layer ───────────────────────────────────────────────────
// Translates SQLite memory rows ↔ virtual markdown files on the fly.
// No duplicate store — all reads generate from DB; all writes update DB.
//
// Virtual paths:
//   MEMORY.md           — pinned + high-importance memories
//   USER.md             — user model for a channelKey (pass via query param)
//   SKILLS/             — index of all procedural skills
//   SKILLS/<id>.md      — individual skill file (stored as SKILL.md content)

import { getMemoryStore, type MemorySnippet } from "../memory/index.js";
import { getUserModel } from "../memory/user-model.js";
import { parseSkillMd } from "../skills/skill-md-parser.js";

// Entry separator — distinct from `---` so it doesn't confuse frontmatter parsers.
const ENTRY_SEP = "\n\n====\n\n";

// ─── Render helpers ───────────────────────────────────────────────────────────

function renderEntry(m: MemorySnippet): string {
  const lines: string[] = [];
  lines.push(`id: ${m.id}`);
  lines.push(`importance: ${m.importance.toFixed(2)}`);
  if (m.pinned) lines.push("pinned: true");
  if (m.memoryType && m.memoryType !== "episodic") lines.push(`type: ${m.memoryType}`);
  if (m.tags?.length) lines.push(`tags: [${m.tags.join(", ")}]`);
  lines.push(`source: ${m.source}`);
  lines.push(`created: ${m.createdAt}`);
  lines.push("");
  lines.push(m.content.trim());
  return lines.join("\n");
}

// ─── Parse helpers ────────────────────────────────────────────────────────────

interface ParsedEntry {
  id?: string;
  importance?: number;
  pinned?: boolean;
  memoryType?: "episodic" | "semantic" | "procedural";
  tags?: string[];
  source?: string;
  body: string;
}

function parseEntry(block: string): ParsedEntry | null {
  const lines = block.trim().split("\n");
  const raw: Record<string, string> = {};
  let bodyStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") { bodyStart = i + 1; break; }
    const colon = line.indexOf(": ");
    if (colon <= 0) { bodyStart = i; break; }
    raw[line.slice(0, colon).trim()] = line.slice(colon + 2).trim();
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  if (!body) return null;

  const tags = raw.tags
    ? raw.tags.replace(/^\[/, "").replace(/\]$/, "").split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

  return {
    id: raw.id,
    importance: raw.importance !== undefined ? parseFloat(raw.importance) : undefined,
    pinned: raw.pinned === "true",
    memoryType: raw.type as ParsedEntry["memoryType"],
    tags,
    source: raw.source,
    body,
  };
}

// ─── Read ─────────────────────────────────────────────────────────────────────

export async function readVirtualFile(path: string, channelKey?: string): Promise<string> {
  const store = getMemoryStore();

  if (path === "MEMORY.md") {
    const all = store.listMemories({ limit: 500 });
    const filtered = all.filter((m) => m.pinned || m.importance >= 0.6);
    const header = `# MEMORY.md\n\n_${filtered.length} entries · pinned and high-importance · ${new Date().toISOString()}_`;
    if (filtered.length === 0) return `${header}\n\n_No high-importance memories yet._`;
    return `${header}${ENTRY_SEP}${filtered.map(renderEntry).join(ENTRY_SEP)}`;
  }

  if (path === "USER.md") {
    const model = channelKey ? getUserModel(channelKey) : null;
    if (!model) return "# USER.md\n\n_No user model available. Start a conversation to build one._\n";
    return `# USER.md\n\n${model.content}`;
  }

  if (path === "SKILLS/") {
    const skills = store.listMemories({ source: "procedural-skill", limit: 200 });
    if (skills.length === 0) return "# Skills\n\n_No procedural skills captured yet._\n";
    const lines = skills.map((m) => {
      try {
        const { frontmatter } = parseSkillMd(m.content);
        return `- [${frontmatter.name ?? m.id}](SKILLS/${m.id}.md) — ${frontmatter.description ?? ""}`;
      } catch {
        return `- [${m.id}](SKILLS/${m.id}.md)`;
      }
    });
    return `# Skills\n\n_${skills.length} procedural skills_\n\n${lines.join("\n")}`;
  }

  const skillMatch = path.match(/^SKILLS\/([^/]+)\.md$/);
  if (skillMatch) {
    const m = store.getMemory(skillMatch[1]);
    if (!m) return `# Skill Not Found\n\n_No skill with id \`${skillMatch[1]}\`._\n`;
    return m.content;
  }

  throw new Error(`Unknown virtual path: ${path}`);
}

// ─── Write ────────────────────────────────────────────────────────────────────

export interface WriteResult {
  updated: number;
  created: number;
}

export async function writeVirtualFile(
  path: string,
  content: string,
  channelKey?: string
): Promise<WriteResult> {
  const store = getMemoryStore();
  let updated = 0;
  let created = 0;

  if (path === "MEMORY.md") {
    const parts = content.split(ENTRY_SEP);
    // parts[0] is the header — skip it
    for (const block of parts.slice(1)) {
      const entry = parseEntry(block);
      if (!entry) continue;

      if (entry.id) {
        const existing = store.getMemory(entry.id);
        if (existing) {
          store.updateMemory(entry.id, {
            content: entry.body,
            importance: entry.importance ?? existing.importance,
            tags: entry.tags ?? existing.tags,
          });
          updated++;
        } else {
          // ID was preserved from a prior read but the row was deleted — recreate
          await store.addMemory(entry.body, entry.source ?? "user-edit", {
            id: entry.id,
            importance: entry.importance ?? 0.5,
            tags: entry.tags,
            memoryType: entry.memoryType ?? "episodic",
          });
          created++;
        }
      } else {
        await store.addMemory(entry.body, "user-edit", {
          importance: entry.importance ?? 0.5,
          tags: entry.tags,
        });
        created++;
      }
    }
    return { updated, created };
  }

  if (path === "USER.md") {
    const ck = channelKey ?? "default";
    const modelContent = content.replace(/^#\s+USER\.md[^\n]*\n+/, "").trim();
    const id = `user_model_${ck.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    const existing = store.getMemory(id);
    if (existing) {
      store.updateMemory(id, { content: modelContent });
      return { updated: 1, created: 0 };
    }
    await store.addMemory(modelContent, "user-model", {
      id,
      importance: 0.9,
      pinned: true,
      memoryType: "semantic",
    });
    return { updated: 0, created: 1 };
  }

  const skillMatch = path.match(/^SKILLS\/([^/]+)\.md$/);
  if (skillMatch) {
    const id = skillMatch[1];
    const existing = store.getMemory(id);
    if (existing) {
      store.updateMemory(id, { content });
      return { updated: 1, created: 0 };
    }
    await store.addMemory(content, "procedural-skill", {
      id,
      importance: 0.7,
      pinned: true,
      memoryType: "procedural",
    });
    return { updated: 0, created: 1 };
  }

  throw new Error(`Unknown virtual path: ${path}`);
}
