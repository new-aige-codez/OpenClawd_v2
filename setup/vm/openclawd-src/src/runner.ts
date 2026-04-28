// ─── OpenClawd: API Runner (claude-runner / OAuth only) ──────────────────────
// All LLM calls go through the `claude` CLI subprocess (OAuth session).
// No API keys required — run `claude auth login` once to activate.

import type { OpenClawdConfig } from "./config.js";
import { DEFAULT_CONFIG } from "./config.js";
import type { ChatMessage } from "./types.js";
import { UsageTracker, getUsageTracker } from "./usage/tracker.js";
import {
  MemoryFlushManager,
  getMemoryFlushManager,
  estimateMessagesTokens,
  type MemoryFlushConfig,
  type MemoryFlushResult,
} from "./memory/flush.js";
import {
  anthropicRequest,
  extractTextContent,
  extractToolUseBlocks,
  type AnthropicMessage,
} from "./providers/anthropic.js";
import {
  spawnClaude,
  parseNewSessionResponse,
  isRateLimited,
} from "./runner/spawn-claude.js";
import {
  MCPManager,
  type MCPManagerConfig,
  type MCPServerStats,
} from "./mcp/mcp-manager.js";
import type { MCPConfig, BrowserConfig } from "./config.js";
import {
  BROWSER_TOOLS,
  getBrowserToolHandlers,
  closePlaywrightBrowserConnection,
} from "./browser/index.js";
import type { BrowserToolConfig } from "./browser/tools.js";
import type { AnthropicTool } from "./providers/anthropic.js";


/** Request options for API calls */
export interface RequestOptions {
  /** Model override */
  model?: string;
  /** Temperature for generation */
  temperature?: number;
  /** Max tokens to generate */
  maxTokens?: number;
  /** Additional headers */
  headers?: Record<string, string>;
  /** Timeout override in ms */
  timeout?: number;
}

/** Streaming response chunk with accumulated content */
export interface StreamingChunk {
  /** Delta content since last chunk */
  delta: string;
  /** Full accumulated content so far */
  accumulated: string;
  /** Whether this is the final chunk */
  done: boolean;
  /** Error message if streaming failed */
  error?: string;
}

/** Callback for streaming responses */
export type StreamingCallback = (chunk: StreamingChunk) => void;

/** Options for streaming requests */
export interface StreamingOptions extends RequestOptions {
  /** Minimum interval between callback invocations (ms), default 100 */
  throttleMs?: number;
  /** Minimum characters to accumulate before emitting (default 10) */
  minChunkSize?: number;
}

/** Token usage details */
export interface TokenUsage {
  /** Prompt/input tokens */
  promptTokens: number;
  /** Completion/output tokens */
  completionTokens: number;
  /** Total tokens */
  totalTokens: number;
}

/** Response from API call */
export interface APIResponse {
  /** Account ID used for this request */
  accountId: string;
  /** Model used */
  model: string;
  /** Response content */
  content: string;
  /** Tokens used (if available) */
  tokensUsed?: number;
  /** Detailed token usage (if available) */
  tokenUsage?: TokenUsage;
  /** Raw response data */
  raw?: unknown;
}

/**
 * OpenClawd Runner - handles API requests with multi-account rotation
 */
export class OpenClawdRunner {
  private config: OpenClawdConfig;
  private usageTracker: UsageTracker;
  private memoryFlushManager: MemoryFlushManager;
  private mcpManager: MCPManager | null = null;
  private browserEnabled = false;
  private browserConfig: BrowserToolConfig | null = null;

  constructor(config: OpenClawdConfig) {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Initialize usage tracker
    this.usageTracker = getUsageTracker();

    // Initialize memory flush manager
    this.memoryFlushManager = getMemoryFlushManager();
    this.memoryFlushManager.setRunner(this);

    // Initialize MCP manager if configured
    if (this.config.mcp?.enabled) {
      this.initializeMCPManager();
    }

    // Initialize browser if configured
    if (this.config.browser?.enabled) {
      const merged: BrowserToolConfig = {
        cdpUrl: "http://localhost:9222",
        ...this.config.browser,
        enabled: true,
        visionModel: (this.config.browser as BrowserToolConfig).visionModel
          ?? process.env.OPENCLAWD_VISION_MODEL
          ?? "claude-sonnet-4-20250514",
      };
      this.browserEnabled = true;
      this.browserConfig = merged;
    }
  }

