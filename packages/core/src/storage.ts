import type { ObjectId } from "bson";
import type Guild from "./types/Guild";
import type { PlayerInstance, PlayerProgress } from "./types/entities/player";

/** Implemented by the host. In-memory simulations never need a database. */
export interface GameStorage {
  loadPlayer(id: ObjectId): Promise<PlayerInstance | undefined>;
  savePlayer(instance: PlayerInstance, progress: PlayerProgress): Promise<void>;
  loadGuild(id: ObjectId): Promise<Guild | undefined>;
  saveGuild(guild: Guild): Promise<void>;
  close(): Promise<void>;
}

export class MemoryStorage implements GameStorage {
  private players = new Map<string, PlayerInstance>();
  private guilds = new Map<string, Guild>();

  async loadPlayer(id: ObjectId) { return this.players.get(id.toString()); }
  async savePlayer(instance: PlayerInstance) { this.players.set(instance._id.toString(), instance); }
  async loadGuild(id: ObjectId) { return this.guilds.get(id.toString()); }
  async saveGuild(guild: Guild) { this.guilds.set(guild._id.toString(), guild); }
  async close() {
    this.players.clear();
    this.guilds.clear();
  }
}
