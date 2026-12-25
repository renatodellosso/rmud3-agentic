import type { GameCommand, GameCommandArgs } from "./types/socketiotypes";
import type { GameCommandResult } from "./types/gameCommand";
import { io, Socket } from "socket.io-client";
import { getSingleton } from "./utils";
import {
  ClientToServerEvents,
  ServerToClientEvents,
} from "./types/socketiotypes";

// "undefined" means the URL will be computed from the `window.location` object
const URL = undefined;
// process.env.NODE_ENV === "production"
//   ? undefined
//   : "http://localhost:3000";

export const socket = getSingleton<
  Socket<ServerToClientEvents, ClientToServerEvents>
>("socket", () => io(URL, { autoConnect: typeof window !== "undefined" }))!;

const errorListeners = new Set<(message: string) => void>();

export function onGameCommandError(listener: (message: string) => void) {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

// A lost acknowledgment leaves the outcome unknown. Never replay an action
// automatically: a purchase or attack may already have taken effect.
export async function sendGameCommand<K extends GameCommand>(
  event: K, ...args: GameCommandArgs[K]
) {
  try {
    const result: GameCommandResult = await socket.timeout(5000).emitWithAck(event as GameCommand, ...args);
    if (!result.success) errorListeners.forEach(report => report(result.message));
    return result;
  } catch {
    errorListeners.forEach(report => report("No response from the server. Check your game state before trying again."));
    return undefined;
  }
}
