// ─── OpenClawd: API Runner with Multi-Account Support ───────────────────────────
// Integrates AccountManager with API request handling.

import type { OpenClawdConfig, AccountConfig, FailoverConfig, FailoverReason, FailoverProviderConfig } from "./config";
import { DEFAULT_CONFIG, DEFAULT_FAILOVER_CONFIG } from "./config";
import type { ChatMessage, StreamChunk, StreamCallback } from "./types";
import { AccountManager, createAccountManager } from "./providers/accountManager";
import { OllamaProvider, createOllamaProvider, OllamaConnectionError, OllamaModelError } from "./providers/ollama";
import {
  FailoverManager,
  createFailoverManager,
  FailoverError,
  classifyError,
  type FailoverManagerListener,
} from "./providers/failover";
import { UsageTracker, createUsageTracker, getUsageTracker } from "./usage/tracker";
import type { UsageRecord } from "./usage/tracker";
import {
  MemoryFlushManager,
  getMemoryFlushManager,
  estimateMessagesTokens,
  type MemoryFlushConfig,
  type MemoryFlushResult,
} from "./memory/flush.js";
import {
  anthropicRequest,
  anthropicRequestStream,
  extractTextContent,
  type AnthropicMessage,
} from "./providers/anthropic";
import { detectsVision } from "./runner/vision-detector.js";
import {
  spawnClaude,
  parseNewSessionResponse,
  isRateLimited,
  type SpawnProvider,
} from "./runner/spawn-claude.js";
import {
  MCPManager,
  createMCPManager,
  type MCPManagerConfig,
  type MCPServerStats,
  isMCPTool,
} from "./mcp/mcp-manager.js";
import type { MCPConfig, BrowserConfig } from "./config.js";
import {
  BROWSER_TOOLS,
  getBrowserToolHandlers,
  closePlaywrightBrowserConnection,
} from "./browser/index.js";
import type { BrowserToolConfig } from "./browser/tools.js";
import type { AnthropicTool } from "./providers/anthropic.js";
import {
  glmRequestWithTools,
  GLM_NATIVE_TOOLS,
  getGLMNativeHandlers,
} from "./glm/index.js";
import type { GLMMessage } from "./glm/index.js";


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
  private accountManager: AccountManager | null = null;
  private ollamaProvider: OllamaProvider | null = null;
  private failoverManager: FailoverManager | null = null;
  private usageTracker: UsageTracker;
  private memoryFlushManager: MemoryFlushManager;
  private mcpManager: MCPManager | null = null;
  private browserEnabled = false;
  private browserConfig: BrowserToolConfig | null = null;

  constructor(config: OpenClawdConfig) {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Initialize Ollama provider if configured
    if (this.config.provider === "ollama" && this.config.ollama) {
      this.ollamaProvider = createOllamaProvider(this.config.ollama);
    }

    // Initialize account manager if multi-account is configured
    if (this.config.multiAccount?.enabled) {
      this.accountManager = createAccountManager({
        config: this.config.multiAccount,
        autoResetAtMidnight: true,
      });
    }

    // Initialize failover manager if failover is configured
    if (this.config.failover?.enabled) {
      this.failoverManager = createFailoverManager({
        config: this.config.failover,
      });
    }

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
        // Pass API credentials so computer_use can call the vision model
        baseUrl: this.config.baseUrl,
        apiKey: this.config.apiKey,
        visionModel: (this.config.browser as BrowserToolConfig).visionModel
          ?? process.env.OPENCLAWD_VISION_MODEL
          ?? "glm-4v-flash",
      };
      this.browserEnabled = true;
      this.browserConfig = merged;
    }
  }

  /** Initialize the MCP manager */
  private async initializeMCPManager(): Promise<void> {
    if (!this.config.mcp?.enabled) {
      return;
    }

    const mcpConfig: MCPManagerConfig = {
      servers: (this.config.mcp.servers ?? []).filter(s => s.enabled !== false),
      autoRestart: this.config.mcp.autoRestart ?? true,
      maxRestartAttempts: this.config.mcp.maxRestartAttempts ?? 0,
      restartDelayMs: this.config.mcp.restartDelayMs ?? 1000,
      maxRestartDelayMs: this.config.mcp.maxRestartDelayMs ?? 60000,
      restartBackoffMultiplier: this.config.mcp.restartBackoffMultiplier ?? 2,
      healthCheckIntervalMs: this.config.mcp.healthCheckIntervalMs ?? 30000,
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

  // ── GLM Tool Integration ──────────────────────────────────────────────────────

  /**
   * Returns true when the claude-runner path is active with a GLM auth token.
   * In this mode, requestWithTools() routes through the direct GLM API client
   * (which supports native web_search/web_reader) instead of Anthropic's API.
   */
  private isGLMActive(): boolean {
    return (
      this.config.provider === "claude-runner" &&
      Boolean(this.config.claudeRunner?.glm?.authToken)
    );
  }

  /**
   * GLM-native tool-use loop via Z.AI's OpenAI-compatible API.
   *
   * Automatically merges:
   *   - GLM_NATIVE_TOOLS (web_search, web_reader — resolved on Zhipu's servers)
   *   - getGLMNativeHandlers() (pass-through formatters for native results)
   *   - Caller-provided tools and handlers
   *
   * This gives the AI agent real-time web search capability with zero extra config.
   */
  private async requestWithToolsGLM(
    prompt: string,
    callerTools: AnthropicTool[],
    callerHandlers: Record<string, (input: unknown) => Promise<string>>,
    options?: RequestOptions & { system?: string; maxIterations?: number }
  ): Promise<{ content: string; tokensUsed: number }> {
    const cfg = this.config.claudeRunner!;
    const apiKey = cfg.glm.authToken;
    const model = options?.model ?? cfg.glm.defaultModel;
    const openAiBaseUrl = cfg.glm.openAiBaseUrl;

    // Convert Anthropic-format tool definitions to GLM/OpenAI format
    const callerGLMTools = callerTools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description ?? "",
        parameters: t.input_schema as {
          type: "object";
          properties: Record<string, { type: string; description: string }>;
          required: string[];
        },
      },
    }));

    // Merge native tools first (web_search, web_reader take precedence by position)
    const allTools = [...GLM_NATIVE_TOOLS, ...callerGLMTools];
    const allHandlers = { ...getGLMNativeHandlers(), ...callerHandlers };

    const messages: GLMMessage[] = [{ role: "user", content: prompt }];

    return glmRequestWithTools({
      apiKey,
      model,
      messages,
      tools: allTools,
      toolHandlers: allHandlers,
      openAiBaseUrl,
      system: options?.system ?? this.config.systemPrompt,
      maxIterations: options?.maxIterations ?? 10,
      maxTokens: options?.maxTokens ?? 4096,
      timeoutMs: options?.timeout ?? this.config.timeout ?? 120_000,
    });
  }

  /**
   * Get the current API key to use.
   * If multi-account is enabled, rotates through accounts.
   * Otherwise, returns the single configured API key.
   */
  getCredentials(): { apiKey: string; model: string; accountId?: string } | null {

    // Multi-account mode
    if (this.accountManager?.isEnabled()) {
      const account = this.accountManager.getNextAccount();
      if (!account) {
        return null; // All accounts at limit
      }
      return {
        apiKey: account.apiKey,
        model: account.model,
        accountId: account.id,
      };
    }
    
    // Single account mode
    if (this.config.apiKey) {
      return {
        apiKey: this.config.apiKey,
        model: this.config.model,
      };
    }
    
    return null;
  }

  /**
   * Record usage after an API call.
   * Only applies in multi-account mode.
   */
  recordUsage(accountId: string | undefined, tokens: number): void {
    if (accountId && this.accountManager) {
      this.accountManager.recordUsage(accountId, tokens);
    }
  }

  /**
   * Make an API request using rotated credentials
   */
  async request(prompt: string, options?: RequestOptions): Promise<APIResponse> {
    // ── claude-runner: spawn claude CLI with vision-aware provider selection ──
    if (this.config.provider === "claude-runner") {
      return this.requestClaudeRunner([{ role: "user", content: prompt }], options);
    }

    // Use Anthropic native provider if configured
    if (this.config.provider === "anthropic") {
      return this.requestAnthropic(prompt, options);
    }

    // Use failover if enabled
    if (this.failoverManager?.isEnabled()) {
      return this.requestWithFailover(prompt, options);
    }

    // Route to Ollama if configured
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return this.requestOllama(prompt, options);
    }

    const creds = this.getCredentials();

    if (!creds) {
      throw new Error("No API credentials available. Configure apiKey or enable multi-account mode.");
    }

    const model = options?.model ?? creds.model;
    const timeout = options?.timeout ?? this.config.timeout ?? 30000;

    // Build request payload
    const payload = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens,
    };

    // Make the actual API call
    const response = await this.makeAPICall(creds.apiKey, payload, timeout, options?.headers);

    // Extract detailed token usage
    const tokenUsage = this.extractDetailedTokenUsage(response);
    const tokensUsed = tokenUsage?.totalTokens ?? this.extractTokenUsage(response);

    // Record token usage for account rotation
    this.recordUsage(creds.accountId, tokensUsed);

    // Track detailed usage for cost tracking
    this.trackUsage({
      model,
      provider: this.config.provider ?? "openai",
      inputTokens: tokenUsage?.promptTokens ?? 0,
      outputTokens: tokenUsage?.completionTokens ?? tokensUsed,
      accountId: creds.accountId,
      channel: "api",
    });

    return {
      accountId: creds.accountId ?? "default",
      model,
      content: this.extractContent(response),
      tokensUsed,
      tokenUsage,
      raw: response,
    };
  }

  /**
   * Make an API request with automatic failover between providers
   */
  private async requestWithFailover(prompt: string, options?: RequestOptions): Promise<APIResponse> {
    if (!this.failoverManager) {
      throw new Error("Failover manager not initialized");
    }

    const result = await this.failoverManager.executeWithFailover(
      async (providerConfig) => {
        return this.requestWithProvider(prompt, providerConfig, options);
      }
    );

    return result.result;
  }

  /**
   * Make an API request using a specific failover provider config
   */
  private async requestWithProvider(
    prompt: string,
    providerConfig: FailoverProviderConfig,
    options?: RequestOptions
  ): Promise<APIResponse> {
    // Route to Ollama if this provider is Ollama
    if (providerConfig.provider === "ollama") {
      return this.requestOllamaWithConfig(prompt, providerConfig, options);
    }

    const apiKey = providerConfig.apiKey;
    if (!apiKey) {
      throw new FailoverError(
        "No API key for provider",
        "network_error",
        providerConfig.id
      );
    }

    const model = options?.model ?? providerConfig.model;
    const baseUrl = providerConfig.baseUrl ?? this.config.baseUrl;
    const timeout = options?.timeout ?? this.config.timeout ?? 30000;

    // Build request payload
    const payload = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens,
    };

    try {
      // Make the actual API call
      const response = await this.makeAPICallWithUrl(
        baseUrl,
        apiKey,
        payload,
        timeout,
        options?.headers
      );

      const tokenUsage = this.extractDetailedTokenUsage(response);
      const tokensUsed = tokenUsage?.totalTokens ?? this.extractTokenUsage(response);

      // Track usage
      this.trackUsage({
        model,
        provider: providerConfig.provider,
        inputTokens: tokenUsage?.promptTokens ?? 0,
        outputTokens: tokenUsage?.completionTokens ?? tokensUsed,
        accountId: providerConfig.id,
        channel: "api",
      });

      return {
        accountId: providerConfig.id,
        model,
        content: this.extractContent(response),
        tokensUsed,
        tokenUsage,
        raw: response,
      };
    } catch (error) {
      // Re-throw with failover context
      if (error instanceof FailoverError) {
        throw error;
      }
      const reason = classifyError(error);
      throw new FailoverError(
        error instanceof Error ? error.message : "Request failed",
        reason,
        providerConfig.id,
        undefined,
        error instanceof Error ? error : undefined
      );
    }
  }

  /**
   * Make an API request using Ollama with a specific config
   */
  private async requestOllamaWithConfig(
    prompt: string,
    providerConfig: FailoverProviderConfig,
    options?: RequestOptions
  ): Promise<APIResponse> {
    // Create a temporary Ollama provider for this config
    const ollamaConfig = {
      model: providerConfig.model,
      baseUrl: providerConfig.baseUrl ?? "http://localhost:11434",
    };
    const ollamaProvider = createOllamaProvider(ollamaConfig);

    try {
      const messages: ChatMessage[] = [{ role: "user", content: prompt }];
      const result = await ollamaProvider.chat(messages, {
        temperature: options?.temperature,
        maxTokens: options?.maxTokens,
      });

      const tokenUsage: TokenUsage | undefined = result.usage ? {
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
        totalTokens: result.usage.totalTokens,
      } : undefined;

      // Track usage
      this.trackUsage({
        model: result.model,
        provider: "ollama",
        inputTokens: tokenUsage?.promptTokens ?? 0,
        outputTokens: tokenUsage?.completionTokens ?? 0,
        accountId: providerConfig.id,
        channel: "api",
      });

      return {
        accountId: providerConfig.id,
        model: result.model,
        content: result.content,
        tokensUsed: result.usage?.totalTokens,
        tokenUsage,
        raw: result,
      };
    } catch (error) {
      const reason = classifyError(error);
      throw new FailoverError(
        error instanceof Error ? error.message : "Ollama request failed",
        reason,
        providerConfig.id,
        undefined,
        error instanceof Error ? error : undefined
      );
    }
  }

  /**
   * Make an API request using Ollama
   */
  private async requestOllama(prompt: string, options?: RequestOptions): Promise<APIResponse> {
    if (!this.ollamaProvider) {
      throw new Error("Ollama provider not configured. Set provider: 'ollama' and ollama config.");
    }

    const messages: ChatMessage[] = [{ role: "user", content: prompt }];
    const result = await this.ollamaProvider.chat(messages, {
      temperature: options?.temperature,
      maxTokens: options?.maxTokens,
    });

    const tokenUsage: TokenUsage | undefined = result.usage ? {
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      totalTokens: result.usage.totalTokens,
    } : undefined;

    // Track usage
    this.trackUsage({
      model: result.model,
      provider: "ollama",
      inputTokens: tokenUsage?.promptTokens ?? 0,
      outputTokens: tokenUsage?.completionTokens ?? 0,
      accountId: "ollama",
      channel: "api",
    });

    return {
      accountId: "ollama",
      model: result.model,
      content: result.content,
      tokensUsed: result.usage?.totalTokens,
      tokenUsage,
      raw: result,
    };
  }

  // ── Claude Code subprocess runner ──────────────────────────────────────────

  /**
   * Execute a request via `claude -p` subprocess.
   * Automatically selects GLM (text) or Anthropic (vision) based on message content.
   */
  private async requestClaudeRunner(
    messages: ChatMessage[],
    options?: RequestOptions
  ): Promise<APIResponse> {
    const cfg = this.config.claudeRunner;
    if (!cfg) throw new Error("claudeRunner config required when provider is 'claude-runner'");

    const needsVision = detectsVision(messages);
    const provider: SpawnProvider = needsVision ? 'anthropic' : 'glm';
    const prompt = messages.map(m =>
      `${m.role === 'user' ? 'Human' : 'Assistant'}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`
    ).join('\n\n') + '\n\nAssistant:';

    const model = needsVision
      ? (options?.model ?? cfg.anthropic.model)
      : (options?.model ?? cfg.glm.defaultModel);

    const result = await spawnClaude({
      prompt,
      provider,
      model,
      glmAuthToken: cfg.glm.authToken,
      glmBaseUrl: cfg.glm.baseUrl,
      outputFormat: 'json',
      security: cfg.security,
      systemPrompt: this.config.systemPrompt,
      timeoutMs: cfg.timeoutMs ?? options?.timeout,
    });

    // Auto-fallback: if GLM rate-limited, retry with Anthropic subscription
    if (isRateLimited(result) && !needsVision && cfg.fallback.enabled) {
      console.warn('[claude-runner] GLM rate-limited — falling back to Anthropic subscription');
      const fallbackResult = await spawnClaude({
        prompt,
        provider: 'anthropic',
        model: cfg.anthropic.fallbackModel ?? cfg.anthropic.model,
        outputFormat: 'json',
        security: cfg.security,
        systemPrompt: this.config.systemPrompt,
        timeoutMs: cfg.timeoutMs ?? options?.timeout,
      });
      return this.parseClaudeRunnerResult(fallbackResult, 'anthropic', cfg.anthropic.fallbackModel ?? cfg.anthropic.model, 'anthropic-fallback');
    }

    return this.parseClaudeRunnerResult(result, provider, model, provider);
  }

  /**
   * Parse the output of a `claude -p --output-format json` invocation into APIResponse.
   */
  private parseClaudeRunnerResult(
    raw: Awaited<ReturnType<typeof spawnClaude>>,
    provider: SpawnProvider,
    model: string,
    accountId: string
  ): APIResponse {
    const parsed = parseNewSessionResponse(raw.stdout);
    const content = parsed?.result ?? raw.stdout.trim();

    this.trackUsage({
      model,
      provider: provider === 'glm' ? 'openai' : 'anthropic',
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
   * Make a streaming API request using rotated credentials.
   * Calls the callback with throttled updates as content arrives.
   */
  async requestStream(
    prompt: string,
    onChunk: StreamingCallback,
    options?: StreamingOptions
  ): Promise<APIResponse> {
    // ── claude-runner streaming path ──
    if (this.config.provider === "claude-runner") {
      return this.requestStreamClaudeRunner([{ role: "user", content: prompt }], onChunk, options);
    }

    // Use Anthropic native streaming if configured
    if (this.config.provider === "anthropic") {
      return this.requestStreamAnthropic(prompt, onChunk, options);
    }

    // Route to Ollama if configured
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return this.requestStreamOllama(prompt, onChunk, options);
    }

    const creds = this.getCredentials();

    if (!creds) {
      throw new Error("No API credentials available. Configure apiKey or enable multi-account mode.");
    }

    const model = options?.model ?? creds.model;
    const timeout = options?.timeout ?? this.config.timeout ?? 120000;
    const throttleMs = options?.throttleMs ?? 100;
    const minChunkSize = options?.minChunkSize ?? 10;

    // Build streaming request payload
    const payload = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens,
      stream: true,
    };

    // Make the streaming API call with throttled callbacks
    const response = await this.makeStreamingAPICall(
      creds.apiKey,
      payload,
      timeout,
      onChunk,
      throttleMs,
      minChunkSize,
      options?.headers
    );

    // Record token usage (estimate if not available)
    const tokensUsed = response.tokensUsed ?? Math.ceil(response.content.length / 4);
    this.recordUsage(creds.accountId, tokensUsed);

    // Track usage for cost monitoring
    const outputTokens = response.tokenUsage?.completionTokens ?? tokensUsed;
    const inputTokens = response.tokenUsage?.promptTokens ?? Math.ceil(prompt.length / 4);
    this.trackUsage({
      model,
      provider: this.config.provider ?? "openai",
      inputTokens,
      outputTokens,
      accountId: creds.accountId,
      channel: "stream",
    });

    return {
      accountId: creds.accountId ?? "default",
      model,
      content: response.content,
      tokensUsed,
      tokenUsage: response.tokenUsage,
      raw: response.raw,
    };
  }

  /**
   * Make a streaming API request using Ollama
   */
  private async requestStreamOllama(
    prompt: string,
    onChunk: StreamingCallback,
    options?: StreamingOptions
  ): Promise<APIResponse> {
    if (!this.ollamaProvider) {
      throw new Error("Ollama provider not configured. Set provider: 'ollama' and ollama config.");
    }

    const messages: ChatMessage[] = [{ role: "user", content: prompt }];
    const throttleMs = options?.throttleMs ?? 100;

    let fullContent = "";
    let pendingDelta = "";
    let lastEmitTime = 0;

    const result = await this.ollamaProvider.chatStream(
      messages,
      (chunk: StreamChunk) => {
        fullContent += chunk.content;
        pendingDelta += chunk.content;

        // Throttle callbacks similar to the SSE implementation
        const now = Date.now();
        if (now - lastEmitTime >= throttleMs || chunk.done) {
          onChunk({
            delta: pendingDelta,
            accumulated: fullContent,
            done: chunk.done,
          });
          pendingDelta = "";
          lastEmitTime = now;
        }
      },
      {
        temperature: options?.temperature,
        maxTokens: options?.maxTokens,
      }
    );

    // Ensure final chunk is emitted
    if (pendingDelta || !result.content) {
      onChunk({
        delta: pendingDelta,
        accumulated: fullContent,
        done: true,
      });
    }

    const tokenUsage: TokenUsage | undefined = result.usage ? {
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      totalTokens: result.usage.totalTokens,
    } : undefined;

    // Track usage
    this.trackUsage({
      model: result.model,
      provider: "ollama",
      inputTokens: tokenUsage?.promptTokens ?? 0,
      outputTokens: tokenUsage?.completionTokens ?? 0,
      accountId: "ollama",
      channel: "stream",
    });

    return {
      accountId: "ollama",
      model: result.model,
      content: result.content,
      tokensUsed: result.usage?.totalTokens,
      tokenUsage,
      raw: result,
    };
  }

  /**
   * Make an API request using the Anthropic native Messages API.
   */
  private async requestAnthropic(
    prompt: string,
    options?: RequestOptions
  ): Promise<APIResponse> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new Error("No API credentials available for Anthropic provider.");
    }
    const model = options?.model ?? creds.model;
    const messages: AnthropicMessage[] = [{ role: "user", content: prompt }];

    const response = await anthropicRequest(creds.apiKey, model, messages, {
      maxTokens: options?.maxTokens ?? 1024,
      temperature: options?.temperature,
      timeout: options?.timeout ?? this.config.timeout ?? 60000,
      headers: options?.headers,
    });

    const content = extractTextContent(response);
    const inputTokens = response.usage.input_tokens;
    const outputTokens = response.usage.output_tokens;
    const tokensUsed = inputTokens + outputTokens;

    this.recordUsage(creds.accountId, tokensUsed);
    this.trackUsage({
      model,
      provider: "anthropic",
      inputTokens,
      outputTokens,
      accountId: creds.accountId,
      channel: "api",
    });

    return {
      accountId: creds.accountId ?? "default",
      model,
      content,
      tokensUsed,
      tokenUsage: { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens: tokensUsed },
      raw: response,
    };
  }

  /**
   * Stream a response from the Anthropic native Messages API.
   */
  private async requestStreamAnthropic(
    prompt: string,
    onChunk: StreamingCallback,
    options?: StreamingOptions
  ): Promise<APIResponse> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new Error("No API credentials available for Anthropic provider.");
    }
    const model = options?.model ?? creds.model;
    const messages: AnthropicMessage[] = [{ role: "user", content: prompt }];

    const result = await anthropicRequestStream(
      creds.apiKey,
      model,
      messages,
      (delta, accumulated) => {
        onChunk({ delta, accumulated, done: false });
      },
      {
        maxTokens: options?.maxTokens ?? 1024,
        temperature: options?.temperature,
        timeout: options?.timeout ?? this.config.timeout ?? 120000,
        headers: options?.headers,
      }
    );

    // Emit final done chunk
    onChunk({ delta: "", accumulated: result.content, done: true });

    const tokensUsed = result.inputTokens + result.outputTokens;
    this.recordUsage(creds.accountId, tokensUsed);
    this.trackUsage({
      model,
      provider: "anthropic",
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      accountId: creds.accountId,
      channel: "stream",
    });

    return {
      accountId: creds.accountId ?? "default",
      model,
      content: result.content,
      tokensUsed,
      tokenUsage: { promptTokens: result.inputTokens, completionTokens: result.outputTokens, totalTokens: tokensUsed },
      raw: { streamed: true, stopReason: result.stopReason },
    };
  }

  /**
   * Run an agentic tool-use loop using the Anthropic native Messages API.
   *
   * Sends the prompt with the provided tools, detects tool_use blocks in the
   * response, calls the corresponding local handlers, and feeds results back
   * to the model — repeating until stop_reason is "end_turn" or the iteration
   * cap is reached.
   *
   * @param prompt       Initial user message
  /**
   * OpenAI-compatible tool-use loop.
   * Used when provider === "openai" (e.g. Z.AI GLM-5).
   * Converts Anthropic tool definitions to OpenAI function format and drives
   * the conversation loop using the configured baseUrl + apiKey.
   */
  private async requestWithToolsOpenAI(
    prompt: string,
    tools: import("./providers/anthropic.js").AnthropicTool[],
    toolHandlers: Record<string, (input: unknown) => Promise<string>>,
    options?: RequestOptions & { system?: string; maxIterations?: number }
  ): Promise<{ content: string; tokensUsed: number }> {
    const creds = this.getCredentials();
    if (!creds) throw new Error("No API credentials available.");

    const baseUrl = this.config.baseUrl || "https://api.openai.com/v1";
    const apiKey = creds.apiKey;
    const model = options?.model ?? creds.model;
    const maxIterations = options?.maxIterations ?? 10;
    const systemPrompt = options?.system ?? this.config.systemPrompt;

    // Convert Anthropic tool format → OpenAI function format
    const openAiTools = tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    }));

    type OAIMessage = { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string; name?: string };
    const messages: OAIMessage[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: prompt });

    let totalTokens = 0;

    for (let i = 0; i < maxIterations; i++) {
      const body: Record<string, unknown> = {
        model,
        messages,
        tools: openAiTools,
        tool_choice: "auto",
      };
      if (options?.maxTokens) body.max_tokens = options.maxTokens;

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options?.timeout ?? this.config.timeout ?? 120_000),
      });

      if (!res.ok) {
        const err = await res.text();
        throw new Error(`OpenAI API error ${res.status}: ${err}`);
      }

      const data = await res.json() as {
        choices: Array<{
          message: { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> };
          finish_reason: string;
        }>;
        usage?: { total_tokens: number };
      };

      totalTokens += data.usage?.total_tokens ?? 0;
      const choice = data.choices[0];
      const msg = choice.message;
      messages.push({ role: msg.role, content: msg.content, tool_calls: msg.tool_calls });

      // No tool calls → final answer
      if (!msg.tool_calls || msg.tool_calls.length === 0) {
        return { content: msg.content ?? "", tokensUsed: totalTokens };
      }

      // Execute each tool call and push results
      for (const tc of msg.tool_calls) {
        const handler = toolHandlers[tc.function.name];
        let result: string;
        if (handler) {
          try {
            const input = JSON.parse(tc.function.arguments);
            result = await handler(input);
          } catch (e) {
            result = `Error executing ${tc.function.name}: ${e}`;
          }
        } else {
          result = `Unknown tool: ${tc.function.name}`;
        }
        messages.push({ role: "tool", content: result, tool_call_id: tc.id, name: tc.function.name });
      }
    }

    throw new Error(`requestWithToolsOpenAI: max iterations (${maxIterations}) reached.`);
  }

  /**
   * @param prompt       Initial user message
   * @param tools        Anthropic-formatted tool definitions
   * @param toolHandlers Map of tool name → async handler (receives input, returns string result)
   * @param options      Optional request options (model, system prompt, max_tokens, etc.)
   * @returns            Final text response from the model and total tokens used
   */
  async requestWithTools(
    prompt: string,
    tools: import("./providers/anthropic.js").AnthropicTool[],
    toolHandlers: Record<string, (input: unknown) => Promise<string>>,
    options?: RequestOptions & { system?: string; maxIterations?: number }
  ): Promise<{ content: string; tokensUsed: number }> {
    // ── GLM routing: use direct OpenAI-compat API with native web tools ──
    if (this.isGLMActive()) {
      return this.requestWithToolsGLM(prompt, tools, toolHandlers, options);
    }

    // ── OpenAI-compat routing (e.g. Z.AI GLM-5 via openai provider) ──
    if (this.config.provider === "openai") {
      return this.requestWithToolsOpenAI(prompt, tools, toolHandlers, options);
    }

    // ── Anthropic native tool-use loop (existing path) ──
    const {
      anthropicRequest,
      anthropicRequestStream: _unused,
      extractTextContent,
      extractToolUseBlocks,
    } = await import("./providers/anthropic.js");

    const creds = this.getCredentials();
    if (!creds) {
      throw new Error("No API credentials available for tool-call loop.");
    }

    const model = options?.model ?? creds.model;
    const maxIterations = options?.maxIterations ?? 10;

    const messages: import("./providers/anthropic.js").AnthropicMessage[] = [
      { role: "user", content: prompt },
    ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      const response = await anthropicRequest(creds.apiKey, model, messages, {
        maxTokens: options?.maxTokens ?? 4096,
        temperature: options?.temperature,
        system: options?.system,
        tools,
        timeout: options?.timeout ?? this.config.timeout ?? 120000,
      });

      totalInputTokens += response.usage.input_tokens;
      totalOutputTokens += response.usage.output_tokens;

      // Record this turn's usage
      this.recordUsage(creds.accountId, response.usage.input_tokens + response.usage.output_tokens);

      if (response.stop_reason === "end_turn") {
        const finalText = extractTextContent(response);
        const tokensUsed = totalInputTokens + totalOutputTokens;
        this.trackUsage({
          model,
          provider: "anthropic",
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          accountId: creds.accountId,
          channel: "tool-loop",
        });
        return { content: finalText, tokensUsed };
      }

      if (response.stop_reason === "tool_use") {
        const toolUseBlocks = extractToolUseBlocks(response);

        // Append assistant message (with all content blocks) to history
        messages.push({ role: "assistant", content: response.content });

        // Execute each tool and collect results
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

        // Append user message with all tool results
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
   * Make the actual HTTP API call.
   */

  private async makeAPICall(
    apiKey: string,
    payload: unknown,
    timeout: number,
    extraHeaders?: Record<string, string>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    return this.makeAPICallWithUrl(
      this.config.baseUrl,
      apiKey,
      payload,
      timeout,
      extraHeaders
    );
  }

  /**
   * Make an HTTP API call to a specific URL.
   * Used by failover to target different providers.
   */
  private async makeAPICallWithUrl(
    baseUrl: string,
    apiKey: string,
    payload: unknown,
    timeout: number,
    extraHeaders?: Record<string, string>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(baseUrl + "/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + apiKey,
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorBody = await response.text();
        console.error(`API Error [${response.status}] ${baseUrl}/chat/completions:`, errorBody);
        throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorBody}`);
      }

      return await response.json();
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Make a streaming HTTP API call with throttled callbacks.
   * Handles SSE (Server-Sent Events) format from OpenAI-compatible APIs.
   */
  private async makeStreamingAPICall(
    apiKey: string,
    payload: unknown,
    timeout: number,
    onChunk: StreamingCallback,
    throttleMs: number,
    minChunkSize: number,
    extraHeaders?: Record<string, string>
  ): Promise<{ content: string; tokensUsed?: number; tokenUsage?: TokenUsage; raw: unknown }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    let fullContent = "";
    let pendingDelta = "";
    let lastEmitTime = 0;
    let tokensUsed: number | undefined;
    let tokenUsage: TokenUsage | undefined;

    // Helper to emit accumulated content with throttling
    const emitIfNeeded = (force = false, done = false, error?: string) => {
      const now = Date.now();
      const timeSinceLastEmit = now - lastEmitTime;
      const shouldEmit = force || done || error ||
        (pendingDelta.length >= minChunkSize && timeSinceLastEmit >= throttleMs);

      if (shouldEmit && (pendingDelta || done || error)) {
        onChunk({
          delta: pendingDelta,
          accumulated: fullContent,
          done,
          error,
        });
        pendingDelta = "";
        lastEmitTime = now;
      }
    };

    try {
      const response = await fetch(this.config.baseUrl + "/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + apiKey,
          "Accept": "text/event-stream",
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error("API request failed: " + response.status + " - " + errorText);
      }

      if (!response.body) {
        throw new Error("Response body is null");
      }

      // Parse SSE stream
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        // Process complete lines
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();

          // Skip empty lines and comments
          if (!trimmed || trimmed.startsWith(":")) {
            continue;
          }

          // Handle SSE data lines
          if (trimmed.startsWith("data: ")) {
            const data = trimmed.slice(6);

            // Check for stream end
            if (data === "[DONE]") {
              continue;
            }

            try {
              const parsed = JSON.parse(data) as {
                choices?: Array<{
                  delta?: { content?: string };
                  finish_reason?: string | null;
                }>;
                usage?: {
                  prompt_tokens?: number;
                  completion_tokens?: number;
                  total_tokens?: number;
                };
              };

              const content = parsed.choices?.[0]?.delta?.content;
              if (content) {
                fullContent += content;
                pendingDelta += content;
                emitIfNeeded();
              }

              // Capture token usage if provided (some APIs send it in stream_options)
              if (parsed.usage) {
                tokensUsed = parsed.usage.total_tokens;
                if (parsed.usage.prompt_tokens !== undefined) {
                  tokenUsage = {
                    promptTokens: parsed.usage.prompt_tokens,
                    completionTokens: parsed.usage.completion_tokens ?? 0,
                    totalTokens: parsed.usage.total_tokens ?? 0,
                  };
                }
              }
            } catch (parseError) {
              // Skip malformed JSON
              console.warn("Failed to parse SSE data:", data);
            }
          }
        }
      }

      // Force emit any remaining content
      emitIfNeeded(true, true);

      return { content: fullContent, tokensUsed, tokenUsage, raw: { streamed: true } };
    } catch (error) {
      // Emit error to callback
      const errorMessage = error instanceof Error ? error.message : "Unknown streaming error";
      onChunk({
        delta: "",
        accumulated: fullContent,
        done: true,
        error: errorMessage,
      });
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Extract content from API response
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private extractContent(response: any): string {
    return response?.choices?.[0]?.message?.content ?? "";
  }

  /**
   * Extract token usage from API response
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private extractTokenUsage(response: any): number {
    return response?.usage?.total_tokens ?? 1;
  }

  /**
   * Extract detailed token usage from API response
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private extractDetailedTokenUsage(response: any): TokenUsage | undefined {
    const usage = response?.usage;
    if (!usage) return undefined;

    return {
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      totalTokens: usage.total_tokens ?? 0,
    };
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
   * Get current account usage statistics
   */
  getUsageStats(): Map<string, number> | null {
    return this.accountManager?.getAllUsage() ?? null;
  }

  /**
   * Get the account manager (for advanced usage)
   */
  getAccountManager(): AccountManager | null {
    return this.accountManager;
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

    // Update Ollama provider
    if (config.provider === "ollama" && config.ollama) {
      this.ollamaProvider = createOllamaProvider(config.ollama);
    } else {
      this.ollamaProvider = null;
    }

    if (config.multiAccount?.enabled) {
      if (this.accountManager) {
        this.accountManager.reloadConfig(config.multiAccount);
      } else {
        this.accountManager = createAccountManager({
          config: config.multiAccount,
          autoResetAtMidnight: true,
        });
      }
    } else {
      if (this.accountManager) {
        this.accountManager.destroy();
        this.accountManager = null;
      }
    }

    // Update MCP configuration
    if (config.mcp) {
      // Reload MCP config asynchronously (fire and forget for reloadConfig)
      this.reloadMCPConfig(config.mcp).catch(err => {
        console.error("Failed to reload MCP config:", err);
      });
    }
  }

  /**
   * Check if credentials are available
   */
  hasCredentials(): boolean {
    // Ollama doesn't require credentials
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return true;
    }
    if (this.accountManager?.isEnabled()) {
      return this.accountManager.hasAvailableAccounts();
    }
    return !!this.config.apiKey;
  }

  /**
   * Get number of available accounts
   */
  getAvailableAccountCount(): number {
    return this.accountManager?.getAvailableCount() ?? (this.config.apiKey ? 1 : 0);
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    this.accountManager?.destroy();
    this.usageTracker.destroy();
    this.mcpManager?.stop();
  }

  /**
   * Get the Ollama provider instance (for advanced usage)
   */
  getOllamaProvider(): OllamaProvider | null {
    return this.ollamaProvider;
  }

  /**
   * Check if the provider is available.
   * For Ollama, checks if the service is running.
   */
  async isProviderAvailable(): Promise<boolean> {
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return this.ollamaProvider.isAvailable();
    }
    // For cloud providers, just check credentials
    return this.hasCredentials();
  }

  /**
   * List available models.
   * Only supported for Ollama provider.
   */
  async listModels(): Promise<Array<{ id: string; name: string; size?: number }>> {
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return this.ollamaProvider.listModels();
    }
    throw new Error("listModels is only supported for the 'ollama' provider");
  }

  /**
   * Pull a model from the Ollama registry.
   * Only supported for Ollama provider.
   */
  async pullModel(modelName: string): Promise<void> {
    if (this.config.provider === "ollama" && this.ollamaProvider) {
      return this.ollamaProvider.pullModel(modelName);
    }
    throw new Error("pullModel is only supported for the 'ollama' provider");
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
