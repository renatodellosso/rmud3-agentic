import {
  CommandControl,
  CommandOutcomeUnknown,
  commandGuard,
  createClient,
  type ControllerTurn,
  type Difficulty,
  type GameClient,
  type GameCommandArgs,
  type GameCommandResult,
  type GameState,
  type Intent,
  type Mutation,
} from "@rmud3/sdk";
import { commandLifetimeMs } from "@rmud3/sdk/protocol";
import { EventBuffer, type HostEvent } from "./events.js";
import { projectView, retryHintFor, summarizeState, type RetryHint, type ViewOptions } from "./format.js";

export type AgentCredentials =
  | { email: string; password: string }
  | { sessionId: string }
  | { autoProvision: true; email: string; username: string; password: string };

export type HostOptions = {
  url: string;
  credentials?: AgentCredentials;
  saveId?: string;
  timeoutMs?: number;
  maxWaitMs?: number;
  allowAccountTools?: boolean;
  allowGuildKick?: boolean;
  client?: GameClient;
};

export type ActionName = Exclude<Mutation, "chat">;

export type ActionOutcome =
  | {
      ok: true;
      state?: ReturnType<typeof projectView>;
      events: HostEvent[];
      summary: string;
      warning?: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
      retryHint: RetryHint;
      state?: ReturnType<typeof projectView>;
      summary?: string;
      events: HostEvent[];
      remainingMs?: number;
    };

export class GameHost {
  readonly client: GameClient;
  readonly control: CommandControl;
  readonly events = new EventBuffer();
  readonly allowAccountTools: boolean;
  readonly allowGuildKick: boolean;
  readonly maxWaitMs: number;
  private readonly credentials?: AgentCredentials;
  private saveId?: string;
  private activeTurn?: ControllerTurn;
  private latestState?: GameState;
  private uncertain = false;
  private uncertainWorldRunId?: string;
  private authenticated = false;
  private reattach = false;
  private readonly disposers: Array<() => void> = [];
  private disposed = false;

  constructor(options: HostOptions) {
    this.credentials = options.credentials;
    this.saveId = options.saveId;
    this.allowAccountTools = options.allowAccountTools ?? false;
    this.allowGuildKick = options.allowGuildKick ?? true;
    this.maxWaitMs = options.maxWaitMs ?? 10_000;
    this.client = options.client ?? createClient({
      url: options.url,
      timeoutMs: options.timeoutMs ?? 5000,
      autoConnect: false,
    });
    this.control = new CommandControl(this.client);
    this.disposers.push(
      this.client.on("snapshot", state => { this.latestState = state; }),
      this.client.on("addMessage", text => this.events.push({ type: "message", text, at: Date.now() })),
      this.client.on("tookDamage", amount => this.events.push({ type: "tookDamage", amount, at: Date.now() })),
      this.client.on("died", () => this.events.push({ type: "died", at: Date.now() })),
      this.client.on("connect", () => this.events.push({ type: "connect", at: Date.now() })),
      this.client.on("disconnect", () => {
        this.activeTurn = undefined;
        if (this.authenticated) this.reattach = true;
        this.events.push({ type: "disconnect", at: Date.now() });
      }),
    );
  }

