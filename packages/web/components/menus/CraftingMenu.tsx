import type { Interaction } from "@rmud3/sdk";
import type { Inventory } from "@rmud3/sdk";
import { useGameCommand } from "lib/socket";

import ItemTooltip from "../ItemTooltip";
import type { ItemView as ItemInstance } from "@rmud3/sdk";
import type { PlayerView as PlayerInstance } from "@rmud3/sdk";
import { useState } from "react";
import type { Recipe } from "@rmud3/sdk";
import ItemOutputList from "../ItemOutputList";
import ItemInputList from "../ItemInputList";

export default function CraftingMenu({
  inventory,
  interaction,
  self,
}: {
  inventory: Inventory;
  interaction: Interaction;
  self: PlayerInstance;
}) {
  const sendGameCommand = useGameCommand();
  const [sortBy, setSortBy] = useState<
    "output name" | "input name" | "craftability"
  >("craftability");

  const comparator =
    sortBy === "output name"
      ? (a: Recipe, b: Recipe) =>
          a.outputText.localeCompare(b.outputText)
      : sortBy === "input name"
      ? (a: Recipe, b: Recipe) =>
          a.inputText.localeCompare(b.inputText)
      : (a: Recipe, b: Recipe) => {
          const aCanCraft =
            a.hasInput && a.hasRoomForOutput;
          const bCanCraft =
            b.hasInput && b.hasRoomForOutput;
          return (bCanCraft ? 1 : 0) - (aCanCraft ? 1 : 0);
        };

  function craft(index: number) {
    sendGameCommand("interact", interaction.entityId.toString(), index);
  }

  const sortedRecipes = interaction
    .recipes!.map((recipe, index) => ({
      recipe,
      originalIndex: index,
    }))
    .sort((a, b) => comparator(a.recipe, b.recipe));

  function headerClassName(sortType: typeof sortBy) {
    let className = "cursor-pointer";

    if (sortBy === sortType) {
      className += " border-b border-white";
    }

    return className;
  }

  function pinRecipe(originalIndex: number) {
    sendGameCommand("pinRecipe", interaction.entityId.toString(), originalIndex);
  }

  return (
    <div className="border w-1/3 flex flex-col gap-2">
      <div className="flex justify-between">
        <h1 className="text-xl">{interaction.title}</h1>
        <button
          onClick={() => {
            // Close the crafting interaction
            sendGameCommand("interact", interaction.entityId.toString(), "exit");
          }}
          className="px-1"
        >
          Exit
        </button>
      </div>
      <div>Sorting by {sortBy}</div>
      <div className="h-full overflow-y-scroll overflow-x-hidden">
        <table className="border-separate border-spacing-y-2">
          <thead>
            <tr>
              <th>
                <a
                  onClick={() => setSortBy("input name")}
                  className={headerClassName("input name")}
                >
                  Input
                </a>
              </th>
              <th>
                <a
                  onClick={() => setSortBy("output name")}
                  className={headerClassName("output name")}
                >
                  Output
                </a>
              </th>
              <th>
                <a
                  onClick={() => setSortBy("craftability")}
                  className={headerClassName("craftability")}
                >
                  Craft
                </a>
              </th>
              <th>Pin</th>
            </tr>
          </thead>
          <tbody>
            {sortedRecipes.map(({ recipe, originalIndex }, index) => (
              <tr key={index} className="hover:bg-gray-900">
                <td>
                  <ItemInputList
                    items={recipe.ingredients}
                    inventory={inventory}
                    self={self}
                  />
                </td>
                <td
                  className={recipe.hasInput ? "" : "text-red-500"}
                >
                  <ItemOutputList
                    items={recipe.output}
                    inventory={inventory}
                    self={self}
                  />
                </td>
                <td>
                  <button
                    onClick={() => craft(originalIndex)}
                    disabled={
                      !recipe.hasInput ||
                      !recipe.hasRoomForOutput
                    }
                    className="px-1"
                    title={`${
                      !recipe.hasInput
                        ? "Not enough input items. "
                        : ""
                    }${
                      !recipe.hasRoomForOutput
                        ? "Not enough space for output items."
                        : ""
                    }`}
                  >
                    Craft
                  </button>
                </td>
                <td>
                  <button onClick={() => pinRecipe(originalIndex)}>Pin</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
