import type {
  GameState, Inventory as InventoryView, ItemTooltipView, ItemView, AbilityWithSource as ActionView,
  Recipe as RecipeView, Interaction as MenuView, LocationMap as MapView,
} from "@rmud3/sdk/protocol";
import type { GameState as DomainState, Targetable } from "@rmud3/core/types/types";
import type { AbilityWithSource } from "@rmud3/core/types/Ability";
import { getAbilitySourceName } from "@rmud3/core/types/Ability";
import { getValidTargets } from "@rmud3/core/entityutils";
import { gameNow } from "@rmud3/core/gameTimers";
import { currentWorld } from "@rmud3/core/worldState";
import { getFromOptionalFunc, isInTown } from "@rmud3/core/utils";
import { getXpForNextLevel } from "@rmud3/core/gamedata/levelling";
import { xpForNextGuildLevel } from "@rmud3/core/types/Guild";

import type Inventory from "@rmud3/core/types/Inventory";
import type Recipe from "@rmud3/core/types/Recipe";
import type { LocationId } from "@rmud3/core/gamedata/rawLocations";
import { type ActivatableItemDefinition, ItemInstance, equipmentSlotToMaxEquipped, type EquipmentDefinition } from "@rmud3/core/types/item";
import { ItemTag } from "@rmud3/core/types/itemenums";
import items, { type ItemId } from "@rmud3/core/gamedata/items";
import statusEffects from "@rmud3/core/gamedata/statusEffects";
import reforges from "@rmud3/core/gamedata/Reforges";
import AbilityScore from "@rmud3/core/types/AbilityScore";
import { REFORGE_COST } from "@rmud3/core/gamedata/interactions/reforgeInteraction";
import { guardsFor, guildVersion, runId } from "./guards";
import { itemRef, abilityRef } from "./references";

function targetId(target: Targetable) {
  return "_id" in target ? target._id.toString() : target.id;
}

import type { PlayerInstance } from "@rmud3/core/types/entities/player";

function itemBase(self: PlayerInstance, data: ItemInstance, currency: string) {
  // Persisted equipment and vault entries can be plain records.
  const item = typeof data.getName === "function" ? data : Object.assign(
    new ItemInstance(data.definitionId, data.amount), data
  );
  const def = items[item.definitionId];
  const equipment = def.tags.includes(ItemTag.Equipment);
  const gear = equipment ? def as EquipmentDefinition : undefined;
  const forge = item.reforge && reforges[item.reforge];
  const getAbilities = (def as ActivatableItemDefinition<ItemInstance>).getAbilities;
  const rawAbilities = getAbilities ? getFromOptionalFunc(getAbilities, self, item) : [];
  const bonuses = Object.values(AbilityScore).map(score => ({
    score, value: getFromOptionalFunc(gear?.getAbilityScores?.[score], self, item, score) ?? 0,
  })).filter(bonus => bonus.value !== 0);
  const resistances = gear?.getDamageResistances
    ? getFromOptionalFunc(gear.getDamageResistances, self, item) : [];
  return {
    item, gear, rawAbilities,
    fields: {
      name: item.getName(), amount: item.amount, description: def.description, tags: def.tags,
      equipment, slot: gear?.slot, slotCapacity: gear?.slot && equipmentSlotToMaxEquipped[gear.slot],
      weight: getFromOptionalFunc(def.getWeight, item),
      value: getFromOptionalFunc(def.getSellValue, item), currency,
      bonuses, resistances,
      reforge: forge ? { name: forge.name, description: getFromOptionalFunc(forge.getDescription, self, item) } : undefined,
    },
  };
}

export function projectItemTooltip(
  self: PlayerInstance,
  data: ItemInstance,
  currency = new ItemInstance("money", 1).getName(),
): ItemTooltipView {
  const { item, rawAbilities, fields } = itemBase(self, data, currency);
  return {
    ...fields,
    abilities: rawAbilities.map(ability => ({
      ability: {
        name: ability.name,
        description: getFromOptionalFunc(ability.getDescription, self, item),
        cooldown: getFromOptionalFunc(ability.getCooldown, self, item),
        targetCount: getFromOptionalFunc(ability.getTargetCount, self, item),
      },
      source: { name: getAbilitySourceName(item) },
    })),
  };
}

