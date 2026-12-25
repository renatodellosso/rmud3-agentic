import type { Interaction } from "@rmud3/sdk";
import { useGameCommand } from "lib/socket";

import type { ItemView as ItemInstance } from "@rmud3/sdk";
import { useEffect, useState } from "react";
import ItemTooltip from "../ItemTooltip";
import type { PlayerView as PlayerInstance } from "@rmud3/sdk";

function ItemEntry({
  item,
  viewPlayerInventory,
  self,
  entityId,
  setError,
}: {
  item: ItemInstance;
  viewPlayerInventory: boolean;
  self: PlayerInstance;
  entityId: string;
  setError: (error: string) => void;
}) {
  const sendGameCommand = useGameCommand();
  const [amount, setAmount] = useState(item.amount);

  useEffect(() => {
    // Reset amount when switching inventories
    setAmount(item.amount);
  }, [viewPlayerInventory, item.amount]);

  function transferItem(item: ItemInstance) {
    if (amount <= 0) {
      setError("You must transfer at least one item.");
      return;
    }

    sendGameCommand("interact", entityId, {
      item: { ref: item.ref }, amount, insert: viewPlayerInventory,
    });
  }

  function setValidAmount(amount: number) {
    if (amount > item.amount) {
      setError(`You can only transfer up to ${item.amount} of this item.`);
      return;
    }

    setError("");
    setAmount(amount);
  }

  return (
    <tr className="hover:bg-gray-900">
      <td>
        <div className="tooltip">
          {item.name} x{item.amount}
          <ItemTooltip item={item} creature={self} side="right" />
        </div>
      </td>
      <td className="flex justify-end">
        <input
          type="number"
          name="amount"
          placeholder="amount"
          value={amount.toString()}
          onChange={(e) => setValidAmount(e.target.valueAsNumber)}
          className="px-1 text-right max-w-1/3"
        />
        <button onClick={() => transferItem(item)} className="px-1">
          {viewPlayerInventory ? "Insert" : "Take"}
        </button>
      </td>
    </tr>
  );
}

export default function ContainerMenu({
  interaction,
  self,
}: {
  interaction: Interaction;
  self: PlayerInstance;
}) {
  const sendGameCommand = useGameCommand();
  const [error, setError] = useState("");
  const [viewPlayerInventory, setViewInventory] = useState(false);

  function switchInventory() {
    setViewInventory((prev) => !prev);
  }

  const openInventory = viewPlayerInventory
    ? self.inventory
    : interaction.inventory;

  return (
    <div className="border w-1/3 flex flex-col gap-2 overflow-y-scroll">
      <div className="flex justify-between">
        <button onClick={switchInventory}>
          {viewPlayerInventory ? "Open Container" : "Open Inventory"}
        </button>
        <h1 className="text-xl">{interaction.title}</h1>
        <button
          onClick={() => {
            // Close the container interaction
            sendGameCommand("interact", interaction.entityId.toString(), "exit");
          }}
          className="px-1"
        >
          Exit
        </button>
      </div>
      <div>
        <div className="text-center">
          {viewPlayerInventory ? "Inventory" : "Container"} Items (
          {openInventory!.usedWeight.toFixed(1)}/
          {openInventory!.maxWeight?.toFixed(1) ?? "∞"} kg)
        </div>
        <table className="w-full border-separate border-spacing-y-2">
          <tbody>
            {openInventory!.items.map((item, index) => (
              <ItemEntry
                key={index}
                item={item}
                viewPlayerInventory={viewPlayerInventory}
                self={self}
                entityId={interaction.entityId.toString()}
                setError={setError}
              />
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="text-red-500">{error}</p>}
    </div>
  );
}
