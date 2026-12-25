import { createHash, randomUUID } from "node:crypto";
import { currentWorld } from "@rmud3/core/worldState";
import getLocations from "@rmud3/core/locations";
import { ContainerInstance } from "@rmud3/core/types/entities/container";
import type { PlayerInstance } from "@rmud3/core/types/entities/player";
import type { Interaction } from "@rmud3/core/types/entity";
import type { ItemInstance } from "@rmud3/core/types/item";
import type Guild from "@rmud3/core/types/Guild";
import type { GameState } from "@rmud3/sdk/protocol";

const identities = new WeakMap<object, string>();

// Process-local identities distinguish replacements with identical display data.
// They are never serialized into player saves.
export function identity(object: object) {
  let id = identities.get(object);
  if (!id) {
    id = randomUUID();
    identities.set(object, id);
  }
  return id;
}

export function runId() {
  return identity(currentWorld());
}

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url");
}

function stack(item: ItemInstance) {
  return [identity(item), item.definitionId, item.reforge, item.guildId, item.guildName, item.amount];
}

export function guildVersion(guild?: Guild) {
  return guild ? fingerprint([guild._id, guild.owner, guild.members]) : "";
}

export function guardsFor(player: PlayerInstance, interactions: Interaction[]): GameState["guards"] {
  const bag = fingerprint(player.inventory.getItems().map(stack));
  const gear = fingerprint(player.equipment.items.map(stack));
  const room = getLocations()[player.location];
  const loot = fingerprint(Array.from(room.entities)
    .filter((entity): entity is ContainerInstance => entity instanceof ContainerInstance)
    .filter(entity => entity.inventory.getItems().length > 0)
    .map(entity => [entity._id, entity.inventory.getItems().map(stack)]));
  const menus = Object.fromEntries(interactions.map(menu => {
    const contents = menu.inventory?.getItems().map(stack);
    const recipes = menu.recipes?.map(recipe => [recipe.input, recipe.output.map(stack)]);
    const resources = menu.type === "reforge" || menu.recipes
      ? player.getCraftingInventory().getItems().map(stack) : undefined;
    return [menu.entityId.toString(), fingerprint([
      identity(menu), menu.actions, recipes, resources, contents, bag, gear, player.vault.level, player.guildId, player.guildLevel,
    ])];
  }));
  return { bag, gear, loot, menus, guild: "" };
}
