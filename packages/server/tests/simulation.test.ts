/** @jest-environment node */
import { jest } from "@jest/globals";
import { createGameWorld } from "../src/world";
import { DisabledIo } from "@rmud3/core/ClientFriendlyIo";
import getLocations from "@rmud3/core/locations";
import { gameNow, scheduleGameTimeout } from "@rmud3/core/gameTimers";
import { startTicking } from "@rmud3/core/TickManager";
import { tick } from "@rmud3/core/simulation";
import { getSingleton } from "@rmud3/core/utils";
import { EntityInstance } from "@rmud3/core/types/entity";
import { Location } from "@rmud3/core/types/Location";
import Difficulty from "@rmud3/core/types/Difficulty";
import { getDefaultPlayerAndProgress } from "@rmud3/core/types/entities/player";
import getPlayerManager from "@rmud3/core/PlayerManager";
import { scheduleDisconnectedPlayerRemoval } from "../src/socketlisteners/registerSaveListeners";
import { activateAbilityOnTick } from "@rmud3/core/entityutils";

const startTime = Date.parse("2026-12-24T12:00:00Z");
const minute = 60_000;

test("one simulation step snapshots nearby entities before they move", async () => {
  const world = createGameWorld({ startTime });
  try {
    world.run(() => {
      const rooms = getLocations();
      for (const id of ["docks", "town-square", "bank", "tavern"] as const) {
        rooms[id] = new Location();
        rooms[id].id = id;
      }
      rooms["town-square"].exits.add("docks");
      const player = new EntityInstance("player", "docks");
      const neighbor = new EntityInstance("signPost", "town-square");
      const distant = new EntityInstance("signPost", "bank");
      rooms.docks.entities.add(player);
      rooms["town-square"].entities.add(neighbor);
      rooms.bank.entities.add(distant);
      const deltas: number[] = [];
      player.tick = (dt) => {
        deltas.push(dt);
        rooms["town-square"].entities.delete(neighbor);
        rooms.bank.entities.add(neighbor);
      };
      neighbor.tick = (dt) => deltas.push(dt);
      distant.tick = () => deltas.push(-1);
      expect(tick(0.25)).toBe(2);
      expect(deltas).toEqual([0.25, 0.25]);
      expect(tick(0.5)).toBe(1);
      expect(deltas).toEqual([0.25, 0.25, 0.5]);
    });
  } finally {
    await world.close();
  }
});

test("manual time drives ticks, cooldowns, effect expiration and respawn", async () => {
  const world = createGameWorld({ seed: "timing", startTime });
  try {
    world.initialize();
    const player = world.run(() => {
      const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
      getLocations().docks.enter(instance);
      instance.canActAt = new Date(startTime + 1000);
      instance.addStatusEffect({ id: "stunned", strength: 1, duration: 1 });
      return instance;
    });
    const choose = jest.fn(() => undefined);
    const attempt = () => world.run(() => activateAbilityOnTick(player, 1, choose, false));
    world.advance(999);
    attempt();
    expect(choose).not.toHaveBeenCalled();
    expect(player.statusEffects).toHaveLength(1);
    world.advance(1);
    attempt();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(player.statusEffects).toHaveLength(0);
    world.run(() => {
      player.health = 0;
      player.die();
    });
    const docks = world.run(getLocations).docks;
    world.advance(1249);
    expect(docks.entities.has(player)).toBe(false);
    world.advance(1);
    expect(docks.entities.has(player)).toBe(true);
    expect(player.health).toBeGreaterThan(0);
    expect(world.run(gameNow)).toBe(startTime + 2250);
  } finally {
    await world.close();
  }
});

