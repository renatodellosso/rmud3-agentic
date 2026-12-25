

import type { PlayerView as PlayerInstance } from "@rmud3/sdk";
import ItemTooltip from "../ItemTooltip";
import type { ItemView as ItemInstance } from "@rmud3/sdk";
import { useGameCommand } from "lib/socket";

import { useState } from "react";

import type { Inventory } from "@rmud3/sdk";

function ItemEntry({
  item,
  self,
  setError,
  canInteract,
}: {
  item: ItemInstance;
  self: PlayerInstance;
  setError: (error: string) => void;
  canInteract: boolean;
}) {
  const sendGameCommand = useGameCommand();
  const [amount, setAmount] = useState(item.amount);

  function setValidAmount(amount: number) {
    if (amount > item.amount) {
      setError(`You can only transfer up to ${item.amount} of this item.`);
      return;
    }

    if (amount < 1) {
      setError("You must transfer at least one item.");
      return;
    }

    setError("");
    setAmount(amount);
  }

  function drop() {
    if (amount <= 0) {
      setError("You must drop at least one item.");
      return;
    }

    sendGameCommand("dropItem", { ref: item.ref }, amount);
  }

  function equip(item: ItemInstance) {
    sendGameCommand("equip", { ref: item.ref });
  }

  return (
    <tr className="hover:bg-gray-900 w-full">
      <td className="tooltip align-top">
        {item.name}
        <ItemTooltip item={item} creature={self} side={"right"} />
      </td>
      <td>{item.amount}</td>
      <td>{item.weight}</td>
      {canInteract && (
        <>
          {item.equipment ? (
            <td>
              <button
                onClick={() => equip(item)}
                disabled={!item.canEquip}
              >
                Equip
              </button>
            </td>
          ) : (
            <td></td>
          )}
          <td className="flex justify-end">
            <input
              type="number"
              name="amount"
              placeholder="amount"
              value={amount.toString()}
              onChange={(e) => setValidAmount(e.target.valueAsNumber)}
              className="px-1 text-right max-w-1/3"
            />
            <button onClick={drop} className="px-1">
              Drop
            </button>
          </td>
        </>
      )}
    </tr>
  );
}

function InventoryTable({
  inventory,
  canInteract,
  title,
  self,
}: {
  inventory: Inventory;
  canInteract: boolean;
  title: string;
  self: PlayerInstance;
}) {
  const [error, setError] = useState("");

  return (
    <div className="w-full">
      <h2 className="text-xl">
        {title} ({inventory.usedWeight.toFixed(1)}/
        {inventory.maxWeight?.toFixed(1) ?? "∞"} kg)
      </h2>
      <table className="w-full">
        <thead>
          <tr>
            <th>Item</th>
            <th>Amount</th>
            <th>Weight (kg)</th>
          </tr>
        </thead>
        <tbody>
          {inventory.items.map((item, index) => (
            <ItemEntry
              key={index}
              item={item}
              self={self}
              setError={setError}
              canInteract={canInteract}
            />
          ))}
        </tbody>
      </table>
      {canInteract && <div className="text-red-500">{error}</div>}
    </div>
  );
}

export default function InventoryMenu({ self }: { self: PlayerInstance }) {
  const sendGameCommand = useGameCommand();
  function unequip(item: ItemInstance) {
    sendGameCommand("unequip", { ref: item.ref });
  }

  return (
    <div className="border w-1/3 overflow-y-scroll flex flex-col gap-4">
      <div className="w-full">
        <h2 className="text-xl">
          Equipment ({self.equipment.items.length}/
          {self.equipment.capacity})
        </h2>
        <table className="w-full">
          <thead>
            <tr>
              <th>Item</th>
              <th>Slot</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {self.equipment.items.map((item, index) => (
                <tr key={index} className="hover:bg-gray-900">
                  <td className="tooltip">
                    {item.name}
                    <ItemTooltip item={item} creature={self} side={"right"} />
                  </td>
                  <td>
                    {item.slot ? (
                      <div className="tooltip">
                        {item.slot}
                        <div className="tooltip-text w-max">
                          Can equip up to {item.slotCapacity}
                        </div>
                      </div>
                    ) : (
                      ""
                    )}
                  </td>
                  <td>
                    <button onClick={() => unequip(item)}>Unequip</button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <InventoryTable
        inventory={self.inventory}
        canInteract={true}
        title="Inventory"
        self={self}
      />
      <InventoryTable
        inventory={self.vault.inventory}
        canInteract={false}
        title={`Vault${self.inTown ? " (Can Craft From)" : ""}`}
        self={self}
      />
    </div>
  );
}
