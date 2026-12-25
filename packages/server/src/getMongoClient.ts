import { currentWorld } from "@rmud3/core/worldState";
import { MongoClient, Db } from "mongodb";
import dotenv from "dotenv";
import { getSingleton, setSingleton } from "@rmud3/core/utils";

export function getWorldDb(): Promise<Db | undefined> {
  if ((currentWorld().storage as { inMemory?: boolean }).inMemory) return Promise.resolve(undefined);
  return getMongoClient();
}

export function getMongoClient(): Promise<Db> {
  if ((currentWorld().storage as { inMemory?: boolean }).inMemory) throw new Error("MongoDB is disabled in this world");
  return getSingleton("mongoDb", async () => {
    dotenv.config();
    const client = new MongoClient(process.env.MONGODB_URI!);
    setSingleton("mongoClient", client);
    try {
      await client.connect();
      return client.db(process.env.DB_NAME);
    } catch (error) {
      setSingleton("mongoDb", undefined);
      await client.close();
      throw error;
    }
  })!;
}

export async function closeMongoClient() {
  const client = getSingleton<MongoClient>("mongoClient");
  setSingleton("mongoDb", undefined);
  setSingleton("mongoClient", undefined);
  await client?.close();
}
