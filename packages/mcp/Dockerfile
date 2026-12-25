# Standalone @rmud3/mcp image: contains ONLY @rmud3/mcp and @rmud3/sdk.
# Never copy packages/core, packages/data, packages/server, or packages/web.
FROM node:20-slim AS builder

WORKDIR /build
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/sdk/package.json packages/sdk/tsconfig.json packages/sdk/
COPY packages/mcp/package.json packages/mcp/tsconfig.json packages/mcp/
RUN pnpm install --frozen-lockfile --filter @rmud3/sdk --filter @rmud3/mcp

COPY packages/sdk/src packages/sdk/src
COPY packages/mcp/src packages/mcp/src

RUN pnpm --filter @rmud3/sdk build && pnpm --filter @rmud3/mcp build
RUN node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));delete p.dependencies;fs.writeFileSync("package.json",JSON.stringify(p,null,2));' \
  && pnpm --filter @rmud3/mcp deploy --legacy --prod /opt/mcp

FROM node:20-slim

COPY --from=builder /opt/mcp /opt/mcp
WORKDIR /opt/mcp

ENV NODE_ENV=production
ENV RMUD3_MCP_HOST=0.0.0.0
ENV RMUD3_MCP_PORT=4100

EXPOSE 4100

CMD ["node", "dist/main.js"]
