import getPlayerManager from "@rmud3/core/PlayerManager";
import items from "@rmud3/core/gamedata/items";
import type Guild from "@rmud3/core/types/Guild";
import { ItemInstance } from "@rmud3/core/types/item";
import type { PlayerInstance } from "@rmud3/core/types/entities/player";
import { getFromOptionalFunc } from "@rmud3/core/utils";
import type { ServerStatus } from "@rmud3/sdk/protocol";
import { getWorldDb } from "./getMongoClient";
import CollectionId from "./types/CollectionId";
import type { Io } from "./types/socketioserverutils";

function byXp(a: { xp: number; name: string }, b: { xp: number; name: string }) {
  return b.xp - a.xp || a.name.localeCompare(b.name);
}

function publicItem(data: ItemInstance) {
  const item = Object.assign(new ItemInstance(data.definitionId, data.amount), data);
  const definition = items[item.definitionId];
  return {
    name: item.getName(),
    description: definition.description,
    weight: getFromOptionalFunc(definition.getWeight, item),
    value: getFromOptionalFunc(definition.getSellValue, item),
  };
}

export async function publicStatus(io: Io): Promise<ServerStatus> {
  const db = await getWorldDb();
  const [saved, guilds] = await Promise.all([
    db?.collection<PlayerInstance>(CollectionId.PlayerInstances).find({}, {
      projection: { name: 1, level: 1, xp: 1, guildId: 1, "equipment.items": 1 },
    }).toArray() ?? [],
    db?.collection<Guild>(CollectionId.Guilds).find({}, {
      projection: { name: 1, level: 1, xp: 1, members: 1, owner: 1 },
    }).toArray() ?? [],
  ]);
  const manager = getPlayerManager();
  const players = new Map(saved.map(player => [player._id.toString(), player]));
  for (const [id, instance] of manager!.instances) players.set(id, instance);

  return {
    messages: io.messages,
    chat: io.chat,
    players: Array.from(players, ([id, player]) => ({
      id, name: player.name, level: player.level, xp: player.xp,
      online: manager!.isOnline.get(id) === true,
      guildId: player.guildId?.toString(),
      equipment: (player.equipment?.items ?? []).map(publicItem),
    })).sort(byXp),
    guilds: guilds.map(guild => ({
      id: guild._id.toString(), name: guild.name, level: guild.level, xp: guild.xp,
      owner: guild.owner?.toString(), members: guild.members.map(id => id.toString()),
    })).sort(byXp),
  };
}
