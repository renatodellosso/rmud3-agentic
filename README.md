# RMUD3

Use Node.js 20 and the pnpm version pinned in package.json. Run commands from the repository root.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Set MONGODB_URI and DB_NAME for persistence. Development serves Next.js on PORT (3000) and Socket.IO on SOCKET_PORT (4000). Set NEXT_PUBLIC_SOCKET_PORT to match a custom development socket port. For production run `pnpm build` followed by `pnpm start`. The production app shares one HTTP listener. The root launcher composes both packages in scripts/start.ts.

## Workspace

| Package | Owns | Tests |
| --- | --- | --- |
| packages/core | Seeded simulation, domain types, game data, storage and notification interfaces | World isolation, combat, transactions, dungeon generation |
| packages/sdk | Public protocol, JSON views, typed commands, independent clients | Snapshot ordering, subscriptions and acknowledgment handling |
| packages/server | Server lifecycle, Socket.IO, persistence, authentication, Discord and snapshot projection | Real sockets, SDK integration and persistence adapters |
| packages/web | Next.js, browser session storage, components and assets | Browser error handling and Playwright flows |

The web client imports the SDK. The SDK depends on socket.io-client and exposes a transport-free `@rmud3/sdk/protocol` entry point. The server resolves item and ability references against the current world. Command success reports the effect of an action. Use `await client.observe()` to request a fresh snapshot. Persistence is asynchronous. A missing acknowledgment leaves the outcome unknown, so the SDK never retries mutations automatically.

## Verification

- `pnpm check` builds libraries, checks types and verifies package boundaries.
- `pnpm test` builds libraries and runs all package suites. After building libraries, use `pnpm --filter @rmud3/server test` or substitute another package name.
- `pnpm exec playwright install chromium`, then `pnpm build` and `pnpm test:e2e` run the production app with a temporary MongoDB database.
- `pnpm --filter @rmud3/server start` runs the built game server without Next.js.
- `pnpm --filter @rmud3/sdk pack` builds and packs the standalone SDK.
