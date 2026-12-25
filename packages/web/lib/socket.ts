import { createContext, useContext } from "react";
import { CommandOutcomeUnknown, createClient, type GameState, type Mutation, type GameCommandArgs } from "@rmud3/sdk";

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

export const DecisionState = createContext<GameState | undefined>(undefined);

// Bind click handlers to the render that displayed the menu or target. A
// subsequent network packet must not silently change the user's decision.
export function useGameCommand() {
  const state = useContext(DecisionState);
  return <K extends Mutation>(event: K, ...args: GameCommandArgs[K]) =>
    sendFrom(state, event, ...args);
}

export async function sendFrom<K extends Mutation>(
  state: GameState | undefined, event: K, ...args: GameCommandArgs[K]
) {
  const report = (message: string) => errorListeners.forEach(listener => listener(message));
  try {
    const result = state
      ? await client.submit(client.prepare(state, event, ...args))
      : await client.command(event, ...args);
    if (!result.success) {
      if (result.code === "EXPIRED" || result.code === "STALE_STATE") {
        await client.observe().catch(() => undefined);
      }
      report(result.message);
    }
    return result;
  } catch (error) {
    if (error instanceof CommandOutcomeUnknown && error.key && client.connected) {
      const receipt = await client.outcome(error.key).catch(() => undefined);
      await client.observe().catch(() => undefined);
      if (receipt && "result" in receipt) {
        if (!receipt.result.success) report(receipt.result.message);
        return receipt.result;
      }
    }
    report("No confirmation. Check your game state before trying again.");
    return undefined;
  }
}
