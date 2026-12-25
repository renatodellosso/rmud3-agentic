/** @jest-environment node */
import { createGameWorld } from "../src/world";
import { ObjectId } from "bson";
import { DisabledIo, getIo } from "@rmud3/core/ClientFriendlyIo";
import { gameRandom } from "@rmud3/core/gameRandom";
import { scheduleGameTimeout } from "@rmud3/core/gameTimers";
import getLocations from "@rmud3/core/locations";
import getPlayerManager from "@rmud3/core/PlayerManager";
import getSessionManager from "../src/SessionManager";
import getCollectionManager from "../src/getCollectionManager";
import { getWorldDb } from "../src/getMongoClient";
import CollectionId from "../src/types/CollectionId";
import { getSingleton, setSingleton } from "@rmud3/core/utils";
import type { Dungeon } from "@rmud3/core/dungeongeneration/types";

test("concurrent worlds isolate rooms, sessions, persistence and random rolls", async () => {
  const io = new DisabledIo();
  const a = createGameWorld({ seed: "shared", io });
  const b = createGameWorld({ seed: "shared" });
  try {
    a.initialize();
    b.initialize();
    const first = a.run(getLocations);
    const second = b.run(getLocations);
    expect(first).not.toBe(second);
    expect(first.docks).not.toBe(second.docks);
    expect(first.docks.exits).not.toBe(second.docks.exits);
    expect(first.docks.entities.values().next().value).not.toBe(
      second.docks.entities.values().next().value
    );
    expect(a.run(getPlayerManager)).not.toBe(b.run(getPlayerManager));
    expect(a.run(getIo)).toBe(io);
    expect(b.run(getIo)).not.toBe(io);

    const accountId = new ObjectId();
    await Promise.all([
      a.run(async () => {
        first.docks.exits.clear();
        first.docks.entities.clear();
        setSingleton("minutesTillDungeonRegeneration", 0);
        const session = getSessionManager().createSession(accountId);
        const db = await getWorldDb();
        expect(db).toBeUndefined();
        const accounts = getCollectionManager(db).getCollection(CollectionId.Accounts);
        await accounts.upsert({
          _id: accountId,
          email: "world@example.com",
          username: "world",
          password: "fixture",
          discordLinkCode: "fixture",
          createdAt: new Date(),
          playerProgresses: [],
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(getLocations()).toBe(first);
        expect(getSingleton("minutesTillDungeonRegeneration")).toBe(0);
        expect(getSessionManager().getSession(session._id)).toBe(session);
        expect((await accounts.get(accountId))?.username).toBe("world");
        expect(b.run(getSessionManager).getSession(session._id)).toBeUndefined();
        expect(getLocations()).toBe(first);
      }),
      b.run(async () => {
        await Promise.resolve();
        expect(getLocations()).toBe(second);
        expect(second.docks.exits.has("town-square")).toBe(true);
        expect(second.docks.entities.size).toBeGreaterThan(0);
        expect(getSingleton("minutesTillDungeonRegeneration")).toBeUndefined();
        const db = await getWorldDb();
        expect(db).toBeUndefined();
        const accounts = getCollectionManager(db).getCollection(CollectionId.Accounts);
        expect(await accounts.get(accountId)).toBeNull();
      }),
    ]);

    expect(a.run(gameRandom)).toBe(b.run(gameRandom));
    a.run(() => {
      gameRandom();
      gameRandom();
    });
    expect(b.run(gameRandom)).not.toBe(a.run(gameRandom));
    const dungeonA = a.run(() => getSingleton<Dungeon>("dungeon")!);
    const dungeonB = b.run(() => getSingleton<Dungeon>("dungeon")!);
    expect(dungeonA).not.toBe(dungeonB);
    const entrance = second["dungeon-entrance"];
    const exits = Array.from(entrance.exits).filter((exit) => exit.startsWith("dungeon-"));
    expect(exits).toHaveLength(1);
    expect(second[exits[0]].exits.has(entrance.id)).toBe(true);
    await a.close();
    expect(b.run(getLocations)).toBe(second);
    expect(second.docks.entities.size).toBeGreaterThan(0);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test("closing a world cancels only its own timers", async () => {
  const a = createGameWorld();
  const b = createGameWorld();
  const fired: string[] = [];
  try {
    a.run(() => scheduleGameTimeout(() => fired.push("a"), 0));
    const done = b.run(() => new Promise<void>((resolve) => {
      scheduleGameTimeout(() => {
        fired.push("b");
        expect(getLocations()).toBe(b.run(getLocations));
        resolve();
      }, 0);
    }));
    await a.close();
    await done;
    expect(fired).toEqual(["b"]);
    expect(() => a.run(getLocations)).toThrow("closed");
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test("a session expires at its deadline even without a client request", async () => {
  const world = createGameWorld({ startTime: 0, seed: "sessions" });
  try {
    const manager = world.run(getSessionManager);
    const session = world.run(() => manager.createSession(new ObjectId()));
    world.advance(24 * 60 * 60 * 1000 - 1);
    expect(world.run(() => manager.getSession(session._id))).toBe(session);
    world.advance(1);
    expect(world.run(() => manager.getSession(session._id))).toBeUndefined();
    expect(manager.deleteSession(session._id)).toBe(false);
  } finally {
    await world.close();
  }
});

test("closing the world waits for in-flight state reads before releasing services", async () => {
  const { trackUpdate } = await import("@rmud3/core/worldState");
  const game = createGameWorld({ seed: "in-flight" });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const manager = game.run(getPlayerManager);
  const update = game.run(() => trackUpdate(blocked.then(() => getPlayerManager())));
  const shutdown = game.close();
  await new Promise<void>(resolve => setImmediate(resolve));
  release();
  await expect(update).resolves.toBe(manager);
  await shutdown;
});
