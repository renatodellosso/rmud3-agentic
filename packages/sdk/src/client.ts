import { createTransport, type Transport } from "./transport/socketIo";
import type {
  GameState, GameCommand, GameCommandArgs, GameCommandResult, PlayerSave,
  Difficulty, ServerEvents,
} from "./protocol";

export type ClientOptions = { url?: string; timeoutMs?: number; autoConnect?: boolean };
export class CommandOutcomeUnknown extends Error {
  constructor(readonly command: GameCommand) {
    super("No confirmation for " + command + ". Check the game state before trying again.");
    this.name = "CommandOutcomeUnknown";
  }
}

export class GameClient {
  private snapshots = new Set<ServerEvents["snapshot"]>();
  private latest?: GameState;
  private session?: string;
  private timeout: number;
  private restoring = false;
  private active = false;
  private generation = 0;
  private transport: Transport;

  constructor(options: ClientOptions = {}) {
    const transport = createTransport(options.url);
    this.transport = transport;
    this.timeout = options.timeoutMs ?? 5000;
    transport.on("snapshot", state => {
      if (state.version !== 1 || (this.latest && state.revision <= this.latest.revision)) return;
      this.latest = state;
      this.snapshots.forEach(notify => notify(state));
    });
    transport.on("disconnect", () => {
      this.generation++;
      this.latest = undefined;
      this.restoring = this.active;
    });
    transport.on("connect", () => {
      if (!this.restoring || !this.session) return;
      const generation = this.generation;
      this.resume(this.session).then(async ok => {
        if (generation !== this.generation || !ok) return;
        if (this.active) await this.observe();
      }).catch(() => {
        if (generation === this.generation) this.transport.disconnect();
      });
    });
    if (options.autoConnect !== false) this.connect();
  }

  get connected() { return this.transport.connected; }
  get state() { return this.latest; }

  connect() { this.transport.connect(); }
  disconnect() {
    this.active = false;
    this.restoring = false;
    this.session = undefined;
    this.latest = undefined;
    this.transport.disconnect();
  }

  // Subscriptions belong to this client only. Disposing one never clears another.
  on<K extends keyof ServerEvents | "connect" | "disconnect">(
    event: K, listener: K extends keyof ServerEvents ? ServerEvents[K] : () => void
  ) {
    if (event === "snapshot") {
      const notify = listener as ServerEvents["snapshot"];
      this.snapshots.add(notify);
      return () => { this.snapshots.delete(notify); };
    }
    this.transport.on(event as keyof ServerEvents, listener);
    return () => { this.transport.off(event as keyof ServerEvents, listener); };
  }

  async signIn(email: string, password: string) {
    const token = await this.transport.timeout(this.timeout).emitWithAck("signIn", email, password);
    if (token && await this.resume(token)) return token;
    return undefined;
  }

  signUp(email: string, username: string, password: string) {
    return new Promise<{ sessionId?: string; error?: string }>((resolve, reject) => {
      this.transport.timeout(this.timeout).emit("signUp", email, username, password,
        (err, sessionId, error) => {
          if (err) return reject(err);
          this.session = sessionId;
          resolve({ sessionId, error });
        });
    });
  }

  async resume(token: string) {
    const ok = await this.transport.timeout(this.timeout).emitWithAck("setSessionId", token);
    if (ok) this.session = token;
    else {
      this.session = undefined;
      this.active = false;
      this.latest = undefined;
    }
    return ok;
  }

  listSaves() {
    return new Promise<{
      saves: PlayerSave[]; discordLinkCode: string; linkedDiscordAccount: boolean; primarySaveId?: string;
    }>((resolve, reject) => {
      this.transport.timeout(this.timeout).emit("getSaveSelectPageData",
        (err, saves, discordLinkCode, linkedDiscordAccount, primarySaveId) => {
          if (err) return reject(err);
          resolve({ saves: JSON.parse(saves) as PlayerSave[], discordLinkCode, linkedDiscordAccount, primarySaveId });
        });
    });
  }

  async selectSave(progressId: string) {
    await this.transport.timeout(this.timeout).emitWithAck("selectSave", progressId);
    return this.observe();
  }

  async createSave(name: string, difficulty: Difficulty) {
    await this.transport.timeout(this.timeout).emitWithAck("createNewSave", name, difficulty);
    return this.observe();
  }

  setPrimarySave(id: string) { this.transport.emit("setPrimarySave", id); }
  deleteSave(id: string) { this.transport.emit("deleteSave", id); }
  ping() { return this.transport.timeout(this.timeout).emitWithAck("ping"); }

  async observe(): Promise<GameState> {
    const before = this.latest;
    const result = await this.command("requestGameState");
    if (!result.success) throw new Error(result.message);
    // The server emits a fresh snapshot before acknowledging requestGameState.
    if (!this.latest || this.latest === before) throw new Error("Missing game snapshot");
    this.active = true;
    this.restoring = false;
    return this.latest;
  }

  async command<K extends GameCommand>(event: K, ...args: GameCommandArgs[K]): Promise<GameCommandResult> {
    if (!this.connected || (this.restoring && event !== "requestGameState")) {
      throw new Error("Client is disconnected or restoring its state");
    }
    try {
      return await this.transport.timeout(this.timeout).emitWithAck(event as GameCommand, ...args);
    } catch {
      // Timeout and disconnect do not prove a mutation failed. Do not replay it.
      throw new CommandOutcomeUnknown(event);
    }
  }
}

export function createClient(options: ClientOptions = {}) {
  return new GameClient(options);
}
