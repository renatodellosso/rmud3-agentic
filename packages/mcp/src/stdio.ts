import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GameHost, type AgentCredentials } from "./host.js";
import { createMcpServer } from "./server.js";

async function main() {
  const url = process.env.RMUD3_URL ?? "http://127.0.0.1:4000";
  const credentials: AgentCredentials | undefined = process.env.RMUD3_SESSION_ID
    ? { sessionId: process.env.RMUD3_SESSION_ID }
    : process.env.RMUD3_EMAIL && process.env.RMUD3_PASSWORD
      ? { email: process.env.RMUD3_EMAIL, password: process.env.RMUD3_PASSWORD }
      : undefined;
  const host = new GameHost({
    url,
    credentials,
    saveId: process.env.RMUD3_SAVE_ID,
    allowAccountTools: process.env.RMUD3_ALLOW_ACCOUNT_TOOLS === "true",
    allowGuildKick: process.env.RMUD3_ALLOW_GUILD_KICK !== "false",
  });
  const server = createMcpServer(host);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = () => {
    host.dispose();
    void server.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch(error => {
  console.error("Failed to start RMUD3 stdio MCP:", error);
  process.exit(1);
});
