export * from "./views";
export * from "./commands";
import type { GameState, PlayerSave, ItemReference, Transfer, Difficulty } from "./views";

export type GameCommandFailure = {
  success: false;
  code: "STALE_STATE" | "EXPIRED" | "ID_CONFLICT" | "BUSY" | "RATE_LIMITED" | "OUTCOME_UNKNOWN" | "UNAUTHENTICATED" | "NO_PLAYER" | "NOT_OWNER" | "INVALID_ARGUMENT" | "DEAD" | "INVALID_EXIT" | "UNKNOWN_ABILITY" | "COOLDOWN" | "INVALID_TARGET" | "ABILITY_FAILED" | "NOT_FOUND" | "FORBIDDEN" | "ALREADY_OPEN" | "NOT_OPEN" | "STALE_INTERACTION" | "INVALID_ACTION" | "MISSING_INPUT" | "NO_SPACE" | "ITEM_NOT_FOUND" | "CANNOT_EQUIP" | "NOTHING_TO_LOOT" | "INVALID_MESSAGE" | "INTERNAL_ERROR";
  message: string;
};

// An acknowledgment describes the command effect, not delivery of a snapshot or durability.
export type GameCommandResult = { success: true } | GameCommandFailure;

export interface GameCommandArgs {
  requestGameState: [];
  move: [newLocationId: string];
  activateAbility: [abilityId: string, targetIds: string[]];
  startInteraction: [entityId: string];
  interact: [entityId: string, action: string | number | Transfer];
  equip: [item: ItemReference];
  unequip: [item: ItemReference];
  dropItem: [item: ItemReference, amount: number];
  kickGuildMember: [guildId: string, memberId: string];
  chat: [message: string];
  quickLoot: [];
  pinRecipe: [entityId: string, recipeIndex: number];
}

export type GameCommand = keyof GameCommandArgs;
export type GameAck = (result: GameCommandResult) => void;

export type GameEvents = {
  [K in GameCommand]: (...args: [...GameCommandArgs[K], ack?: GameAck]) => void;
};


export interface ServerEvents {
  snapshot: (state: GameState) => void;
  addMessage: (text: string) => void;
  tookDamage: (amount: number) => void;
  died: () => void;
}

export interface AccountEvents {
  signIn: (
    email: string,
    password: string,
    /**
     * If the sessionId is undefined, the sign in failed.
     */
    callback: (sessionId: string | undefined) => void
  ) => void;
  signUp: (
    email: string,
    username: string,
    password: string,
    callback: (sessionId: string | undefined, error: string | undefined) => void
  ) => void;
  setSessionId: (
    sessionId: string,
    callback: (success: boolean) => void
  ) => void;
  getSaveSelectPageData: (
    callback: (
      saves: string,
      discordLinkCode: string,
      linkedDiscordAccount: boolean,
      primarySaveId: string | undefined
    ) => void
  ) => void;
  setPrimarySave: (instanceId: string) => void;
  createNewSave: (saveName: string, difficulty: Difficulty, ready?: (result?: GameCommandResult) => void) => void;
  selectSave: (progressId: string, ready?: (result?: GameCommandResult) => void) => void;
  deleteSave: (progressId: string) => void;
}

export type Mutation = Exclude<GameCommand, "requestGameState">;
export type Intent = {
  [K in Mutation]: { event: K; args: GameCommandArgs[K] }
}[Mutation];

export type CommandKey = { worldRunId: string; commandId: string };
export type PreparedCommand = CommandKey & {
  selectionId: string;
  observedRevision: number;
  expiresAt: number;
  origin: string;
  dungeonEpoch: number;
  guard: string;
  intent: Intent;
};

export type Receipt =
  | { status: "pending" | "unknown" }
  | { status: "applied" | "rejected"; result: GameCommandResult };

export interface CommandEvents {
  execute: (packet: PreparedCommand, ack: GameAck) => void;
  receipt: (key: CommandKey, ack: (receipt: Receipt) => void) => void;
  requestGameState: (ack: GameAck) => void;
}

export type ClientEvents = AccountEvents & CommandEvents & { ping: (done: () => void) => void };