// Only client-visible fields go on the wire. Never serialize a whole character,
// session, guild or room and then attempt to strip private data.
export function projectState(state: DomainState, revision: number, selectionId: string): GameState {
  const { self, progress, location, map, guild } = state;
  const crafting = self.getCraftingInventory();
  const currency = new ItemInstance("money", 1).getName();

  function action({ ability, source }: AbilityWithSource): ActionView {
    const id = abilityRef({ ability, source });
    return {
      ability: {
        id, name: ability.name,
        description: getFromOptionalFunc(ability.getDescription, self, source),
        cooldown: getFromOptionalFunc(ability.getCooldown, self, source),
        targetCount: getFromOptionalFunc(ability.getTargetCount, self, source),
        targetIds: getValidTargets(self, { ability, source }).map(targetId),
      },
      source: {
        definitionId: source.definitionId,
        name: getAbilitySourceName(source),
        canActAt: source.canActAt.getTime(),
        lastActedAt: source.lastActedAt.getTime(),
        amount: "amount" in source ? source.amount : undefined,
      },
    };
  }

  function itemView(data: ItemInstance): ItemView {
    const { item, rawAbilities, fields } = itemBase(self, data, currency);
    return {
      ...fields,
      ref: itemRef(item), canActAt: item.canActAt.getTime(), definitionId: item.definitionId,
      canEquip: fields.equipment && self.equipment.canEquip(self, item),
      count: crafting.getCount(item),
      abilities: rawAbilities.map(ability => action({ ability, source: item })),
    };
  }

  function inventory(bag: Inventory): InventoryView {
    const counts: Record<string, number> = {};
    const stacks = bag.getItems();
    for (const stack of stacks) counts[stack.definitionId] = (counts[stack.definitionId] ?? 0) + stack.amount;
    return { items: stacks.map(itemView), usedWeight: bag.getUsedWeight(), maxWeight: bag.getMaxWeight(), counts };
  }

  function recipe(r: Recipe): RecipeView {
    return {
      input: r.input,
      ingredients: Object.entries(r.input).map(([id, amount]) => itemView(new ItemInstance(id as ItemId, amount))),
      output: r.output.map(itemView),
      inputText: r.getInputText(), outputText: r.getOutputText(),
      hasInput: r.hasInput(crafting), hasRoomForOutput: r.hasRoomForOutput(crafting),
    };
  }

  const publicMap: MapView = {
    locations: map.locations.map(floor => floor.map(row => row.map(cell => cell ?? null))),
    visited: { ...map.visited }, exits: {}, depths: {}, directions: {},
  };
  for (const id of Object.keys(map.visited) as LocationId[]) {
    publicMap.exits[id] = map.getExitDirections(id);
    publicMap.depths[id] = map.getDepth(id);
  }
  for (const exit of location.exits) {
    publicMap.directions[exit.id] = map.getDirection(location.id, exit.id);
  }

  return {
    version: 2, revision, selectionId, worldRunId: runId(), issuedAt: Date.now(),
    guards: { ...guardsFor(self, state.interactions), guild: guildVersion(guild) }, serverTime: gameNow(), dungeonEpoch: currentWorld().dungeonEpoch,
    self: {
      _id: self._id.toString(), name: self.name, saveName: self.saveName, location: self.location,
      difficulty: self.difficulty, health: self.health, maxHealth: self.getMaxHealth(),
      level: self.level, xp: self.xp, nextLevelXp: getXpForNextLevel(self.level),
      previousLevelXp: self.level ? getXpForNextLevel(self.level - 1) : 0,
      abilityScoreIncreases: self.abilityScoreIncreases,
      abilityScores: self.abilityScores,
      effectiveAbilityScores: Object.fromEntries(Object.values(AbilityScore).map(score => [score, self.getAbilityScore(score)])),
      completedQuests: self.completedQuests,
      statusEffects: self.statusEffects.map(effect => ({
        name: statusEffects[effect.definitionId].name,
        description: getFromOptionalFunc(statusEffects[effect.definitionId].getDescription, effect),
        strength: effect.strength, expiresAt: effect.expiresAt.getTime(),
      })),
      abilities: self.getAbilities().map(action),
      inventory: inventory(self.inventory),
      equipment: { items: self.equipment.items.map(itemView), capacity: self.equipment.getCapacity(self) },
      vault: { inventory: inventory(self.vault.inventory), level: self.vault.level },
      craftingInventory: inventory(crafting),
      pinnedRecipe: self.pinnedRecipe && recipe(self.pinnedRecipe),
      inTown: isInTown(self.location), reforgeCost: REFORGE_COST, currency,
    },
    progress: { _id: progress._id.toString(), playerInstanceId: progress.playerInstanceId.toString() },
    location: {
      id: location.id, name: location.name, description: getFromOptionalFunc(location.description, self) ?? "", exits: location.exits,
      entities: location.entities.map(entity => ({
        _id: entity._id.toString(), definitionId: entity.definitionId, name: entity.name,
        interactable: entity.interactable,
        ...("health" in entity ? { health: Number(entity.health), maxHealth: Number("maxHealth" in entity && entity.maxHealth) } : {}),
      })),
    },
    guild: guild && {
      _id: guild._id.toString(), name: guild.name, owner: guild.owner?.toString(),
      level: guild.level, xp: guild.xp, nextLevelXp: xpForNextGuildLevel(guild.level),
      perks: guild.getPerks(), memberInstances: guild.memberInstances.map(member => ({
        _id: member._id.toString(), name: member.name, level: member.level,
        isOnline: member.isOnline, isOwner: member.isOwner,
      })),
    },
    interactions: state.interactions.map((menu): MenuView => ({
      type: menu.type, title: menu.title, actions: menu.actions, entityId: menu.entityId.toString(),
      inventory: menu.inventory && inventory(menu.inventory),
      recipes: menu.recipes?.map(recipe),
    })),
    messages: state.messages, chatMessages: state.chatMessages, map: publicMap,
    minutesTillDungeonRegeneration: state.minutesTillDungeonRegeneration,
  };
}
