// ─── ClaudeClaw OS: Agent Voice Bridge ───────────────────────────────────────
// WebSocket bridge between Pipecat voice server and the War Room agent system.
// Receives transcribed text from Pipecat, routes to agents, returns TTS text.

import { WebSocket } from "ws";
import { getWarRoomManager } from "./warroom/index.js";
import { getPersona, type WarRoomPersona } from "./warroom/personas.js";
import { getTTSCascade } from "./tts/cascade.js";
import { getSTTManager } from "./stt/index.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface BridgeConfig {
  /** Pipecat WebSocket URL (default: ws://localhost:8765) */
  pipecatUrl: string;
  /** Reconnect delay in ms (default: 5000) */
  reconnectDelayMs: number;
  /** Max reconnect attempts (default: 10, 0 = infinite) */
  maxReconnects: number;
}

interface PipecatMessage {
  type: "transcript" | "audio" | "control" | "ping";
  text?: string;
  audio?: string;   // base64-encoded audio
  action?: string;
  agentId?: string;
  userId?: string;
}

interface BridgeResponse {
  type: "speech" | "agent_change" | "state" | "pong";
  text?: string;
  agentId?: string;
  agentTitle?: string;
  audio?: string;   // base64-encoded TTS audio
}

const DEFAULT_CONFIG: BridgeConfig = {
  pipecatUrl: "ws://localhost:8765",
  reconnectDelayMs: 5000,
  maxReconnects: 10,
};

// ─── Voice Bridge ────────────────────────────────────────────────────────────

export class AgentVoiceBridge {
  private config: BridgeConfig;
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  private running = false;
  private onAgentResponse: ((agentId: string, text: string) => void) | null = null;

  constructor(config: Partial<BridgeConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /** Set callback for when an agent produces a response */
  setResponseCallback(cb: (agentId: string, text: string) => void): void {
    this.onAgentResponse = cb;
  }

  /** Connect to the Pipecat voice server */
  connect(): void {
    if (this.ws) return;
    this.running = true;
    this.doConnect();
  }

  private doConnect(): void {
    if (!this.running) return;

    console.log(`[voice-bridge] Connecting to ${this.config.pipecatUrl}...`);

    this.ws = new WebSocket(this.config.pipecatUrl);

    this.ws.on("open", () => {
      console.log("[voice-bridge] Connected to Pipecat server");
      this.reconnectAttempts = 0;
    });

    this.ws.on("message", async (data) => {
      try {
        const msg: PipecatMessage = JSON.parse(data.toString());
        await this.handleMessage(msg);
      } catch (err) {
        console.error("[voice-bridge] Message handling error:", err);
      }
    });

    this.ws.on("close", () => {
      console.log("[voice-bridge] Disconnected from Pipecat server");
      this.ws = null;
      this.scheduleReconnect();
    });

    this.ws.on("error", (err) => {
      console.error("[voice-bridge] WebSocket error:", err.message);
    });
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    if (this.config.maxReconnects > 0 && this.reconnectAttempts >= this.config.maxReconnects) {
      console.error("[voice-bridge] Max reconnect attempts reached");
      return;
    }

    this.reconnectAttempts++;
    const delay = this.config.reconnectDelayMs * Math.min(this.reconnectAttempts, 5);
    console.log(`[voice-bridge] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    setTimeout(() => this.doConnect(), delay);
  }

  /** Handle an incoming message from Pipecat */
  private async handleMessage(msg: PipecatMessage): Promise<void> {
    const warRoom = getWarRoomManager();
    if (!warRoom) return;

    switch (msg.type) {
      case "ping":
        this.send({ type: "pong" });
        break;

      case "transcript": {
        if (!msg.text) return;

        // Route the transcript through the War Room
        const { agents, mode } = warRoom.routeMessage(msg.text, msg.userId);
        const primaryAgent = agents[0];

        // Build agent response (in production, this would call the LLM)
        const response: BridgeResponse = {
          type: "speech",
          agentId: primaryAgent.id,
          agentTitle: primaryAgent.title,
          text: `[${primaryAgent.title}] Received: "${msg.text.slice(0, 60)}"`,
        };

        // Generate TTS audio if cascade is available
        const ttsCascade = getTTSCascade();
        if (ttsCascade && response.text) {
          try {
            const audio = await ttsCascade.speak(response.text);
            response.audio = audio.audio.toString("base64");
          } catch {
            // TTS failed — send text-only response
          }
        }

        this.send(response);
        this.onAgentResponse?.(primaryAgent.id, response.text ?? "");
        break;
      }

      case "audio": {
        // Raw audio from Pipecat — transcribe via STT cascade
        const sttManager = getSTTManager();
        if (sttManager && msg.audio) {
          try {
            const audioBuffer = Buffer.from(msg.audio, "base64");
            const result = await sttManager.transcribe(audioBuffer);

            // Route the transcribed text
            await this.handleMessage({
              type: "transcript",
              text: result.text,
              userId: msg.userId,
            });
          } catch (err) {
            console.error("[voice-bridge] STT error:", err);
          }
        }
        break;
      }

      case "control": {
        if (msg.action === "pin" && msg.agentId) {
          await warRoom.pinAgent(msg.agentId, msg.userId);
          this.send({
            type: "agent_change",
            agentId: msg.agentId,
            agentTitle: getPersona(msg.agentId)?.title,
          });
        } else if (msg.action === "unpin") {
          await warRoom.unpinAgent();
          this.send({ type: "state", text: "Agent unpinned" });
        } else if (msg.action === "mode" && msg.text) {
          warRoom.setRoutingMode(msg.text as any);
          this.send({ type: "state", text: `Routing mode: ${msg.text}` });
        }
        break;
      }
    }
  }

  /** Send a message to Pipecat */
  private send(msg: BridgeResponse): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  /** Disconnect from Pipecat */
  disconnect(): void {
    this.running = false;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  /** Check if connected */
  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let defaultBridge: AgentVoiceBridge | null = null;

export function getVoiceBridge(): AgentVoiceBridge | null {
  return defaultBridge;
}

export function initVoiceBridge(config?: Partial<BridgeConfig>): AgentVoiceBridge {
  defaultBridge = new AgentVoiceBridge(config);
  return defaultBridge;
}
