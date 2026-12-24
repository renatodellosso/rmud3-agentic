import { createGameServer } from "../../server";

// This entry point is only forked by the isolated integration suite.
if (!process.send || !process.env.MONGODB_URI?.startsWith("mongodb://127.0.0.1:") ||
    !process.env.DB_NAME?.startsWith("rmud_test_")) {
  throw new Error("A private test database and an IPC parent are required");
}

const game = createGameServer({ port: 0, dev: false, discord: false, seed: "integration" });
process.once("message", async (message) => {
  if (message !== "stop") throw new Error("Unknown test control message");
  await game.stop();
  process.disconnect();
});
game.start().then(({ port }) => process.send!({ port }));
