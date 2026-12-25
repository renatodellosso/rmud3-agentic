import { CommandOutcomeUnknown, type GameClient } from "./client";
import type { CommandKey, GameCommandArgs, GameCommandResult, Mutation } from "./protocol";

type Action = Exclude<Mutation, "chat">;
type Act = <K extends Action>(event: K, ...args: GameCommandArgs[K]) => Promise<GameCommandResult>;

// A trusted host owns the client. Give a controller a single-use turn, never
// the session token or the socket. All gameplay shares one writer.
export class CommandControl {
  private epoch = 0;
  private manual = false;
  private running?: Promise<GameCommandResult>;
  private uncertain?: CommandKey;

  constructor(private readonly client: GameClient) {}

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

  private async turn(epoch: number): Promise<Act> {
    const view = await this.client.observe();
    let used = false;
    return async (event, ...args) => {
      if (used || epoch !== this.epoch) throw new Error("Turn superseded");
      used = true;
      return this.dispatch(() => this.client.submit(this.client.prepare(view, event, ...args)));
    };
  }

  async controllerTurn(): Promise<Act> {
    if (this.manual) throw new Error("Manual control is active");
    return this.turn(++this.epoch);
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
      const act = await this.turn(epoch);
      return await act(event, ...args);
    } finally {
      this.manual = false;
      this.epoch++;
    }
  }

  async reconcile() {
    const key = this.uncertain;
    if (!key) return;
    const receipt = await this.client.outcome(key);
    if (receipt.status === "applied" || receipt.status === "rejected") {
      await this.client.observe();
      if (key === this.uncertain) this.uncertain = undefined;
    }
    return receipt;
  }
}
