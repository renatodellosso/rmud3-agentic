import { failure } from "../../types/gameCommand";
import { getIo } from "../../ClientFriendlyIo";
import { EntityInstance, Interaction, InteractionResult } from "../../types/entity";
import { PlayerInstance } from "../../types/entities/player";
import { RecipeGroup } from "../../types/Recipe";
import { savePlayer } from "../../utils";

export default function craftingInteraction(
  title: string,
  recipes: RecipeGroup
): (
  entity: EntityInstance,
  player: PlayerInstance,
  interaction: Interaction | undefined,
  action: any
) => Promise<InteractionResult> {
  return (
    entity: EntityInstance,
    player: PlayerInstance,
    interaction: Interaction | undefined,
    action: any
  ): Promise<InteractionResult> => {
    if (interaction === undefined) {
      // Initialize interaction if not provided
      return Promise.resolve({
        entityId: entity._id,
        type: "crafting",
        title,
        recipes: recipes.getAllowedRecipes(player),
      });
    }

    if (action === "exit") return Promise.resolve(undefined); // Close the interaction

    if (typeof action !== "number" || !Number.isSafeInteger(action)) return Promise.resolve(failure("INVALID_ACTION"));

    const available = recipes.getAllowedRecipes(player);
    if (action < 0 || action >= available.length) {
      return Promise.resolve(failure("INVALID_ACTION")); // Invalid action index
    }

    const recipe = available[action];
    const displayed = interaction.recipes?.[action];
    if (!displayed || !recipe || displayed.getInputText() !== recipe.getInputText() ||
        displayed.getOutputText() !== recipe.getOutputText() ||
        JSON.stringify(displayed.input) !== JSON.stringify(recipe.input)) {
      return Promise.resolve(failure("STALE_STATE"));
    }
    interaction.recipes = available;

    if (recipe.isAllowToCraft && !recipe.isAllowToCraft(player)) {
      getIo().sendMsgToPlayer(
        player._id.toString(),
        `You are not allowed to craft ${recipe.getOutputText()}.`
      );
      return Promise.resolve(failure("FORBIDDEN")); // Player is not allowed to craft this recipe
    }

    const inventory = player.getCraftingInventory();

    if (!recipe.hasInput(inventory)) {
      getIo().sendMsgToPlayer(
        player._id.toString(),
        `You do not have the required items to craft ${recipe.getOutputText()}.`
      );
      return Promise.resolve(failure("MISSING_INPUT")); // Crafting failed due to insufficient items
    }

    if (!recipe.hasRoomForOutput(inventory)) {
      getIo().sendMsgToPlayer(
        player._id.toString(),
        `You do not have enough room in your inventory to craft ${recipe.getOutputText()}.`
      );
      return Promise.resolve(failure("NO_SPACE")); // Crafting failed due to insufficient inventory space
    }

    if (!recipe.craft(inventory)) {
      getIo().sendMsgToPlayer(
        player._id.toString(),
        `Failed to craft: ${recipe.getOutputText()}.`
      );
      return Promise.resolve(failure("MISSING_INPUT")); // Crafting failed due to insufficient items
    }

    getIo().sendMsgToPlayer(
      player._id.toString(),
      `You successfully crafted ${recipe.getOutputText()}.`
    );

    savePlayer(player);

    return Promise.resolve(interaction);
  };
}
