// ─── OpenClawd: Skills CLI ───────────────────────────────────────────────────────
// Command-line interface for managing OpenClawd skills.

import { resolve } from "path";
import cac from "cac";
import type { Skill } from "./types.js";
import {
  getSkillsManager,
  SkillsRegistry,
  generateSkillId,
  resetSkillsManager,
} from "./storage.js";

const cli = cac("openclawd");

/**
 * Format a skill for display
 */
function formatSkill(skill: Skill, verbose: boolean = false): string {
  const status = skill.status === "installed" ? "✓" : "✗";
  const source = skill.source === "registry" ? "registry" : "local";
  let output = `${status} ${skill.name} (${skill.id})\n`;
  output += `  Description: ${skill.description}\n`;
  output += `  Version: ${skill.version} | Source: ${source}\n`;

  if (verbose) {
    output += `  Location: ${skill.location}\n`;
    output += `  Command: ${skill.command} ${skill.args.join(" ")}\n`;
    if (skill.tags?.length) {
      output += `  Tags: ${skill.tags.join(", ")}\n`;
    }
    if (skill.author) {
      output += `  Author: ${skill.author}\n`;
    }
    if (skill.homepage) {
      output += `  Homepage: ${skill.homepage}\n`;
    }
    output += `  Installed: ${skill.installedAt}\n`;
    output += `  Updated: ${skill.updatedAt}\n`;
    if (skill.error) {
      output += `  Error: ${skill.error}\n`;
    }
  }

  return output;
}

/**
 * Format a registry entry for display
 */
function formatRegistryEntry(entry: {
  id: string;
  name: string;
  description: string;
  version: string;
  tags?: string[];
  author?: string;
}): string {
  let output = `${entry.name} (${entry.id})\n`;
  output += `  Description: ${entry.description}\n`;
  output += `  Version: ${entry.version}`;
  if (entry.tags?.length) {
    output += ` | Tags: ${entry.tags.join(", ")}`;
  }
  if (entry.author) {
    output += `\n  Author: ${entry.author}`;
  }
  return output;
}

// ─── List Command ───────────────────────────────────────────────────────────────

cli.command("skills list", "List installed skills", async (options) => {
  const manager = await getSkillsManager(options.dataDir);
  const skills = manager.listSkills();

  if (skills.length === 0) {
    console.log("No skills installed.");
    console.log("\nInstall a skill with:");
    console.log("  openclawd skills install <name>       # from registry");
    console.log("  openclawd skills install ./path       # from local path");
    return;
  }

  console.log(`Installed skills (${skills.length}):\n`);
  for (const skill of skills) {
    console.log(formatSkill(skill, options.verbose));
  }
}).option("-v, --verbose", "Show detailed information", { default: false })
  .option("--data-dir <path>", "Path to data directory");

// ─── Search Command ─────────────────────────────────────────────────────────────