  /** Initialize the MCP manager */
  private async initializeMCPManager(): Promise<void> {
    const mcp = this.config.mcp;
    if (!mcp?.enabled) {
      return;
    }

    const mcpConfig: MCPManagerConfig = {
      servers: (mcp.servers ?? []).filter(s => s.enabled !== false),
      autoRestart: mcp.autoRestart ?? true,
      maxRestartAttempts: mcp.maxRestartAttempts ?? 0,
      restartDelayMs: mcp.restartDelayMs ?? 1000,
      maxRestartDelayMs: mcp.maxRestartDelayMs ?? 60000,
      restartBackoffMultiplier: mcp.restartBackoffMultiplier ?? 2,
      healthCheckIntervalMs: mcp.healthCheckIntervalMs ?? 30000,
      hotReloadEnabled: true,
    };

    // Skip if no servers configured
    if (mcpConfig.servers.length === 0) {
      return;
    }

    try {
      this.mcpManager = new MCPManager(mcpConfig);
      await this.mcpManager.start();
    } catch (error) {
      console.error("Failed to initialize MCP manager:", error);
      this.mcpManager = null;
    }
  }

  // ── Browser Tool Integration ─────────────────────────────────────────────────

  /**
   * Returns Anthropic tool definitions for browser automation.
   * Returns an empty array when browser is disabled.
   */
  getBrowserTools(): AnthropicTool[] {
    if (!this.browserEnabled) return [];
    return BROWSER_TOOLS;
  }

  /**
   * Returns a map of browser tool name → async handler, with cdpUrl pre-bound.
   * Returns an empty object when browser is disabled.
   */
  getBrowserHandlers(): Record<string, (input: unknown) => Promise<string>> {
    if (!this.browserEnabled || !this.browserConfig) return {};
    return getBrowserToolHandlers(this.browserConfig);
  }

  /**
   * Shut down browser connections gracefully.
   * Call this when the runner is no longer needed.
   */
  async shutdown(): Promise<void> {
    if (this.browserEnabled) {
      await closePlaywrightBrowserConnection().catch(() => {});
    }
  }

  /**
   * Get the browser API key (for requestWithTools browser path).
   */
  getBrowserApiKey(): string | undefined {
    return this.browserConfig?.apiKey;
  }

  /**
   * Make an API request via claude-runner (OAuth).
   */
  async request(prompt: string, options?: RequestOptions): Promise<APIResponse> {
    return this.requestClaudeRunner([{ role: "user", content: prompt }], options);
  }

  // ── Claude Code subprocess runner ──────────────────────────────────────────

  /**
   * Execute a request via `claude -p` subprocess (OAuth session).
   */
  private async requestClaudeRunner(
    messages: ChatMessage[],
    options?: RequestOptions
  ): Promise<APIResponse> {
    const cfg = this.config.claudeRunner;
    if (!cfg) throw new Error("claudeRunner config required when provider is 'claude-runner'");

    const prompt = messages.map(m =>
      `${m.role === 'user' ? 'Human' : 'Assistant'}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`
    ).join('\n\n') + '\n\nAssistant:';

    const model = options?.model ?? cfg.anthropic.model;

    const result = await spawnClaude({
      prompt,
      provider: 'anthropic',
      model,
      outputFormat: 'json',
      security: cfg.security,
      systemPrompt: this.config.systemPrompt,
      timeoutMs: cfg.timeoutMs ?? options?.timeout,
    });

    return this.parseClaudeRunnerResult(result, model, 'claude-runner');
  }

  /**
   * Parse the output of a `claude -p --output-format json` invocation into APIResponse.
   */
  private parseClaudeRunnerResult(
    raw: Awaited<ReturnType<typeof spawnClaude>>,
    model: string,
    accountId: string
  ): APIResponse {
    const parsed = parseNewSessionResponse(raw.stdout);
    const content = parsed?.result ?? raw.stdout.trim();

    this.trackUsage({
      model,
      provider: 'anthropic',
      inputTokens: 0,
      outputTokens: 0,
      accountId,
      channel: 'api',
    });

    return {
      accountId,
      model,
      content,
      raw,
    };
  }

