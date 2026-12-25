import { jest } from "@jest/globals";
import { EventEmitter } from "node:events";

class FakeConnection extends EventEmitter {
  connected = true;
  timeout() { return this; }
  emitWithAck = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  disconnect() { this.connected = false; this.emit("disconnect"); }
}
const socket = new FakeConnection();
jest.unstable_mockModule("../src/transport/socketIo", () => ({ createTransport: () => socket }));
const { createClient, CommandOutcomeUnknown } = await import("../src");

test("only accepted revisions reach subscribers and disposal is independent", () => {
  const client = createClient({ autoConnect: false });
  const first = jest.fn();
  const second = jest.fn();
  const dispose = client.on("snapshot", first);
  client.on("snapshot", second);
  for (const revision of [2, 1, 2]) socket.emit("snapshot", { version: 1, revision });
  dispose();
  socket.emit("snapshot", { version: 1, revision: 3 });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  expect(client.state?.revision).toBe(3);
  client.disconnect();
  expect(client.state).toBeUndefined();
});

test("lost acknowledgments never cause automatic replay", async () => {
  socket.connected = true;
  const client = createClient({ autoConnect: false });
  socket.emitWithAck.mockRejectedValueOnce(new Error("timeout"));
  await expect(client.command("chat", "hello")).rejects.toBeInstanceOf(CommandOutcomeUnknown);
  client.disconnect();
  await expect(client.command("chat", "offline")).rejects.toThrow("disconnected");
  expect(socket.emitWithAck).toHaveBeenCalledTimes(1);
});

test("reconnect resumes the selected character and accepts a new revision sequence", async () => {
  socket.connected = true;
  socket.emitWithAck.mockReset();
  const client = createClient({ autoConnect: false });
  let revision = 9;
  socket.emitWithAck.mockImplementation(async (...args: unknown[]) => {
    if (args[0] === "setSessionId") return true;
    socket.emit("snapshot", { version: 1, revision: revision++ });
    return { success: true };
  });
  expect(await client.resume("session")).toBe(true);
  expect((await client.observe()).revision).toBe(9);
  socket.disconnect();
  revision = 1;
  socket.connected = true;
  socket.emit("connect");
  await expect(client.command("chat", "too early")).rejects.toThrow("restoring");
  await new Promise(resolve => setImmediate(resolve));
  expect(client.state?.revision).toBe(1);
  expect(socket.emitWithAck.mock.calls).toEqual([
    ["setSessionId", "session"], ["requestGameState"],
    ["setSessionId", "session"], ["requestGameState"],
  ]);
  client.disconnect();
});
