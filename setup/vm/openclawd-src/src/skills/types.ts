// ─── OpenClawd: Skill Types ─────────────────────────────────────────────────────
// Type definitions for the skill management system.

/** Source of a skill installation */
export type SkillSource =
  | "registry"  // Installed from remote registry
  | "local";    // Installed from local file path

/** Installation status of a skill */
export type SkillStatus =
  | "installed"   // Currently installed
  | "failed";     // Installation failed

/** A skill represents an MCP server or tool package that extends OpenClawd */
export interface Skill {
  /** Unique identifier for the skill */
  id: string;
  /** Human-readable name */
  name: string;
  /** Short description of what the skill does */
  description: string;
  /** Version string */
  version: string;
  /** Where the skill was installed from */
  source: SkillSource;
  /** Registry URL or local file path */
  location: string;
  /** Command to run the MCP server */
  command: string;
  /** Arguments for the command */
  args: string[];
  /** Optional environment variables */
  env?: Record<string, string>;
  /** Installation status */
  status: SkillStatus;
  /** Optional error message if status is failed */
  error?: string;
  /** When the skill was installed */
  installedAt: string;
  /** Last updated timestamp */
  updatedAt: string;
  /** Optional tags for categorization */
  tags?: string[];
  /** Optional author information */
  author?: string;
  /** Optional homepage URL */
  homepage?: string;
  /** Optional dependencies (other skill IDs) */
  dependencies?: string[];
}

/** Skill manifest from a registry or local package */
export interface SkillManifest {
  name: string;
  description: string;
  version: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  tags?: string[];
  author?: string;
  homepage?: string;
  dependencies?: string[];
}

/** Registry entry for search results */
export interface RegistryEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  tags?: string[];
  author?: string;
  homepage?: string;
  registryUrl: string;
}

/** Skills storage structure */
export interface SkillsStore {
  /** Version of the store format */
  version: number;
  /** List of installed skills */
  skills: Skill[];
  /** Last updated timestamp */
  updatedAt: string;
}

/** Default skills store */
export const DEFAULT_SKILLS_STORE: SkillsStore = {
  version: 1,
  skills: [],
  updatedAt: new Date().toISOString(),
};

/** Default registry URL (can be overridden via config) */
export const DEFAULT_REGISTRY_URL = "https://registry.openclawd.dev";