  /**
   * Streaming version of requestClaudeRunner.
   * claude -p completes fully before returning, so we simulate streaming by
   * emitting the result in chunks via setImmediate to keep the callback contract.
   */
  private async requestStreamClaudeRunner(
    messages: ChatMessage[],
    onChunk: StreamingCallback,
    options?: StreamingOptions
  ): Promise<APIResponse> {
    const response = await this.requestClaudeRunner(messages, options);
    const text = response.content;
    const chunkSize = 10;

    let accumulated = '';
    for (let i = 0; i < text.length; i += chunkSize) {
      const delta = text.slice(i, i + chunkSize);
      accumulated += delta;
      onChunk({ delta, accumulated, done: false });
      await new Promise(r => setImmediate(r));
    }
    onChunk({ delta: '', accumulated: text, done: true });

    return response;
  }

  /**
   * Make a streaming API request via claude-runner (OAuth).
   */
  async requestStream(
    prompt: string,
    onChunk: StreamingCallback,
    options?: StreamingOptions
  ): Promise<APIResponse> {
    return this.requestStreamClaudeRunner([{ role: "user", content: prompt }], onChunk, options);
  }

  /**
   * Run an agentic tool-use loop using the Anthropic native Messages API.
   * Requires an API key (pass via options.apiKey or configure browserConfig.apiKey).
   *
   * @param prompt       Initial user message
   * @param tools        Anthropic-formatted tool definitions
   * @param toolHandlers Map of tool name → async handler (receives input, returns string result)
   * @param options      Optional request options (model, system prompt, max_tokens, apiKey, etc.)
   * @returns            Final text response from the model and total tokens used
   */
  async requestWithTools(
    prompt: string,
    tools: import("./providers/anthropic.js").AnthropicTool[],
    toolHandlers: Record<string, (input: unknown) => Promise<string>>,
    options?: RequestOptions & { system?: string; maxIterations?: number; apiKey?: string }
  ): Promise<{ content: string; tokensUsed: number }> {
    const apiKey = options?.apiKey ?? this.getBrowserApiKey();
    if (!apiKey) {
      throw new Error("No API key available for tool-call loop. Pass options.apiKey or configure browserConfig.apiKey.");
    }

    const model = options?.model ?? this.config.claudeRunner?.anthropic?.model ?? "claude-sonnet-4-20250514";
    const maxIterations = options?.maxIterations ?? 10;

    const messages: import("./providers/anthropic.js").AnthropicMessage[] = [
      { role: "user", content: prompt },
    ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      const response = await anthropicRequest(apiKey, model, messages, {
        maxTokens: options?.maxTokens ?? 4096,
        temperature: options?.temperature,
        system: options?.system,
        tools,
        timeout: options?.timeout ?? this.config.timeout ?? 120000,
      });

      totalInputTokens += response.usage.input_tokens;
      totalOutputTokens += response.usage.output_tokens;

      if (response.stop_reason === "end_turn") {
        const finalText = extractTextContent(response);
        const tokensUsed = totalInputTokens + totalOutputTokens;
        this.trackUsage({
          model,
          provider: "anthropic",
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          accountId: "default",
          channel: "tool-loop",
        });
        return { content: finalText, tokensUsed };
      }

      if (response.stop_reason === "tool_use") {
        const toolUseBlocks = extractToolUseBlocks(response);

        messages.push({ role: "assistant", content: response.content });

        const toolResults: Array<import("./providers/anthropic.js").AnthropicToolResult> = [];
        for (const block of toolUseBlocks) {
          const handler = toolHandlers[block.name];
          let resultContent: string;

          if (!handler) {
            resultContent = `Error: no handler registered for tool "${block.name}"`;
          } else {
            try {
              resultContent = await handler(block.input);
            } catch (err) {
              resultContent = `Error executing ${block.name}: ${err instanceof Error ? err.message : String(err)}`;
            }
          }

          toolResults.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: resultContent,
          });
        }

        messages.push({ role: "user", content: toolResults });
        continue;
      }

