import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GameHost } from "./host.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools.js";

export function createMcpServer(host: GameHost) {
  const server = new McpServer({
    name: "rmud3-mcp",
    version: "0.1.0",
  });
  registerTools(server, host);
  registerResources(server, host);
  return server;
}