test("15-second disconnect grace respects reconnects and stays world-local", async () => {
  const world = createGameWorld({ startTime });
  const other = createGameWorld({ startTime });
  try {
    world.initialize();
    const { instance } = world.run(() => getDefaultPlayerAndProgress(Difficulty.Normal));
    const room = world.run(getLocations).docks;
    world.run(() => {
      room.enter(instance);
      scheduleDisconnectedPlayerRemoval(instance);
    });
    world.advance(14999);
    expect(room.entities.has(instance)).toBe(true);
    const online = world.run(getPlayerManager).isOnline;
    online.set(instance._id.toString(), true);
    world.advance(1);
    expect(room.entities.has(instance)).toBe(true);
    online.set(instance._id.toString(), false);
    world.run(() => scheduleDisconnectedPlayerRemoval(instance));
    world.advance(15000);
    expect(room.entities.has(instance)).toBe(false);
    expect(other.run(gameNow)).toBe(startTime);
  } finally {
    await Promise.all([world.close(), other.close()]);
  }
});

test("manual time orders chained callbacks and preserves partial seconds", async () => {
  const world = createGameWorld({ startTime });
  const events: number[] = [];
  try {
    world.initialize();
    world.run(() => {
      scheduleGameTimeout(() => {
        events.push(gameNow());
        scheduleGameTimeout(() => events.push(gameNow()), 500);
      }, 750);
      scheduleGameTimeout(() => events.push(gameNow()), 1000);
      expect(() => startTicking()).toThrow("Manual");
    });
    world.advance(999);
    expect(events).toEqual([startTime + 750]);
    expect(world.run(() => getSingleton("minutesTillDungeonRegeneration"))).toBeUndefined();
    world.advance(251);
    expect(events).toEqual([startTime + 750, startTime + 1000, startTime + 1250]);
    expect(world.run(() => getSingleton("minutesTillDungeonRegeneration"))).toBe(29);
    expect(() => world.advance(-1)).toThrow(RangeError);
  } finally {
    await world.close();
  }
});

test("warnings, dungeon resets and quest refresh follow simulation deadlines", async () => {
  const io = new DisabledIo();
  const broadcast = jest.spyOn(io, "sendMsgToAll");
  const world = createGameWorld({ io, startTime, seed: "schedule" });
  try {
    world.initialize();
    const dungeon = () => world.run(() => getSingleton("dungeon"));
    const quests = () => world.run(() => getSingleton("dailyQuests"));
    const original = dungeon();
    const initialQuests = quests();
    world.advance(25 * minute - 1);
    expect(broadcast).not.toHaveBeenCalled();
    world.advance(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenLastCalledWith(expect.stringContaining("5 minutes"));
    world.advance(4 * minute);
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenLastCalledWith(expect.stringContaining("1 minute"));
    world.advance(minute - 1);
    expect(dungeon()).toBe(original);
    world.advance(1);
    expect(dungeon()).not.toBe(original);
    expect(broadcast).toHaveBeenCalledTimes(4);
    world.advance(90 * minute - 1);
    expect(quests()).toBe(initialQuests);
    world.advance(1);
    expect(quests()).not.toBe(initialQuests);
    expect(broadcast).toHaveBeenCalledTimes(16);
  } finally {
    await world.close();
  }
}, 30000);

test("the live scheduler drives the same simulation and can be stopped", async () => {
  const world = createGameWorld();
  try {
    const elapsed = await world.run(() => {
      const room = new Location();
      room.id = "docks";
      getLocations().docks = room;
      const player = new EntityInstance("player", room.id);
      room.entities.add(player);
      const firstTick = new Promise<number>((resolve) => {
        player.tick = resolve;
      });
      const stop = startTicking();
      expect(startTicking).toThrow("already ticking");
      return firstTick.then((delta) => {
        stop();
        stop();
        return delta;
      });
    });
    expect(elapsed).toBeGreaterThan(0);
    expect(world.run(() => getSingleton("minutesTillDungeonRegeneration"))).toBe(29);
    expect(() => world.advance(1000)).toThrow("startTime");
  } finally {
    await world.close();
  }
});
