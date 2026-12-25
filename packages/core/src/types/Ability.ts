import type Guild from "./Guild";
import type { ObjectId } from "bson";
import items from "../gamedata/items";
import { CreatureInstance } from "./entities/creature";
import { ItemInstance } from "./item";
import { Targetable } from "./types";
import { OptionalFunc } from "./types";
import { StatusEffectInstance } from "./statuseffect";
import statusEffects from "../gamedata/statusEffects";
import { getFromOptionalFunc } from "../utils";
import reforges from '../gamedata/Reforges';

export type AbilitySource =
  | ItemInstance
  | CreatureInstance
  | StatusEffectInstance;

// Membership abilities need an authoritative guild read before spending
// their source. The dispatcher holds the guild lock through persistence.
export interface MembershipChange {
  guild?: Guild;
  changed?: Guild;
}

type Ability = {
  guildToJoin?: ObjectId;
  name: string;
  getDescription: OptionalFunc<string, [CreatureInstance, AbilitySource]>;
  /**
   * @returns the cooldown in milliseconds
   */
  getCooldown: OptionalFunc<number, [CreatureInstance, AbilitySource]>;
  getTargetCount: OptionalFunc<number, [CreatureInstance, AbilitySource]>;
  canTarget: OptionalFunc<
    boolean,
    [CreatureInstance, Targetable, AbilitySource]
  >;
  /**
   * @returns
   */
  activate: (
    creature: CreatureInstance,
    targets: Targetable[],
    source: AbilitySource,
    membership?: MembershipChange
  ) => boolean;
};

export default Ability;

export type AbilityWithSource = {
  ability: Ability;
  source: AbilitySource;
};

export function getAbilitySourceName(source: AbilitySource): string {
  if (source instanceof CreatureInstance) {
    return source.name;
  } else if ("definitionId" in source && "amount" in source) {
    const item = items[source.definitionId];

    if (!item) {
      throw new Error(
        `Item with definitionId ${source.definitionId} not found`
      );
    }

    return getFromOptionalFunc(item.getName, source);
  } else {
    return statusEffects[source.definitionId]?.name || "Unknown Source";
  }
}
