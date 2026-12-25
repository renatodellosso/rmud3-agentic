import type Guild from "@rmud3/core/types/Guild";
import { createGameWorld as createSimulation } from "@rmud3/core/GameWorld";
import type { GameStorage } from "@rmud3/core/storage";
import type { PlayerInstance, PlayerProgress } from "@rmud3/core/types/entities/player";
import { getSingleton } from "@rmud3/core/utils";
import getCollectionManager, { CollectionManager } from "./getCollectionManager";
import CollectionId from "./types/CollectionId";
import { closeMongoClient, getWorldDb } from "./getMongoClient";

class ServerStorage implements GameStorage {
  constructor(readonly inMemory: boolean) {}

  async loadPlayer(id: PlayerInstance["_id"]) {
    const players = getCollectionManager(await getWorldDb()).getCollection(CollectionId.PlayerInstances);
    return await players.get(id) ?? undefined;
  }

  async savePlayer(instance: PlayerInstance, progress: PlayerProgress) {
    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);
    const instanceCollection = collectionManager.getCollection(
      CollectionId.PlayerInstances
    );
    const progressCollection = collectionManager.getCollection(
      CollectionId.PlayerProgresses
    );

    const { damagers, ...instanceData } = instance;

    const writes = await Promise.allSettled([
      instanceCollection.upsert(instanceData as PlayerInstance),
      progressCollection.upsert(progress),
    ]);
    for (const write of writes) {
      if (write.status === "rejected") throw write.reason;
    }
  }

  async loadGuild(id: PlayerInstance["_id"]) {
    const guilds = getCollectionManager(await getWorldDb()).getCollection(CollectionId.Guilds);
    return await guilds.get(id) ?? undefined;
  }

  async saveGuild(guild: Guild) {
    await getCollectionManager(await getWorldDb()).getCollection(CollectionId.Guilds).upsert(guild);
  }

  async close() {
    getSingleton<CollectionManager>("collectionManager")?.close();
    await closeMongoClient();
  }
}

type Options = Parameters<typeof createSimulation>[0] & { persistence?: "memory" | "mongo" };

export function createGameWorld(options: Options = {}) {
  return createSimulation({ ...options, storage: new ServerStorage(options.persistence !== "mongo") });
}
