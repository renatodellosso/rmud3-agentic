import { setGameSeed } from "../../src/gameRandom";
import floors from "../../src/dungeongeneration/Floors";
import generateDungeonLayout, {
  expand2DArray,
} from "../../src/dungeongeneration/generateDungeonLayout";
import {
  Dungeon,
  DungeonLocation,
  FloorInstance,
} from "../../src/dungeongeneration/types";
import {
  floorDefinitionToId,
  getCoordsFromId,
} from "../../src/dungeongeneration/utils";

describe(generateDungeonLayout.name, () => {
  const TRIALS = 1000;
  const ROOM_COUNT = [5, 100];
  const REACHABLE_ROOM_PERCENTAGE = 0.5;

  afterEach(() => setGameSeed(undefined));

  test.each(Array.from({ length: TRIALS }, (_, i) => i + 1))(
    "valid depths, floors, rooms, exits and reachability (seed %i)",
    (seed) => {
      setGameSeed(String(seed));
      const dungeon = generateDungeonLayout();
      checkDepths(dungeon);
      checkDefinitions(dungeon);
      checkRoomCounts(dungeon);
      checkLocationsAndExits(dungeon);
      checkRoomReachability(dungeon);
      checkFloorReachability(dungeon);
    },
  );

  function checkDepths(dungeon: Dungeon) {
    expect(dungeon.floors.length).toBeGreaterThan(0);

    const depths = new Set(dungeon.floors.map((floor) => floor.depth));

    const maxDepth = Math.max(
      ...Object.values(floors).map((floor) => floor.depth),
    );

    const expectedDepths: number[] = [];
    for (let i = 0; i <= maxDepth; i++) {
      expectedDepths.push(i);
    }

    expect(Array.from(depths)).toEqual(Array.from(expectedDepths));
  }

  function checkDefinitions(dungeon: Dungeon) {
    for (const floor of dungeon.floors) {
      expect(floor.definition).toBeDefined();
      expect(floors[floorDefinitionToId(floor.definition)]).toBeDefined();
    }
  }

  function checkRoomCounts(dungeon: Dungeon) {
    for (const floor of dungeon.floors) {
      const range = floor.definition.layoutGenerationOptions.roomCount;

      expect(floor.locations.length).toBeGreaterThanOrEqual(
        Math.min(range[0], ROOM_COUNT[0]),
      );
      expect(floor.locations.length).toBeLessThanOrEqual(
        Math.max(range[1], ROOM_COUNT[1]),
      );
    }
  }

  function checkLocationsAndExits(dungeon: Dungeon) {
    const invalidRooms: string[] = [];
    const invalidExits: string[] = [];

    for (const floor of dungeon.floors) {
      expect(floor.locations.length).toBeGreaterThan(0);
      for (const row of floor.locations) {
        for (const location of row) {
          if (!location) continue;
          const { id, globalCoords, floorCoords, exits } = location;
          if (id === undefined || !globalCoords || !floorCoords) {
            invalidRooms.push(`depth ${floor.depth}: ${id} missing ID or coordinates`);
          }
          if (exits.size > 6) invalidRooms.push(`${id} has ${exits.size} exits`);

          for (const exit of Array.from(exits)) {
            if (exit === id) invalidExits.push(`${id} exits to itself`);
            if (!globalCoords) continue;
            const { coords, depth } = getCoordsFromId(exit);
            const dx = Math.abs(coords[0] - globalCoords[0]);
            const dy = Math.abs(coords[1] - globalCoords[1]);
            const dz = Math.abs(depth - location.floor.depth);
            if (dx + dy + dz !== 1) invalidExits.push(`${id} -> ${exit} is not adjacent`);
          }
        }
      }
    }

    expect(invalidRooms).toEqual([]);
    expect(invalidExits).toEqual([]);
  }

  function checkRoomReachability(dungeon: Dungeon) {
    const rooms: Record<string, DungeonLocation> = {};

    const allRooms = new Set<string>();

    let startRoom: DungeonLocation | undefined;

    for (const floor of dungeon.floors) {
      for (const row of floor.locations) {
        for (const location of row) {
          if (location) {
            allRooms.add(location.id);
            rooms[location.id] = location;
            startRoom ??= location; // Set the first room as the start room
          }
        }
      }
    }

    expect(startRoom).toBeDefined();

    const visited = new Set<string>();
    const stack: DungeonLocation[] = [startRoom!];

    while (stack.length > 0) {
      const current = stack.pop();

      if (!current || !current.id) continue;
      if (visited.has(current.id)) continue;

      visited.add(current.id);

      for (const exit of Array.from(current.exits)) {
        stack.push(rooms[exit]);
      }
    }

    expect(visited.size).toBeGreaterThanOrEqual(
      allRooms.size * REACHABLE_ROOM_PERCENTAGE,
    );
  }

  function checkFloorReachability(dungeon: Dungeon) {
    const floorsSet = new Set<number>();
    const visitedFloors = new Set<number>();

    let startFloor: FloorInstance | undefined;

    for (const floor of dungeon.floors) {
      floorsSet.add(floor.depth);
      startFloor ??= floor; // Set the first floor as the start floor
    }

    expect(startFloor).toBeDefined();

    const stack: FloorInstance[] = [startFloor!];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || visitedFloors.has(current.depth)) continue;

      visitedFloors.add(current.depth);

      for (const row of current.locations) {
        for (const location of row) {
          if (location) {
            for (const exit of Array.from(location.exits)) {
              const exitCoords = getCoordsFromId(exit);
              const exitFloor = dungeon.floors.find(
                (f) => f.depth === exitCoords.depth,
              );
              if (exitFloor && !visitedFloors.has(exitFloor.depth)) {
                stack.push(exitFloor);
              }
            }
          }
        }
      }
    }

    expect(visitedFloors.size).toBe(floorsSet.size);
    expect(visitedFloors).toEqual(floorsSet);
  }
});

