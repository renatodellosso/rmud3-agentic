import { publicStatus } from "./status";
import { ledger } from "./protocol/dispatch";
import { randomUUID } from "node:crypto";
import { createGameWorld } from "./world";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import type { RequestListener } from "node:http";
import { preview } from "@rmud3/core/previews";
import dotenv from "dotenv";
import registerListeners from "./socketlisteners/registerListeners";
import { setSingleton } from "@rmud3/core/utils";
import { TypedServer, Io } from "./types/socketioserverutils";
import { startTicking } from "@rmud3/core/TickManager";
import { startDiscordBot } from "./discord/discordbot";

export interface GameServerOptions {
  web?: (dev: boolean) => Promise<{ handle: RequestListener; close(): Promise<void> }>;
  seed?: string;
  port?: number;
  socketPort?: number;
  dev?: boolean;
  discord?: boolean;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

// Next.js owns process-wide runtime resources. Headless worlds can run concurrently.
let active = false;

export function createGameServer(options: GameServerOptions = {}) {
  dotenv.config();
  const seed = options.seed || process.env.GAME_SEED || randomUUID();
  const gameIo = new Io();
  const world = createGameWorld({ seed, io: gameIo, persistence: "mongo" });
  let starting: Promise<{ port: number; socketPort: number }> | undefined;
  let stopping: Promise<void> | undefined;
  let app: Awaited<ReturnType<NonNullable<GameServerOptions["web"]>>> | undefined;
  let http: Server | undefined;
  let io: TypedServer | undefined;
  let stopTicks: (() => void) | undefined;
  let stopDiscord: (() => Promise<void>) | undefined;

  async function shutdown() {
    stopTicks?.();
    const errors: unknown[] = [];
    async function close(cleanup: () => Promise<unknown> | undefined) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }

    await close(() => stopDiscord?.());
    // Socket.IO closes its attached HTTP server, including the shared production listener.
    const web = http;
    const webClosed =
      web?.listening && web !== io?.httpServer
        ? new Promise<void>((resolve) => web.close(() => resolve()))
        : undefined;
    await close(() => io?.close());
    await webClosed;
    await close(() => app?.close());
    await close(world.close);
    active = false;
    if (errors.length) throw new AggregateError(errors, "Game server shutdown failed");
  }

  async function boot() {
    if (active) throw new Error("A game server is already running");
    active = true;
    try {
      const dev = options.dev ?? process.env.NODE_ENV !== "production";
      const discord = options.discord ?? (!!process.env.DISCORD_BOT_SECRET && (!dev || !!process.env.START_DISCORD_BOT));
      app = await options.web?.(dev);
      console.log(`> Game seed: ${seed}`);
      world.initialize();

      const webHandler: RequestListener = app?.handle ?? ((_, res) => res.end("RMUD3"));
      http = createServer((req, res) => {
        if (req.url === "/api/status" && req.method === "GET") {
          world.run(() => publicStatus(gameIo)).then(status => {
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(status));
          }).catch(error => {
            console.error("Status unavailable", error);
            res.writeHead(503).end();
          });
          return;
        }
        const tool = /^\/preview\/(layout|dungeon|quests|daily)$/.exec(req.url ?? "");
        if (!tool || req.method !== "GET") return webHandler(req, res);
        preview(tool[1]).then(data => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(data));
        }).catch(error => {
          console.error("Preview generation failed", error);
          res.writeHead(500).end();
        });
      });
      const transport = dev && app ? createServer() : http;
      io = new TypedServer(transport, {
        connectionStateRecovery: { maxDisconnectionDuration: 10000 },
      });
      setSingleton("io", io);
      registerListeners(io);
      if (discord) stopDiscord = await startDiscordBot();
      stopTicks = startTicking();
      const port = await listen(http, options.port ?? Number(process.env.PORT || 3000));
      const socketPort = transport !== http
        ? await listen(transport, options.socketPort ?? Number(process.env.SOCKET_PORT || 4000))
        : port;
      return { port, socketPort };
    } catch (error) {
      await shutdown();
      throw error;
    }
  }

  function start() {
    if (stopping) return Promise.reject(new Error("Game server has been stopped"));
    return starting ??= world.run(boot);
  }

  async function stopAfterStart() {
    if (!starting) return;
    try {
      await starting;
    } catch {
      // boot already cleaned up its resources.
      return;
    }
    await world.run(shutdown);
  }

  return {
    world, start,
    commandStats: () => world.run(() => ledger().stats),
    stop: () => stopping ??= stopAfterStart(),
  };
}

export { createGameWorld } from "./world";
