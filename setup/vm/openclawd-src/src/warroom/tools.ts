// ─── ClaudeClaw OS: War Room Tool Functions ──────────────────────────────────
// Functions available to War Room agents during voice sessions.

import { WAR_ROOM_PERSONAS, getPersona, type WarRoomPersona } from "./personas.js";

export interface WarRoomToolResult {
  success: boolean;
  data?: unknown;
  message: string;
}

/** Delegate a task to a specific agent persona */
export function delegateToAgent(
  targetAgentId: string,
  task: string,
  fromAgentId: string
): WarRoomToolResult {
  const target = getPersona(targetAgentId);
  if (!target) {
    return {
      success: false,
      message: `Unknown agent: ${targetAgentId}. Available: ${WAR_ROOM_PERSONAS.map((p) => p.id).join(", ")}`,
    };
  }

  return {
    success: true,
    data: { from: fromAgentId, to: targetAgentId, task },
    message: `Task delegated to ${target.title} (${target.name}): ${task}`,
  };
}

/** Answer as a specific agent persona (for routing responses) */
export function answerAsAgent(
  agentId: string,
  response: string
): WarRoomToolResult {
  const agent = getPersona(agentId);
  if (!agent) {
    return { success: false, message: `Unknown agent: ${agentId}` };
  }

  return {
    success: true,
    data: { agentId, title: agent.title, response },
    message: `[${agent.title}] ${response}`,
  };
}

/** Get the current time */
export function getTime(): WarRoomToolResult {
  const now = new Date();
  return {
    success: true,
    data: { iso: now.toISOString(), unix: now.getTime() },
    message: `Current time: ${now.toISOString()}`,
  };
}

/** List all available War Room agents */
export function listAgents(): WarRoomToolResult {
  const agents = WAR_ROOM_PERSONAS.map((p) => ({
    id: p.id,
    title: p.title,
    name: p.name,
    expertise: p.expertise,
  }));

  return {
    success: true,
    data: { agents, count: agents.length },
    message: `${agents.length} agents available:\n${agents.map((a) => `- ${a.title} (@${a.id}): ${a.expertise.join(", ")}`).join("\n")}`,
  };
}

/** Tool definitions for Pipecat/LLM integration */
export const WAR_ROOM_TOOL_DEFINITIONS = [
  {
    name: "delegate_to_agent",
    description: "Delegate a task to another War Room council member. Use when the current topic falls under another agent's expertise.",
    parameters: {
      type: "object",
      properties: {
        target_agent_id: { type: "string", description: "ID of the target agent (hand, maester, spider, builder, coin, commander)" },
        task: { type: "string", description: "The task or question to delegate" },
      },
      required: ["target_agent_id", "task"],
    },
  },
  {
    name: "answer_as_agent",
    description: "Respond as a specific War Room agent. Use to attribute a response to the correct persona.",
    parameters: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "ID of the agent responding" },
        response: { type: "string", description: "The response text" },
      },
      required: ["agent_id", "response"],
    },
  },
  {
    name: "get_time",
    description: "Get the current date and time.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "list_agents",
    description: "List all available War Room council members and their expertise areas.",
    parameters: { type: "object", properties: {} },
  },
];

/** Execute a War Room tool by name */
export function executeWarRoomTool(
  name: string,
  args: Record<string, unknown>,
  callerAgentId: string
): WarRoomToolResult {
  switch (name) {
    case "delegate_to_agent":
      return delegateToAgent(String(args.target_agent_id), String(args.task), callerAgentId);
    case "answer_as_agent":
      return answerAsAgent(String(args.agent_id), String(args.response));
    case "get_time":
      return getTime();
    case "list_agents":
      return listAgents();
    default:
      return { success: false, message: `Unknown tool: ${name}` };
  }
}
