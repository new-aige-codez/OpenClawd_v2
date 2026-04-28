// ─── OpenClawd: Approval Module ──────────────────────────────────────────────────
// Export approval gating functionality.

export {
  ApprovalGate,
  createApprovalGate,
  type PendingApproval,
  type ApprovalCheckResult,
  type ApprovalResolvedCallback,
  type ApprovalLogger,
  type ApprovalLogEvent,
} from "./gate.js";
