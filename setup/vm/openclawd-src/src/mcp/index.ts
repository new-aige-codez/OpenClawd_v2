// ─── OpenClawd: MCP Module Exports ─────────────────────────────────────────────────
// Exports for the MCP (Model Context Protocol) integration.

export {
  MCPClient,
  createMCPClient,
  type MCPServerConfig,
  type MCPToolDefinition,
  type AnthropicCompatibleTool,
} from "./mcp-client.js";

export {
  MCPManager,
  createMCPManager,
  type MCPManagerConfig,
  type MCPServerStatus,
  type MCPServerHealth,
  type MCPServerStats,
  type MCPManagerEvents,
  isMCPTool,
  extractServerName,
  extractToolName,
  DEFAULT_MCP_MANAGER_CONFIG,
} from "./mcp-manager.js";
