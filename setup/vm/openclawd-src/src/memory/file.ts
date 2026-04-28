// ─── OpenClawd: File-Based Memory System ──────────────────────────────────────────
// Persistent memory storage using markdown files for curated facts and daily logs.

import { readdir, readFile, writeFile, mkdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";

const __dirname = dirname(fileURLToPath(import.meta.url));
const readFileAsync = promisify(readFile);
const writeFileAsync = promisify(writeFile);
const readdirAsync = promisify(readdir);

/** Memory file types */
export type MemoryFileType = "curated" | "daily";

/** Entry in a memory file */
export interface MemoryEntry {
  /** Timestamp when entry was created */
  timestamp: string;
  /** Category/topic */
  category?: string;
  /** Content of the memory */
  content: string;
  /** Optional tags */
  tags?: string[];
}

/** Curated memory fact with metadata */
export interface CuratedFact {
  /** Unique identifier */
  id: string;
  /** Category/fact type */
  category: string;
  /** The fact content */
  content: string;
  /** When this fact was last updated */
  updatedAt: string;
  /** Tags for organization */
  tags?: string[];
}

/** Daily log entry */
export interface DailyLogEntry extends MemoryEntry {
  /** Timestamp */
  timestamp: string;
  /** Category/topic */
  category?: string;
  /** Content */
  content: string;
  /** Tags */
  tags?: string[];
}

/** Search result from memory files */
export interface MemoryFileSearchResult {
  /** File where the result was found */
  file: string;
  /** Type of memory file */
  type: MemoryFileType;
  /** Matching entry or fact */
  entry: CuratedFact | DailyLogEntry;
  /** Relevance score (0-1) */
  relevance: number;
}

/** Options for searching memory files */
export interface MemoryFileSearchOptions {
  /** Maximum results to return */
  limit?: number;
  /** Filter by file type */
  type?: MemoryFileType;
  /** Filter by category */
  category?: string;
  /** Filter by tags */
  tags?: string[];
  /** Start date (for daily logs) */
  startDate?: string;
  /** End date (for daily logs) */
  endDate?: string;
}

/**
 * File-based Memory Store
 *
 * Manages two types of memory:
 * 1. MEMORY.md - Curated, long-lived facts organized by category
 * 2. memory/YYYY-MM-DD.md - Daily logs for append-only temporal memories
 */
export class FileMemoryStore {
  private memoryDir: string;
  private curatedPath: string;
  private dailyDir: string;

  constructor(basePath?: string) {
    this.memoryDir = basePath || join(dirname(__dirname), "memory");
    this.curatedPath = join(this.memoryDir, "MEMORY.md");
    this.dailyDir = join(this.memoryDir, "daily");

    // Ensure directories exist
    if (!existsSync(this.memoryDir)) {
      mkdirSync(this.memoryDir, { recursive: true });
    }
    if (!existsSync(this.dailyDir)) {
      mkdirSync(this.dailyDir, { recursive: true });
    }

    // Initialize MEMORY.md if it doesn't exist
    this.ensureCuratedFile();
  }

  /** Ensure MEMORY.md exists with proper structure */
  private ensureCuratedFile(): void {
    if (!existsSync(this.curatedPath)) {
      const initialContent = `# Memory

This file contains curated facts and long-lived memories organized by category.

## Categories

<!-- Add new categories below -->

`;
      writeFileAsync(this.curatedPath, initialContent, "utf-8").catch(() => {
        // Ignore errors during initialization
      });
    }
  }

  /** Get path for a daily log file */
  private getDailyPath(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return join(this.dailyDir, `${year}-${month}-${day}.md`);
  }

  /** Parse MEMORY.md into structured facts */
  async parseCuratedFacts(): Promise<CuratedFact[]> {
    try {
      const content = await readFileAsync(this.curatedPath, "utf-8");
      const facts: CuratedFact[] = [];

      // Parse markdown format: ## Category\n\n- Fact content
      const lines = content.split("\n");
      let currentCategory = "general";
      let factCounter = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();

        // Category header
        if (line.startsWith("## ")) {
          currentCategory = line.slice(3).trim().toLowerCase();
          factCounter = 0;
          continue;
        }

        // Fact item (bullet point or numbered)
        if (line.startsWith("- ") || line.match(/^\d+\.\s/)) {
          const content = line.replace(/^[-\d.]\s+/, "").trim();
          if (content.length > 0) {
            facts.push({
              id: `fact_${currentCategory}_${factCounter++}`,
              category: currentCategory,
              content,
              updatedAt: new Date().toISOString(),
            });
          }
        }
      }

      return facts;
    } catch (error) {
      // File might not exist yet
      return [];
    }
  }

  /** Parse a daily log file */
  async parseDailyLog(date: Date): Promise<DailyLogEntry[]> {
    const path = this.getDailyPath(date);

    try {
      const content = await readFileAsync(path, "utf-8");
      return this.parseLogContent(content);
    } catch {
      return [];
    }
  }

  /** Parse log content into entries */
  private parseLogContent(content: string): DailyLogEntry[] {
    const entries: DailyLogEntry[] = [];

    // Parse format: HH:MM - [Category] Content
    const lines = content.split("\n");

    for (const line of lines) {
      // Time stamp pattern: HH:MM or ISO timestamp
      const timeMatch = line.match(/^(\d{2}:\d{2}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/);
      if (!timeMatch) continue;

      const timestamp = timeMatch[1];
      let remaining = line.slice(timeMatch[0].length).trim();

      // Extract category if present: [Category]
      let category: string | undefined;
      const categoryMatch = remaining.match(/^\[([^\]]+)\]\s*/);
      if (categoryMatch) {
        category = categoryMatch[1];
        remaining = remaining.slice(categoryMatch[0].length).trim();
      }

      // Extract tags if present: #tag1 #tag2
      const tags: string[] = [];
      const tagRegex = /#(\w+)/g;
      let tagMatch;
      while ((tagMatch = tagRegex.exec(remaining)) !== null) {
        tags.push(tagMatch[1]);
      }
      // Remove tags from content
      remaining = remaining.replace(/#\w+/g, "").trim();

      if (remaining.length > 0) {
        entries.push({
          timestamp: /^\d{2}:\d{2}$/.test(timestamp)
            ? `${new Date().toISOString().slice(0, 10)}T${timestamp}:00.000Z`
            : timestamp,
          category,
          content: remaining,
          tags: tags.length > 0 ? tags : undefined,
        });
      }
    }

    return entries;
  }

  /** Add a fact to MEMORY.md */
  async addFact(
    content: string,
    category: string = "general",
    options?: { tags?: string[]; id?: string }
  ): Promise<string> {
    const id = options?.id || `fact_${category}_${Date.now()}`;
    const tagStr = options?.tags?.map((t) => `#${t}`).join(" ") || "";

    try {
      const existingContent = await readFileAsync(this.curatedPath, "utf-8");

      // Check if category exists
      const categoryHeader = `## ${category.charAt(0).toUpperCase() + category.slice(1)}`;
      const categoryIndex = existingContent.indexOf(categoryHeader);

      let newContent: string;

      if (categoryIndex >= 0) {
        // Category exists - find the end of the section
        const nextCategoryIndex = existingContent.indexOf("\n## ", categoryIndex + 1);
        const insertPoint = nextCategoryIndex >= 0 ? nextCategoryIndex : existingContent.length;

        newContent =
          existingContent.slice(0, insertPoint) +
          `\n- ${content} ${tagStr}`.trim() +
          "\n" +
          existingContent.slice(insertPoint);
      } else {
        // Create new category section
        newContent =
          existingContent.trimEnd() +
          `\n\n${categoryHeader}\n\n- ${content} ${tagStr}`.trim() +
          "\n";
      }

      await writeFileAsync(this.curatedPath, newContent, "utf-8");
      return id;
    } catch (error) {
      // If file doesn't exist or read fails, create it
      const content2 = `# Memory\n\n## ${category}\n\n- ${content} ${tagStr}\n`;
      await writeFileAsync(this.curatedPath, content2, "utf-8");
      return id;
    }
  }

  /** Add an entry to today's daily log */
  async addLogEntry(
    content: string,
    options?: { category?: string; tags?: string[]; date?: Date }
  ): Promise<string> {
    const date = options?.date || new Date();
    const path = this.getDailyPath(date);
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    const category = options?.category ? `[${options.category}] ` : "";
    const tags = options?.tags?.map((t) => `#${t}`).join(" ") || "";
    const entry = `${time} - ${category}${content} ${tags}`.trim() + "\n";

    try {
      // Append to existing file or create new
      await writeFileAsync(path, entry, { flag: "a" });
      return `log_${date.toISOString().slice(0, 10)}_${time}`;
    } catch (error) {
      // If directory doesn't exist
      if (!existsSync(this.dailyDir)) {
        mkdirSync(this.dailyDir, { recursive: true });
      }
      await writeFileAsync(path, entry, { flag: "a" });
      return `log_${date.toISOString().slice(0, 10)}_${time}`;
    }
  }

  /** Read MEMORY.md content */
  async readCuratedMemory(): Promise<string> {
    try {
      return await readFileAsync(this.curatedPath, "utf-8");
    } catch {
      return "";
    }
  }

  /** Read recent daily logs */
  async readRecentLogs(days: number = 7): Promise<Map<string, DailyLogEntry[]>> {
    const result = new Map<string, DailyLogEntry[]>();
    const today = new Date();

    for (let i = 0; i < days; i++) {
      const date = new Date(today);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().slice(0, 10);
      const entries = await this.parseDailyLog(date);
      if (entries.length > 0) {
        result.set(dateStr, entries);
      }
    }

    return result;
  }

  /** List all daily log files */
  async listDailyLogs(): Promise<string[]> {
    try {
      const files = await readdirAsync(this.dailyDir);
      return files
        .filter((f) => f.endsWith(".md"))
        .sort()
        .reverse(); // Newest first
    } catch {
      return [];
    }
  }

  /** Search across all memory files */
  async search(query: string, options: MemoryFileSearchOptions = {}): Promise<MemoryFileSearchResult[]> {
    const { limit = 20, type, category, tags, startDate, endDate } = options;
    const results: MemoryFileSearchResult[] = [];
    const queryLower = query.toLowerCase();

    // Search curated facts
    if (!type || type === "curated") {
      const facts = await this.parseCuratedFacts();
      for (const fact of facts) {
        if (category && fact.category !== category) continue;
        if (tags && tags.some((t) => !fact.tags?.includes(t))) continue;

        const relevance = this.calculateRelevance(queryLower, fact.content);
        if (relevance > 0) {
          results.push({
            file: "MEMORY.md",
            type: "curated",
            entry: fact,
            relevance,
          });
        }
      }
    }

    // Search daily logs
    if (!type || type === "daily") {
      const logFiles = await this.listDailyLogs();

      for (const file of logFiles) {
        // Filter by date range
        const fileDate = file.slice(0, 10);
        if (startDate && fileDate < startDate) continue;
        if (endDate && fileDate > endDate) continue;

        const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
        if (!dateMatch) continue;

        const date = new Date(dateMatch[1]);
        const entries = await this.parseDailyLog(date);

        for (const entry of entries) {
          if (category && entry.category !== category) continue;
          if (tags && tags.some((t) => !entry.tags?.includes(t))) continue;

          const relevance = this.calculateRelevance(queryLower, entry.content);
          if (relevance > 0) {
            results.push({
              file,
              type: "daily",
              entry,
              relevance,
            });
          }
        }
      }
    }

    // Sort by relevance and limit
    results.sort((a, b) => b.relevance - a.relevance);
    return results.slice(0, limit);
  }

  /** Simple relevance calculation based on word overlap */
  private calculateRelevance(query: string, content: string): number {
    const queryWords = new Set(query.split(/\s+/).filter((w) => w.length > 2));
    const contentLower = content.toLowerCase();
    const contentWords = new Set(contentLower.split(/\s+/));

    let matches = 0;
    for (const word of queryWords) {
      if (contentWords.has(word) || contentLower.includes(word)) {
        matches++;
      }
    }

    return queryWords.size > 0 ? matches / queryWords.size : 0;
  }

  /** Get all entries as formatted context for AI consumption */
  async getMemoryContext(options?: { curated?: boolean; dailyDays?: number }): Promise<string> {
    const parts: string[] = [];

    // Add curated facts
    if (options?.curated !== false) {
      const curated = await this.readCuratedMemory();
      if (curated.trim().length > 0) {
        parts.push("## Curated Memory (MEMORY.md)");
        parts.push(curated);
      }
    }

    // Add recent daily logs
    const dailyDays = options?.dailyDays ?? 3;
    const recentLogs = await this.readRecentLogs(dailyDays);

    if (recentLogs.size > 0) {
      parts.push("\n## Recent Daily Logs");

      for (const [date, entries] of recentLogs.entries()) {
        parts.push(`\n### ${date}`);
        for (const entry of entries) {
          const time = entry.timestamp.slice(11, 16);
          const cat = entry.category ? `[${entry.category}] ` : "";
          const tags = entry.tags?.map((t) => `#${t}`).join(" ") || "";
          parts.push(`- ${time} - ${cat}${entry.content} ${tags}`.trim());
        }
      }
    }

    return parts.join("\n");
  }

  /** Get statistics about the memory files */
  async getStats(): Promise<{
    curatedFactCount: number;
    dailyLogCount: number;
    totalLogEntries: number;
    categories: Set<string>;
  }> {
    const facts = await this.parseCuratedFacts();
    const logFiles = await this.listDailyLogs();

    let totalLogEntries = 0;
    const categories = new Set<string>();

    for (const fact of facts) {
      categories.add(fact.category);
    }

    for (const file of logFiles) {
      const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
      if (dateMatch) {
        const entries = await this.parseDailyLog(new Date(dateMatch[1]));
        totalLogEntries += entries.length;
        for (const entry of entries) {
          if (entry.category) categories.add(entry.category);
        }
      }
    }

    return {
      curatedFactCount: facts.length,
      dailyLogCount: logFiles.length,
      totalLogEntries,
      categories,
    };
  }

  /** Delete a fact by ID (requires rewriting the file) */
  async deleteFact(id: string): Promise<boolean> {
    const facts = await this.parseCuratedFacts();
    const targetFact = facts.find((f) => f.id === id);

    if (!targetFact) return false;

    // Rewrite the file excluding this fact
    const content = await this.readCuratedMemory();
    const lines: string[] = [];

    // Build new content line by line
    let skipNext = false;
    for (let i = 0; i < content.split("\n").length; i++) {
      const line = content.split("\n")[i];

      if (skipNext) {
        skipNext = false;
        continue;
      }

      // Check if this is the fact to delete
      if (line.trim().startsWith("- ") && line.includes(targetFact.content)) {
        continue; // Skip this line
      }

      lines.push(line);
    }

    await writeFileAsync(this.curatedPath, lines.join("\n"), "utf-8");
    return true;
  }
}

// Singleton instance
let defaultFileMemoryStore: FileMemoryStore | null = null;

/**
 * Get the default file memory store instance
 */
export function getFileMemoryStore(): FileMemoryStore {
  if (!defaultFileMemoryStore) {
    defaultFileMemoryStore = new FileMemoryStore();
  }
  return defaultFileMemoryStore;
}

/**
 * Create a new file memory store with custom path
 */
export function createFileMemoryStore(basePath?: string): FileMemoryStore {
  return new FileMemoryStore(basePath);
}

/**
 * Reset the default file memory store (useful for testing)
 */
export function resetFileMemoryStore(): void {
  defaultFileMemoryStore = null;
}
