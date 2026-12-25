import { test as base, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { MongoMemoryServer } from "mongodb-memory-server-core";

async function start(uri: string, db: string) {
  const child = fork("tests/e2e/server.ts", [], {
    execArgv: ["--import", "tsx"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      MONGODB_URI: uri, DB_NAME: db, DISCORD_BOT_SECRET: "",
    },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  try {
    const [ready] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(20000) }),
      exited.then(([code]) => { throw new Error("Server exited during startup: " + code); }),
    ]);
    return {
      url: "http://127.0.0.1:" + ready.port,
      async crash() {
        child.kill("SIGKILL");
        assert.deepEqual(await exited, [null, "SIGKILL"]);
      },
      async stop() {
        if (child.connected) child.send("stop");
        const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
        try {
          assert.deepEqual(await exited, [0, null]);
        } finally {
          clearTimeout(timer);
        }
      },
    };
  } catch (error) {
    child.kill("SIGKILL");
    await exited;
    throw error;
  }
}

type App = {
  url: string;
  uri: string;
  dbName: string;
  restart: (mode?: "crash") => Promise<void>;
};

export const test = base.extend<{ game: App }>({
  game: async ({}, use) => {
    // Always start an isolated mongod. Do not reuse the developer's application URI.
    const dbName = "rmud_test_" + randomUUID();
    const mongo = await MongoMemoryServer.create({
      binary: { version: "8.0.12" },
      instance: { ip: "127.0.0.1", dbName },
    });
    const uri = mongo.getUri();
    let server: Awaited<ReturnType<typeof start>> | undefined;
    try {
      server = await start(uri, dbName);
      await use({
        get url() {
          return server!.url;
        },
        uri,
        dbName,
        async restart(mode) {
          if (mode === "crash") await server!.crash();
          else await server!.stop();
          server = undefined;
          server = await start(uri, dbName);
        },
      });
    } finally {
      try {
        await server?.stop();
      } finally {
        await mongo.stop();
      }
    }
  },
});

export { expect };
