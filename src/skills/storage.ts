// ─── OpenClawd: Skills Storage and Registry ─────────────────────────────────────
// Manages local skill storage and interacts with remote registries.

import { promises as fs } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import type {
  Skill,
  SkillsStore,
  SkillManifest,
  RegistryEntry,
  SkillSource,
} from "./types.js";
import {
  DEFAULT_SKILLS_STORE,
  DEFAULT_REGISTRY_URL,
} from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Default data directory path */
const DEFAULT_DATA_DIR = join(__dirname, "../../data");
/** Skills storage file name */
const SKILLS_FILE = "skills.json";

/**
 * SkillsManager — manages local skill installation storage.
 *
 * Handles reading/writing the skills.json file, installing skills
 * from local paths or registry, and managing skill lifecycle.
 */
export class SkillsManager {
  private dataDir: string;
  private storePath: string;
  private store: SkillsStore;

  constructor(dataDir: string = DEFAULT_DATA_DIR) {
    this.dataDir = dataDir;
    this.storePath = join(dataDir, SKILLS_FILE);
    this.store = DEFAULT_SKILLS_STORE;
  }

  /** Initialize the manager by loading or creating the store */
  async init(): Promise<void> {
    try {
      const content = await fs.readFile(this.storePath, "utf-8");
      this.store = JSON.parse(content) as SkillsStore;
    } catch (err) {
      // File doesn't exist or is invalid - create new store
      await this.saveStore();
    }
  }

  /** Get all installed skills */
  listSkills(): Skill[] {
    return [...this.store.skills];
  }

  /** Get a skill by ID */
  getSkill(id: string): Skill | undefined {
    return this.store.skills.find((s) => s.id === id);
  }

  /** Get a skill by name (first match) */
  getSkillByName(name: string): Skill | undefined {
    return this.store.skills.find((s) => s.name === name);
  }

  /** Add a skill to the store */
  async addSkill(skill: Skill): Promise<void> {
    // Check for duplicate ID or name
    if (this.store.skills.some((s) => s.id === skill.id || s.name === skill.name)) {
      throw new Error(`Skill with id "${skill.id}" or name "${skill.name}" already exists`);
    }

    this.store.skills.push(skill);
    await this.saveStore();
  }

  /** Update an existing skill */
  async updateSkill(id: string, updates: Partial<Skill>): Promise<void> {
    const idx = this.store.skills.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error(`Skill "${id}" not found`);
    }

    this.store.skills[idx] = {
      ...this.store.skills[idx],
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    await this.saveStore();
  }

  /** Remove a skill from the store */
  async removeSkill(id: string): Promise<void> {
    const idx = this.store.skills.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error(`Skill "${id}" not found`);
    }

    this.store.skills.splice(idx, 1);
    await this.saveStore();
  }

  /** Save the store to disk */
  private async saveStore(): Promise<void> {
    this.store.updatedAt = new Date().toISOString();

    // Ensure data directory exists
    try {
      await fs.mkdir(this.dataDir, { recursive: true });
    } catch {
      // Directory might already exist
    }

    await fs.writeFile(this.storePath, JSON.stringify(this.store, null, 2), "utf-8");
  }

  /** Load a manifest from a local directory or file */
  async loadLocalManifest(path: string): Promise<SkillManifest> {
    const stats = await fs.stat(path);

    if (stats.isDirectory()) {
      // Look for openclawd.json or package.json
      const manifestPath = join(path, "openclawd.json");
      try {
        const content = await fs.readFile(manifestPath, "utf-8");
        return JSON.parse(content) as SkillManifest;
      } catch {
        throw new Error(`No openclawd.json found in ${path}`);
      }
    } else if (stats.isFile()) {
      const content = await fs.readFile(path, "utf-8");
      return JSON.parse(content) as SkillManifest;
    }

    throw new Error(`Invalid path: ${path}`);
  }

  /** Install a skill from a local path */
  async installFromLocal(
    id: string,
    manifestPath: string,
    sourcePath: string
  ): Promise<Skill> {
    const manifest = await this.loadLocalManifest(manifestPath);
    const now = new Date().toISOString();

    const skill: Skill = {
      id,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version,
      source: "local",
      location: sourcePath,
      command: manifest.command,
      args: manifest.args,
      env: manifest.env,
      status: "installed",
      installedAt: now,
      updatedAt: now,
      tags: manifest.tags,
      author: manifest.author,
      homepage: manifest.homepage,
      dependencies: manifest.dependencies,
    };

    await this.addSkill(skill);
    return skill;
  }

  /** Install a skill from the registry */
  async installFromRegistry(
    id: string,
    entry: RegistryEntry,
    manifest: SkillManifest
  ): Promise<Skill> {
    const now = new Date().toISOString();

    const skill: Skill = {
      id,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version,
      source: "registry",
      location: entry.registryUrl,
      command: manifest.command,
      args: manifest.args,
      env: manifest.env,
      status: "installed",
      installedAt: now,
      updatedAt: now,
      tags: manifest.tags,
      author: manifest.author,
      homepage: manifest.homepage,
      dependencies: manifest.dependencies,
    };

    await this.addSkill(skill);
    return skill;
  }

  /** Get MCP server configs from all installed skills */
  getMCPServerConfigs(): Array<{ name: string; command: string; args: string[]; env?: Record<string, string> }> {
    return this.store.skills
      .filter((s) => s.status === "installed")
      .map((skill) => ({
        name: skill.id,
        command: skill.command,
        args: skill.args,
        env: skill.env,
      }));
  }
}

