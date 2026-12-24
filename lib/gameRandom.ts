import Rand from "rand-seed";

// The server owns one world at a time. Reset its stream before world creation.
let rng: Rand | undefined;

export function setGameSeed(seed: string | undefined) {
  rng = seed === undefined ? undefined : new Rand(seed);
}

export function getGameRng(): Rand {
  // Standalone tools and browser previews can run without a game server.
  return rng ??= new Rand(crypto.getRandomValues(new Uint32Array(4)).join("-"));
}

export function gameRandom(): number {
  return getGameRng().next();
}
