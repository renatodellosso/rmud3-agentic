FROM node:20

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/sdk/package.json packages/sdk/
COPY packages/web/package.json packages/web/
COPY packages/mcp/package.json packages/mcp/
COPY packages/agent/package.json packages/agent/
RUN corepack enable && pnpm install --frozen-lockfile

COPY . .

RUN pnpm --filter @rmud3/core --filter @rmud3/sdk --filter @rmud3/server --filter @rmud3/web run build

EXPOSE 80

ENV PORT=80
ENV NODE_ENV=production

CMD ["pnpm", "start"]