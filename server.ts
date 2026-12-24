import { randomUUID } from "node:crypto";
import { setGameSeed } from "lib/gameRandom";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import next from "next";
import dotenv from "dotenv";
import registerListeners from "lib/socketlisteners/registerListeners";
import { drainPlayerSaves, getSingleton, setSingleton } from "lib/utils";
import { TypedServer } from "./lib/types/socketioserverutils";
import { setupLocations } from "lib/startup";
import { startTicking } from "lib/TickManager";
import { startDiscordBot } from "lib/discord/discordbot";
import { generateDailyQuests } from "lib/questutils";
import { clearGameTimeouts } from "lib/gameTimers";
import { closeMongoClient } from "lib/getMongoClient";
import { CollectionManager } from "lib/getCollectionManager";
import locations from "lib/locations";

interface GameServerOptions {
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

// The world and gameplay managers are still shared across the process.
let active = false;

export function createGameServer(options: GameServerOptions = {}) {
  let starting: Promise<{ port: number; socketPort: number }> | undefined;
  let stopping: Promise<void> | undefined;
  let app: ReturnType<typeof next> | undefined;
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
    clearGameTimeouts();
    await close(drainPlayerSaves);
    getSingleton<CollectionManager>("collectionManager")?.close();
    await close(closeMongoClient);
    for (const key of Object.keys(locations)) Reflect.deleteProperty(locations, key);
    for (const key of [
      "io", "dungeon", "sessionManager", "playerManager", "collectionManager",
      "socketsByPlayerInstanceIds", "dailyQuests", "minutesTillDungeonRegeneration",
    ] as const) {
      setSingleton(key, undefined);
    }
    setGameSeed(undefined);
    active = false;
    if (errors.length) throw new AggregateError(errors, "Game server shutdown failed");
  }

  async function boot() {
    if (active) throw new Error("A game server is already running");
    active = true;
    try {
      dotenv.config();
      const dev = options.dev ?? process.env.NODE_ENV !== "production";
      const discord = options.discord ?? (!dev || !!process.env.START_DISCORD_BOT);
      app = next({ dev, turbopack: dev });
      await app.prepare();
      const handle = app.getRequestHandler();
      const seed = options.seed ?? process.env.GAME_SEED ?? randomUUID();
      setGameSeed(seed);
      console.log(`> Game seed: ${seed}`);
      setupLocations();
      generateDailyQuests();

      http = createServer((req, res) => handle(req, res));
      const transport = dev ? createServer() : http;
      io = new TypedServer(transport, {
        connectionStateRecovery: { maxDisconnectionDuration: 10000 },
      });
      setSingleton("io", io);
      registerListeners(io);
      if (discord) stopDiscord = await startDiscordBot();
      stopTicks = startTicking();
      const port = await listen(http, options.port ?? Number(process.env.PORT || 3000));
      const socketPort = dev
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
    return starting ??= boot();
  }

  async function stopAfterStart() {
    if (!starting) return;
    try {
      await starting;
    } catch {
      // boot already cleaned up its resources.
      return;
    }
    await shutdown();
  }

  return { start, stop: () => stopping ??= stopAfterStart() };
}

if (require.main === module) {
  const server = createGameServer();
  const reportError = (error: unknown) => {
    console.error(error);
    process.exit(1);
  };
  const shutdown = () => {
    // Next development watchers can keep the CLI alive after app.close().
    server.stop().then(() => process.exit(0), reportError);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.start().then(({ port, socketPort }) => {
    console.log(`> Next.js listening on ${port}, Socket.IO on ${socketPort}`);
  }).catch(reportError);
}
