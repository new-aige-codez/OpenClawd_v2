// ─── Procedural Skills ────────────────────────────────────────────────────────
// Captures task+outcome traces as reusable SKILL.md entries stored in the
// memory store (memory_type='procedural'). Retrieves relevant skills to prepend
// to the system prompt before each LLM call, closing the self-improvement loop.

import { readdir, readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import { getMemoryStore } from "../memory/index.js";
import { parseSkillMd, serializeSkillMd } from "./skill-md-parser.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SEED_DIR = join(__dirname, "../../data/seed-skills");

export interface ProceduralSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  body: string;
  quality: number;
  createdAt: string;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Rough complexity check: is this response worth capturing as a skill? */
function isComplexResponse(text: string): boolean {
  if (text.length < 500) return false;
  const hasCode = /```[\s\S]{50,}```/.test(text);
  const hasNumberedSteps = /^\d+\.\s/m.test(text) && (text.match(/^\d+\.\s/gm)?.length ?? 0) >= 3;
  return hasCode || hasNumberedSteps;
}

/** Call the quality gate LLM to rate a (task, outcome) pair. Returns 0 if gate unavailable. */
async function rateSkill(task: string, outcome: string): Promise<{
  quality: number;
  name: string;
  description: string;
  tags: string[];
}> {
  try {
    const { getProviderRegistry } = await import("../providers/registry.js");
    const registry = getProviderRegistry();
    const primary = await registry.getPrimaryProvider();
    if (!primary) return { quality: 0.5, name: "Unnamed Skill", description: task.slice(0, 80), tags: [] };

    const prompt = `You are a skill-quality evaluator. Rate this task-outcome pair as a reusable procedure.

Task: ${task.slice(0, 400)}

Outcome (first 600 chars): ${outcome.slice(0, 600)}

Reply with ONLY a JSON object (no markdown, no explanation):
{"quality": 0.0-1.0, "name": "short action name", "description": "one sentence", "tags": ["tag1", "tag2"]}

Rate 0.0 if trivial/incomplete, 0.9+ if clear multi-step procedure with reusable value.`;

    const result = await primary.chat(
      [{ role: "user", content: prompt }],
      { temperature: 0.1, maxTokens: 200 }
    );

    const json = result.content.match(/\{[\s\S]*\}/)?.[0] ?? "";
    const parsed = JSON.parse(json) as {
      quality?: number;
      name?: string;
      description?: string;
      tags?: string[];
    };

    return {
      quality: typeof parsed.quality === "number" ? Math.max(0, Math.min(1, parsed.quality)) : 0.5,
      name: typeof parsed.name === "string" ? parsed.name : "Unnamed Skill",
      description: typeof parsed.description === "string" ? parsed.description : task.slice(0, 80),
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
    };
  } catch {
    return { quality: 0.5, name: "Unnamed Skill", description: task.slice(0, 80), tags: [] };
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Capture a task+outcome as a procedural skill.
 * Runs an async quality gate — stores only if quality >= 0.6.
 * Safe to fire-and-forget: never throws.
 */
export async function captureSkill(task: string, outcome: string): Promise<void> {
  try {
    if (!isComplexResponse(outcome)) return;

    const rating = await rateSkill(task, outcome);
    if (rating.quality < 0.6) {
      console.log(`[procedural] Skill below quality threshold (${rating.quality.toFixed(2)}): "${task.slice(0, 60)}"`);
      return;
    }

    const id = `skill_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = new Date().toISOString();

    const body = serializeSkillMd(
      {
        id,
        name: rating.name,
        description: rating.description,
        tags: rating.tags,
        created: now,
        quality: rating.quality,
      },
      `## Task\n${task.slice(0, 600)}\n\n## Procedure\n${outcome.slice(0, 1200)}`
    );

    const store = getMemoryStore();
    await store.addMemory(body, "procedural-skill", {
      id,
      tags: ["skill", ...rating.tags],
      importance: Math.max(0.7, rating.quality),
      pinned: true,
      memoryType: "procedural",
      metadata: { skillName: rating.name, quality: rating.quality },
    });

    console.log(`[procedural] Captured skill "${rating.name}" (quality=${rating.quality.toFixed(2)}, id=${id})`);
  } catch (err) {
    console.warn("[procedural] captureSkill error:", (err as Error).message);
  }
}

/**
 * Retrieve the top-N procedural skills most relevant to the current task.
 * Returns skills formatted as a system-prompt injection block.
 * Returns empty string if no skills match or flag is off.
 */
export async function retrieveRelevantSkills(
  task: string,
  limit = 3
): Promise<string> {
  try {
    const store = getMemoryStore();
    const results = await store.search(task, {
      limit,
      minSimilarity: 0.25,
      memoryType: "procedural",
    });

    if (results.length === 0) return "";

    const sections = results.map((r) => {
      const { frontmatter, body } = parseSkillMd(r.content);
      const name = frontmatter.name ?? "Skill";
      const desc = frontmatter.description ?? "";
      return `### ${name}\n${desc ? `_${desc}_\n\n` : ""}${body}`;
    });

    return (
      "\n\n---\n**Relevant past procedures:**\n\n" +
      sections.join("\n\n---\n\n") +
      "\n\n---"
    );
  } catch {
    return "";
  }
}

/** Count procedural skills in the store. */
export function getProceduralSkillCount(): number {
  try {
    const store = getMemoryStore();
    return store.listMemories({ source: "procedural-skill" }).length;
  } catch {
    return 0;
  }
}

/**
 * Bulk-import seed skills from data/seed-skills/*.md on first run.
 * Only runs when procedural skill count is zero — idempotent.
 */
export async function loadSeedSkills(): Promise<number> {
  if (getProceduralSkillCount() > 0) return 0;

  let imported = 0;
  try {
    const files = await readdir(SEED_DIR);
    const mdFiles = files.filter((f) => f.endsWith(".md"));

    for (const file of mdFiles) {
      try {
        const content = await readFile(join(SEED_DIR, file), "utf-8");
        const { frontmatter } = parseSkillMd(content);

        const id = (frontmatter.id as string) || `seed_${file.replace(".md", "")}`;
        const store = getMemoryStore();
        await store.addMemory(content, "procedural-skill", {
          id,
          tags: ["skill", "seed", ...(frontmatter.tags ?? [])],
          importance: typeof frontmatter.quality === "number" ? Math.max(0.7, frontmatter.quality) : 0.8,
          pinned: true,
          memoryType: "procedural",
          metadata: { skillName: frontmatter.name, seeded: true },
        });
        imported++;
      } catch (err) {
        console.warn(`[procedural] Failed to import seed skill ${file}:`, (err as Error).message);
      }
    }

    if (imported > 0) console.log(`[procedural] Imported ${imported} seed skills`);
  } catch {
    // data/seed-skills/ directory doesn't exist — that's fine
  }

  return imported;
}
