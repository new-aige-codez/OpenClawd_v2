// ─── ClaudeClaw OS: War Room Manager ─────────────────────────────────────────
// Multi-agent voice council with routing (broadcast, name prefix, pinned),
// pin state persistence, and Pipecat voice server coordination.

import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { WAR_ROOM_PERSONAS, getPersona, matchPersona, type WarRoomPersona } from "./personas.js";
import { executeWarRoomTool, type WarRoomToolResult } from "./tools.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export type RoutingMode = "broadcast" | "prefix" | "pinned" | "auto";

export interface WarRoomConfig {
  enabled: boolean;
  /** Pipecat voice server URL (default: ws://localhost:8765) */
  pipecatUrl?: string;
  /** Default routing mode */
  routingMode?: RoutingMode;
  /** Path to pin state file (default: /tmp/warroom-pin.json) */
  pinStatePath?: string;
  /** Enable Gemini Live mode (vs legacy Deepgram/Cartesia) */
  geminiLiveMode?: boolean;
}

export interface PinState {
  pinnedAgentId: string | null;
  pinnedAt: string | null;
  pinnedBy: string | null;
}

export interface WarRoomSession {
  id: string;
  startedAt: string;
  activeAgents: string[];
  routingMode: RoutingMode;
  pinState: PinState;
  messageCount: number;
  lastActivity: string;
}

// ─── Pin State Persistence ───────────────────────────────────────────────────

const DEFAULT_PIN_PATH = "/tmp/warroom-pin.json";

async function loadPinState(path: string): Promise<PinState> {
  try {
    if (existsSync(path)) {
      const data = await readFile(path, "utf-8");
      return JSON.parse(data);
    }
  } catch {}
  return { pinnedAgentId: null, pinnedAt: null, pinnedBy: null };
}

async function savePinState(path: string, state: PinState): Promise<void> {
  await writeFile(path, JSON.stringify(state, null, 2), "utf-8");
}

// ─── War Room Manager ────────────────────────────────────────────────────────

export class WarRoomManager {
  private config: WarRoomConfig;
  private session: WarRoomSession | null = null;
  private pinStatePath: string;
  private pinState: PinState = { pinnedAgentId: null, pinnedAt: null, pinnedBy: null };

  constructor(config: WarRoomConfig) {
    this.config = config;
    this.pinStatePath = config.pinStatePath ?? DEFAULT_PIN_PATH;
  }

  /** Initialize the War Room — load pin state, prepare agents */
  async initialize(): Promise<void> {
    this.pinState = await loadPinState(this.pinStatePath);
    if (this.pinState.pinnedAgentId) {
      console.log(`[warroom] Pin state loaded: ${this.pinState.pinnedAgentId} (pinned at ${this.pinState.pinnedAt})`);
    }
  }

  /** Start a new War Room session */
  startSession(): WarRoomSession {
    this.session = {
      id: `wr_${Date.now()}`,
      startedAt: new Date().toISOString(),
      activeAgents: WAR_ROOM_PERSONAS.map((p) => p.id),
      routingMode: this.config.routingMode ?? "auto",
      pinState: { ...this.pinState },
      messageCount: 0,
      lastActivity: new Date().toISOString(),
    };
    console.log(`[warroom] Session started: ${this.session.id}`);
    return this.session;
  }

  /** End the current session */
  endSession(): void {
    if (this.session) {
      console.log(`[warroom] Session ended: ${this.session.id} (${this.session.messageCount} messages)`);
      this.session = null;
    }
  }

  /** Get the current session */
  getSession(): WarRoomSession | null {
    return this.session;
  }

