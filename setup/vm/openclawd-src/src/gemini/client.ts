// ─── Gemini REST API Client ──────────────────────────────────────────────────
// Direct REST calls to Gemini API for embeddings and text generation.
// No npm dependency — uses native fetch (Node 18+), matching the GLM client pattern.
//
// Endpoints:
//   Embedding:  POST /v1beta/models/{model}:embedContent
//   Generate:   POST /v1beta/models/{model}:generateContent

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";
const DEFAULT_GENERATION_MODEL = "gemini-2.5-flash-preview-05-20";
const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_TIMEOUT_MS = 30_000;
const EMBEDDING_DIMENSION = 768;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface GeminiConfig {
  apiKey: string;
  baseUrl?: string;
  embeddingModel?: string;
  generationModel?: string;
  timeoutMs?: number;
}

interface EmbedContentResponse {
  embedding: {
    values: number[];
  };
}

interface GenerateContentResponse {
  candidates: Array<{
    content: {
      parts: Array<{ text?: string }>;
      role: string;
    };
    finishReason: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

// ── Core API Helpers ──────────────────────────────────────────────────────────

async function geminiPost<T>(opts: {
  baseUrl: string;
  apiKey: string;
  path: string;
  body: unknown;
  timeoutMs: number;
}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  try {
    const url = `${opts.baseUrl}${opts.path}?key=${opts.apiKey}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts.body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "(empty)");
      throw new Error(`Gemini API HTTP ${response.status}: ${errorBody}`);
    }

    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ── Gemini Client ─────────────────────────────────────────────────────────────

export class GeminiClient {
  private apiKey: string;
  private baseUrl: string;
  private embeddingModel: string;
  private generationModel: string;
  private timeoutMs: number;

  constructor(config: GeminiConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
    this.embeddingModel = config.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
    this.generationModel = config.generationModel ?? DEFAULT_GENERATION_MODEL;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Generate a 768-dim embedding for a text string */
  async embed(text: string): Promise<number[]> {
    const result = await geminiPost<EmbedContentResponse>({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      path: `/v1beta/models/${this.embeddingModel}:embedContent`,
      body: {
        model: `models/${this.embeddingModel}`,
        content: { parts: [{ text }] },
      },
      timeoutMs: this.timeoutMs,
    });

    if (!result.embedding?.values?.length) {
      throw new Error("Gemini embedding returned no values");
    }

    return result.embedding.values;
  }

  /** Batch embed multiple texts (sequential — Gemini doesn't have a batch endpoint for embeddings) */
  async embedBatch(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (const text of texts) {
      results.push(await this.embed(text));
    }
    return results;
  }

  /** Generate text using Gemini */
  async generate(opts: {
    prompt: string;
    systemInstruction?: string;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string; tokensUsed: number }> {
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: opts.prompt }] }],
      generationConfig: {
        temperature: opts.temperature ?? 0.3,
        maxOutputTokens: opts.maxTokens ?? 2048,
      },
    };

    if (opts.systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: opts.systemInstruction }],
      };
    }

    const result = await geminiPost<GenerateContentResponse>({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      path: `/v1beta/models/${this.generationModel}:generateContent`,
      body,
      timeoutMs: this.timeoutMs,
    });

    const text = result.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("") ?? "";

    return {
      content: text,
      tokensUsed: result.usageMetadata?.totalTokenCount ?? 0,
    };
  }

  /** Get the embedding dimension */
  get dimension(): number {
    return EMBEDDING_DIMENSION;
  }

  /** Get configured models */
  get models() {
    return {
      embedding: this.embeddingModel,
      generation: this.generationModel,
    };
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────────

let defaultClient: GeminiClient | null = null;

export function getGeminiClient(): GeminiClient | null {
  return defaultClient;
}

export function initGeminiClient(config: GeminiConfig): GeminiClient {
  defaultClient = new GeminiClient(config);
  return defaultClient;
}

export function resetGeminiClient(): void {
  defaultClient = null;
}
