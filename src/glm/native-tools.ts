// ─── GLM Native Tool Definitions ─────────────────────────────────────────────
// Tool definitions for GLM's server-side web capabilities.
//
// IMPORTANT: GLM's web_search and web_reader are executed on Zhipu's servers —
// not locally. The tool result is embedded in the model's response. The "handler"
// here is therefore a pass-through that simply formats the pre-resolved content
// for the next turn in the conversation.

export type GLMToolFunction = {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
};

export type GLMTool = {
  type: "function";
  function: GLMToolFunction;
};

// ── Tool Definitions ──────────────────────────────────────────────────────────

export const GLM_NATIVE_TOOLS: GLMTool[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the web for real-time information. Executed on Zhipu's servers — results are provided directly in the response. Use for current events, facts, prices, or any information that may have changed recently.",
      parameters: {
        type: "object",
        properties: {
          search_query: {
            type: "string",
            description: "The search query to look up on the web.",
          },
          count: {
            type: "number",
            description:
              "Number of results to return (1-50, default 10).",
          },
          search_domain_filter: {
            type: "string",
            description:
              "Optional: restrict results to a specific domain (e.g. 'wikipedia.org').",
          },
          time_range: {
            type: "string",
            description:
              "Optional: filter results by time (e.g. '24h', '7d', '30d', '1y').",
          },
        },
        required: ["search_query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_reader",
      description:
        "Fetch and read the full text content of a specific URL. Executed on Zhipu's servers. Use when you have a specific URL to read, rather than needing to search for one.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The full URL to fetch and read (must start with http:// or https://).",
          },
        },
        required: ["url"],
      },
    },
  },
];

// ── Pass-Through Handlers ─────────────────────────────────────────────────────

/**
 * Returns handlers for GLM native tools.
 *
 * Since GLM resolves web_search and web_reader on its own servers, the
 * "arguments" provided in tool_calls ARE the result — we format them as a
 * readable string to feed back as tool results.
 */
export function getGLMNativeHandlers(): Record<string, (input: unknown) => Promise<string>> {
  return {
    web_search: async (input) => {
      if (typeof input === "string") return input;
      return JSON.stringify(input, null, 2);
    },
    web_reader: async (input) => {
      if (typeof input === "string") return input;
      return JSON.stringify(input, null, 2);
    },
  };
}
