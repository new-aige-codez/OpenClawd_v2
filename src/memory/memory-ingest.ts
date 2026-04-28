// ─── ClaudeClaw OS: Gemini-Powered Memory Ingest ─────────────────────────────
// Replaces generic LLM extraction with Gemini-specific extraction that scores
// importance and salience, detects contradictions, and handles supersession.

import type { ChatMessage } from "../types.js";
import { getMemoryStore } from "./index.js";
import { getGeminiClient } from "../gemini/client.js";

export interface IngestResult {
  success: boolean;
  memoriesStored: number;
  superseded: number;
  duplicatesSkipped: number;
  tokensUsed: number;
  error?: string;
  timestamp: string;
}

export interface ExtractedFact {
  content: string;
  importance: number;  // 0-1
  salience: number;    // 0-5
  tags: string[];
}

/**
 * Extract and store memories from conversation messages using Gemini.
 * This is the v2 replacement for the flush-based extraction in flush.ts.
 */
export async function ingestConversation(
  messages: ChatMessage[],
  options?: {
    channelKey?: string;
    agentId?: string;
    source?: string;
  }
): Promise<IngestResult> {
  const timestamp = new Date().toISOString();
  const gemini = getGeminiClient();

  if (!gemini) {
    return {
      success: false,
      memoriesStored: 0,
      superseded: 0,
      duplicatesSkipped: 0,
      tokensUsed: 0,
      error: "Gemini client not configured — set GEMINI_API_KEY",
      timestamp,
    };
  }

  try {
    // Build conversation context
    const contextText = messages
      .map((m) => {
        const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
        const truncated = content.length > 600 ? content.slice(0, 600) + "..." : content;
        return `[${m.role.toUpperCase()}] ${truncated}`;
      })
      .join("\n\n");

    // Extract facts with importance/salience scoring
    const { content, tokensUsed } = await gemini.generate({
      prompt: `Analyze this conversation and extract important facts worth remembering.

<conversation>
${contextText}
</conversation>

For each fact, score its importance (0-1) and salience (0-5):
- importance: how critical is this for future interactions? (1 = essential, 0 = trivial)
- salience: how interesting or noteworthy? (5 = fascinating, 0 = mundane)

Return a JSON array:
\`\`\`json
[
  {"content": "fact text", "importance": 0.8, "salience": 4, "tags": ["tag1"]},
  ...
]
\`\`\`

Rules:
- Each fact must be self-contained (understandable without the conversation)
- Skip trivial greetings and acknowledgments
- Flag contradictions with existing knowledge by including "contradiction" in tags
- Score user preferences and decisions as high importance (0.7+)
- Score technical details and configurations as medium importance (0.4-0.7)
- Return empty array [] if nothing is worth storing`,
      systemInstruction: "You are a memory extraction specialist. Be selective — store quality over quantity. Return valid JSON only.",
      temperature: 0.2,
      maxTokens: 1024,
    });

    const facts = parseExtractedFacts(content);
    const store = getMemoryStore();
    let stored = 0;
    let superseded = 0;
    let duplicatesSkipped = 0;

    for (const fact of facts) {
      // Check for supersession (contradiction resolution)
      if (fact.tags.includes("contradiction")) {
        const supersededId = await store.checkAndSupersede(fact.content, {
          channelKey: options?.channelKey,
          agentId: options?.agentId,
        });
        if (supersededId) {
          superseded++;
        }
      }

      const resultId = await store.addMemory(fact.content, options?.source ?? "gemini-ingest", {
        channelKey: options?.channelKey,
        tags: fact.tags,
        importance: fact.importance,
        salience: fact.salience,
        agentId: options?.agentId,
        metadata: { extractedAt: timestamp, messageCount: messages.length },
      });

      // addMemory returns existing ID if duplicate was detected
      if (resultId.startsWith("mem_")) {
        stored++;
      } else {
        duplicatesSkipped++;
      }
    }

    return {
      success: true,
      memoriesStored: stored,
      superseded,
      duplicatesSkipped,
      tokensUsed,
      timestamp,
    };
  } catch (err) {
    return {
      success: false,
      memoriesStored: 0,
      superseded: 0,
      duplicatesSkipped: 0,
      tokensUsed: 0,
      error: err instanceof Error ? err.message : String(err),
      timestamp,
    };
  }
}

/**
 * Evaluate which surfaced memories were actually useful in a response.
 * Uses Gemini to assess relevance, then boosts/penalizes importance.
 */
export async function evaluateRelevanceFeedback(
  query: string,
  response: string,
  surfacedMemoryIds: string[],
  surfacedMemoryContents: string[]
): Promise<{ boosted: string[]; penalized: string[] }> {
  const gemini = getGeminiClient();
  if (!gemini || surfacedMemoryIds.length === 0) {
    return { boosted: [], penalized: [] };
  }

  try {
    const memorySummary = surfacedMemoryContents
      .map((c, i) => `[${i}] ${c.slice(0, 150)}`)
      .join("\n");

    const { content } = await gemini.generate({
      prompt: `Given this query and response, evaluate which surfaced memories were actually useful.

Query: ${query.slice(0, 300)}
Response: ${response.slice(0, 500)}

Surfaced memories:
${memorySummary}

Return a JSON object with two arrays of memory indices (0-based):
\`\`\`json
{"useful": [0, 2], "not_useful": [1, 3]}
\`\`\`

"useful" = memories that clearly contributed to the response
"not_useful" = memories that were irrelevant or didn't help`,
      temperature: 0.1,
      maxTokens: 256,
    });

    const parsed = parseRelevanceFeedback(content);
    const store = getMemoryStore();

    const boosted: string[] = [];
    const penalized: string[] = [];

    for (const idx of parsed.useful) {
      if (idx >= 0 && idx < surfacedMemoryIds.length) {
        boosted.push(surfacedMemoryIds[idx]);
      }
    }
    for (const idx of parsed.not_useful) {
      if (idx >= 0 && idx < surfacedMemoryIds.length) {
        penalized.push(surfacedMemoryIds[idx]);
      }
    }

    if (boosted.length > 0) store.boostRelevance(boosted);
    if (penalized.length > 0) store.penalizeRelevance(penalized);

    return { boosted, penalized };
  } catch {
    return { boosted: [], penalized: [] };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseExtractedFacts(response: string): ExtractedFact[] {
  try {
    const match = response.match(/```json\s*([\s\S]*?)\s*```/) || response.match(/\[[\s\S]*\]/);
    if (match) {
      const parsed = JSON.parse(match[1] || match[0]);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item: unknown) => {
            if (typeof item !== "object" || !item) return false;
            const obj = item as Record<string, unknown>;
            return typeof obj.content === "string" && obj.content.trim().length > 10;
          })
          .map((item: Record<string, unknown>) => ({
            content: String(item.content).trim(),
            importance: Math.max(0, Math.min(1, Number(item.importance) || 0.5)),
            salience: Math.max(0, Math.min(5, Number(item.salience) || 2.5)),
            tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
          }));
      }
    }
  } catch {
    // Parse failed
  }
  return [];
}

function parseRelevanceFeedback(response: string): { useful: number[]; not_useful: number[] } {
  try {
    const match = response.match(/```json\s*([\s\S]*?)\s*```/) || response.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[1] || match[0]);
      return {
        useful: Array.isArray(parsed.useful) ? parsed.useful.filter((n: unknown) => typeof n === "number") : [],
        not_useful: Array.isArray(parsed.not_useful) ? parsed.not_useful.filter((n: unknown) => typeof n === "number") : [],
      };
    }
  } catch {
    // Parse failed
  }
  return { useful: [], not_useful: [] };
}
