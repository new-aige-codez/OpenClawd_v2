// ─── Gemini Module ───────────────────────────────────────────────────────────
export {
  GeminiClient,
  getGeminiClient,
  initGeminiClient,
  resetGeminiClient,
  type GeminiConfig,
} from "./client.js";

export {
  GeminiEmbeddingProvider,
  createGeminiEmbeddingProvider,
} from "./embeddings.js";
