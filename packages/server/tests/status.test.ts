/** @jest-environment node */
import getPlayerManager from "@rmud3/core/PlayerManager";
import AbilityScore from "@rmud3/core/types/AbilityScore";
import Difficulty from "@rmud3/core/types/Difficulty";
import { ItemInstance } from "@rmud3/core/types/item";
import { getDefaultPlayerAndProgress } from "@rmud3/core/types/entities/player";
import { setSingleton } from "@rmud3/core/utils";
import getSocketsByPlayerInstanceIds from "../src/getSocketsByPlayerInstanceIds";
import { publicStatus } from "../src/status";
import { Io } from "../src/types/socketioserverutils";
import { createGameWorld } from "../src/world";

function createFakeIo(rooms: Record<string, { data: { session?: { messages: string[]; chatMessages: { user: string; message: string }[] } }; emit: (...args: unknown[]) => void }[]>) {
  const allSockets = new Set(Object.values(rooms).flat());
  return {
    emit: () => {},
    sockets: { sockets: new Map(Array.from(allSockets, (socket, i) => [String(i), socket])) },
    to: (roomId: string) => ({
      fetchSockets: async () => rooms[roomId] ?? [],
      emit: () => {},
    }),
  };
}

test("publicStatus records global, chat, and delivered room messages without leaking private or empty-room messages", async () => {
  const io = new Io();
  const world = createGameWorld({ seed: "status-test", io });
  world.initialize();
  try {
    await world.run(async () => {
      const aliceSession = { messages: [] as string[], chatMessages: [] as { user: string; message: string }[] };
      const aliceSocket = { id: "alice", data: { session: aliceSession }, emit: () => {} };
      setSingleton("io", createFakeIo({ docks: [aliceSocket] }));
      getSocketsByPlayerInstanceIds()!.set("alice-id", aliceSocket as any);

      await io.sendMsgToAll(">>> NOTICE: The dungeon will be regenerated in 5 minutes.");
      await io.sendMsgToRoom("docks", "Alice has entered Docks.");
      await io.sendMsgToRoom("empty-room", "Rat has left Empty Room.");
      await io.sendMsgToPlayer("alice-id", "You see a wooden pier.");
      await io.addChatMessage("Alice", "Hello world");

      const status = await publicStatus(io);
      expect(status.messages).toEqual([
        ">>> NOTICE: The dungeon will be regenerated in 5 minutes.",
        "Alice has entered Docks.",
        "Alice: Hello world",
      ]);
      expect(status.chat).toEqual([{ user: "Alice", message: "Hello world" }]);
      expect(aliceSession.messages).toContain("You see a wooden pier.");
    });
  } finally {
    await world.close();
  }
});

test("publicStatus caps recorded messages at the latest 100 entries", async () => {
  const io = new Io();
  const world = createGameWorld({ seed: "status-cap", io });
  world.initialize();
  try {
    await world.run(async () => {
      const socket = { id: "p1", data: { session: { messages: [] as string[], chatMessages: [] } }, emit: () => {} };
      setSingleton("io", createFakeIo({ docks: [socket] }));

      for (let i = 0; i < 60; i++) {
        await io.sendMsgToAll(`global-${i}`);
        await io.sendMsgToRoom("docks", `room-${i}`);
      }

      const status = await publicStatus(io);
      expect(status.messages).toHaveLength(100);
      expect(status.messages[0]).toBe("global-10");
      expect(status.messages.at(-1)).toBe("room-59");
    });
  } finally {
    await world.close();
  }
});

test("publicStatus includes HP and ability scores for live and hydrated players", async () => {
  const io = new Io();
  const world = createGameWorld({ seed: "status-stats", io });
  world.initialize();
  try {
    await world.run(async () => {
      const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
      instance.name = "Hero";
      instance.health = 7;
      instance.abilityScores[AbilityScore.Strength] = 2;
      instance.abilityScores[AbilityScore.Constitution] = 1;
      instance.inventory.add(new ItemInstance("healthPotion5", 3), true);
      const expected = {
        name: "Hero",
        health: 7,
        maxHealth: instance.getMaxHealth(),
        abilityScores: { ...instance.abilityScores },
        effectiveAbilityScores: {
          [AbilityScore.Strength]: instance.getAbilityScore(AbilityScore.Strength),
          [AbilityScore.Constitution]: instance.getAbilityScore(AbilityScore.Constitution),
          [AbilityScore.Intelligence]: instance.getAbilityScore(AbilityScore.Intelligence),
        },
      };

      // Live PlayerInstance
      getPlayerManager().instances.set(instance._id.toString(), instance);
      let status = await publicStatus(io);
      expect(status.players).toHaveLength(1);
      expect(status.players[0]).toMatchObject(expected);
      expect(status.players[0].equipment[0]).toMatchObject({
        name: expect.any(String),
        amount: 1,
        equipment: true,
        tags: expect.any(Array),
        bonuses: expect.any(Array),
        resistances: expect.any(Array),
        abilities: expect.arrayContaining([
          expect.objectContaining({
            ability: expect.objectContaining({ name: expect.any(String) }),
            source: expect.objectContaining({ name: expect.any(String) }),
          }),
        ]),
        currency: expect.any(String),
      });
      expect("ref" in status.players[0].equipment[0]).toBe(false);
      expect(status.players[0].inventory).toHaveLength(1);
      expect(status.players[0].inventory[0]).toMatchObject({
        name: expect.any(String),
        amount: 3,
        equipment: false,
        tags: expect.any(Array),
        bonuses: expect.any(Array),
        resistances: expect.any(Array),
        abilities: expect.any(Array),
        currency: expect.any(String),
      });
      expect("ref" in status.players[0].inventory[0]).toBe(false);

      // Plain record (as returned from MongoDB)
      const plain = JSON.parse(JSON.stringify(instance));
      plain._id = instance._id;
      getPlayerManager().instances.set(instance._id.toString(), plain);
      status = await publicStatus(io);
      expect(status.players[0]).toMatchObject(expected);
      expect(status.players[0].equipment).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: status.players[0].equipment[0].name, equipment: true }),
      ]));
      expect(status.players[0].inventory).toEqual([
        expect.objectContaining({
          name: expect.any(String),
          amount: 3,
          equipment: false,
        }),
      ]);
      expect("ref" in status.players[0].inventory[0]).toBe(false);
    });
  } finally {
    await world.close();
  }
});
