FROM node:20

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/sdk/package.json packages/sdk/
COPY packages/web/package.json packages/web/
RUN corepack enable && pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

EXPOSE 80

ENV PORT=80
ENV NODE_ENV=production

CMD ["pnpm", "start"]