cli.command("skills search <query>", "Search for skills in the registry", async (query, options) => {
  const registry = new SkillsRegistry(options.registry);

  try {
    const results = await registry.search(query);

    if (results.length === 0) {
      console.log(`No skills found matching "${query}".`);
      return;
    }

    console.log(`Found ${results.length} skill(s) matching "${query}":\n`);
    for (const entry of results) {
      console.log(formatRegistryEntry(entry));
      console.log();
    }

    console.log("Install a skill with:");
    console.log(`  openclawd skills install <name>`);
  } catch (err) {
    console.error(`Error searching registry: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}).option("--registry <url>", "Registry URL", { default: "https://registry.openclawd.dev" });

// ─── Install Command ────────────────────────────────────────────────────────────

cli.command("skills install <target>", "Install a skill from registry or local path", async (target, options) => {
  const manager = await getSkillsManager(options.dataDir);
  const registry = new SkillsRegistry(options.registry);

  // Check if this is a local path
  if (target.startsWith("./") || target.startsWith("../") || target.startsWith("/") || target.endsWith(".json")) {
    // Local installation
    const manifestPath = resolve(target);
    const id = generateSkillId(options.id || target);

    console.log(`Installing skill from local path: ${manifestPath}`);

    try {
      const skill = await manager.installFromLocal(id, manifestPath, manifestPath);
      console.log(`✓ Installed ${skill.name} (${skill.id})`);
    } catch (err) {
      console.error(`✗ Installation failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  } else {
    // Registry installation
    console.log(`Searching registry for: ${target}`);

    try {
      // First try to get the skill directly
      const entry = await registry.get(target);
      if (!entry) {
        // If not found, try searching
        const searchResults = await registry.search(target);
        if (searchResults.length === 0) {
          console.error(`✗ Skill "${target}" not found in registry.`);
          console.log(`\nSearch for skills with: openclawd skills search ${target}`);
          process.exit(1);
        }
        // Use first search result
        const found = searchResults[0];
        const manifest = await registry.getManifest(found.id);
        if (!manifest) {
          console.error(`✗ Could not fetch manifest for "${found.id}"`);
          process.exit(1);
        }
        const skillId = generateSkillId(manifest.name, manifest.version);
        const skill = await manager.installFromRegistry(skillId, found, manifest);
        console.log(`✓ Installed ${skill.name} (${skill.id})`);
        return;
      }

      const manifest = await registry.getManifest(entry.id, options.version);
      if (!manifest) {
        console.error(`✗ Could not fetch manifest for "${entry.id}"`);
        process.exit(1);
      }

      const skillId = generateSkillId(manifest.name, manifest.version);
      const skill = await manager.installFromRegistry(skillId, entry, manifest);
      console.log(`✓ Installed ${skill.name} (${skill.id})`);
    } catch (err) {
      console.error(`✗ Installation failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }
}).option("--id <id>", "Custom skill ID (local installs only)")
  .option("--version <version>", "Specific version to install (registry only)")
  .option("--registry <url>", "Registry URL", { default: "https://registry.openclawd.dev" })
  .option("--data-dir <path>", "Path to data directory");

// ─── Update Command ─────────────────────────────────────────────────────────────

cli.command("skills update [id]", "Update a skill or all skills", async (id, options) => {
  const manager = await getSkillsManager(options.dataDir);
  const registry = new SkillsRegistry(options.registry);

  if (id) {
    // Update specific skill
    const skill = manager.getSkill(id);
    if (!skill) {
      console.error(`✗ Skill "${id}" not found.`);
      console.log(`\nList installed skills with: openclawd skills list`);
      process.exit(1);
    }

    if (skill.source !== "registry") {
      console.log(`ℹ Skill "${skill.name}" is installed from a local path.`);
      console.log(`  To update, reinstall from: ${skill.location}`);
      return;
    }

    console.log(`Updating ${skill.name} (${skill.id})...`);

    try {
      const entry = await registry.get(skill.name);
      if (!entry) {
        console.error(`✗ Skill "${skill.name}" not found in registry.`);
        process.exit(1);
      }

      const manifest = await registry.getManifest(entry.id);
      if (!manifest) {
        console.error(`✗ Could not fetch manifest for "${entry.id}"`);
        process.exit(1);
      }

      if (manifest.version === skill.version) {
        console.log(`✓ Already up to date (version ${skill.version})`);
        return;
      }

      await manager.removeSkill(id);
      const newSkillId = generateSkillId(manifest.name, manifest.version);
      const newSkill = await manager.installFromRegistry(newSkillId, entry, manifest);

      console.log(`✓ Updated ${newSkill.name} from ${skill.version} to ${newSkill.version}`);
    } catch (err) {
      console.error(`✗ Update failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  } else {
    // Update all registry skills
    const skills = manager.listSkills().filter((s) => s.source === "registry");

    if (skills.length === 0) {
      console.log("No registry skills installed to update.");
      return;
    }

    console.log(`Checking ${skills.length} skill(s) for updates...\n`);

    let updated = 0;
    let skipped = 0;

    for (const skill of skills) {
      try {
        const entry = await registry.get(skill.name);
        if (!entry) {
          console.log(`⚠ ${skill.name}: Not found in registry (skipped)`);
          skipped++;
          continue;
        }

        const manifest = await registry.getManifest(entry.id);
        if (!manifest) {
          console.log(`⚠ ${skill.name}: Could not fetch manifest (skipped)`);
          skipped++;
          continue;
        }

        if (manifest.version === skill.version) {
          console.log(`✓ ${skill.name}: Already up to date (${skill.version})`);
          skipped++;
          continue;
        }

        await manager.removeSkill(skill.id);
        const newSkillId = generateSkillId(manifest.name, manifest.version);
        const newSkill = await manager.installFromRegistry(newSkillId, entry, manifest);

        console.log(`✓ ${newSkill.name}: Updated from ${skill.version} to ${newSkill.version}`);
        updated++;
      } catch (err) {
        console.error(`✗ ${skill.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    console.log(`\nUpdated: ${updated}, Skipped: ${skipped}`);
  }
}).option("--registry <url>", "Registry URL", { default: "https://registry.openclawd.dev" })
  .option("--data-dir <path>", "Path to data directory");

// ─── Remove Command ─────────────────────────────────────────────────────────────

cli.command("skills remove <id>", "Remove an installed skill", async (id, options) => {
  const manager = await getSkillsManager(options.dataDir);

  const skill = manager.getSkill(id);
  if (!skill) {
    console.error(`✗ Skill "${id}" not found.`);
    console.log(`\nList installed skills with: openclawd skills list`);
    process.exit(1);
  }

  if (!options.force) {
    console.log(`This will remove the skill: ${skill.name} (${skill.id})`);
    console.log(`Description: ${skill.description}`);
    console.log("\nTo confirm, run with --force");
    process.exit(1);
  }

  try {
    await manager.removeSkill(id);
    console.log(`✓ Removed ${skill.name} (${skill.id})`);
  } catch (err) {
    console.error(`✗ Removal failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}).option("-f, --force", "Force removal without confirmation")
  .option("--data-dir <path>", "Path to data directory");

// ─── Info Command ───────────────────────────────────────────────────────────────

cli.command("skills info <id>", "Show detailed information about a skill", async (id, options) => {
  const manager = await getSkillsManager(options.dataDir);

  const skill = manager.getSkill(id);
  if (!skill) {
    console.error(`✗ Skill "${id}" not found.`);
    console.log(`\nList installed skills with: openclawd skills list`);
    process.exit(1);
  }

  console.log(formatSkill(skill, true));
}).option("--data-dir <path>", "Path to data directory");

// ─── Export Command ─────────────────────────────────────────────────────────────

cli.command("skills export [output]", "Export installed skills as MCP config", async (output, options) => {
  const manager = await getSkillsManager(options.dataDir);
  const skills = manager.listSkills();

  if (skills.length === 0) {
    console.log("No skills installed.");
    return;
  }

  const configs = manager.getMCPServerConfigs();

  const exportData = {
    version: 1,
    servers: configs.map((c) => ({
      name: c.name,
      command: c.command,
      args: c.args,
      env: c.env,
    })),
  };

  if (output) {
    const { promises: fs } = await import("fs");
    await fs.writeFile(output, JSON.stringify(exportData, null, 2));
    console.log(`✓ Exported ${configs.length} skill(s) to ${output}`);
  } else {
    console.log(JSON.stringify(exportData, null, 2));
  }
}).option("--data-dir <path>", "Path to data directory");

// Parse CLI arguments
cli.parse();
