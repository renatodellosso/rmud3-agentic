// Codes are stable for clients. Messages can be shown directly to players.
const errors = {
  STALE_STATE: "The game has changed. Observe again before acting.",
  EXPIRED: "This command has expired.",
  ID_CONFLICT: "This command ID was already used for another action.",
  BUSY: "Another action is in progress.",
  RATE_LIMITED: "Too many requests. Please wait.",
  OUTCOME_UNKNOWN: "The outcome is unknown. Check the game state.",

  UNAUTHENTICATED: "Sign in to play.",
  NO_PLAYER: "Select a character first.",
  NOT_OWNER: "This connection no longer controls this character.",
  INVALID_ARGUMENT: "Invalid command arguments.",
  DEAD: "You cannot do that while dead.",
  INVALID_EXIT: "You cannot move there from this location.",
  UNKNOWN_ABILITY: "You do not have that ability.",
  COOLDOWN: "That ability is still on cooldown.",
  INVALID_TARGET: "Choose valid targets for that ability.",
  ABILITY_FAILED: "The ability had no effect.",
  NOT_FOUND: "That target is unavailable.",
  FORBIDDEN: "You cannot do that.",
  ALREADY_OPEN: "This interaction is already open.",
  NOT_OPEN: "Open the interaction first.",
  STALE_INTERACTION: "This interaction is no longer available.",
  INVALID_ACTION: "That action is unavailable.",
  MISSING_INPUT: "You don't have the required items.",
  NO_SPACE: "There is not enough space.",
  ITEM_NOT_FOUND: "That item is unavailable.",
  CANNOT_EQUIP: "You cannot equip that item.",
  NOTHING_TO_LOOT: "There is nothing to loot here.",
  INVALID_MESSAGE: "Enter a message of 1 to 400 characters.",
  INTERNAL_ERROR: "The server could not confirm the outcome. Check the current game state.",
};

export type GameCommandFailure = {
  success: false;
  code: keyof typeof errors;
  message: string;
};

export type GameCommandResult = { success: true } | GameCommandFailure;

export function failure(code: GameCommandFailure["code"]): GameCommandFailure {
  return { success: false, code, message: errors[code] };
}
