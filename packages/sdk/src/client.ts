import { commandGuard, commandLifetimeMs } from "./protocol";
import type { CommandKey, Intent, Mutation, PreparedCommand, Receipt } from "./protocol";
import { createTransport, type Transport } from "./transport/socketIo";
import type {
  GameState, GameCommand, GameCommandArgs, GameCommandResult, PlayerSave,
  Difficulty, ServerEvents,
} from "./protocol";

export type ClientOptions = { url?: string; timeoutMs?: number; autoConnect?: boolean };
export class CommandOutcomeUnknown extends Error {
  constructor(readonly command: GameCommand, readonly key: CommandKey) {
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
      if (state.version !== 2 || (this.latest && state.revision <= this.latest.revision)) return;
      this.latest = state;
      this.snapshots.forEach(notify => notify(state));
    });
    transport.on("disconnect", () => {
      this.generation++;
      this.latest = undefined;
      this.restoring = this.active;
      if (Array.isArray(transport.sendBuffer)) {
        transport.sendBuffer = transport.sendBuffer.filter(
          packet => !Array.isArray(packet.data) || packet.data[0] !== "execute"
        );
      }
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
    if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
      throw new Error("signIn requires non-empty email and password strings");
    }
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
    const result = await this.transport.timeout(this.timeout).emitWithAck("selectSave", progressId);
    if (result && !result.success) throw new Error(result.message);
    return this.observe();
  }

  async createSave(name: string, difficulty: Difficulty) {
    const result = await this.transport.timeout(this.timeout).emitWithAck("createNewSave", name, difficulty);
    if (result && !result.success) throw new Error(result.message);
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

  // Retain the snapshot used for the decision, even if the client receives
  // another snapshot while a controller is thinking.
  prepare<K extends Mutation>(state: GameState, event: K, ...args: GameCommandArgs[K]): PreparedCommand {
    const expiresAt = state.issuedAt + commandLifetimeMs;
    const random = crypto.getRandomValues(new Uint32Array(4));
    const commandId = expiresAt + ":" + Array.from(random, n => n.toString(16).padStart(8, "0")).join("");
    const intent = structuredClone({ event, args }) as Intent;
    return {
      commandId, expiresAt, worldRunId: state.worldRunId, selectionId: state.selectionId,
      observedRevision: state.revision, origin: state.location.id, dungeonEpoch: state.dungeonEpoch,
      guard: commandGuard(state.guards, intent), intent,
    };
  }

  async outcome(key: CommandKey): Promise<Receipt> {
    if (!this.connected || this.restoring) throw new Error("Wait for session restoration before querying receipts");
    return this.transport.timeout(this.timeout).emitWithAck("receipt", {
      worldRunId: key.worldRunId, commandId: key.commandId,
    });
  }

  async submit(packet: PreparedCommand): Promise<GameCommandResult> {
    if (!this.connected || this.restoring) throw new Error("Client is disconnected or restoring its state");
    const { worldRunId, commandId } = packet;
    try {
      const result = await this.transport.timeout(this.timeout).emitWithAck("execute", packet);
      if (result.success || result.code !== "OUTCOME_UNKNOWN") return result;
    } catch {
      // Never retry a mutation automatically. Its effect may already be visible.
    }
    throw new CommandOutcomeUnknown(packet.intent.event, { worldRunId, commandId });
  }

  async command<K extends GameCommand>(event: K, ...args: GameCommandArgs[K]): Promise<GameCommandResult> {
    if (!this.connected || (this.restoring && event !== "requestGameState")) {
      throw new Error("Client is disconnected or restoring its state");
    }
    if (event === "requestGameState") {
      return this.transport.timeout(this.timeout).emitWithAck("requestGameState");
    }
    if (!this.latest) throw new Error("Observe the selected character before acting");
    return this.submit(this.prepare(this.latest, event as Mutation, ...args as GameCommandArgs[Mutation]));
  }
}

export function createClient(options: ClientOptions = {}) {
  return new GameClient(options);
}
