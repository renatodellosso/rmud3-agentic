FROM node:20

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

EXPOSE 80

ENV PORT=80
ENV NODE_ENV=production

CMD ["pnpm", "start"]