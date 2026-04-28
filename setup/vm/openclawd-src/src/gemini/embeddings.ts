// ─── Gemini Embedding Provider ───────────────────────────────────────────────
// Implements the EmbeddingProvider interface using Gemini's gemini-embedding-001.
// Falls back to the local SimpleEmbeddingProvider when no API key is configured.

import type { EmbeddingProvider } from "../memory/index.js";
import { GeminiClient, getGeminiClient } from "./client.js";

/**
 * Gemini-powered 768-dimensional embedding provider.
 * Uses the gemini-embedding-001 model for high-quality semantic vectors.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly dimension = 768;
  private client: GeminiClient;

  constructor(client: GeminiClient) {
    this.client = client;
  }

  async embed(text: string): Promise<number[]> {
    return this.client.embed(text);
  }
}

/**
 * Create a GeminiEmbeddingProvider if a Gemini client is available,
 * otherwise return null (caller should fall back to SimpleEmbeddingProvider).
 */
export function createGeminiEmbeddingProvider(): GeminiEmbeddingProvider | null {
  const client = getGeminiClient();
  if (!client) return null;
  return new GeminiEmbeddingProvider(client);
}
