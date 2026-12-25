import { useGameCommand } from "lib/socket";
import type { PlayerView as PlayerInstance } from "@rmud3/sdk";
import type { Interaction } from "@rmud3/sdk";

import ItemTooltip from "../ItemTooltip";
import type { ItemView as ItemInstance } from "@rmud3/sdk";

export default function ReforgeMenu({
  interaction,
  self,
}: {
  interaction: Interaction;
  self: PlayerInstance;
}) {
  const sendGameCommand = useGameCommand();
  const inventory = self.craftingInventory;

  return (
    <div className="border w-1/3 flex flex-col gap-2">
      <div className="flex justify-between">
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
        <div className="text-center">Equipment</div>
        <table className="w-full border-separate border-spacing-y-2">
          <tbody>
            {self.equipment.items.map((item, index) => (
              <tr key={index}>
                <td
                  className={
                    (inventory.counts["money"] ?? 0) < self.reforgeCost
                      ? "text-red-500"
                      : ""
                  }
                >
                  {self.currency}{" "}
                  x{self.reforgeCost} ({(inventory.counts["money"] ?? 0)})
                </td>
                <td className="tooltip">
                  {item.name}
                  <ItemTooltip item={item} creature={self} />
                </td>
                <td>
                  <button
                    onClick={() => {
                      sendGameCommand(
                        "interact",
                        interaction.entityId.toString(),
                        index
                      );
                    }}
                    className="px-1"
                  >
                    Reforge
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
