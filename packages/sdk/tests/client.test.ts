import { jest } from "@jest/globals";
import { EventEmitter } from "node:events";

class FakeConnection extends EventEmitter {
  connected = true;
  sendBuffer: Array<{ data?: unknown[] }> = [];
  timeout() { return this; }
  emitWithAck = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  disconnect() { this.connected = false; this.emit("disconnect"); }
}
const socket = new FakeConnection();
jest.unstable_mockModule("../src/transport/socketIo", () => ({ createTransport: () => socket }));
const { createClient, CommandOutcomeUnknown, CommandControl } = await import("../src");

test("only accepted revisions reach subscribers and disposal is independent", () => {
  const client = createClient({ autoConnect: false });
  const first = jest.fn();
  const second = jest.fn();
  const dispose = client.on("snapshot", first);
  client.on("snapshot", second);
  for (const revision of [2, 1, 2]) socket.emit("snapshot", { version: 2, revision });
  dispose();
  socket.emit("snapshot", { version: 2, revision: 3 });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  expect(client.state?.revision).toBe(3);
  client.disconnect();
  expect(client.state).toBeUndefined();
});

test("lost acknowledgments never cause automatic replay", async () => {
  socket.connected = true;
  const client = createClient({ autoConnect: false });
  socket.emit("snapshot", { version: 2, revision: 1, issuedAt: Date.now(), location: { id: "docks" } });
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
    socket.emit("snapshot", { version: 2, revision: revision++ });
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

test("manual override drains one action, invalidates controller turns and observes before applying", async () => {
  socket.connected = true;
  socket.emitWithAck.mockReset();
  let revision = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const commands: string[] = [];
  socket.emitWithAck.mockImplementation(async (event, packet: unknown) => {
    if (event === "requestGameState") {
      socket.emit("snapshot", { version: 2, revision: ++revision, guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
    } else {
      const { intent } = packet as import("../src").PreparedCommand;
      commands.push(intent.event);
      if (intent.event === "quickLoot") await pending;
    }
    return { success: true };
  });
  const client = createClient({ autoConnect: false });
  try {
    const control = new CommandControl(client);
    const { state: activeState, act: active } = await control.controllerTurn();
    expect(activeState.revision).toBe(1);
    const taking = active("quickLoot");
    const { act: next } = await control.controllerTurn();
    const manual = control.override("move", "town-square");
    await expect(next("move", "elsewhere")).rejects.toThrow("superseded");
    await expect(control.controllerTurn()).rejects.toThrow("Manual control");
    expect(commands).toEqual(["quickLoot"]);
    await client.command("chat", "thinking");
    release();
    await taking;
    await expect(manual).resolves.toEqual({ success: true });
    expect(commands).toEqual(["quickLoot", "chat", "move"]);
    expect(socket.emitWithAck.mock.calls.at(-1)![1]).toMatchObject({ observedRevision: 3 });
    const { act: resumed } = await control.controllerTurn();
    await resumed("quickLoot");
    await expect(resumed("quickLoot")).rejects.toThrow("superseded");
    control.dispose();
  } finally {
    release();
    client.disconnect();
  }
});

test("uncertain control is blocked until a terminal receipt and a fresh observation", async () => {
  socket.connected = true;
  socket.emitWithAck.mockReset();
  const client = createClient({ autoConnect: false });
  const control = new CommandControl(client);
  let revision = 0;
  socket.emitWithAck.mockImplementation(async event => {
    if (event === "requestGameState") {
      socket.emit("snapshot", { version: 2, revision: ++revision, worldRunId: "run-1", guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
      return { success: true };
    }
    throw new Error("lost");
  });
  try {
    const { act } = await control.controllerTurn();
    await expect(act("move", "town-square")).rejects.toBeInstanceOf(CommandOutcomeUnknown);
    socket.emitWithAck.mockResolvedValueOnce({ status: "pending" });
    expect(await control.reconcile()).toEqual({ status: "pending" });
    await expect(control.override("move", "town-square")).rejects.toThrow("unresolved");
    socket.emitWithAck.mockResolvedValueOnce({ status: "applied", result: { success: true } });
    expect(await control.reconcile()).toMatchObject({ status: "applied" });
    expect(revision).toBe(2);
    expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "execute")).toHaveLength(1);
    control.dispose();
  } finally {
    client.disconnect();
  }
});

test("unknown receipt clears on worldRunId change or explicit acceptUnknown", async () => {
  socket.connected = true;
  socket.emitWithAck.mockReset();
  const client = createClient({ autoConnect: false });
  const control = new CommandControl(client);
  let revision = 0;
  let worldRunId = "run-1";
  socket.emitWithAck.mockImplementation(async event => {
    if (event === "requestGameState") {
      socket.emit("snapshot", { version: 2, revision: ++revision, worldRunId, guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
      return { success: true };
    }
    if (event === "receipt") return { status: "unknown" };
    throw new Error("lost");
  });
  try {
    const { act } = await control.controllerTurn();
    await expect(act("move", "town-square")).rejects.toBeInstanceOf(CommandOutcomeUnknown);
    expect(await control.reconcile()).toEqual({ status: "unknown" });
    await expect(control.override("move", "town-square")).rejects.toThrow("unresolved");

    expect(await control.reconcile({ acceptUnknown: true })).toEqual({ status: "unknown" });
    socket.emitWithAck.mockImplementation(async event => {
      if (event === "requestGameState") {
        socket.emit("snapshot", { version: 2, revision: ++revision, worldRunId, guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
        return { success: true };
      }
      if (event === "receipt") return { status: "unknown" };
      throw new Error("lost again");
    });
    const next = await control.controllerTurn();
    await expect(next.act("move", "town-square")).rejects.toBeInstanceOf(CommandOutcomeUnknown);
    worldRunId = "run-2";
    expect(await control.reconcile()).toEqual({ status: "unknown" });
    socket.emitWithAck.mockImplementation(async event => {
      if (event === "requestGameState") {
        socket.emit("snapshot", { version: 2, revision: ++revision, worldRunId, guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
      }
      return { success: true };
    });
    await expect(control.override("move", "town-square")).resolves.toEqual({ success: true });
    control.dispose();
  } finally {
    client.disconnect();
  }
});

test("disconnect and abort invalidate controller turns", async () => {
  socket.connected = true;
  socket.emitWithAck.mockReset();
  const client = createClient({ autoConnect: false });
  const control = new CommandControl(client);
  let revision = 0;
  socket.emitWithAck.mockImplementation(async event => {
    if (event === "requestGameState") {
      socket.emit("snapshot", { version: 2, revision: ++revision, worldRunId: "run-1", guards: { loot: "container" }, issuedAt: Date.now(), location: { id: "docks" } });
    }
    return { success: true };
  });
  try {
    const abort = new AbortController();
    const { act } = await control.controllerTurn(abort.signal);
    abort.abort(new Error("cancelled"));
    await expect(act("move", "town-square")).rejects.toThrow("cancelled");
    expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "execute")).toHaveLength(0);

    const { act: beforeDrop } = await control.controllerTurn();
    socket.emit("disconnect");
    await expect(beforeDrop("move", "town-square")).rejects.toThrow("superseded");
    control.dispose();
  } finally {
    client.disconnect();
  }
});

test("disconnect drops buffered execute packets without dropping other events", () => {
  socket.connected = true;
  socket.sendBuffer = [
    { data: ["execute", { commandId: "1" }] },
    { data: ["ping"] },
    { data: ["execute", { commandId: "2" }] },
  ];
  const client = createClient({ autoConnect: false });
  socket.disconnect();
  expect(socket.sendBuffer).toEqual([{ data: ["ping"] }]);
  client.disconnect();
});
