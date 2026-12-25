import { failure } from "../../types/gameCommand";
import { EntityInstance, Interaction, InteractionResult } from "../../types/entity";
import Inventory from "../../types/Inventory";
import { ItemInstance } from "../../types/item";
import { PlayerInstance } from "../../types/entities/player";
import { savePlayer } from "../../utils";
import { EJSON } from "bson";

export default function inventoryInteraction(
  entity: EntityInstance,
  player: PlayerInstance,
  interaction: Interaction | undefined,
  action: any,
  inventory: Inventory,
  title: string
): InteractionResult {
  if (interaction === undefined) {
    // Initialize interaction if not provided
    return {
      entityId: entity._id,
      type: "container",
      inventory,
      title,
    };
  }

  if (action === "exit") return undefined;

  if (typeof action !== "string") return failure("INVALID_ACTION");
  let parsedAction: { item: ItemInstance; insert: boolean };
  try {
    parsedAction = EJSON.parse(action);
  } catch {
    return failure("INVALID_ARGUMENT");
  }
  if (!parsedAction) return failure("INVALID_ARGUMENT");

  const item: ItemInstance = parsedAction.item;
  if (typeof parsedAction.insert !== "boolean" || !Number.isSafeInteger(item?.amount) || item.amount <= 0) {
    return failure("INVALID_ARGUMENT");
  }
  const source = parsedAction.insert ? player.inventory : inventory;
  const destination = parsedAction.insert ? inventory : player.inventory;
  const stored = source.get(item);
  if (!stored) return failure("ITEM_NOT_FOUND");

  const transfer = EJSON.parse(EJSON.stringify(stored)) as ItemInstance;
  transfer.amount = Math.min(stored.amount, item.amount);
  transfer.amount = destination.add(transfer);
  if (!transfer.amount) return failure("NO_SPACE");
  source.remove(transfer);
  savePlayer(player);

  return {
    ...interaction,
    inventory,
  };
}
