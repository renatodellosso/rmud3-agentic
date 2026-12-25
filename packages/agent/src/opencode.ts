import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentConfig } from "./config.js";

export function buildOpenCodeConfig(config: AgentConfig) {
  return {
    $schema: "https://opencode.ai/config.json",
    providers: {
      ollama: {
        name: "Ollama",
        package: "@ai-sdk/openai-compatible",
        settings: {
          baseURL: config.ollamaUrl,
        },
        models: {
          [config.ollamaModel]: {
            name: config.ollamaModel,
          },
        },
      },
    },
    model: `ollama/${config.ollamaModel}`,
    mcp: {
      servers: {
        rmud3: {
          type: "remote",
          url: config.mcpUrl,
          enabled: true,
          headers: {
            Authorization: `Bearer ${config.mcpToken}`,
            "X-Agent-Id": config.agentId,
          },
        },
      },
    },
    // Headless autonomous runs have no human to approve prompts.
    // Isolation is enforced at the Docker container boundary.
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
    ],
  };
}

export function writeOpenCodeConfig(config: AgentConfig) {
  mkdirSync(dirname(config.opencodeConfigPath), { recursive: true });
  writeFileSync(
    config.opencodeConfigPath,
    JSON.stringify(buildOpenCodeConfig(config), null, 2),
    { mode: 0o600 }
  );
  return config.opencodeConfigPath;
}
