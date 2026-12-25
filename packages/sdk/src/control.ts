import { CommandOutcomeUnknown, type GameClient } from "./client";
import type { CommandKey, GameCommandArgs, GameCommandResult, GameState, Mutation } from "./protocol";

type Action = Exclude<Mutation, "chat">;
export type Act = <K extends Action>(event: K, ...args: GameCommandArgs[K]) => Promise<GameCommandResult>;
export type ControllerTurn = { state: GameState; act: Act };

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Turn aborted");
  }
}

// A trusted host owns the client. Give a controller a single-use turn, never
// the session token or the socket. All gameplay shares one writer.
export class CommandControl {
  private epoch = 0;
  private manual = false;
  private running?: Promise<GameCommandResult>;
  private uncertain?: CommandKey;
  private readonly offDisconnect: () => void;

  constructor(private readonly client: GameClient) {
    this.offDisconnect = client.on("disconnect", () => {
      this.epoch++;
    });
  }

  dispose() {
    this.offDisconnect();
    this.epoch++;
  }

  private async dispatch(action: () => Promise<GameCommandResult>) {
    if (this.running || this.uncertain) throw new Error("Previous action is unresolved");
    this.running = action();
    try {
      return await this.running;
    } catch (error) {
      if (error instanceof CommandOutcomeUnknown) this.uncertain = error.key;
      throw error;
    } finally {
      this.running = undefined;
    }
  }

  private async turn(epoch: number, signal?: AbortSignal): Promise<ControllerTurn> {
    throwIfAborted(signal);
    const state = await this.client.observe();
    throwIfAborted(signal);
    if (epoch !== this.epoch) throw new Error("Turn superseded");
    let used = false;
    const act: Act = async (event, ...args) => {
      throwIfAborted(signal);
      if (used || epoch !== this.epoch) throw new Error("Turn superseded");
      used = true;
      return this.dispatch(() => this.client.submit(this.client.prepare(state, event, ...args)));
    };
    return { state, act };
  }

  async controllerTurn(signal?: AbortSignal): Promise<ControllerTurn> {
    if (this.manual) throw new Error("Manual control is active");
    return this.turn(++this.epoch, signal);
  }

  // Request control when ready to act. Drain the current action and observe
  // before applying the override. No controller work is queued for replay.
  async override<K extends Action>(event: K, ...args: GameCommandArgs[K]) {
    if (this.manual) throw new Error("Manual control is active");
    this.manual = true;
    const epoch = ++this.epoch;
    try {
      if (this.running) await this.running;
      if (this.uncertain) throw new Error("Previous action is unresolved");
      const { act } = await this.turn(epoch);
      return await act(event, ...args);
    } finally {
      this.manual = false;
      this.epoch++;
    }
  }

  async reconcile(options?: { acceptUnknown?: boolean }) {
    const key = this.uncertain;
    if (!key) return;
    const receipt = await this.client.outcome(key);
    if (receipt.status === "applied" || receipt.status === "rejected") {
      await this.client.observe();
      if (key === this.uncertain) this.uncertain = undefined;
    } else if (receipt.status === "unknown") {
      const state = await this.client.observe();
      if (options?.acceptUnknown || state.worldRunId !== key.worldRunId) {
        if (key === this.uncertain) this.uncertain = undefined;
      }
    }
    return receipt;
  }
}
