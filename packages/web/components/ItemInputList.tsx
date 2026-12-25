import type { Inventory, ItemView, PlayerView as PlayerInstance } from "@rmud3/sdk";
import ItemTooltip from "./ItemTooltip";

export default function ItemInputList({
  items,
  inventory,
  self,
}: {
  items: ItemView[];
  inventory: Inventory;
  self: PlayerInstance;
}) {
  return (
    <>
      {items.map((item, index, arr) => (
        <span key={item.ref}>
          <span
            className={`${
              (inventory.counts[item.definitionId] ?? 0) < item.amount ? "text-red-500" : ""
            } tooltip`}
          >
            {item.name} x{item.amount} (
            {(inventory.counts[item.definitionId] ?? 0)})
            <ItemTooltip
              item={item}
              creature={self}
              side="right"
            />
          </span>
          {index < arr.length - 1 ? ", " : ""}
        </span>
      ))}
    </>
  );
}
