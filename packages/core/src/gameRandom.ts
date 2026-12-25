import Rand from "rand-seed";
import { currentWorld } from "./worldState";

export function setGameSeed(seed: string | undefined) {
  currentWorld().rng = seed === undefined ? undefined : new Rand(seed);
}

export function getGameRng(): Rand {
  // Standalone tools and browser previews can run without a game server.
  const world = currentWorld();
  return world.rng ??= new Rand(
    crypto.getRandomValues(new Uint32Array(4)).join("-")
  );
}

export function gameRandom(): number {
  return getGameRng().next();
}
