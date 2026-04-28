// ─── OpenClawd: Memory Search MCP Tool ───────────────────────────────────────────
// Exposes memory search as an MCP-compatible tool for Claude.

import type { AnthropicCompatibleTool } from "../mcp/mcp-client.js";
import {
  getMemoryStore,
  type MemorySearchResult,
  type MemorySnippet,
  type MemorySearchOptions,
} from "./index.js";

/**
 * Memory search tool definition in Anthropic-compatible format
 */
export const MEMORY_SEARCH_TOOL: AnthropicCompatibleTool = {
  name: "memory_search",
  description: `Semantic search over stored memory snippets.

Search through a vector-indexed memory store using semantic similarity.
Memories are automatically captured from conversations, system events, and
other sources. Returns the most relevant memories ranked by similarity score.

Use this tool when you need to:
- Recall previous conversation context
- Find relevant information from past interactions
- Retrieve decisions or agreements made earlier
- Look up details discussed in previous sessions

The search uses cosine similarity on vector embeddings, so it finds
semantically related content even without exact keyword matches.`,
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Search query - natural language description of what to find",
      },
      limit: {
        type: "number",
        description: "Maximum number of results to return (default: 10, max: 50)",
        default: 10,
        minimum: 1,
        maximum: 50,
      },
      minSimilarity: {
        type: "number",
        description: "Minimum similarity threshold from 0 to 1 (default: 0.3)",
        default: 0.3,
        minimum: 0,
        maximum: 1,
      },
      source: {
        type: "string",
        description: "Filter memories by source (e.g., 'chat', 'system', 'webhook')",
      },
      channelKey: {
        type: "string",
        description: "Filter memories by channel key (e.g., 'whatsapp:1234567890')",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Filter memories by tags (all must match)",
      },
      startDate: {
        type: "string",
        description: "Filter memories created on or after this date (ISO 8601 format)",
      },
      endDate: {
        type: "string",
        description: "Filter memories created on or before this date (ISO 8601 format)",
      },
    },
    required: ["query"],
  },
};

/**
 * Memory add tool definition
 */
export const MEMORY_ADD_TOOL: AnthropicCompatibleTool = {
  name: "memory_add",
  description: `Add a new memory snippet to the store.

Stores a memory with automatic vector embedding for semantic search.
Memories are persisted and can be retrieved later via semantic search.

Use this tool to:
- Save important context for future reference
- Store decisions or agreements
- Record preferences or settings
- Archive key information from conversations`,
  input_schema: {
    type: "object",
    properties: {
      content: {
        type: "string",
        description: "The memory content to store",
      },
      source: {
        type: "string",
        description: "Source of the memory (e.g., 'chat', 'system', 'manual')",
        default: "manual",
      },
      channelKey: {
        type: "string",
        description: "Optional channel key for partitioning",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Optional tags for categorization",
      },
      metadata: {
        type: "object",
        description: "Optional metadata as key-value pairs",
      },
      importance: {
        type: "number",
        description: "Importance score from 0 (trivial) to 1 (critical). Default: 0.5",
        default: 0.5,
        minimum: 0,
        maximum: 1,
      },
      salience: {
        type: "number",
        description: "Salience score from 0 (mundane) to 5 (fascinating). Default: 2.5",
        default: 2.5,
        minimum: 0,
        maximum: 5,
      },
      pinned: {
        type: "boolean",
        description: "Pin this memory to exempt it from decay. Default: false",
        default: false,
      },
    },
    required: ["content", "source"],
  },
};

/**
 * Memory get tool definition
 */
export const MEMORY_GET_TOOL: AnthropicCompatibleTool = {
  name: "memory_get",
  description: `Get a specific memory by ID.

Retrieves a memory snippet by its unique identifier.`,
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "The unique ID of the memory to retrieve",
      },
    },
    required: ["id"],
  },
};

/**
 * Memory list tool definition
 */