  /**
   * Route a message to the appropriate agent(s) based on the current mode.
   *
   * - broadcast: All agents hear the message
   * - prefix: Route by @agentId prefix
   * - pinned: Route to the pinned agent only
   * - auto: Match by expertise keywords, fall back to Hand
   */
  routeMessage(text: string, userId?: string): {
    agents: WarRoomPersona[];
    mode: RoutingMode;
  } {
    if (this.session) {
      this.session.messageCount++;
      this.session.lastActivity = new Date().toISOString();
    }

    const mode = this.session?.routingMode ?? this.config.routingMode ?? "auto";

    switch (mode) {
      case "broadcast":
        return { agents: [...WAR_ROOM_PERSONAS], mode };

      case "prefix": {
        const match = text.match(/^@(\w+)\s/);
        if (match) {
          const persona = getPersona(match[1]);
          if (persona) return { agents: [persona], mode };
        }
        // Fall back to auto
        return { agents: [matchPersona(text)], mode: "auto" };
      }

      case "pinned": {
        if (this.pinState.pinnedAgentId) {
          const persona = getPersona(this.pinState.pinnedAgentId);
          if (persona) return { agents: [persona], mode };
        }
        // Fall back to Hand
        return { agents: [WAR_ROOM_PERSONAS[0]], mode: "pinned" };
      }

      case "auto":
      default:
        return { agents: [matchPersona(text)], mode: "auto" };
    }
  }

  /** Pin an agent — all messages route to them until unpinned */
  async pinAgent(agentId: string, userId?: string): Promise<boolean> {
    const persona = getPersona(agentId);
    if (!persona) return false;

    this.pinState = {
      pinnedAgentId: agentId,
      pinnedAt: new Date().toISOString(),
      pinnedBy: userId ?? null,
    };

    if (this.session) {
      this.session.pinState = { ...this.pinState };
      this.session.routingMode = "pinned";
    }

    await savePinState(this.pinStatePath, this.pinState);
    console.log(`[warroom] Pinned to ${persona.title} by ${userId ?? "system"}`);
    return true;
  }

  /** Unpin — return to previous routing mode */
  async unpinAgent(): Promise<void> {
    this.pinState = { pinnedAgentId: null, pinnedAt: null, pinnedBy: null };

    if (this.session) {
      this.session.pinState = { ...this.pinState };
      this.session.routingMode = this.config.routingMode ?? "auto";
    }

    await savePinState(this.pinStatePath, this.pinState);
    console.log("[warroom] Agent unpinned");
  }

  /** Get current pin state */
  getPinState(): PinState {
    return { ...this.pinState };
  }

  /** Set routing mode */
  setRoutingMode(mode: RoutingMode): void {
    if (this.session) {
      this.session.routingMode = mode;
    }
    console.log(`[warroom] Routing mode set to: ${mode}`);
  }

  /** Get all available personas */
  getPersonas(): WarRoomPersona[] {
    return [...WAR_ROOM_PERSONAS];
  }

  /** Execute a War Room tool */
  executeTool(name: string, args: Record<string, unknown>, callerAgentId: string): WarRoomToolResult {
    return executeWarRoomTool(name, args, callerAgentId);
  }

  /** Check if Pipecat server is reachable */
  async checkPipecatHealth(): Promise<boolean> {
    const url = this.config.pipecatUrl ?? "ws://localhost:8765";
    // Convert ws:// to http:// for health check
    const httpUrl = url.replace(/^ws/, "http").replace(/\/$/, "") + "/health";
    try {
      const res = await fetch(httpUrl, { signal: AbortSignal.timeout(5000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultWarRoom: WarRoomManager | null = null;

export function getWarRoomManager(): WarRoomManager | null {
  return defaultWarRoom;
}

export function initWarRoomManager(config: WarRoomConfig): WarRoomManager {
  defaultWarRoom = new WarRoomManager(config);
  return defaultWarRoom;
}

// Re-exports
export { WAR_ROOM_PERSONAS, getPersona, matchPersona, type WarRoomPersona } from "./personas.js";
export { WAR_ROOM_TOOL_DEFINITIONS, executeWarRoomTool } from "./tools.js";