/**
 * SkillsRegistry — queries remote skill registries.
 */
export class SkillsRegistry {
  private registryUrl: string;

  constructor(registryUrl: string = DEFAULT_REGISTRY_URL) {
    this.registryUrl = registryUrl;
  }

  /** Search the registry for skills matching a query */
  async search(query: string): Promise<RegistryEntry[]> {
    try {
      const url = new URL("/api/skills/search", this.registryUrl);
      url.searchParams.set("q", query);

      const response = await fetch(url.toString());
      if (!response.ok) {
        throw new Error(`Registry returned ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      return (data.results || data) as RegistryEntry[];
    } catch (err) {
      // If registry is unavailable, return empty results
      if (err instanceof Error && err.message.includes("fetch")) {
        return [];
      }
      throw err;
    }
  }

  /** Get a specific skill entry from the registry */
  async get(id: string): Promise<RegistryEntry | null> {
    try {
      const url = new URL(`/api/skills/${encodeURIComponent(id)}`, this.registryUrl);

      const response = await fetch(url.toString());
      if (!response.ok) {
        if (response.status === 404) {
          return null;
        }
        throw new Error(`Registry returned ${response.status}: ${response.statusText}`);
      }

      return await response.json() as RegistryEntry;
    } catch (err) {
      if (err instanceof Error && err.message.includes("fetch")) {
        return null;
      }
      throw err;
    }
  }

  /** Get the manifest for a skill from the registry */
  async getManifest(id: string, version?: string): Promise<SkillManifest | null> {
    try {
      const entry = await this.get(id);
      if (!entry) {
        return null;
      }

      // For now, construct manifest from entry
      // In a real implementation, this would fetch a separate manifest file
      const manifestUrl = new URL(
        `/api/skills/${encodeURIComponent(id)}/manifest`,
        this.registryUrl
      );
      if (version) {
        manifestUrl.searchParams.set("version", version);
      }

      const response = await fetch(manifestUrl.toString());
      if (!response.ok) {
        throw new Error(`Registry returned ${response.status}: ${response.statusText}`);
      }

      return await response.json() as SkillManifest;
    } catch (err) {
      if (err instanceof Error && err.message.includes("fetch")) {
        return null;
      }
      throw err;
    }
  }

  /** List all skills in the registry */
  async list(): Promise<RegistryEntry[]> {
    try {
      const url = new URL("/api/skills", this.registryUrl);

      const response = await fetch(url.toString());
      if (!response.ok) {
        throw new Error(`Registry returned ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      return (data.results || data) as RegistryEntry[];
    } catch (err) {
      if (err instanceof Error && err.message.includes("fetch")) {
        return [];
      }
      throw err;
    }
  }
}

/** Generate a skill ID from name and version */
export function generateSkillId(name: string, version?: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
  const versionSuffix = version ? `_${version.replace(/\./g, "_")}` : "";
  return `skill_${base}${versionSuffix}`;
}

/** Get the default skills manager instance */
let defaultManager: SkillsManager | null = null;

export async function getSkillsManager(dataDir?: string): Promise<SkillsManager> {
  if (!defaultManager) {
    defaultManager = new SkillsManager(dataDir);
    await defaultManager.init();
  }
  return defaultManager;
}

/** Reset the default skills manager (useful for testing) */
export function resetSkillsManager(): void {
  defaultManager = null;
}
