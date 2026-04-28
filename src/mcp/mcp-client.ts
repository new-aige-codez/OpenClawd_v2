// ─── OpenClawd: MCP Client ─────────────────────────────────────────────────────
// Acts as an MCP client for local stdio-based MCP servers using the
// @modelcontextprotocol/sdk package. Converts MCP tools to the Anthropic
// tool format so they can be passed via the tools[] array.
//
// For remote HTTP/SSE MCP servers, see AnthropicMCPServer in providers/provider-types.ts
// and pass them via the mcpServers option on the Anthropic request directly.

import { spawn, type ChildProcess } from "child_process";

/** An MCP tool as returned by the protocol's tools/list call */
export interface MCPToolDefinition {
  name: string;
  description?: string;
  inputSchema?: {
    type: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

/** Anthropic-compatible tool definition (translated from MCP) */
export interface AnthropicCompatibleTool {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/** Configuration for a local stdio MCP server */
export interface MCPServerConfig {
  /** Unique name for this server */
  name: string;
  /** Command to spawn the server (e.g. "node") */
  command: string;
  /** Arguments to pass to the command */
  args: string[];
  /** Optional environment variables */
  env?: Record<string, string>;
  /** Timeout for requests in ms (default: 10000) */
  timeoutMs?: number;
}

/** A pending request waiting for a response from the MCP server */
interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * MCPClient — connects to a local stdio MCP server and exposes its tools.
 *
 * Usage:
 *   const client = new MCPClient({ name: "fs", command: "node", args: ["./mcp-server.js"] });
 *   await client.connect();
 *   const tools = await client.listTools();
 *   const result = await client.callTool("read_file", { path: "./foo.txt" });
 *   await client.disconnect();
 */
export class MCPClient {
  private config: MCPServerConfig;
  private process: ChildProcess | null = null;
  private nextId = 1;
  private pending: Map<number, PendingRequest> = new Map();
  private buffer = "";

  constructor(config: MCPServerConfig) {
    this.config = config;
  }

  /** Spawn the MCP server and perform the JSON-RPC initialization handshake */
  async connect(): Promise<void> {
    const proc = spawn(this.config.command, this.config.args, {
      env: { ...process.env, ...this.config.env },
      stdio: ["pipe", "pipe", "inherit"],
    });

    proc.stdout!.setEncoding("utf8");
    proc.stdout!.on("data", (chunk: string) => this.handleData(chunk));
    proc.on("exit", (code) => {
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`MCP server '${this.config.name}' exited with code ${code ?? "null"}`));
      }
      this.pending.clear();
    });

    this.process = proc;

    // JSON-RPC initialize
    await this.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      clientInfo: { name: "openclawd", version: "1.0.0" },
    });

    // Notify server that initialization is complete
    this.notify("notifications/initialized", {});
  }

  /** Gracefully dispose the server process */
  async disconnect(): Promise<void> {
    if (this.process) {
      this.process.kill("SIGTERM");
      this.process = null;
    }
  }

  /** List available tools, returned in Anthropic-compatible format */
  async listTools(): Promise<AnthropicCompatibleTool[]> {
    const result = (await this.send("tools/list", {})) as { tools?: MCPToolDefinition[] };
    const tools: MCPToolDefinition[] = result.tools ?? [];
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? t.name,
      input_schema: {
        type: "object",
        properties: t.inputSchema?.properties ?? {},
        required: t.inputSchema?.required,
      },
    }));
  }

  /**
   * Call a tool on the MCP server.
   * @returns The tool result as a plain string (concatenated text content)
   */
  async callTool(name: string, input: unknown): Promise<string> {
    const result = (await this.send("tools/call", {
      name,
      arguments: input,
    })) as { content?: Array<{ type: string; text?: string }> };

    const content = result.content ?? [];
    const text = content
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n");

    return text || JSON.stringify(result);
  }

  // ── Private: JSON-RPC over stdio ─────────────────────────────────────────────

  private send(method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timeoutMs = this.config.timeoutMs ?? 10000;

      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      const message = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.process?.stdin?.write(message);
    });
  }

  private notify(method: string, params: unknown): void {
    const message = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.process?.stdin?.write(message);
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: number;
          result?: unknown;
          error?: { message: string };
        };
        if (msg.id !== undefined) {
          const pending = this.pending.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              pending.reject(new Error(msg.error.message));
            } else {
              pending.resolve(msg.result);
            }
          }
        }
      } catch {
        // Ignore non-JSON output (e.g. debug logs on stdout)
      }
    }
  }
}

/**
 * Create and connect an MCPClient in one call.
 */
export async function createMCPClient(config: MCPServerConfig): Promise<MCPClient> {
  const client = new MCPClient(config);
  await client.connect();
  return client;
}
