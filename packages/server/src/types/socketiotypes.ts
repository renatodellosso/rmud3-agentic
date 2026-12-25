import type { GameCommandResult } from "@rmud3/core/types/gameCommand";
import { LocationId } from "@rmud3/core/gamedata/rawLocations";
import Session from "./Session";
import { GameState, PlayerSave, SerializedEJSON } from "@rmud3/core/types/types";
import { ItemInstance } from "@rmud3/core/types/item";
import Difficulty from "@rmud3/core/types/Difficulty";

export interface ServerToClientEvents {
  snapshot: (snapshot: import("@rmud3/sdk/protocol").GameState) => void;
  hello: () => void;
  setGameState: (gameState: SerializedEJSON<GameState>) => void;
  addMessage: (message: string) => void;
  tookDamage: (amount: number) => void;
  died: () => void;
}

/**
 * Gameplay events accept an optional final acknowledgment. A successful
 * result confirms the server applied the command; state snapshots and
 * background saves have their own lifecycle. Never infer failure from silence.
 */
export interface GameCommandArgs {
  requestGameState: [];
  move: [newLocationId: LocationId];
  activateAbility: [abilityId: string, targetIds: string[]];
  startInteraction: [entityId: string];
  interact: [entityId: string, action: string | number];
  equip: [item: ItemInstance];
  unequip: [item: ItemInstance];
  dropItem: [item: ItemInstance];
  kickGuildMember: [guildId: string, memberId: string];
  chat: [message: string];
  quickLoot: [];
  pinRecipe: [entityId: string, recipeIndex: number];
}

export type GameCommand = keyof GameCommandArgs;
export type GameAck = (result: GameCommandResult) => void;

type GameEvents = {
  [K in GameCommand]: (...args: [...GameCommandArgs[K], ack?: GameAck]) => void;
};

export interface ClientToServerEvents extends GameEvents, Omit<import("@rmud3/sdk/protocol").CommandEvents, "requestGameState"> {
  hello: () => void;
  ping: (callback: () => void) => void;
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
      saves: SerializedEJSON<PlayerSave[]>,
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

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  observations?: Map<number, Pick<import("@rmud3/sdk/protocol").GameState,
    "selectionId" | "issuedAt" | "dungeonEpoch" | "guards"> & { origin: string }>;
  revision?: number;
  selectionId?: string;
  session: Session | undefined;
}
