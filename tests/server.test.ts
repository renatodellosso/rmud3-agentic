/** @jest-environment node */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { io } from "socket.io-client";
import { ObjectId } from "bson";
import getSessionManager from "../lib/SessionManager";
import { gameRandom } from "../lib/gameRandom";
import { createGameServer } from "../server";

// The production request handler needs a build, including in the separate CI test job.
beforeAll(async () => {
  if (!existsSync(".next/BUILD_ID")) {
    const cli = createRequire(import.meta.url).resolve("next/dist/bin/next");
    await promisify(execFile)(process.execPath, [cli, "build"], {
      env: { ...process.env, NODE_ENV: "production" },
    });
  }
}, 120000);

test("failed startup releases the world and a stopped port can be reused", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, resolve);
  });
  const port = (blocker.address() as AddressInfo).port;
  const options = { port, dev: false, discord: false, seed: "restart" };
  try {
    await assert.rejects(createGameServer(options).start(), { code: "EADDRINUSE" });
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }

  let initialRolls: number[] | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const game = createGameServer(options);
    try {
      const ready = game.start();
      assert.equal(game.start(), ready);
      assert.deepEqual(await ready, { port, socketPort: port });
      const rolls = game.world.run(() => Array.from({ length: 5 }, gameRandom));
      initialRolls ??= rolls;
      assert.deepEqual(rolls, initialRolls);
      const url = `http://localhost:${port}`;
      const response = await fetch(url + "/");
      assert.ok(response.ok);
      await response.text();
      const socket = io(url, { reconnection: false, transports: ["websocket"] });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once("connect_error", reject);
          socket.once("hello", resolve);
          socket.emit("hello");
        });
        const session = game.world.run(() =>
          getSessionManager().createSession(new ObjectId())
        );
        const resumed = await socket.timeout(2000).emitWithAck(
          "setSessionId", session._id.toString()
        );
        assert.equal(resumed, true);
        const disconnected = new Promise<void>((resolve) => socket.once("disconnect", () => resolve()));
        await Promise.all([game.stop(), game.stop()]);
        await disconnected;
      } finally {
        socket.close();
      }
    } finally {
      await game.stop();
    }
  }
}, 15000);
