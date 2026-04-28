// ─── OpenClawd: Skills Module Exports ────────────────────────────────────────────
// Public API for the skills management system.

// Types
export type {
  Skill,
  SkillSource,
  SkillStatus,
  SkillManifest,
  RegistryEntry,
  SkillsStore,
} from "./types.js";

export {
  DEFAULT_SKILLS_STORE,
  DEFAULT_REGISTRY_URL,
} from "./types.js";

// Storage and Registry
export {
  SkillsManager,
  SkillsRegistry,
  getSkillsManager,
  resetSkillsManager,
  generateSkillId,
} from "./storage.js";

// CLI entry point (if run directly)
// Note: The CLI is not exported as it's meant to be run directly
// Run with: node dist/skills/cli.js or via openclawd skills command
