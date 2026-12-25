import { currentWorld } from "@rmud3/core/worldState";
import { failure, type GameCommandResult } from "@rmud3/core/types/gameCommand";
import { commandGuard, commandLifetimeMs, type PreparedCommand, type Mutation } from "@rmud3/sdk/protocol";
import type { TypedSocket } from "../types/socketioserverutils";
import { getPlayer, updateGameState } from "../types/socketioserverutils";
import { CommandLedger, validId } from "./ledger";
import { guardsFor, runId } from "./guards";

const ledgers = new WeakMap<object, CommandLedger>();
export function ledger() {
  const world = currentWorld();
  let entries = ledgers.get(world);
  if (!entries) {
    entries = new CommandLedger();
    ledgers.set(world, entries);
  }
  return entries;
}

function actor(socket: TypedSocket) {
  const session = socket.data.session!;
  return session.accountId.toString() + ":" + session.playerInstanceId!.toString();
}

function validValue(value: unknown, depth = 0): boolean {
  if (typeof value === "string") return value.length <= 1024;
  if (typeof value === "boolean" || Number.isSafeInteger(value)) return true;
  if (!value || typeof value !== "object" || depth > 4 || ArrayBuffer.isView(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 32 && keys.every(key =>
    key.length < 64 && validValue((value as Record<string, unknown>)[key], depth + 1));
}

function validPacket(packet: PreparedCommand, known: (event: string) => boolean) {
  return !!packet && validId(packet.commandId) && typeof packet.worldRunId === "string" &&
    typeof packet.selectionId === "string" && Number.isSafeInteger(packet.expiresAt) &&
    Number.isSafeInteger(packet.observedRevision) && packet.observedRevision > 0 &&
    typeof packet.guard === "string" &&
    typeof packet.origin === "string" && Number.isSafeInteger(packet.dungeonEpoch) &&
    !!packet.intent && typeof packet.intent.event === "string" && known(packet.intent.event) &&
    Array.isArray(packet.intent.args) &&
    validValue(packet) && JSON.stringify(packet).length <= 8192;
}

function stale(socket: TypedSocket, packet: PreparedCommand) {
  if (packet.expiresAt <= Date.now()) return failure("EXPIRED");
  if (!socket.connected || socket.data.selectionId !== packet.selectionId ||
      runId() !== packet.worldRunId) return failure("STALE_STATE");
  const observed = socket.data.observations?.get(packet.observedRevision);
  if (!observed || observed.selectionId !== packet.selectionId ||
      observed.origin !== packet.origin || observed.dungeonEpoch !== packet.dungeonEpoch ||
      commandGuard(observed.guards, packet.intent) !== packet.guard) return failure("STALE_STATE");
  if (packet.expiresAt > observed.issuedAt + commandLifetimeMs) return failure("EXPIRED");
  const { event, args } = packet.intent;
  if (event === "chat") return;
  const { instance } = getPlayer(socket);
  const destination = event === "move" ? args[0] : "";
  if (packet.origin !== instance.location ||
      ((instance.location.startsWith("dungeon-") || (typeof destination === "string" && destination.startsWith("dungeon-"))) &&
       packet.dungeonEpoch !== currentWorld().dungeonEpoch)) return failure("STALE_STATE");

  // Guild membership must be read and checked by the guarded storage operation.
  if (event === "kickGuildMember") return;
  // These handlers check exits, entity IDs and current legal target sets directly.
  if (event === "move" || event === "startInteraction" || event === "activateAbility") return;
  const guards = guardsFor(instance, socket.data.session!.interactions);
  if (commandGuard(guards, packet.intent) !== packet.guard) return failure("STALE_STATE");
}

type Guard = () => ReturnType<typeof failure> | undefined;
export type CommandContext = {
  guard: Guard;
  command: PreparedCommand;
  publish: (effect: () => unknown) => void;
};
export type Handler = (args: unknown[], context: CommandContext) =>
  GameCommandResult | Promise<GameCommandResult>;

export function bucket(capacity: number, perSecond: number) {
  let available = capacity;
  let last = Date.now();
  return () => {
    const now = Date.now();
    available = Math.min(capacity, available + Math.max(0, now - last) * perSecond / 1000);
    last = now;
    if (available < 1) return false;
    available--;
    return true;
  };
}

export function registerDispatch(socket: TypedSocket, handlers: Map<Mutation, Handler>,
  checkPlayer: (socket: TypedSocket) => ReturnType<typeof failure> | undefined) {
  // Queries and chat have independent budgets so a chat burst cannot
  // prevent a player from finding out whether an action took effect.
  const allowMutation = bucket(60, 15);
  const allowChat = bucket(10, 2);
  const allowReceipt = bucket(40, 10);
  const allowSnapshot = bucket(30, 10);
  socket.on("requestGameState", async ack => {
    if (typeof ack !== "function") return;
    if (!allowSnapshot()) return ack(failure("RATE_LIMITED"));
    const denied = checkPlayer(socket);
    if (denied) return ack(denied);
    try {
      await updateGameState(socket);
      ack({ success: true });
    } catch (error) {
      console.error("Snapshot failed", error);
      ack(failure("INTERNAL_ERROR"));
    }
  });

  socket.on("receipt", (key, ack) => {
    if (typeof ack !== "function") return;
    if (!allowReceipt() || checkPlayer(socket) || !validId(key?.commandId) || key.worldRunId !== runId()) {
      return ack({ status: "unknown" });
    }
    ack(ledger().lookup(actor(socket), key.commandId));
  });

  socket.on("execute", async (packet, ack) => {
    if (typeof ack !== "function") return;
    const admit = packet?.intent?.event === "chat" ? allowChat : allowMutation;
    if (!admit()) return ack(failure("RATE_LIMITED"));
    const denied = checkPlayer(socket);
    if (denied) return ack(denied);
    if (socket.handshake.auth.protocol !== 2 ||
        !validPacket(packet, event => handlers.has(event as Mutation))) {
      return ack(failure("INVALID_ARGUMENT"));
    }
    if (packet.worldRunId !== runId()) return ack(failure("STALE_STATE"));
    const { event, args } = packet.intent;
    const admittedSession = socket.data.session;
    const guard = () => {
      if (socket.data.session !== admittedSession) return failure("NOT_OWNER");
      return checkPlayer(socket) ?? stale(socket, packet);
    };
    const publications: Array<() => unknown> = [];
    const context = {
      guard, command: packet,
      publish: (effect: () => unknown) => { publications.push(effect); },
    };
    const result = await ledger().run(actor(socket), packet, async () => {
      const rejection = guard();
      if (rejection) return rejection;
      return handlers.get(event)!(args, context);
    });
    // Only the winning invocation has publications. Record the receipt
    // before delivery, and isolate both synchronous and async delivery errors.
    if (result.success) {
      await Promise.all(publications.map(async effect => {
        try {
          await effect();
        } catch (error) {
          console.error("Delivery failed after command", event, error);
        }
      }));
    }
    ack(result);
  });
}
