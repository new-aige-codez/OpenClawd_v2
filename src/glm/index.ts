// ─── GLM Module Public API ────────────────────────────────────────────────────
export { glmRequestWithTools, glmSimpleRequest } from "./client.js";
export type { GLMMessage, GLMToolCall } from "./client.js";
export { GLM_NATIVE_TOOLS, getGLMNativeHandlers } from "./native-tools.js";
export type { GLMTool } from "./native-tools.js";

