// ─── OpenClawd: Memory Tools Integration Helper ───────────────────────────────────
// Helper for integrating memory search tools with OpenClawdRunner.

import type { AnthropicTool } from "../providers/provider-types.js";
import {
  MEMORY_TOOLS,
  FILE_MEMORY_TOOLS,
  executeMemoryTool,
  executeFileMemoryTool,
  executeAnyMemoryTool,
} from "./tool.js";

/**
 * Get memory tools formatted for use with OpenClawdRunner.requestWithTools()
 *
 * Example usage:
 * ```ts
 * import { createRunner } from "openclawd";
 * import { getMemoryToolHandlers } from "openclawd/memory/integration";
 *
 * const runner = createRunner(config);
 * const { tools, handlers } = getMemoryToolHandlers();
 *
 * const result = await runner.requestWithTools(
 *   "Search my memories for information about the user",
 *   tools,
 *   handlers
 * );
 * ```
 */
export function getMemoryToolHandlers(options?: {
  /** Include SQLite-based memory tools (default: true) */
  sqlite?: boolean;
  /** Include file-based memory tools (default: true) */
  file?: boolean;
}): {
  tools: AnthropicTool[];
  handlers: Record<string, (input: unknown) => Promise<string>>;
} {
  const includeSqlite = options?.sqlite !== false;
  const includeFile = options?.file !== false;

  // Select tools based on options
  const selectedTools = [
    ...(includeSqlite ? MEMORY_TOOLS : []),
    ...(includeFile ? FILE_MEMORY_TOOLS : []),
  ];

  // Convert memory tools to Anthropic format
  const tools: AnthropicTool[] = selectedTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }));

  // Create handlers for each tool using executeAnyMemoryTool
  const handlers: Record<string, (input: unknown) => Promise<string>> = {};
  for (const tool of selectedTools) {
    handlers[tool.name] = async (input: unknown) => {
      return executeAnyMemoryTool(tool.name, input);
    };
  }

  return { tools, handlers };
}

/**
 * Get only SQLite (database) memory tools
 */
export function getSqliteMemoryToolHandlers(): {
  tools: AnthropicTool[];
  handlers: Record<string, (input: unknown) => Promise<string>>;
} {
  return getMemoryToolHandlers({ file: false });
}

/**
 * Get only file-based memory tools
 */
export function getFileMemoryToolHandlers(): {
  tools: AnthropicTool[];
  handlers: Record<string, (input: unknown) => Promise<string>>;
} {
  return getMemoryToolHandlers({ sqlite: false });
}

/**
 * Combine memory tools with custom tools for use with requestWithTools
 *
 * @param customTools Custom Anthropic-formatted tools
 * @param customHandlers Handlers for custom tools
 * @param options Memory tool options
 * @returns Combined tools and handlers including memory tools
 *
 * Example usage:
 * ```ts
 * const customTools = [{
 *   name: "get_weather",
 *   description: "Get current weather",
 *   input_schema: {
 *     type: "object",
 *     properties: {
 *       location: { type: "string" }
 *     }
 *   }
 * }];
 *
 * const customHandlers = {
 *   get_weather: async (input) => getWeather(input.location)
 * };
 *
 * const { tools, handlers } = combineWithMemoryTools(
 *   customTools,
 *   customHandlers
 * );
 *
 * const result = await runner.requestWithTools(
 *   prompt,
 *   tools,
 *   handlers
 * );
 * ```
 */
export function combineWithMemoryTools(
  customTools: AnthropicTool[],
  customHandlers: Record<string, (input: unknown) => Promise<string>>,
  options?: {
    /** Include SQLite-based memory tools (default: true) */
    sqlite?: boolean;
    /** Include file-based memory tools (default: true) */
    file?: boolean;
  }
): {
  tools: AnthropicTool[];
  handlers: Record<string, (input: unknown) => Promise<string>>;
} {
  const { tools: memoryTools, handlers: memoryHandlers } = getMemoryToolHandlers(options);

  return {
    tools: [...customTools, ...memoryTools],
    handlers: { ...customHandlers, ...memoryHandlers },
  };
}

/**
 * Get only the memory tool handler map (if you already have tools defined)
 *
 * Example usage:
 * Combine your custom handlers with memory handlers using Object.assign,
 * then pass to runner.requestWithTools with your prompt and tools.
 */
export function getMemoryHandlers(options?: {
  /** Include SQLite-based memory tools (default: true) */
  sqlite?: boolean;
  /** Include file-based memory tools (default: true) */
  file?: boolean;
}): Record<string, (input: unknown) => Promise<string>> {
  const handlers: Record<string, (input: unknown) => Promise<string>> = {};

  if (options?.sqlite !== false) {
    for (const tool of MEMORY_TOOLS) {
      handlers[tool.name] = async (input: unknown) => {
        return executeAnyMemoryTool(tool.name, input);
      };
    }
  }

  if (options?.file !== false) {
    for (const tool of FILE_MEMORY_TOOLS) {
      handlers[tool.name] = async (input: unknown) => {
        return executeAnyMemoryTool(tool.name, input);
      };
    }
  }

  return handlers;
}

/**
 * Get memory tools in Anthropic format only (no handlers)
 *
 * Use this if you want to handle tool execution differently.
 */
export function getMemoryTools(options?: {
  /** Include SQLite-based memory tools (default: true) */
  sqlite?: boolean;
  /** Include file-based memory tools (default: true) */
  file?: boolean;
}): AnthropicTool[] {
  const tools: AnthropicTool[] = [];

  if (options?.sqlite !== false) {
    tools.push(...MEMORY_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.input_schema,
    })));
  }

  if (options?.file !== false) {
    tools.push(...FILE_MEMORY_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.input_schema,
    })));
  }

  return tools;
}
