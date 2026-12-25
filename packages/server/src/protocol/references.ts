import type { AbilityWithSource } from "@rmud3/core/types/Ability";
import { getAbilitySourceName } from "@rmud3/core/types/Ability";
import type { ItemInstance } from "@rmud3/core/types/item";
import type { TypedSocket } from "../types/socketioserverutils";
import { EJSON } from "bson";
import { getPlayer } from "../types/socketioserverutils";
import type { GameCommand } from "@rmud3/sdk/protocol";

export function itemRef(item: ItemInstance) {
  return JSON.stringify([item.definitionId, item.reforge, item.guildId?.toString(), item.guildName]);
}

export function abilityRef({ ability, source }: AbilityWithSource) {
  return JSON.stringify([ability.name, getAbilitySourceName(source), source.definitionId]);
}

function ref(value: unknown) {
  return value && typeof value === "object" && "ref" in value && typeof value.ref === "string"
    ? value.ref : undefined;
}

// Resolve references against current, authoritative stacks. Keep BSON and
// legacy handler arguments behind the server boundary during the transition.
export function resolveCommand(socket: TypedSocket, event: GameCommand, args: unknown[]) {
  const [first, second] = args;
  const { instance } = getPlayer(socket);
  if (event === "activateAbility") {
    if (args.length !== 2 || !Array.isArray(second)) return;
    const match = instance.getAbilities().find(entry => abilityRef(entry) === first);
    if (!match) return;
    return [first, getAbilitySourceName(match.source), second];
  }
  if (event === "equip" || event === "unequip" || event === "dropItem") {
    const items = event === "unequip" ? instance.equipment.items : instance.inventory.getItems();
    const stored = items.find(item => itemRef(item) === ref(first));
    if (!stored) return;
    if (event === "dropItem") {
      if (args.length !== 2 || !Number.isSafeInteger(second) || Number(second) < 1) return;
      return [EJSON.stringify({ ...stored, amount: second })];
    }
    return args.length === 1 ? [stored] : undefined;
  }
  if (event === "interact" && second !== "exit") {
    const menu = socket.data.session!.interactions.find(i => i.entityId.toString() === first);
    if (menu?.inventory) {
      if (args.length !== 2 || !second || typeof second !== "object" ||
          !("insert" in second) || typeof second.insert !== "boolean" ||
          !("amount" in second) || !Number.isSafeInteger(second.amount) || Number(second.amount) < 1 ||
          !("item" in second)) return;
      const id = ref(second.item);
      const inventory = second.insert ? instance.inventory : menu.inventory;
      const item = inventory.getItems().find(entry => itemRef(entry) === id);
      if (!item) return;
      return [first, EJSON.stringify({ item: { ...item, amount: second.amount }, insert: second.insert })];
    }
  }
  return args;
}