describe(expand2DArray.name, () => {
  test("should expand a 2D array to a larger size", () => {
    const original = [
      [1, 2],
      [3, 4],
    ];
    const expanded = expand2DArray(original, [4, 4]);

    expect(expanded.length).toBe(4);
    expect(expanded[0].length).toBe(4);
    expect(expanded[0][0]).toBe(1);
    expect(expanded[0][1]).toBe(2);
    expect(expanded[1][0]).toBe(3);
    expect(expanded[1][1]).toBe(4);
    expect(expanded[2][2]).toBeUndefined();
  });

  test("should expand a 2D array to the same size", () => {
    const original = [
      [1, 2],
      [3, 4],
    ];
    const expanded = expand2DArray(original, [2, 2]);

    expect(expanded).toEqual(original);
  });

  test("should expand a 2D array to a larger size with undefined values", () => {
    const original = [
      [1, 2],
      [3, 4],
    ];
    const expanded = expand2DArray(original, [3, 5]);

    expect(expanded.length).toBe(3);
    expect(expanded[0].length).toBe(5);
    expect(expanded[0][0]).toBe(1);
    expect(expanded[0][1]).toBe(2);
    expect(expanded[1][0]).toBe(3);
    expect(expanded[1][1]).toBe(4);
    expect(expanded[2][2]).toBeUndefined();
  });

  test("does not overwrite existing values", () => {
    const original = [
      [1, 2],
      [3, 4],
    ];
    const expanded = expand2DArray(original, [4, 4]);

    // Ensure that the original values are preserved
    expect(expanded[0][0]).toBe(1);
    expect(expanded[0][1]).toBe(2);
    expect(expanded[1][0]).toBe(3);
    expect(expanded[1][1]).toBe(4);

    // Ensure that new values are undefined
    expect(expanded[2][2]).toBeUndefined();
    expect(expanded[3][3]).toBeUndefined();
  });
});
