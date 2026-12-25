import { Db, OptionalId, Document, Filter, WithId } from "mongodb";
import { ObjectId } from "bson";
import NodeCache from "node-cache";
import CollectionId, { CollectionIdToType } from "./types/CollectionId";
import Account from "./types/Account";
import { PlayerInstance, PlayerProgress } from "@rmud3/core/types/entities/player";
import { getSingleton } from "@rmud3/core/utils";
import Guild from "@rmud3/core/types/Guild";
import { BuyOrder } from "@rmud3/core/types/types";

export class CachedCollection<T extends WithId<Document>> {
  private cache: NodeCache;
  private db: Db | undefined;
  private id: CollectionId;

  constructor(db: Db | undefined, id: CollectionId) {
    this.db = db;
    this.id = id;
    // In memory-only worlds the cache is the backing store.
    this.cache = new NodeCache(db ? { stdTTL: 100 } : { stdTTL: 0, checkperiod: 0 });
  }

  close() {
    this.cache.close();
  }

  getCollection() {
    return this.db?.collection(this.id);
  }

  async get(key: ObjectId): Promise<T | null> {
    const cachedData = this.cache.get<T>(key.toString());
    if (cachedData) {
      return cachedData;
    }

    const collection = this.getCollection();
    const data = await collection?.findOne({ _id: key });
    if (data) {
      this.cache.set(key.toString(), data);
      return data as T;
    }

    return null;
  }

  async find(
    mongoFilter: Filter<T> | undefined,
    cacheFilter: Partial<T> | undefined
  ): Promise<T[]> {
    // Headless worlds keep saves in the cache. The save screen looks up
    // progress and instance records by a list of BSON IDs.
    if (!this.db && mongoFilter && Object.keys(mongoFilter).length === 1) {
      const ids = mongoFilter._id;
      if (
        ids && typeof ids === "object" && "$in" in ids &&
        Array.isArray(ids.$in) && ids.$in.every((id) => id instanceof ObjectId)
      ) {
        const keys = new Set(ids.$in.map((id) => id.toString()));
        return Array.from(keys).flatMap((key) => {
          const record = this.cache.get<T>(key);
          return record ? [record] : [];
        });
      }
    }

    // A partial cache cannot prove a database query is complete.
    if (!this.db && cacheFilter) {
      const cachedData = this.cache.keys().map((key) => this.cache.get<T>(key));
      const cachedResults = cachedData.filter((data) =>
        Object.entries(cacheFilter).every(([key, value]) =>
          value instanceof ObjectId
            ? value.equals(data?.[key])
            : data?.[key] === value
        )
      );

      if (cachedResults.length > 0) {
        return cachedResults as T[];
      }
    }

    if (!mongoFilter) {
      return [];
    }

    const collection = this.getCollection();

    const cursor = collection?.find(mongoFilter as Filter<Document>);
    const results: T[] = cursor ? ((await cursor.toArray()) as T[]) : [];

    return results;
  }

  async findWithOneFilter(filter: Filter<T> & Partial<T>): Promise<T[]> {
    return this.find(filter, filter);
  }

  async upsert(data: T): Promise<ObjectId> {
    if (!data._id) {
      data._id = new ObjectId();
    }

    const collection = this.getCollection();

    if (!collection) {
      this.cache.set(data._id.toString(), data);
      return data._id;
    }

    const result = await collection?.updateOne(
      { _id: data._id },
      {
        $set: data,
      },
      {
        upsert: true,
      }
    );

    if (result.acknowledged) {
      this.cache.set(data._id.toString(), data);
      return data._id;
    }

    throw new Error("Insert failed");
  }

  updateInMemory(id: ObjectId, update: (data: T) => void) {
    if (this.db) throw new Error("Use an atomic database update for persistent collections");
    const data = this.cache.get<T>(id.toString());
    if (!data) throw new Error("Missing record in memory");
    update(data);
    this.cache.set(id.toString(), data);
  }

  async setInCache(key: ObjectId, data: T): Promise<void> {
    this.cache.set(key.toString(), data);
  }

  async delete(key: ObjectId): Promise<void> {
    this.cache.del(key.toString());
    const collection = this.getCollection();
    if (collection) {
      await collection.deleteOne({ _id: key });
    }
  }
}

export class CollectionManager {
  private db: Db | undefined;
  private collections: {
    [CollectionId.Accounts]: CachedCollection<Account>;
    [CollectionId.PlayerInstances]: CachedCollection<PlayerInstance>;
    [CollectionId.PlayerProgresses]: CachedCollection<PlayerProgress>;
    [CollectionId.Guilds]: CachedCollection<Guild>;
    [CollectionId.BuyOrders]: CachedCollection<BuyOrder>;
  };

  constructor(db: Db | undefined) {
    this.db = db;
    this.collections = {
      [CollectionId.Accounts]: new CachedCollection(
        this.db,
        CollectionId.Accounts
      ),
      [CollectionId.PlayerInstances]: new CachedCollection(
        this.db,
        CollectionId.PlayerInstances
      ),
      [CollectionId.PlayerProgresses]: new CachedCollection(
        this.db,
        CollectionId.PlayerProgresses
      ),
      [CollectionId.Guilds]: new CachedCollection(this.db, CollectionId.Guilds),
      [CollectionId.BuyOrders]: new CachedCollection(
        this.db,
        CollectionId.BuyOrders
      ),
    };
  }

  // Separate sign-ins can edit the same account concurrently. Update just the
  // affected field so a stale copy cannot replace another sign-in's save list.
  async updateSaveLinks(account: Account, change:
    | { add: ObjectId }
    | { remove: ObjectId }
    | { primary: ObjectId }
  ) {
    const accounts = this.collections[CollectionId.Accounts];
    if (this.db) {
      const update = "add" in change
        ? { $addToSet: { playerProgresses: change.add } }
        : "remove" in change
        ? { $pull: { playerProgresses: change.remove } }
        : { $set: { primarySaveId: change.primary } };
      const updated = await this.db.collection<Account>(CollectionId.Accounts)
        .findOneAndUpdate({ _id: account._id }, update, { returnDocument: "after" });
      if (!updated) throw new Error("Account missing during save update");
      await accounts.setInCache(account._id, updated);
      return;
    }

    accounts.updateInMemory(account._id, current => {
      if ("add" in change) current.playerProgresses.push(change.add);
      else if ("remove" in change) {
        current.playerProgresses = current.playerProgresses.filter(id => !id.equals(change.remove));
      } else current.primarySaveId = change.primary;
    });
  }

  close() {
    for (const collection of Object.values(this.collections)) collection.close();
  }

  getCollection<TId extends CollectionId, TObj extends CollectionIdToType<TId>>(
    id: TId
  ): CachedCollection<TObj> {
    return this.collections[id] as unknown as CachedCollection<TObj>;
  }
}

const getCollectionManager = (db: Db | undefined) =>
  getSingleton("collectionManager", () => new CollectionManager(db))!;

export default getCollectionManager;
