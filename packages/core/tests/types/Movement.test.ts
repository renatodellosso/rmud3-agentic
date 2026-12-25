/** @jest-environment node */
import { createGameWorld } from "../../src/GameWorld";
import { addRawLocations } from "../../src/gamedata/rawLocations";
import getLocations from "../../src/locations";
import { EntityInstance } from "../../src/types/entity";
import LocationMap from "../../src/types/LocationMap";

let world: ReturnType<typeof createGameWorld>;

beforeEach(() => {
  world = createGameWorld({ seed: "movement" });
  world.run(() => addRawLocations(getLocations()));
});

afterEach(() => world.close());

test("a move transfers an entity exactly once and a return trip restores membership", () => {
  world.run(() => {
    const rooms = getLocations();
    const sign = new EntityInstance("signPost", "docks");
    rooms.docks.enter(sign);
    const initialSize = rooms.docks.entities.size;
    const square = rooms["town-square"];
    const squareSize = square.entities.size;
    sign.move("town-square");
    expect(sign.location).toBe("town-square");
    expect(rooms.docks.entities.has(sign)).toBe(false);
    expect(square.entities.has(sign)).toBe(true);
    expect(square.entities.size).toBe(squareSize + 1);
    sign.move("docks");
    expect(sign.location).toBe("docks");
    expect(rooms.docks.entities.has(sign)).toBe(true);
    expect(rooms.docks.entities.size).toBe(initialSize);
    expect(square.entities.has(sign)).toBe(false);
    expect(square.entities.size).toBe(squareSize);
  });
});

test("moving to an unconnected room leaves both rooms unchanged", () => {
  world.run(() => {
    const rooms = getLocations();
    const sign = new EntityInstance("signPost", "docks");
    rooms.docks.enter(sign);
    const from = Array.from(rooms.docks.entities);
    const to = Array.from(rooms.tavern.entities);
    expect(() => sign.move("tavern")).toThrow(/no exit/i);
    expect(sign.location).toBe("docks");
    expect(Array.from(rooms.docks.entities)).toEqual(from);
    expect(Array.from(rooms.tavern.entities)).toEqual(to);
  });
});

test("a missing dungeon destination cannot strand an entity outside its room", () => {
  world.run(() => {
    const docks = getLocations().docks;
    const sign = new EntityInstance("signPost", docks.id);
    docks.enter(sign);
    docks.exits.add("dungeon-missing");
    expect(() => sign.move("dungeon-missing")).toThrow(/invalid location/i);
    expect(sign.location).toBe(docks.id);
    expect(docks.entities.has(sign)).toBe(true);
  });
});

test("town map directions match the available exits and reverse on return", () => {
  world.run(() => {
    const map = new LocationMap();
    expect(map.getExitDirections("docks")).toEqual([[0, 0, 1]]);
    expect(map.getDirection("town-square", "docks")).toEqual([0, 0, -1]);
    expect(map.getDirection("town-square", "tavern")).toEqual([0, 1, 0]);
    expect(map.getDirection("docks", "dungeon-missing")).toBeUndefined();
    expect(map.getExitDirections("dungeon-missing")).toEqual([]);
  });
});
