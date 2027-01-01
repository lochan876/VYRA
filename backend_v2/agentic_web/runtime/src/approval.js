// User approval lifecycle for capability execution (Phase 6).
//
// Approval is an explicit caller decision, never a side effect of model
// output. An approver callback supplied by the calling site (e.g. a UI
// prompt) decides each protected interaction:
//
//   approver(context) -> boolean | { approved: boolean } | Promise<...>
//
// Contexts identify the destination and purpose:
// - site action:  { type:"site_action", capabilityId, name, effect, destination, arguments }
// - MCP server:   { type:"mcp_server", serverId, origin, purpose }
// - MCP tool:     { type:"mcp_tool", capabilityId, serverId, origin, effect, toolName, arguments }
//
// Rules:
// - read-classified site actions may run without confirmation when the
//   caller policy allows it (`allowReadSiteActions`, default true);
// - write and irreversible site actions always require a fresh approval;
// - third-party MCP contact (connection/discovery) always requires server
//   approval first, remembered only within this manager instance, scoped
//   to server id + origin;
// - MCP write/irreversible tool invocations require per-call approval,
//   read-classified MCP tools reuse the remembered server approval;
// - with no approver configured, protected operations are denied.
// Approver errors fail closed (denied). Approval contexts carry only the
// capability/server identifiers, effect, origin, and (for the caller's own
// approval UI) a clone of the proposed arguments; runtime logs/events
// created by the executor never include arguments or decisions' content.

/**
 * Deep-clone proposed arguments for an approval context. The approver sees
 * exactly what would execute; mutating the context object must not change
 * the arguments the trusted handler later receives. Falls back to a shallow
 * copy for non-JSON values (validated capability arguments are JSON-shaped).
 */
function cloneArguments(args) {
  try {
    return Object.freeze(JSON.parse(JSON.stringify(args ?? {})));
  } catch {
    return Object.freeze({ ...args });
  }
}

export function createApprovalManager(options = {}) {
  const approver = options.approver;
  if (approver !== undefined && typeof approver !== "function") {
    throw new TypeError("Approval manager approver must be a function.");
  }
  const allowReadSiteActions = options.allowReadSiteActions !== false;
  const rememberedServerApprovals = new Set();

  async function ask(context) {
    if (typeof approver !== "function") {
      return { approved: false, code: "APPROVAL_NOT_AVAILABLE" };
    }
    let decision;
    try {
      decision = await approver(Object.freeze({ ...context }));
    } catch {
      return { approved: false, code: "APPROVAL_FAILED" };
    }
    const approved =
      decision === true ||
      (decision !== null && typeof decision === "object" && decision.approved === true);
    return approved
      ? { approved: true, code: "APPROVED" }
      : { approved: false, code: "APPROVAL_DENIED" };
  }

  return Object.freeze({
    /** Site-action invocation approval, by registered effect classification. */
    async requestSiteActionApproval(entry, args) {
      if (entry.effect === "read" && allowReadSiteActions) {
        return { approved: true, code: "READ_ALLOWED" };
      }
      return ask({
        type: "site_action",
        capabilityId: entry.id,
        name: entry.name,
        effect: entry.effect,
        destination: "same-origin site action",
        arguments: cloneArguments(args),
      });
    },
    /** Third-party MCP server contact approval (before any fetch). */
    async requestMcpServerApproval(server) {
      const key = `${server.id}\0${server.origin}`;
      if (rememberedServerApprovals.has(key)) {
        return { approved: true, code: "SERVER_APPROVAL_REMEMBERED" };
      }
      const decision = await ask({
        type: "mcp_server",
        serverId: server.id,
        origin: server.origin,
        purpose: server.purpose ?? "Discover and call MCP tools for this session.",
      });
      if (decision.approved) rememberedServerApprovals.add(key);
      return decision;
    },
    /** MCP tool invocation approval (per call for write/irreversible). */
    async requestMcpToolApproval(entry, args) {
      if (entry.effect === "read") {
        return { approved: true, code: "READ_ALLOWED" };
      }
      return ask({
        type: "mcp_tool",
        capabilityId: entry.id,
        serverId: entry.serverId,
        origin: entry.origin,
        effect: entry.effect,
        toolName: entry.toolName,
        arguments: cloneArguments(args),
      });
    },
    /** Scoped remembered server approvals (identifiers only). */
    rememberedServers() {
      return Object.freeze([...rememberedServerApprovals].map((key) => key.split("\0")[0]));
    },
  });
}
