import { ConsumableDefinition, ItemDefinition } from "../types/item";
import { ItemTag } from "../types/itemenums";
import * as CanTarget from "./CanTarget";
import { FloorInstance } from "../dungeongeneration/types";
import { Location } from "../types/Location";
import getLocations from "../locations";
import { randInRangeInt } from "../utils";
import { getIo } from "../ClientFriendlyIo";
import * as Abilities from "./Abilities";

export function teleportScroll(depth: number): ConsumableDefinition {
  const displayDepth = depth + 1;
  return {
    getName: `Teleport Scroll (Depth ${displayDepth})`,
    tags: [ItemTag.Consumable],
    description: `A scroll that teleports you to a random room at depth ${displayDepth}.`,
    getWeight: 0.1,
    getSellValue: 25 * depth,
    getAbilities: [
      {
        name: `Teleport to Depth ${displayDepth}`,
        getDescription: `Teleport to a random room at depth ${displayDepth}.`,
        getCooldown: 5,
        getTargetCount: 1,
        canTarget: CanTarget.isSelf,
        activate: (creature, targets) => {
          const target = targets[0];
          if (!target) return false;

          const possibleLocations: Location[] = [];
          for (const location of Object.values(getLocations())) {
            if (
              "floor" in location &&
              (location.floor as FloorInstance).depth === depth
            ) {
              possibleLocations.push(location);
            }
          }

          if (possibleLocations.length === 0) return false;

          const randomLocation =
            possibleLocations[randInRangeInt(0, possibleLocations.length - 1)];

          getLocations()[creature.location].exit(creature);
          randomLocation.enter(creature);

          getIo().sendMsgToPlayer(
            creature._id.toString(),
            `You teleport to a random room at depth ${displayDepth}.`
          );

          return true;
        },
      },
    ],
  };
}

export function healthPotion(strength: number): ConsumableDefinition {
  return {
    getName: `Health Potion (${strength})`,
    tags: [ItemTag.Consumable],
    description: `A red solution in a small bottle. Can restore ${strength} health.`,
    getWeight: 0.5,
    getSellValue: 10,
    getAbilities: (creature, item) => [
      Abilities.heal("Heal", `Heal ${strength} health.`, 0.1, strength),
    ],
  };
}
