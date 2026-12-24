// Run after pnpm build with NODE_ENV=production node --import tsx --test tests/server.lifecycle.ts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { test } from "node:test";
import { io } from "socket.io-client";
import { gameRandom } from "../lib/gameRandom";
import { createGameServer } from "../server";

test("failed startup releases the world and a stopped port can be reused", { timeout: 15000 }, async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, resolve));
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
      const rolls = Array.from({ length: 5 }, gameRandom);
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
});
