# Isolated agent runtime image: contains ONLY @rmud3/agent and @rmud3/sdk.
# Never copy packages/core, packages/data, packages/server, packages/web, or packages/mcp.
FROM node:20-slim AS builder

WORKDIR /build
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/sdk/package.json packages/sdk/tsconfig.json packages/sdk/
COPY packages/agent/package.json packages/agent/tsconfig.json packages/agent/
RUN pnpm install --frozen-lockfile --filter @rmud3/sdk --filter @rmud3/agent

COPY packages/sdk/src packages/sdk/src
COPY packages/agent/src packages/agent/src
COPY packages/agent/prompt.md packages/agent/prompt.md

RUN pnpm --filter @rmud3/sdk build && pnpm --filter @rmud3/agent build
RUN node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));delete p.dependencies;fs.writeFileSync("package.json",JSON.stringify(p,null,2));' \
  && pnpm --filter @rmud3/agent deploy --legacy --prod /opt/agent \
  && pnpm --filter @rmud3/sdk deploy --legacy --prod /opt/sdk

FROM node:20-slim

# Install OpenCode CLI for autonomous headless turns.
RUN npm install -g opencode-ai

COPY --from=builder /opt/agent /opt/agent
COPY --from=builder /opt/sdk /workspace-seed/node_modules/@rmud3/sdk

# Seed /workspace with @rmud3/sdk available to agent-written Node bots.
RUN mkdir -p /workspace/node_modules/@rmud3 /tmp/rmud3-agent \
  && cp -r /workspace-seed/node_modules/@rmud3/sdk /workspace/node_modules/@rmud3/sdk \
  && printf '{"name":"agent-workspace","private":true,"type":"module"}\n' > /workspace/package.json \
  && rm -rf /workspace-seed

WORKDIR /workspace

ENV AGENT_WORKSPACE=/workspace
ENV AGENT_PROMPT_FILE=/opt/agent/prompt.md
ENV OPENCODE_CONFIG_PATH=/tmp/rmud3-agent/opencode.json
ENV OLLAMA_URL=http://ollama:11434
ENV OLLAMA_MODEL=qwen3:8b
ENV STARTUP_JITTER_MS=30000
ENV RUN_TIMEOUT_MS=600000
ENV TURN_PAUSE_MS=5000

CMD ["node", "/opt/agent/dist/main.js"]
