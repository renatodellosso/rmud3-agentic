import { createHash } from "node:crypto";
import type { PreparedCommand, Receipt, GameCommandResult } from "@rmud3/sdk/protocol";
import { commandLifetimeMs } from "@rmud3/sdk/protocol";
import { failure } from "@rmud3/core/types/gameCommand";

type Entry = {
  fingerprint: string;
  expires: number;
  result?: GameCommandResult;
  pending: Promise<GameCommandResult>;
};

const maxPerPlayer = 256;
const maxEntries = 8192;
const retention = 60_000;

// Keep the admission window in the ID. A delayed packet cannot be given a
// fresh expiry after its receipt has been evicted.
export function validId(id: unknown): id is string {
  return typeof id === "string" && /^\d{13}:[0-9a-f]{32}$/.test(id);
}

// Intent objects from other SDKs can use different property ordering. Arrays
// remain ordered because target order and argument position carry meaning.
function canonical(_: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export class CommandLedger {
  constructor(private readonly now: () => number = () => Date.now()) {}

  private entries = new Map<string, Entry>();
  private counts = new Map<string, number>();
  private active = new Set<string>();
  private nextSweep = 0;
  private readonly metrics = { duplicates: 0, unknown: 0, completed: 0, elapsedMs: 0, rejected: new Map<string, number>() };

  get stats() {
    this.prune(this.now());
    return {
      ...this.metrics,
      rejected: Object.fromEntries(this.metrics.rejected),
      inFlight: this.active.size,
      retained: this.entries.size,
    };
  }

  private prune(now: number) {
    if (now < this.nextSweep) return;
    this.nextSweep = now + 1000;
    for (const [key, entry] of this.entries) {
      if (!entry.result || entry.expires > now) continue;
      this.entries.delete(key);
      const actor = key.split("/")[0];
      const count = this.counts.get(actor)!;
      if (count === 1) this.counts.delete(actor);
      else this.counts.set(actor, count - 1);
    }
  }

  lookup(actor: string, id: string): Receipt {
    this.prune(this.now());
    const entry = this.entries.get(actor + "/" + id);
    if (!entry) return { status: "unknown" };
    if (!entry.result) return { status: "pending" };
    const result = entry.result;
    if (!result.success && result.code === "OUTCOME_UNKNOWN") return { status: "unknown" };
    return { status: result.success ? "applied" : "rejected", result };
  }

  run(actor: string, packet: PreparedCommand, apply: () => Promise<GameCommandResult>) {
    const now = this.now();
    this.prune(now);
    const key = actor + "/" + packet.commandId;
    const fingerprint = createHash("sha256").update(JSON.stringify(packet, canonical)).digest("hex");
    const previous = this.entries.get(key);
    if (previous) {
      this.metrics.duplicates++;
      return previous.fingerprint === fingerprint ? previous.pending : failure("ID_CONFLICT");
    }
    if (packet.expiresAt <= now || packet.expiresAt > now + commandLifetimeMs ||
        !packet.commandId.startsWith(packet.expiresAt + ":")) return failure("EXPIRED");

    const count = this.counts.get(actor) ?? 0;
    if (count >= maxPerPlayer || this.entries.size >= maxEntries) return failure("RATE_LIMITED");
    const resource = packet.intent.event === "chat" ? actor + ":chat" : actor;
    const busy = this.active.has(resource);
    if (!busy) this.active.add(resource);
    // Reserve before dispatch. Even synchronous effects can trigger reentrant IO.
    const pending = Promise.resolve().then(() => busy ? failure("BUSY") : apply())
      .catch(error => {
        console.error("Gameplay command failed", packet.intent.event, error);
        return failure("OUTCOME_UNKNOWN");
      }).then(result => {
        entry.result = result;
        entry.expires = this.now() + retention;
        if (!busy) this.active.delete(resource);
        this.metrics.completed++;
        this.metrics.elapsedMs += this.now() - now;
        if (!result.success) {
          if (result.code === "OUTCOME_UNKNOWN") this.metrics.unknown++;
          const counts = this.metrics.rejected;
          counts.set(result.code, (counts.get(result.code) ?? 0) + 1);
        }
        return result;
      });
    const entry: Entry = { fingerprint, expires: Infinity, pending };
    this.entries.set(key, entry);
    this.counts.set(actor, count + 1);
    return pending;
  }
}
