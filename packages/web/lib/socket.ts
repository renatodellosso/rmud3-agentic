import { createClient, type GameCommand, type GameCommandArgs } from "@rmud3/sdk";

// Browser policy (storage, UI errors and a shared connection) belongs here.
// A controller can independently call createClient({ url }).
export const client = createClient({ autoConnect: typeof window !== "undefined",
  url: process.env.NODE_ENV === "development" && typeof window !== "undefined"
    ? location.protocol + "//" + location.hostname + ":" + (process.env.NEXT_PUBLIC_SOCKET_PORT || "4000")
    : undefined, });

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
    const result = await client.command(event, ...args);
    if (!result.success) errorListeners.forEach(report => report(result.message));
    return result;
  } catch {
    errorListeners.forEach(report => report("No response from the server. Check your game state before trying again."));
    return undefined;
  }
}
