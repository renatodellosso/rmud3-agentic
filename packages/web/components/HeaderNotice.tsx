import type { GameState } from "@rmud3/sdk";
import { useEffect, useState } from "react";
import ItemTooltip from "./ItemTooltip";

import type { ItemView as ItemInstance } from "@rmud3/sdk";
import ItemInputList from "./ItemInputList";
import ItemOutputList from "./ItemOutputList";

export default function HeaderNotice({ gameState }: { gameState: GameState }) {
  const rotation: ("dungeonRegen" | "pinnedRecipe")[] = [
    "dungeonRegen",
    "pinnedRecipe",
  ];
  const [displayed, setDisplayed] = useState<number>(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setDisplayed((prev) => (prev + 1) % rotation.length);
    }, 1000);

    return () => clearInterval(interval);
  }, [gameState]);

  const recipe = gameState.self.pinnedRecipe;
  if (displayed === 1 && recipe) {
    return (
      <div>
        <ItemInputList
          items={recipe.ingredients}
          inventory={gameState.self.craftingInventory}
          self={gameState.self}
        />{" "}
        =&gt;{" "}
        <span
          className={
            recipe.hasInput
              ? ""
              : "text-red-500"
          }
        >
          <ItemOutputList
            items={recipe.output}
            inventory={gameState.self.craftingInventory}
            self={gameState.self}
          />
        </span>
      </div>
    );
  }

  return (
    <div>
      Dungeon regenerates in{" "}
      {gameState.minutesTillDungeonRegeneration > 0
        ? `${gameState.minutesTillDungeonRegeneration} minutes`
        : "now!"}
    </div>
  );
}
