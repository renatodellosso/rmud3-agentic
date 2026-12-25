import { createHttpMcpServer, type AgentEntry, type FleetOptions } from "./http.js";

function loadAgents(): AgentEntry[] {
  if (process.env.RMUD3_MCP_AGENTS) {
    const parsed = JSON.parse(process.env.RMUD3_MCP_AGENTS) as AgentEntry[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("RMUD3_MCP_AGENTS must be a non-empty JSON array");
    }
    return parsed;
  }
  const token = process.env.RMUD3_MCP_TOKEN;
  if (!token) return [];
  const credentials = process.env.RMUD3_SESSION_ID
    ? { sessionId: process.env.RMUD3_SESSION_ID }
    : process.env.RMUD3_EMAIL && process.env.RMUD3_PASSWORD
      ? { email: process.env.RMUD3_EMAIL, password: process.env.RMUD3_PASSWORD }
      : undefined;
  return [{
    id: process.env.RMUD3_AGENT_ID ?? "default",
    token,
    credentials,
    saveId: process.env.RMUD3_SAVE_ID,
    allowAccountTools: process.env.RMUD3_ALLOW_ACCOUNT_TOOLS === "true",
    allowGuildKick: process.env.RMUD3_ALLOW_GUILD_KICK !== "false",
  }];
}

function loadFleet(): FleetOptions | undefined {
  const secret = process.env.RMUD3_MCP_FLEET_SECRET?.trim();
  if (!secret) return undefined;
  const maxRaw = process.env.RMUD3_MCP_MAX_AGENTS?.trim();
  return {
    secret,
    emailDomain: process.env.RMUD3_MCP_FLEET_DOMAIN?.trim() || "agents.local",
    maxAgents: maxRaw ? Number(maxRaw) : undefined,
    allowAccountTools: process.env.RMUD3_ALLOW_ACCOUNT_TOOLS === "true",
    allowGuildKick: process.env.RMUD3_ALLOW_GUILD_KICK !== "false",
  };
}

async function main() {
  const agents = loadAgents();
  const fleet = loadFleet();
  if (agents.length === 0 && !fleet) {
    throw new Error("Set RMUD3_MCP_FLEET_SECRET, RMUD3_MCP_AGENTS, or RMUD3_MCP_TOKEN");
  }
  const gameUrl = process.env.RMUD3_URL ?? "http://127.0.0.1:4000";
  const host = process.env.RMUD3_MCP_HOST ?? "127.0.0.1";
  const port = Number(process.env.RMUD3_MCP_PORT ?? "4100");
  const mcp = createHttpMcpServer({ gameUrl, agents, fleet, host, port });
  const started = await mcp.start();
  console.log(`RMUD3 MCP listening on ${started.url}`);

  const shutdown = () => {
    void mcp.stop().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch(error => {
  console.error("Failed to start RMUD3 MCP:", error);
  process.exit(1);
});