  private async waitForConnect(timeoutMs = 5000) {
    if (this.client.connected) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Timed out connecting to game server"));
      }, timeoutMs);
      const off = this.client.on("connect", () => {
        clearTimeout(timer);
        off();
        resolve();
      });
      this.client.connect();
    });
  }

  private async authenticate() {
    if (!this.credentials) return;
    if ("sessionId" in this.credentials) {
      const ok = await this.client.resume(this.credentials.sessionId);
      if (!ok) throw new Error("Failed to resume configured session");
    } else if ("autoProvision" in this.credentials) {
      const existing = await this.client.signIn(this.credentials.email, this.credentials.password);
      if (!existing) {
        const created = await this.client.signUp(
          this.credentials.email,
          this.credentials.username,
          this.credentials.password
        );
        if (!created.sessionId) {
          throw new Error(created.error ?? "Failed to auto-provision agent account");
        }
      }
    } else {
      const token = await this.client.signIn(this.credentials.email, this.credentials.password);
      if (!token) throw new Error("Failed to sign in with configured credentials");
    }
    this.authenticated = true;
  }

  async ensureSession(selectConfiguredSave = true) {
    if (this.disposed) throw new Error("Game host has been disposed");
    await this.waitForConnect();
    if ((!this.authenticated || (this.reattach && this.credentials && "email" in this.credentials)) && this.credentials) {
      await this.authenticate();
    }
    if (selectConfiguredSave && this.authenticated && !this.saveId && !this.latestState) {
      const { saves, primarySaveId } = await this.client.listSaves();
      const preferred = saves.find(save => save.instance._id === primarySaveId) ?? saves[0];
      if (preferred) {
        this.saveId = preferred.progress._id;
      }
    }
    if (selectConfiguredSave && this.saveId && (!this.latestState || this.reattach)) {
      const state = await this.client.selectSave(this.saveId);
      this.latestState = state;
      this.reattach = false;
    } else if (this.reattach && !this.saveId) {
      this.reattach = false;
    }
  }

  async listSaves() {
    await this.ensureSession(false);
    const { saves, primarySaveId } = await this.client.listSaves();
    return {
      saves: saves.map(save => ({
        progressId: save.progress._id,
        instanceId: save.instance._id,
        name: save.instance.name,
        saveName: save.instance.saveName,
        difficulty: save.instance.difficulty,
      })),
      primarySaveId,
    };
  }

  async selectSave(progressId: string) {
    await this.ensureSession(false);
    await this.client.selectSave(progressId);
    this.saveId = progressId;
    return this.observe();
  }

  async createSave(saveName: string, difficulty: Difficulty) {
    await this.ensureSession(false);
    const created = await this.client.createSave(saveName, difficulty);
    this.saveId = created.progress._id;
    return this.observe();
  }

  deleteSave(progressId: string) {
    if (!this.allowAccountTools) throw new Error("Account tools are disabled");
    this.client.deleteSave(progressId);
    return { ok: true, deletedProgressId: progressId };
  }

  setPrimarySave(instanceId: string) {
    if (!this.allowAccountTools) throw new Error("Account tools are disabled");
    this.client.setPrimarySave(instanceId);
    return { ok: true, primaryInstanceId: instanceId };
  }

  async observe(options?: ViewOptions) {
    await this.ensureSession(true);
    let turn: ControllerTurn;
    try {
      turn = await this.control.controllerTurn();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/select a character/i.test(msg)) {
        throw new Error("No character save exists yet. Call create_save first.");
      }
      if (!this.credentials || !("email" in this.credentials)) throw error;
      this.authenticated = false;
      this.reattach = true;
      await this.ensureSession(true);
      turn = await this.control.controllerTurn();
    }
    this.activeTurn = turn;
    this.latestState = turn.state;
    const events = this.events.drain();
    return {
      ok: true as const,
      state: projectView(turn.state, options),
      events,
      summary: summarizeState(turn.state, events),
    };
  }

  getCachedState(options?: ViewOptions) {
    return this.latestState ? projectView(this.latestState, options) : undefined;
  }

  getStatus() {
    const state = this.latestState;
    return {
      connected: this.client.connected,
      authenticated: this.authenticated,
      activeSaveId: this.saveId,
      revision: state?.revision,
      worldRunId: state?.worldRunId,
      isUncertain: this.uncertain,
      turnRevision: this.activeTurn?.state.revision,
      turnExpiresInMs: this.activeTurn
        ? Math.max(0, this.activeTurn.state.issuedAt + commandLifetimeMs - Date.now())
        : undefined,
      recentEvents: this.events.recent(),
    };
  }

  private resolveAbilityId(state: GameState, requestedId: string): string {
    const entries = state.self.abilities;
    if (entries.some(e => e.ability.id === requestedId)) return requestedId;
    const aliasMatch = /^a(\d+)$/.exec(requestedId);
    if (aliasMatch) {
      const entry = entries[Number(aliasMatch[1])];
      if (entry) return entry.ability.id;
    }
    const wrapped = `[${requestedId}]`;
    if (entries.some(e => e.ability.id === wrapped)) return wrapped;
    const lower = requestedId.trim().toLowerCase();
    const byName = entries.filter(e => e.ability.name.trim().toLowerCase() === lower);
    if (byName.length === 1) return byName[0].ability.id;
    return requestedId;
  }

  private sameDecisionContext<K extends ActionName>(
    before: GameState,
    after: GameState,
    event: K,
    args: GameCommandArgs[K]
  ) {
    if (before.worldRunId !== after.worldRunId ||
        before.location.id !== after.location.id ||
        before.dungeonEpoch !== after.dungeonEpoch ||
        after.self.health <= 0) {
      return false;
    }
    const intent = { event, args } as Intent;
    if (commandGuard(before.guards, intent) !== commandGuard(after.guards, intent)) {
      return false;
    }
    if (event === "move") {
      const exitId = args[0] as string;
      return after.location.exits.some(exit => exit.id === exitId);
    }
    if (event === "startInteraction") {
      const entityId = args[0] as string;
      return after.location.entities.some(entity => entity._id === entityId && entity.interactable);
    }
    if (event === "activateAbility") {
      const [abilityId, targetIds] = args as [string, string[]];
      const match = after.self.abilities.find(entry => entry.ability.id === abilityId);
      if (!match) return false;
      return targetIds.every(id => match.ability.targetIds.includes(id));
    }
    return true;
  }

  private async tryRefreshTurn() {
    try {
      const turn = await this.control.controllerTurn();
      this.activeTurn = turn;
      this.latestState = turn.state;
      return turn;
    } catch {
      return undefined;
    }
  }

  async act<K extends ActionName>(
    observedRevision: number,
    event: K,
    ...args: GameCommandArgs[K]
  ): Promise<ActionOutcome> {
    if (this.uncertain) {
      return {
        ok: false,
        code: "OUTCOME_UNKNOWN",
        message: "Previous action outcome is unresolved. Call reconcile before acting.",
        retryHint: "reconcile_first",
        events: this.events.drain(),
      };
    }
    const turn = this.activeTurn;
    if (!turn) {
      const freshTurn = await this.tryRefreshTurn();
      const state = freshTurn?.state;
      const events = this.events.drain();
      return {
        ok: false,
        code: "STALE_STATE",
        message: "No active observation. Observe before acting.",
        retryHint: "replan_with_new_revision",
        state: state && projectView(state),
        summary: state && summarizeState(state, events),
        events,
      };
    }
    if (turn.state.revision !== observedRevision) {
      const freshTurn = await this.tryRefreshTurn();
      const fresh = freshTurn?.state;
      const events = this.events.drain();
      return {
        ok: false,
        code: "STALE_STATE",
        message: `Expected revision ${fresh?.revision ?? turn.state.revision}, received ${observedRevision}.`,
        retryHint: "replan_with_new_revision",
        state: fresh && projectView(fresh),
        summary: fresh && summarizeState(fresh, events),
        events,
      };
    }

    this.activeTurn = undefined;
    let active = turn;
    let resolvedArgs = args;
    if (event === "activateAbility") {
      const [rawAbilityId, targetIds] = args as [string, string[]];
      const resolvedId = this.resolveAbilityId(turn.state, rawAbilityId);
      if (resolvedId !== rawAbilityId) {
        resolvedArgs = [resolvedId, targetIds] as GameCommandArgs[K];
      }
    }
    if (event === "interact" && typeof resolvedArgs[1] === "string" && resolvedArgs[1] !== "exit") {
      const entityId = resolvedArgs[0] as string;
      const open = turn.state.interactions.find(i => i.entityId === entityId);
      if (open?.type === "crafting") {
        this.activeTurn = turn;
        const events = this.events.drain();
        const maxIdx = Math.max(0, (open.recipes?.length ?? 0) - 1);
        return {
          ok: false,
          code: "INVALID_ACTION",
          message: `This is a crafting/shop menu, not a logOnly menu. Call tool rmud3_craft_or_buy with entityId="${entityId}" and recipeIndex (0..${maxIdx}), not choose_interaction_action.`,
          retryHint: "change_action",
          state: projectView(turn.state),
          summary: summarizeState(turn.state, events),
          events,
        };
      }
    }
    // Slow local LLM inference often outlives the 15s Protocol v2 command TTL.
    // If nothing relevant to this decision changed, silently rebind to a fresh turn
    // rather than weakening server-side expiry or making the model repeat itself.
    if (Date.now() >= active.state.issuedAt + commandLifetimeMs - 500) {
      const freshTurn = await this.tryRefreshTurn();
      if (!freshTurn) {
        const events = this.events.drain();
        return {
          ok: false,
          code: "EXPIRED",
          message: "Command expired and state refresh failed.",
          retryHint: "replan_with_new_revision",
          events,
        };
      }
      if (!this.sameDecisionContext(turn.state, freshTurn.state, event, resolvedArgs)) {
        const events = this.events.drain();
        return {
          ok: false,
          code: "STALE_STATE",
          message: "World changed while deciding. Replan with the updated state.",
          retryHint: "replan_with_new_revision",
          state: projectView(freshTurn.state),
          summary: summarizeState(freshTurn.state, events),
          events,
        };
      }
      this.activeTurn = undefined;
      active = freshTurn;
    }

    let result: GameCommandResult;
    try {
      result = await active.act(event, ...resolvedArgs);
    } catch (error) {
      if (error instanceof CommandOutcomeUnknown) {
        this.uncertain = true;
        this.uncertainWorldRunId = error.key.worldRunId;
        return {
          ok: false,
          code: "OUTCOME_UNKNOWN",
          message: error.message,
          retryHint: "reconcile_first",
          events: this.events.drain(),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      const freshTurn = await this.tryRefreshTurn();
      const fresh = freshTurn?.state;
      const events = this.events.drain();
      return {
        ok: false,
        code: "STALE_STATE",
        message,
        retryHint: "replan_with_new_revision",
        state: fresh && projectView(fresh),
        summary: fresh && summarizeState(fresh, events),
        events,
      };
    }

    if (!result.success) {
      const freshTurn = await this.tryRefreshTurn();
      const fresh = freshTurn?.state;
      const events = this.events.drain();
      let remainingMs: number | undefined;
      if (result.code === "COOLDOWN" && event === "activateAbility") {
        const abilityId = args[0];
        const ability = active.state.self.abilities.find(a => a.ability.id === abilityId);
        if (ability) remainingMs = Math.max(0, ability.source.canActAt - active.state.serverTime);
      }
      let message = result.message;
      if (result.code === "NOT_OPEN" && fresh && !fresh.interactions.some(interaction => interaction.entityId === resolvedArgs[0])) {
        message += " No interaction menu is open for that entity; one-shot entities finish immediately without opening a menu.";
      } else if (
        result.code === "INVALID_ARGUMENT" &&
        event === "interact" &&
        typeof resolvedArgs[1] === "object" &&
        resolvedArgs[1] !== null &&
        "item" in resolvedArgs[1] &&
        fresh
      ) {
        const open = fresh.interactions.find(interaction => interaction.entityId === resolvedArgs[0]);
        if (!open || open.type !== "container") {
          message += " No container interaction is open for that entity. Call start_interaction first, or call rmud3_quick_loot.";
        } else {
          message += " Pass an exact itemRef from Open interactions above (insert=false to withdraw), or call rmud3_quick_loot.";
        }
      }
      return {
        ok: false,
        code: result.code,
        message,
        retryHint: retryHintFor(result.code),
        state: fresh && projectView(fresh),
        summary: fresh && summarizeState(fresh, events),
        events,
        ...(remainingMs !== undefined ? { remainingMs } : {}),
      };
    }

    const nextTurn = await this.tryRefreshTurn();
    const next = nextTurn?.state;
    const events = this.events.drain();
    if (!next) {
      return {
        ok: true,
        events,
        summary: `Action ${event} succeeded, but refreshing state failed. Call observe next.`,
        warning: "post_action_observe_failed",
      };
    }
    let summary = summarizeState(next, events);
    if (event === "startInteraction" && !next.interactions.some(interaction => interaction.entityId === args[0])) {
      summary += "\nNote: Interaction completed and closed immediately (no menu actions available). Check Events above for the result.";
    }
    return {
      ok: true,
      state: projectView(next),
      events,
      summary,
    };
  }

  async chat(message: string) {
    await this.ensureSession(true);
    try {
      const result = await this.client.command("chat", message);
      if (!result.success) {
        return {
          ok: false as const,
          code: result.code,
          message: result.message,
          retryHint: retryHintFor(result.code),
          events: this.events.drain(),
        };
      }
      return { ok: true as const, events: this.events.drain() };
    } catch (error) {
      return {
        ok: false as const,
        code: "OUTCOME_UNKNOWN",
        message: error instanceof Error ? error.message : String(error),
        retryHint: "observe" as const,
        events: this.events.drain(),
      };
    }
  }

  async reconcile(options?: { acceptUnknown?: boolean }) {
    await this.ensureSession(false);
    const receipt = await this.control.reconcile(options);
    if (!receipt) {
      this.uncertain = false;
      const state = (await this.tryRefreshTurn())?.state;
      return {
        ok: true as const,
        status: "none" as const,
        state: state && projectView(state),
        events: this.events.drain(),
      };
    }
    if (receipt.status === "applied" || receipt.status === "rejected") {
      this.uncertain = false;
      this.uncertainWorldRunId = undefined;
      const state = (await this.tryRefreshTurn())?.state;
      return {
        ok: true as const,
        status: receipt.status,
        result: receipt.result,
        state: state && projectView(state),
        events: this.events.drain(),
      };
    }
    if (receipt.status === "unknown") {
      const state = (await this.tryRefreshTurn())?.state;
      if (options?.acceptUnknown || (state && state.worldRunId !== this.uncertainWorldRunId)) {
        this.uncertain = false;
        this.uncertainWorldRunId = undefined;
      }
      return {
        ok: true as const,
        status: receipt.status,
        stillUncertain: this.uncertain,
        state: state && projectView(state),
        events: this.events.drain(),
      };
    }
    return {
      ok: true as const,
      status: receipt.status,
      stillUncertain: this.uncertain,
      events: this.events.drain(),
    };
  }

  async wait(ms: number) {
    const duration = Math.max(0, Math.min(ms, this.maxWaitMs));
    await new Promise(resolve => setTimeout(resolve, duration));
    const observed = await this.observe();
    return { ...observed, waitedMs: duration };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.activeTurn = undefined;
    this.control.dispose();
    for (const off of this.disposers) off();
    this.disposers.length = 0;
    this.client.disconnect();
  }
}
