import { getIo } from "lib/ClientFriendlyIo";
import { PlayerInstance, PlayerProgress } from "./types/entities/player";
import { ObjectId } from "bson";
import { getSingleton, isInTown, restoreFieldsAndMethods } from "./utils";
import getLocations from "./locations";
import getCollectionManager from "./getCollectionManager";
import CollectionId from "./types/CollectionId";
import { getWorldDb } from "./getMongoClient";

export class PlayerManager {
  instances: Map<string, PlayerInstance>;
  progresses: Map<string, PlayerProgress>;
  isOnline: Map<string, boolean> = new Map();

  constructor() {
    this.instances = new Map<string, PlayerInstance>();
    this.progresses = new Map<string, PlayerProgress>();
    this.isOnline = new Map<string, boolean>();
  }

  public getPlayerByInstanceId(id: ObjectId) {
    const instance = this.instances.get(id.toString());
    if (!instance) {
      return undefined;
    }

    const progress = this.progresses.get(instance.progressId.toString());

    if (!progress) {
      return undefined;
    }

    return {
      instance,
      progress,
    };
  }

  public async getInstanceById(
    id: ObjectId,
    includeOffline = false
  ): Promise<PlayerInstance | undefined> {
    const instance = this.instances.get(id.toString());
    if (instance) {
      return instance;
    }

    if (!includeOffline) {
      return undefined;
    }

    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);
    const instanceCollection = collectionManager.getCollection(
      CollectionId.PlayerInstances
    );

    const instanceData = await instanceCollection.get(id);
    if (!instanceData) {
      return undefined;
    }

    return restoreFieldsAndMethods(instanceData, new PlayerInstance());
  }

  public getPlayerByProgressId(id: ObjectId) {
    const progress = this.progresses.get(id.toString());
    if (!progress) {
      return undefined;
    }

    const instance = this.instances.get(progress.playerInstanceId.toString());

    if (!instance) {
      return undefined;
    }

    return {
      instance,
      progress,
    };
  }

  public addPlayer(instance: PlayerInstance, progress: PlayerProgress): void {
    this.instances.set(instance._id.toString(), instance);
    this.progresses.set(progress._id.toString(), progress);
  }

  public removePlayerByInstanceId(id: ObjectId): boolean {
    const instance = this.instances.get(id.toString());
    if (!instance) {
      return false;
    }

    this.instances.delete(instance._id.toString());
    this.progresses.delete(instance._id.toString());
    return true;
  }

  public removePlayerByProgressId(id: ObjectId): boolean {
    const progress = this.progresses.get(id.toString());
    if (!progress) {
      return false;
    }

    this.progresses.delete(progress._id.toString());
    this.instances.delete(progress._id.toString());
    return true;
  }

  public countOnlinePlayers(): number {
    return Array.from(this.isOnline.values()).filter((isOnline) => isOnline)
      .length;
  }

  public getOnlinePlayers(): PlayerInstance[] {
    return Array.from(this.instances.values()).filter((instance) =>
      this.isOnline.get(instance._id.toString())
    );
  }
}

const getPlayerManager = () =>
  getSingleton<PlayerManager>("playerManager", () => new PlayerManager())!;

export default getPlayerManager;

export function spawnPlayer(
  playerManager: PlayerManager,
  instance: PlayerInstance,
  progress: PlayerProgress
): void {
  const existingInstance = playerManager.getPlayerByInstanceId(instance._id);

  if (existingInstance) {
    const cached = existingInstance.instance;
    // Offline players can outlive a regenerated dungeon.
    if (!getLocations()[cached.location]) cached.location = "dungeon-entrance";
    const room = getLocations()[cached.location];
    if (cached.health > 0 && !room.entities.has(cached)) room.enter(cached);
    else getIo().joinRoom(cached.location, cached._id.toString());
    return;
  }

  restoreFieldsAndMethods(instance, new PlayerInstance());

  playerManager.addPlayer(instance, progress);

  // Move player outside the dungeon
  if (!isInTown(instance.location)) {
    instance.location = "dungeon-entrance";
  }

  getLocations()[instance.location].enter(instance);
}

export async function savePlayerServerOnly(instance: PlayerInstance) {
  console.log(
    `Saving player instance with ID ${instance._id} and progress ID ${instance.progressId}`
  );

  const progress = getPlayerManager().progresses.get(
    instance.progressId.toString()
  );

  const db = await getWorldDb();
  const collectionManager = getCollectionManager(db);
  const instanceCollection = collectionManager.getCollection(
    CollectionId.PlayerInstances
  );
  const progressCollection = collectionManager.getCollection(
    CollectionId.PlayerProgresses
  );

  const { damagers, ...instanceData } = instance as PlayerInstance;

  const writes = await Promise.allSettled([
    instanceCollection.upsert(instanceData as PlayerInstance),
    progressCollection.upsert(progress!),
  ]);
  for (const write of writes) {
    if (write.status === "rejected") throw write.reason;
  }
}
