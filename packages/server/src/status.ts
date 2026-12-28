import getPlayerManager from "@rmud3/core/PlayerManager";
import items from "@rmud3/core/gamedata/items";
import AbilityScore from "@rmud3/core/types/AbilityScore";
import Difficulty from "@rmud3/core/types/Difficulty";
import type Guild from "@rmud3/core/types/Guild";
import { ItemInstance } from "@rmud3/core/types/item";
import { PlayerInstance } from "@rmud3/core/types/entities/player";
import { getFromOptionalFunc } from "@rmud3/core/utils";
import type { ServerStatus } from "@rmud3/sdk/protocol";
import { getWorldDb } from "./getMongoClient";
import CollectionId from "./types/CollectionId";
import type { Io } from "./types/socketioserverutils";

function byXp(a: { xp: number; name: string }, b: { xp: number; name: string }) {
  return b.xp - a.xp || a.name.localeCompare(b.name);
}

function restoreItem(data: ItemInstance) {
  return typeof data.getName === "function"
    ? data
    : Object.assign(new ItemInstance(data.definitionId, data.amount), data);
}

function publicItem(data: ItemInstance) {
  const item = restoreItem(data);
  const definition = items[item.definitionId];
  return {
    name: item.getName(),
    description: definition.description,
    weight: getFromOptionalFunc(definition.getWeight, item),
    value: getFromOptionalFunc(definition.getSellValue, item),
  };
}

function hydratePlayer(data: PlayerInstance, guildLevels: Map<string, number>): PlayerInstance {
  if (typeof data.getMaxHealth === "function") return data;
  const instance = Object.assign(new PlayerInstance(), data);
  instance.difficulty = data.difficulty ?? Difficulty.Normal;
  instance.abilityScores = Object.assign(
    {
      [AbilityScore.Strength]: 0,
      [AbilityScore.Constitution]: 0,
      [AbilityScore.Intelligence]: 0,
    },
    data.abilityScores
  );
  instance.statusEffects = data.statusEffects ?? [];
  instance.equipment = { items: (data.equipment?.items ?? []).map(restoreItem) } as PlayerInstance["equipment"];
  instance.guildLevel = (data.guildId && guildLevels.get(data.guildId.toString())) ?? data.guildLevel ?? 0;
  return instance;
}

export async function publicStatus(io: Io): Promise<ServerStatus> {
  const db = await getWorldDb();
  const [saved, guilds] = await Promise.all([
    db?.collection<PlayerInstance>(CollectionId.PlayerInstances).find({}, {
      projection: {
        name: 1, level: 1, xp: 1, health: 1, difficulty: 1,
        abilityScores: 1, statusEffects: 1, guildId: 1, guildLevel: 1,
        "equipment.items": 1,
      },
    }).toArray() ?? [],
    db?.collection<Guild>(CollectionId.Guilds).find({}, {
      projection: { name: 1, level: 1, xp: 1, members: 1, owner: 1 },
    }).toArray() ?? [],
  ]);
  const guildLevels = new Map(guilds.map(guild => [guild._id.toString(), guild.level]));
  const manager = getPlayerManager();
  const players = new Map(saved.map(player => [player._id.toString(), player]));
  for (const [id, instance] of manager!.instances) players.set(id, instance);

  return {
    messages: io.messages,
    chat: io.chat,
    players: Array.from(players, ([id, player]) => {
      const instance = hydratePlayer(player, guildLevels);
      return {
        id, name: instance.name, level: instance.level, xp: instance.xp,
        health: instance.health,
        maxHealth: instance.getMaxHealth(),
        abilityScores: instance.abilityScores,
        effectiveAbilityScores: Object.fromEntries(
          Object.values(AbilityScore).map(score => [score, instance.getAbilityScore(score)])
        ),
        online: manager!.isOnline.get(id) === true,
        guildId: instance.guildId?.toString(),
        equipment: (instance.equipment?.items ?? []).map(publicItem),
      };
    }).sort(byXp),
    guilds: guilds.map(guild => ({
      id: guild._id.toString(), name: guild.name, level: guild.level, xp: guild.xp,
      owner: guild.owner?.toString(), members: guild.members.map(id => id.toString()),
    })).sort(byXp),
  };
}
