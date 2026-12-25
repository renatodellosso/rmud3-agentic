import type { GameState } from "./views";
import type { Intent } from "./index";

// Only include resources this action depends on. A new chat message or a
// different player's movement does not invalidate an inventory decision.
export function commandGuard(guards: GameState["guards"], intent: Intent) {
  switch (intent.event) {
    case "equip":
    case "unequip":
      return guards.bag + ":" + guards.gear;
    case "dropItem":
      return guards.bag;
    case "quickLoot":
      return guards.loot;
    case "pinRecipe":
    case "interact":
      return guards.menus[intent.args[0]] ?? "";
    case "kickGuildMember":
      return guards.guild;
    default:
      return "";
  }
}

export const commandLifetimeMs = 15_000;