export const MEMORY_LIST_TOOL: AnthropicCompatibleTool = {
  name: "memory_list",
  description: `List all stored memories with optional filtering.

Returns memories in chronological order (newest first).
Use this to browse all memories or filter by source/channel.`,
  input_schema: {
    type: "object",
    properties: {
      source: {
        type: "string",
        description: "Filter by source (e.g., 'chat', 'system')",
      },
      channelKey: {
        type: "string",
        description: "Filter by channel key",
      },
      limit: {
        type: "number",
        description: "Maximum number of memories to return (default: 50)",
        default: 50,
        minimum: 1,
        maximum: 200,
      },
      offset: {
        type: "number",
        description: "Number of memories to skip (for pagination)",
        default: 0,
        minimum: 0,
      },
    },
  },
};

/**
 * Memory stats tool definition
 */
export const MEMORY_STATS_TOOL: AnthropicCompatibleTool = {
  name: "memory_stats",
  description: `Get statistics about the memory store.

Returns counts of memories by source and channel, plus access statistics.`,
  input_schema: {
    type: "object",
    properties: {},
  },
};

/**
 * Memory delete tool definition
 */
export const MEMORY_DELETE_TOOL: AnthropicCompatibleTool = {
  name: "memory_delete",
  description: `Delete a memory by ID.

Permanently removes a memory from the store.`,
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "The unique ID of the memory to delete",
      },
    },
    required: ["id"],
  },
};

/**
 * Memory flush tool definition - manual trigger for pre-compaction flush
 */
export const MEMORY_FLUSH_TOOL: AnthropicCompatibleTool = {
  name: "memory_flush",
  description: `Manually trigger a memory flush operation.

Extracts important facts from conversation history and stores them in persistent memory.
This is useful before context compaction to preserve important information.

Use this tool when:
- Conversation history is getting long and you want to preserve important facts
- Context is approaching token limits and you want to save key information
- You've had an important discussion and want to ensure the details are remembered`,
  input_schema: {
    type: "object",
    properties: {
      messages: {
        type: "array",
        description: "Array of messages to extract facts from (role, content)",
        items: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["user", "assistant", "system"] },
            content: { type: "string" },
          },
          required: ["role", "content"],
        },
      },
      channelKey: {
        type: "string",
        description: "Optional channel key for memory partitioning (e.g., 'whatsapp:1234567890')",
      },
      force: {
        type: "boolean",
        description: "Force flush even if cooldown period hasn't elapsed (default: false)",
        default: false,
      },
      maxMessages: {
        type: "number",
        description: "Maximum number of messages to process (default: all)",
        default: -1,
      },
    },
    required: ["messages"],
  },
};

/**
 * Memory flush stats tool definition
 */
export const MEMORY_FLUSH_STATS_TOOL: AnthropicCompatibleTool = {
  name: "memory_flush_stats",
  description: `Get statistics about memory flush operations.

Returns information about flush events, cooldowns, and per-channel statistics.`,
  input_schema: {
    type: "object",
    properties: {
      channelKey: {
        type: "string",
        description: "Optional channel key to get stats for a specific channel",
      },
      eventLogLimit: {
        type: "number",
        description: "Maximum number of recent events to return (default: 50)",
        default: 50,
      },
    },
  },
};

/**
 * Memory pin tool — pin/unpin memories to exempt from decay
 */
export const MEMORY_PIN_TOOL: AnthropicCompatibleTool = {
  name: "memory_pin",
  description: `Pin or unpin a memory. Pinned memories are exempt from importance decay and will never be automatically removed.

Use this tool to preserve critical memories like user preferences, key decisions, or important facts that should persist indefinitely.`,
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "The unique ID of the memory to pin/unpin",
      },
      pin: {
        type: "boolean",
        description: "True to pin, false to unpin (default: true)",
        default: true,
      },
    },
    required: ["id"],
  },
};

/**
 * Memory importance tool — adjust importance scoring
 */