      // max_tokens or stop_sequence — return whatever text we have
      const tokensUsed = totalInputTokens + totalOutputTokens;
      return { content: extractTextContent(response), tokensUsed };
    }

    throw new Error(`requestWithTools: max iterations (${maxIterations}) reached without end_turn`);
  }

  /**
   * Track usage for cost monitoring
   */
  private trackUsage(params: {
    model: string;
    provider: string;
    inputTokens: number;
    outputTokens: number;
    accountId?: string;
    sessionId?: string;
    channel: string;
  }): void {
    this.usageTracker.record({
      model: params.model,
      provider: params.provider,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      accountId: params.accountId,
      sessionId: params.sessionId,
      channel: params.channel,
    });
  }

  /**
   * Get the usage tracker
   */
  getUsageTracker(): UsageTracker {
    return this.usageTracker;
  }

  /**
   * Hot-reload configuration
   */
  reloadConfig(config: OpenClawdConfig): void {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Update MCP configuration
    if (config.mcp) {
      this.reloadMCPConfig(config.mcp).catch(err => {
        console.error("Failed to reload MCP config:", err);
      });
    }
  }

  /**
   * Check if credentials are available (always true — OAuth session handles auth)
   */
  hasCredentials(): boolean {
    return true;
  }

  /**
   * Get number of available accounts
   */
  getAvailableAccountCount(): number {
    return 1;
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    this.usageTracker.destroy();
    this.mcpManager?.stop();
  }

  /**
   * Check if the provider is available (always true for OAuth)
   */
  async isProviderAvailable(): Promise<boolean> {
    return true;
  }

  // ── Memory Flush Operations ───────────────────────────────────────────────────────

  /**
   * Check if a memory flush should be triggered based on message history.
   * @param messages - Array of chat messages to evaluate
   * @param contextLimit - The context window limit in tokens
   * @param channelKey - Optional channel key for per-channel cooldowns
   * @returns true if flush should be triggered
   */
  shouldFlushMemory(
    messages: ChatMessage[],
    contextLimit: number,
    channelKey?: string
  ): boolean {
    return this.memoryFlushManager.shouldFlush(messages, contextLimit, channelKey);
  }

  /**
   * Perform a memory flush operation.
   * Extracts important facts from messages and stores them in persistent memory.
   * @param messages - Array of chat messages to extract facts from
   * @param channelKey - Optional channel key for memory partitioning
   * @param options - Optional parameters (force, maxMessages)
   * @returns Result of the flush operation
   */
  async flushMemory(
    messages: ChatMessage[],
    channelKey?: string,
    options?: { force?: boolean; maxMessages?: number }
  ): Promise<MemoryFlushResult> {
    return this.memoryFlushManager.flush(messages, channelKey, options);
  }

  /**
   * Get the memory flush manager instance (for advanced usage).
   */
  getMemoryFlushManager(): MemoryFlushManager {
    return this.memoryFlushManager;
  }

  /**
   * Update memory flush configuration.
   * @param config - Partial configuration to update
   */
  updateMemoryFlushConfig(config: Partial<MemoryFlushConfig>): void {
    this.memoryFlushManager.updateConfig(config);
  }

  /**
   * Get statistics about memory flush operations.
   * @param channelKey - Optional channel key to get stats for a specific channel
   */
  getMemoryFlushStats(channelKey?: string) {
    return {
      eventLog: this.memoryFlushManager.getEventLog(50),
      channelStats: channelKey ? this.memoryFlushManager.getChannelStats(channelKey) : undefined,
      cooldownPeriodMs: this.memoryFlushManager.getFlushCooldown(),
      config: this.memoryFlushManager.getConfig(),
    };
  }

  // ── MCP Server Operations ───────────────────────────────────────────────────────────

  /**
   * Check if MCP is enabled and available.
   */
  isMCPEnabled(): boolean {
    return this.mcpManager !== null && this.mcpManager.isActive();
  }

  /**
   * Get all MCP tools from all servers in Anthropic format.
   * @returns Array of tool definitions compatible with Anthropic's tool format
   */
  async getMCPTools(): Promise<import("./providers/anthropic.js").AnthropicTool[]> {
    if (!this.mcpManager) {
      return [];
    }
    return this.mcpManager.getAllTools();
  }

  /**
   * Get MCP tool handlers for use with requestWithTools.
   * @returns Map of tool name to handler function
   */
  getMCPToolHandlers(): Record<string, (input: unknown) => Promise<string>> {
    if (!this.mcpManager) {
      return {};
    }
    return this.mcpManager.getToolHandlers();
  }

  /**
   * Get MCP server health status.
   * @returns Object mapping server names to their health status
   */
  getMCPHealthStatus(): Record<string, { status: string; pid: number | null; uptime: number; lastError?: string; restartCount: number }> | null {
    if (!this.mcpManager) {
      return null;
    }
    return this.mcpManager.getHealthStatus();
  }

  /**
   * Get detailed MCP server statistics.
   * @returns Array of server statistics
   */
  getMCPStats(): MCPServerStats[] | null {
    if (!this.mcpManager) {
      return null;
    }
    return this.mcpManager.getStats();
  }

  /**
   * Get the number of running MCP servers.
   */
  getRunningMCPServerCount(): number {
    return this.mcpManager?.getRunningServerCount() ?? 0;
  }

  /**
   * Get the total number of available MCP tools.
   */
  async getMCPToolCount(): Promise<number> {
    if (!this.mcpManager) {
      return 0;
    }
    return this.mcpManager.getToolCount();
  }

  /**
   * Start a specific MCP server by name.
   * @param name - Server name to start
   */
  async startMCPServer(name: string): Promise<void> {
    if (!this.mcpManager) {
      throw new Error("MCP manager is not initialized");
    }
    return this.mcpManager.startServerByName(name);
  }

  /**
   * Stop a specific MCP server by name.
   * @param name - Server name to stop
   */
  async stopMCPServer(name: string): Promise<void> {
    if (!this.mcpManager) {
      throw new Error("MCP manager is not initialized");
    }
    return this.mcpManager.stopServerByName(name);
  }

  /**
   * Restart a specific MCP server by name.
   * @param name - Server name to restart
   */
  async restartMCPServer(name: string): Promise<void> {
    if (!this.mcpManager) {
      throw new Error("MCP manager is not initialized");
    }
    return this.mcpManager.restartServer(name);
  }

  /**
   * Call an MCP tool directly.
   * @param toolName - Full tool name (format: "server:tool")
   * @param input - Tool input parameters
   * @returns Tool result as string
   */
  async callMCPTool(toolName: string, input: unknown): Promise<string> {
    if (!this.mcpManager) {
      throw new Error("MCP manager is not initialized");
    }
    return this.mcpManager.callTool(toolName, input);
  }

  /**
   * Reload MCP configuration.
   * Use this to add/remove/modify MCP servers at runtime.
   * @param config - New MCP configuration
   */
  async reloadMCPConfig(config: Partial<MCPConfig>): Promise<void> {
    if (!this.mcpManager) {
      // Initialize MCP manager if not already initialized
      if (config.enabled && config.servers && config.servers.length > 0) {
        this.config.mcp = { ...this.config.mcp, ...config };
        await this.initializeMCPManager();
      }
      return;
    }

    // Build full MCP manager config
    const mcpConfig: MCPManagerConfig = {
      servers: (config.servers ?? this.config.mcp?.servers ?? []).filter(s => s.enabled !== false),
      autoRestart: config.autoRestart ?? this.config.mcp?.autoRestart ?? true,
      maxRestartAttempts: config.maxRestartAttempts ?? this.config.mcp?.maxRestartAttempts ?? 0,
      restartDelayMs: config.restartDelayMs ?? this.config.mcp?.restartDelayMs ?? 1000,
      maxRestartDelayMs: config.maxRestartDelayMs ?? this.config.mcp?.maxRestartDelayMs ?? 60000,
      restartBackoffMultiplier: config.restartBackoffMultiplier ?? this.config.mcp?.restartBackoffMultiplier ?? 2,
      healthCheckIntervalMs: config.healthCheckIntervalMs ?? this.config.mcp?.healthCheckIntervalMs ?? 30000,
      hotReloadEnabled: true,
    };

    // Update local config
    this.config.mcp = { ...this.config.mcp, ...config };

    // Reload the manager
    await this.mcpManager.reloadConfig(mcpConfig);
  }
}

/**
 * Factory function to create a runner
 */
export function createRunner(config: OpenClawdConfig): OpenClawdRunner {
  return new OpenClawdRunner(config);
}
