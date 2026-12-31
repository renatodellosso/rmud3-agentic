import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentConfig } from "./config.js";

export function buildOpenCodeConfig(config: AgentConfig) {
  return {
    $schema: "https://opencode.ai/config.json",
    provider: {
      ollama: {
        name: "Ollama",
        npm: "@ai-sdk/openai-compatible",
        options: {
          baseURL: config.ollamaUrl,
        },
        models: {
          [config.ollamaModel]: {
            name: config.ollamaModel,
            // Compose splits 131072 tokens across four parallel slots.
            limit: { context: 32768, output: 4096 },
          },
        },
      },
    },
    model: `ollama/${config.ollamaModel}`,
    compaction: { auto: true, reserved: 8192 },
    mcp: {
      rmud3: {
        type: "remote",
        url: config.mcpUrl,
        enabled: true,
        headers: {
          "X-Agent-Id": config.agentId,
          ...(config.mcpToken ? { Authorization: `Bearer ${config.mcpToken}` } : {}),
        },
      },
    },
    // Headless autonomous runs have no human to approve prompts.
    // Isolation is enforced at the Docker container boundary.
    permission: {
      "*": "allow",
    },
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