export const MEMORY_IMPORTANCE_TOOL: AnthropicCompatibleTool = {
  name: "memory_importance",
  description: `Set the importance score for a memory (0-1 range).

Higher importance means slower decay:
- 0.7-1.0 (high): 1% decay per day
- 0.3-0.7 (mid): 2% decay per day
- 0.0-0.3 (low): 5% decay per day
- Pinned: 0% decay (exempt)

Use this to promote or demote memories based on their ongoing relevance.`,
  input_schema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "The unique ID of the memory",
      },
      importance: {
        type: "number",
        description: "Importance score from 0 (trivial) to 1 (critical)",
        minimum: 0,
        maximum: 1,
      },
    },
    required: ["id", "importance"],
  },
};

/**
 * Memory nudge tool — get proactive memory suggestions
 */
export const MEMORY_NUDGE_TOOL: AnthropicCompatibleTool = {
  name: "memory_nudge",
  description: `Get proactive memory suggestions — important memories that haven't been accessed recently.

This surfaces high-importance memories that might be relevant but haven't been explicitly searched for. Useful for proactive context loading at conversation start.`,
  input_schema: {
    type: "object",
    properties: {
      limit: {
        type: "number",
        description: "Maximum number of nudge candidates to return (default: 3)",
        default: 3,
        minimum: 1,
        maximum: 10,
      },
    },
  },
};

/**
 * Memory multi-layer search tool — 5-layer retrieval
 */
export const MEMORY_MULTI_SEARCH_TOOL: AnthropicCompatibleTool = {
  name: "memory_multi_search",
  description: `Advanced multi-layer memory search using 5 retrieval strategies:
1. Semantic similarity (embedding cosine)
2. Recent high-importance memories (last 48h)
3. Consolidation insights (cross-memory patterns)
4. Cross-agent hive mind activity
5. Conversation history keyword matching

This is more comprehensive than memory_search and should be used when thorough context retrieval is needed.`,
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Search query — natural language",
      },
      limit: {
        type: "number",
        description: "Maximum total results across all layers (default: 15)",
        default: 15,
        minimum: 1,
        maximum: 50,
      },
      perLayerLimit: {
        type: "number",
        description: "Maximum results per retrieval layer (default: 5)",
        default: 5,
        minimum: 1,
        maximum: 20,
      },
      includeHive: {
        type: "boolean",
        description: "Include cross-agent hive mind results (default: true)",
        default: true,
      },
      recentMessages: {
        type: "array",
        items: { type: "string" },
        description: "Recent conversation messages for FTS-based layer 5 matching",
      },
    },
    required: ["query"],
  },
};

/**
 * Memory FTS search tool — full-text search via FTS5
 */
export const MEMORY_FTS_TOOL: AnthropicCompatibleTool = {
  name: "memory_fts_search",
  description: `Full-text keyword search over memory content using SQLite FTS5.

Use this for exact keyword matching when you need to find memories containing specific words or phrases, as opposed to the semantic similarity search.`,
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "FTS5 search query — supports AND, OR, NOT, phrase matching with quotes",
      },
      limit: {
        type: "number",
        description: "Maximum number of results (default: 20)",
        default: 20,
        minimum: 1,
        maximum: 100,
      },
    },
    required: ["query"],
  },
};

/**
 * All memory tools as an array (v2 — includes pin, importance, nudge, multi-search, FTS)
 */
export const MEMORY_TOOLS: AnthropicCompatibleTool[] = [
  MEMORY_SEARCH_TOOL,
  MEMORY_MULTI_SEARCH_TOOL,
  MEMORY_FTS_TOOL,
  MEMORY_ADD_TOOL,
  MEMORY_GET_TOOL,
  MEMORY_LIST_TOOL,
  MEMORY_STATS_TOOL,
  MEMORY_DELETE_TOOL,
  MEMORY_PIN_TOOL,
  MEMORY_IMPORTANCE_TOOL,
  MEMORY_NUDGE_TOOL,
];

