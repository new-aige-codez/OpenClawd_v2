// ─── OpenClawd: Memory Search Example ───────────────────────────────────────────
// Example demonstrating semantic memory search with Claude integration.

import { createRunner } from "../src/index.js";
import { getMemoryStore, getMemoryToolHandlers } from "../src/index.js";

/**
 * Example: Using Memory Search with Claude
 *
 * This example shows how to:
 * 1. Store memories from conversations
 * 2. Search memories semantically
 * 3. Use memory tools with Claude's tool-use loop
 */

async function main() {
  // Initialize the memory store
  const memoryStore = getMemoryStore();

  // Seed some example memories
  console.log("📝 Storing example memories...");
  await memoryStore.addMemory(
    "The user prefers dark mode for all applications and finds light mode harsh on the eyes",
    "chat",
    { tags: ["preference", "ui"] }
  );
  await memoryStore.addMemory(
    "User's favorite programming language is TypeScript, they appreciate type safety",
    "chat",
    { tags: ["preference", "technical"] }
  );
  await memoryStore.addMemory(
    "User works as a senior software engineer and cares about code quality",
    "chat",
    { tags: ["personal", "work"] }
  );
  await memoryStore.addMemory(
    "Project deadline is next Friday, priority is completing the authentication system",
    "chat",
    { tags: ["work", "deadline"] }
  );
  await memoryStore.addMemory(
    "User mentioned they use VS Code with Neovim keybindings",
    "chat",
    { tags: ["preference", "tools"] }
  );

  // Get stats
  const stats = memoryStore.getStats();
  console.log(`✅ Stored ${stats.totalCount} memories\n`);

  // Example 1: Direct semantic search
  console.log("🔍 Example 1: Direct semantic search");
  console.log("Query: 'what editor do they use'");
  const searchResults = await memoryStore.search("what editor do they use");
  for (const result of searchResults) {
    console.log(`  [${result.similarity.toFixed(2)}] ${result.content}`);
  }
  console.log();

  // Example 2: Using memory tools with Claude
  console.log("🤖 Example 2: Claude with memory tools");

  // Create a runner (configure with your API key)
  const runner = createRunner({
    provider: "anthropic",
    apiKey: process.env.ANTHROPIC_API_KEY || "", // Add your API key
    model: "claude-sonnet-4-20250514",
  });

  // Get memory tools and handlers
  const { tools, handlers } = getMemoryToolHandlers();

  // Prompt Claude to search memories
  const prompt = `Search the user's memories and tell me:
1. What are their main technical preferences?
2. What important deadline do they have?
3. What editor/IDE setup do they prefer?`;

  try {
    const result = await runner.requestWithTools(prompt, tools, handlers);
    console.log("\n📋 Claude's response:");
    console.log(result.content);
  } catch (error) {
    if ((error as Error).message.includes("No API credentials")) {
      console.log("\n⚠️  To run Claude integration:");
      console.log("   Set ANTHROPIC_API_KEY environment variable");
      console.log("   Example: export ANTHROPIC_API_KEY='sk-ant-...'");
    } else {
      console.error("\n❌ Error:", error);
    }
  }

  // Example 3: Filtered search with date range
  console.log("\n🔍 Example 3: Filtered search");
  console.log("Query: 'work tasks' (filtering by 'work' tag)");

  const filteredResults = await memoryStore.search("work tasks", {
    tags: ["work"],
    minSimilarity: 0.2,
  });

  for (const result of filteredResults) {
    console.log(`  [${result.similarity.toFixed(2)}] ${result.content}`);
    console.log(`     Tags: ${result.tags?.join(", ") || "none"}`);
  }
  console.log();

  // Example 4: Add new memory and search immediately
  console.log("➕ Example 4: Adding and retrieving");
  const newId = await memoryStore.addMemory(
    "User just mentioned they're interested in learning Rust",
    "chat",
    { tags: ["preference", "learning"] }
  );
  console.log(`Added new memory: ${newId}`);

  const retrieved = memoryStore.getMemory(newId);
  console.log(`Retrieved: ${retrieved?.content}\n`);

  console.log("✅ Examples complete!");
}

// Run the example
main().catch(console.error);
