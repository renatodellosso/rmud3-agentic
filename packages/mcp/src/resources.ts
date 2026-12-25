import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GameHost } from "./host.js";

const guide = `# RMUD3 MCP Guide

- Call \`observe\` first to get the current game snapshot and \`revision\`.
- Every mutating tool requires \`observedRevision\` matching your latest turn.
- Successful mutations automatically return a fresh observation with the next \`revision\`.
- If a tool returns \`OUTCOME_UNKNOWN\`, do NOT replay the action. Call \`reconcile\` first.
- If a tool returns \`STALE_STATE\` or \`EXPIRED\` (turns expire 15s after \`issuedAt\`), replan using the refreshed \`state\` and \`revision\`.
- Use \`wait\` (max 10s) when waiting out ability \`COOLDOWN\`.
- Respawn after death is automatic on the server; call \`observe\` to see your respawned state.
- Interaction menus use explicit tools:
  - Open: \`start_interaction\`
  - \`logOnly\` options: \`choose_interaction_action\`
  - \`crafting\` / shop: \`craft_or_buy\`, \`pin_recipe\`
  - \`container\` (vault/chests/guild storage): \`transfer_item\`
  - \`reforge\`: \`reforge_equipment\`
  - Close crafting/shop/container/reforge menus: \`close_interaction\` (for \`logOnly\`, pick an action ID from \`actions\`, e.g. \`leave\`)
`;

export function registerResources(server: McpServer, host: GameHost) {
  server.registerResource(
    "current-state",
    "rmud3://state/current",
    {
      title: "Current Cached Game State",
      description: "Read-only cached snapshot from the last observation (does not open a turn).",
      mimeType: "application/json",
    },
    async uri => ({
      contents: [{
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(host.getCachedState() ?? null),
      }],
    })
  );

  server.registerResource(
    "recent-events",
    "rmud3://events/recent",
    {
      title: "Recent Game Events",
      description: "Buffered messages, damage, death, and connection events.",
      mimeType: "application/json",
    },
    async uri => ({
      contents: [{
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(host.events.recent()),
      }],
    })
  );

  server.registerResource(
    "guide",
    "rmud3://guide",
    {
      title: "RMUD3 Agent Play Guide",
      description: "Concise instructions for turn fencing, interactions, and error recovery.",
      mimeType: "text/markdown",
    },
    async uri => ({
      contents: [{
        uri: uri.href,
        mimeType: "text/markdown",
        text: guide,
      }],
    })
  );
}