// File memory tools removed (file.ts deleted — MemoryStore is the only backend on Pi)
export const FILE_MEMORY_ADD_FACT_TOOL: AnthropicCompatibleTool = { name: "file_memory_add_fact", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_ADD_LOG_TOOL: AnthropicCompatibleTool = { name: "file_memory_add_log", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_SEARCH_TOOL: AnthropicCompatibleTool = { name: "file_memory_search", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_READ_TOOL: AnthropicCompatibleTool = { name: "file_memory_read", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_STATS_TOOL: AnthropicCompatibleTool = { name: "file_memory_stats", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_DELETE_FACT_TOOL: AnthropicCompatibleTool = { name: "file_memory_delete_fact", description: "Not available", input_schema: { type: "object", properties: {} } };
export const FILE_MEMORY_TOOLS: AnthropicCompatibleTool[] = [];
export const ALL_MEMORY_TOOLS: AnthropicCompatibleTool[] = [...MEMORY_TOOLS];

export async function executeFileMemoryTool(_name: string, _input: unknown): Promise<string> {
  return JSON.stringify({ success: false, error: "File memory not available on Pi" }, null, 2);
}

export async function executeAnyMemoryTool(name: string, input: unknown): Promise<string> {
  return executeMemoryTool(name, input);
}

export async function executeMemoryTool(
  name: string,
  input: unknown
): Promise<string> {
  const memoryStore = getMemoryStore();

  switch (name) {
    case "memory_search": {
      const params = input as {
        query: string;
        limit?: number;
        minSimilarity?: number;
        source?: string;
        channelKey?: string;
        tags?: string[];
        startDate?: string;
        endDate?: string;
      };

      const results = await memoryStore.search(params.query, {
        limit: Math.min(params.limit || 10, 50),
        minSimilarity: params.minSimilarity ?? 0.3,
        source: params.source,
        channelKey: params.channelKey,
        tags: params.tags,
        startDate: params.startDate,
        endDate: params.endDate,
      });

      return formatSearchResults(results, params.query);
    }

    case "memory_add": {
      const params = input as {
        content: string;
        source?: string;
        channelKey?: string;
        tags?: string[];
        metadata?: Record<string, unknown>;
        importance?: number;
        salience?: number;
        pinned?: boolean;
      };

      const id = await memoryStore.addMemory(params.content, params.source || "manual", {
        channelKey: params.channelKey,
        tags: params.tags,
        metadata: params.metadata,
        importance: params.importance,
        salience: params.salience,
        pinned: params.pinned,
      });

      return JSON.stringify({
        success: true,
        id,
        message: `Memory stored with ID: ${id}`,
      }, null, 2);
    }

    case "memory_get": {
      const params = input as { id: string };
      const memory = memoryStore.getMemory(params.id);

      if (!memory) {
        return JSON.stringify({
          success: false,
          error: `Memory not found: ${params.id}`,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        memory: formatMemory(memory),
      }, null, 2);
    }

    case "memory_list": {
      const params = {
        source: (input as any)?.source,
        channelKey: (input as any)?.channelKey,
        limit: (input as any)?.limit ?? 50,
        offset: (input as any)?.offset ?? 0,
      };

      const memories = memoryStore.listMemories({
        source: params.source,
        channelKey: params.channelKey,
        limit: Math.min(params.limit, 200),
        offset: params.offset,
      });

      return JSON.stringify({
        success: true,
        count: memories.length,
        memories: memories.map(formatMemory),
      }, null, 2);
    }

    case "memory_stats": {
      const stats = memoryStore.getStats();

      return JSON.stringify({
        success: true,
        stats: {
          totalMemories: stats.totalCount,
          bySource: stats.bySource,
          byChannel: stats.byChannel,
          totalAccessCount: stats.totalAccessCount,
        },
      }, null, 2);
    }

    case "memory_delete": {
      const params = input as { id: string };
      const deleted = memoryStore.deleteMemory(params.id);

      if (!deleted) {
        return JSON.stringify({
          success: false,
          error: `Memory not found: ${params.id}`,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        message: `Memory deleted: ${params.id}`,
      }, null, 2);
    }

    case "memory_pin": {
      const params = input as { id: string; pin?: boolean };
      const pinned = memoryStore.pinMemory(params.id, params.pin !== false);

      if (!pinned) {
        return JSON.stringify({
          success: false,
          error: `Memory not found: ${params.id}`,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        message: `Memory ${params.id} ${params.pin !== false ? "pinned" : "unpinned"}`,
      }, null, 2);
    }

    case "memory_importance": {
      const params = input as { id: string; importance: number };
      const updated = memoryStore.setImportance(params.id, params.importance);

      if (!updated) {
        return JSON.stringify({
          success: false,
          error: `Memory not found: ${params.id}`,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        message: `Importance for ${params.id} set to ${params.importance}`,
      }, null, 2);
    }

    case "memory_nudge": {
      const params = { limit: (input as any)?.limit ?? 3 };
      const nudges = memoryStore.getNudgeCandidates(params.limit);

      return JSON.stringify({
        success: true,
        count: nudges.length,
        memories: nudges.map(formatMemory),
      }, null, 2);
    }

    case "memory_multi_search": {
      const params = input as {
        query: string;
        limit?: number;
        perLayerLimit?: number;
        includeHive?: boolean;
        recentMessages?: string[];
      };

      const results = await memoryStore.multiLayerSearch(params.query, {
        limit: params.limit ?? 15,
        perLayerLimit: params.perLayerLimit ?? 5,
        includeHive: params.includeHive ?? true,
        recentMessages: params.recentMessages,
      });

      return JSON.stringify({
        success: true,
        query: params.query,
        count: results.length,
        results: results.map((r) => ({
          id: r.id,
          content: r.content,
          similarity: Math.round(r.similarity * 1000) / 1000,
          source: r.source,
          channelKey: r.channelKey,
          createdAt: r.createdAt,
          importance: r.importance,
          salience: r.salience,
          pinned: r.pinned,
          retrievalLayer: r.retrievalLayer,
          tags: r.tags,
        })),
      }, null, 2);
    }

    case "memory_fts_search": {
      const params = input as { query: string; limit?: number };
      const results = memoryStore.ftsSearch(params.query, params.limit ?? 20);

      return JSON.stringify({
        success: true,
        query: params.query,
        count: results.length,
        results: results.map(formatMemory),
      }, null, 2);
    }

    default:
      return JSON.stringify({
        success: false,
        error: `Unknown memory tool: ${name}`,
      }, null, 2);
  }
}

/**
 * Format search results for human-readable output
 */
function formatSearchResults(results: MemorySearchResult[], query: string): string {
  if (results.length === 0) {
    return JSON.stringify({
      success: true,
      query,
      count: 0,
      message: "No matching memories found",
      results: [],
    }, null, 2);
  }

  return JSON.stringify({
    success: true,
    query,
    count: results.length,
    results: results.map((r) => ({
      id: r.id,
      content: r.content,
      similarity: Math.round(r.similarity * 1000) / 1000,
      source: r.source,
      channelKey: r.channelKey,
      createdAt: r.createdAt,
      tags: r.tags,
    })),
  }, null, 2);
}

/**
 * Format a single memory for output (excludes embedding)
 */
function formatMemory(memory: MemorySnippet): Record<string, unknown> {
  return {
    id: memory.id,
    content: memory.content,
    source: memory.source,
    channelKey: memory.channelKey,
    createdAt: memory.createdAt,
    lastAccessedAt: memory.lastAccessedAt,
    accessCount: memory.accessCount,
    importance: memory.importance,
    salience: memory.salience,
    pinned: memory.pinned,
    tags: memory.tags,
    metadata: memory.metadata,
  };
}

// ─── File Memory Tool Execution ───────────────────────────────────────────────────

/**
 * Execute a file memory tool call
 */
