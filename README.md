# RMUD3

Run the full local stack with Docker Compose:

```sh
docker compose up --build --scale agent=4
```

This starts MongoDB, the RMUD3 game server (with the web UI), a shared MCP server, and isolated autonomous agents powered by Docker Model Runner. Use `pnpm compose:up` to launch the same stack detached.

## Docker Compose Stack

The root `docker-compose.yml` extends `packages/agent/docker-compose.yml` and wires up four services:

| Service | Port | Description |
| --- | --- | --- |
| `mongo` | internal (`27017`) | MongoDB 8.0 with persistent `mongo_data` volume on the internal `backend` network |
| `server` | `${GAME_PORT:-3000}:80` | Production game server and Next.js web UI sharing one HTTP/Socket.IO listener |
| `mcp` | `${MCP_PORT:-4100}:4100` | Shared Streamable HTTP MCP server (`/mcp`, `/healthz`, `/sdk-credentials`) |
| `agent` | none | Scalable OpenCode-based autonomous agents with isolated `/workspace` volumes and `@rmud3/sdk` |

Once healthy:

- Web UI: `http://localhost:3000`
- Live status page (messages, players, guilds, chat): `http://localhost:3000/status` (backed by `GET /api/status`)
- MCP endpoint: `http://localhost:4100/mcp`

> **Note:** Agents on the `game` network can reach `server:80` directly to run `@rmud3/sdk` bot scripts. Disable or restrict `/preview/*` on the server before running untrusted evaluations.

### Common Options

| Variable | Default | Purpose |
| --- | --- | --- |
| `GAME_PORT` | `3000` | Host port mapped to the game server |
| `MCP_PORT` | `4100` | Host port mapped to the MCP server |
| `DB_NAME` | `rmud3` | MongoDB database name |
| `GAME_SEED` | random UUID | Optional deterministic world seed |
| `LLM_MODEL` | `ai/gemma4:12b-qat` | Docker Model Runner model used by agents |
| `RMUD3_MCP_MAX_AGENTS` | `50` | Maximum concurrent fleet agents on the MCP server |
| `AGENT_GOAL` | built-in autonomous goal | Prompt goal passed to each agent |
| `STARTUP_JITTER_MS` | `30000` | Max random delay before each agent starts |
| `RUN_TIMEOUT_MS` | `1200000` | Per-turn timeout for agent runs (ms) |
| `TURN_PAUSE_MS` | `5000` | Pause between agent turns (ms) |
| `CONTINUE_EVERY` | `2` | Frequency of continued agent sessions |

`models.llm` configures Docker Model Runner with `--parallel 4` and a `131072` token context size, which the agent OpenCode config splits into `32768`-token slots.

### Other Docker Workflows

- **Agents against an existing server:**

  ```sh
  RMUD3_URL=http://host.docker.internal:3000 \
    docker compose -f packages/agent/docker-compose.yml up --build --scale agent=5
  ```

- **Standalone game server image:**

  ```sh
  docker build -t rmud3 .
  docker run -p 80:80 -e MONGODB_URI=... -e DB_NAME=rmud3 rmud3
  ```

  (Shortcuts: `pnpm docker:build` and `pnpm docker:run`.)

## Workspace

| Package | Owns | Tests |
| --- | --- | --- |
| `packages/core` | Seeded simulation, domain types, game data, storage and notification interfaces | World isolation, combat, transactions, dungeon generation |
| `packages/sdk` | Public protocol, JSON views, typed commands, independent clients | Snapshot ordering, subscriptions and acknowledgment handling |
| `packages/server` | Server lifecycle, Socket.IO, persistence, authentication, Discord, snapshot projection, `/api/status` and `/preview/*` routes | Real sockets, SDK integration and persistence adapters |
| `packages/web` | Next.js UI (including `/status`), browser session storage, components and assets | Browser error handling |
| `packages/mcp` | Streamable HTTP and stdio MCP server wrapping `@rmud3/sdk` | MCP tool, resource, HTTP fleet and session handling |
| `packages/agent` | Headless autonomous agent supervisor driving OpenCode CLI with MCP and `@rmud3/sdk` | Config, OpenCode setup and supervisor loop |

Package boundaries are enforced by `scripts/check-boundaries.mjs`: `core` and `sdk` have no internal dependencies; `mcp`, `agent`, and `web` depend only on `sdk`; `server` depends on `core` and `sdk`. The standalone `packages/mcp/Dockerfile` and `packages/agent/Dockerfile` images copy only `@rmud3/sdk` plus their own package.

### Protocol & Agent Notes

- The SDK depends on `socket.io-client` and exposes a transport-free `@rmud3/sdk/protocol` entry point.
- The server resolves item and ability references against the current world. Command success reports the effect of an action. Use `await client.observe()` to request a fresh snapshot. Persistence is asynchronous. A missing acknowledgment leaves the outcome unknown, so the SDK never retries mutations automatically.
- In fleet mode (when neither `RMUD3_MCP_AGENTS` nor `RMUD3_MCP_TOKEN` is set), the HTTP MCP server requires no local secrets: each agent sends `X-Agent-Id` (defaulting to its container hostname) and gets an auto-provisioned account with deterministic credentials so replicas keep their accounts across MCP restarts. Set `RMUD3_MCP_AGENTS` (JSON array) or `RMUD3_MCP_TOKEN` for explicit token-authenticated agents.

## Local Development & Verification

CI and local package checks use Node.js 20 and the pnpm version pinned in `package.json`:

```sh
corepack enable
pnpm install --frozen-lockfile
```

- `pnpm check` builds libraries, runs type checks, and verifies package boundaries.
- `pnpm test` builds libraries and runs all package suites. After building libraries, target one package with `pnpm --filter @rmud3/<package> test` (`core`, `sdk`, `server`, `web`, `mcp`, `agent`).
- `pnpm exec playwright install chromium`, then `pnpm build` and `pnpm test:e2e`, runs end-to-end tests against the production app with a temporary MongoDB database.
- `pnpm dev` runs the app locally (serving Next.js on `PORT`, default `3000`, and Socket.IO on `SOCKET_PORT`, default `4000`; set `NEXT_PUBLIC_SOCKET_PORT` to match a custom socket port, plus `MONGODB_URI` and `DB_NAME` for persistence). `pnpm build` followed by `pnpm start` runs the shared production listener via `scripts/start.ts`.
- `pnpm --filter @rmud3/server start` runs the built game server without Next.js.
- `pnpm --filter @rmud3/mcp start` (HTTP) or `pnpm --filter @rmud3/mcp start:stdio` (stdio) runs the standalone MCP server.
- `pnpm --filter @rmud3/sdk pack` builds and packs the standalone SDK.
