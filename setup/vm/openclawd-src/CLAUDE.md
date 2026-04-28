# OpenClawd — Multi-Provider LLM Client

A TypeScript library for running LLM inference across multiple providers (Anthropic, Ollama, OpenAI).

## Project Structure
```
src/
  config.ts          - Configuration types and defaults
  runner.ts          - Main execution logic with provider routing
  providers/
    ollama.ts        - Ollama local inference provider
    anthropic.ts     - Anthropic API provider
    openai.ts        - OpenAI API provider (future)
    failover.ts      - Failover management
    accountManager.ts - Multi-account rotation
  types.ts           - Shared type definitions
  memory/
    index.ts         - Memory store with semantic search
    tool.ts          - Memory tools for Claude integration
    flush.ts         - Pre-compaction memory flush
    integration.ts   - Helper functions for tool integration
  usage/             - Token usage and cost tracking
  commands/          - Stream commands (Telegram, Discord, WhatsApp, Web)
```

## Development
- Run tests: `npx vitest run`
- Type check: `npx tsc --noEmit`
- Install deps: `npm install`

## Architecture
- **Provider pattern**: Each provider implements a common interface
- **Streaming-first**: All providers support streaming responses
- **Config-driven**: Select provider via config.provider.type

## Memory Search Feature

OpenClawd includes a semantic memory search system that enables intelligent recall of stored information.

### Quick Start

```typescript
import { getMemoryStore, getMemoryToolHandlers, createRunner } from "openclawd";

// 1. Store memories
const memoryStore = getMemoryStore();
await memoryStore.addMemory(
  "User prefers dark mode and finds light mode harsh",
  "chat",
  { tags: ["preference", "ui"] }
);

// 2. Search semantically
const results = await memoryStore.search("what are their UI preferences");
// Returns results ranked by similarity score

// 3. Use with Claude's tool-use loop
const runner = createRunner({ /* config */ });
const { tools, handlers } = getMemoryToolHandlers();

const response = await runner.requestWithTools(
  "Search memories for user preferences",
  tools,
  handlers
);
```

### Available Tools

| Tool | Description |
|------|-------------|
| `memory_search` | Semantic search over stored memories |
| `memory_add` | Store a new memory with embedding |
| `memory_get` | Retrieve a specific memory by ID |
| `memory_list` | List all memories with optional filtering |
| `memory_stats` | Get statistics about the memory store |
| `memory_delete` | Delete a memory by ID |
| `memory_flush` | Manually trigger pre-compaction fact extraction |
| `memory_flush_stats` | Get memory flush operation statistics |

### Search Options

```typescript
const results = await memoryStore.search(query, {
  limit: 10,              // Max results (default: 10)
  minSimilarity: 0.3,     // Threshold 0-1 (default: 0.3)
  source: "chat",         // Filter by source
  channelKey: "whatsapp:123", // Filter by channel
  tags: ["preference"],   // Filter by tags (all must match)
  startDate: "2024-01-01", // Date range filter
  endDate: "2024-12-31",
});
```

### Memory Flush (Pre-compaction)

Automatically extract important facts before context compaction:

```typescript
import { getMemoryFlushManager } from "openclawd";

const flushManager = getMemoryFlushManager();
flushManager.setRunner(runner);

// Check if flush should trigger
if (flushManager.shouldFlush(messages, contextLimit, channelKey)) {
  const result = await flushManager.flush(messages, channelKey);
  console.log(`Stored ${result.memoriesStored} facts`);
}
```