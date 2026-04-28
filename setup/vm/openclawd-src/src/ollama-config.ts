// ─── OpenClawd: Ollama Provider Configuration ───────────────────────────────────
// Configuration for local Ollama inference

/** Ollama-specific configuration */
export interface OllamaConfig {
  /** Base URL for Ollama API (default: http://localhost:11434) */
  baseUrl: string;
  /** Model to use (e.g., llama3.2, mistral, codellama) */
  model: string;
  /** How long to keep model loaded (e.g., "5m", "30m", "1h") */
  keepAlive?: string;
  /** Number of parallel requests */
  numParallel?: number;
  /** Request timeout in milliseconds */
  timeout?: number;
  /** Auto-pull model if not available */
  autoPull?: boolean;
}

/** Default Ollama configuration */
export const DEFAULT_OLLAMA_CONFIG: Omit<OllamaConfig, "model"> = {
  baseUrl: "http://localhost:11434",
  keepAlive: "5m",
  numParallel: 1,
  timeout: 120000, // 2 minutes
  autoPull: true,
};

/**
 * Create a complete Ollama config with defaults applied
 */
export function createOllamaConfig(
  model: string,
  partial?: Partial<OllamaConfig>
): OllamaConfig {
  return {
    ...DEFAULT_OLLAMA_CONFIG,
    model,
    ...partial,
  };
}

/**
 * Validate Ollama configuration
 */
export function validateOllamaConfig(config: OllamaConfig): string | null {
  if (!config.model || config.model.trim() === "") {
    return "Ollama model is required";
  }
  if (!config.baseUrl || config.baseUrl.trim() === "") {
    return "Ollama base URL is required";
  }
  try {
    new URL(config.baseUrl);
  } catch {
    return "Invalid Ollama base URL";
  }
  if (config.timeout !== undefined && config.timeout < 0) {
    return "Timeout must be non-negative";
  }
  return null;
}
