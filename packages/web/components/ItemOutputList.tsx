import type { Inventory } from "@rmud3/sdk";
import type { ItemView as ItemInstance } from "@rmud3/sdk";
import ItemTooltip from "./ItemTooltip";
import type { PlayerView as PlayerInstance } from "@rmud3/sdk";

export default function ItemOutputList({
  items,
  inventory,
  self,
}: {
  items: ItemInstance[];
  inventory: Inventory;
  self: PlayerInstance;
}) {
  return (
    <>
      {items.map((item, index) => (
        <span key={index} className="tooltip">
          {item.name} x{item.amount} ({item.count})
          <ItemTooltip item={item} creature={self} />
        </span>
      ))}
    </>
  );
}
