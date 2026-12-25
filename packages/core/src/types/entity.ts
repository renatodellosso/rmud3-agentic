import type { GameCommandFailure } from "./gameCommand";
import { gameRandom } from "../gameRandom";
import entities, { EntityId } from "../gamedata/entities";
import { ObjectId } from "bson";
import getLocations from "../locations";
import { savePlayer } from "../utils";
import { PlayerInstance } from "./entities/player";
import { LocationId } from "../gamedata/rawLocations";
import Recipe, { RecipeGroup } from "./Recipe";
import Inventory from "./Inventory";
import { DungeonLocation, FloorInstance } from "../dungeongeneration/types";
import { isTargetACreature } from "../gamedata/CanTarget";

// Includes the player
const MAX_ENEMIES = 4;

export type EntityDefinition = {
  name: string;
  /**
   * @param deltaTime in seconds
   */
  tick?: (entity: EntityInstance, deltaTime: number) => void;
  /**
   * @param interaction the previous interaction, if any. Will be undefined if this is the first interaction.
   * @returns the new interaction. Return undefined to end the interaction.
   */
  interact?: (
    entity: EntityInstance,
    player: PlayerInstance,
    interaction: Interaction | undefined,
    action: any,
    guard?: () => GameCommandFailure | undefined
  ) => Promise<InteractionResult>;
  canInteract?: (entity: EntityInstance, player: PlayerInstance) => boolean;
};

export class EntityInstance {
  _id: ObjectId = new ObjectId();

  definitionId: EntityId = undefined as unknown as EntityId;

  name: string = undefined as unknown as string;
  location: LocationId = undefined as unknown as LocationId;

  constructor(
    definitionId: EntityId = undefined as any,
    locationId: LocationId = undefined as any,
    name: string = undefined as any
  ) {
    this.location = locationId;
    this.name = name;

    this.definitionId = definitionId;
    const definition = entities[definitionId];
    if (!definition) {
      return;
    }

    this.name ??= definition.name;
  }

  tick(deltaTime: number) {
    entities[this.definitionId].tick?.(this, deltaTime);

    if ("floor" in getLocations()[this.location]) {
      const floor = (getLocations()[this.location] as DungeonLocation).floor;
      floor.definition.tick?.(this, floor, deltaTime);
    }
  }

  move(newLocationId: LocationId) {
    if (!getLocations()[newLocationId]) {
      throw new Error(`Invalid location ID: ${newLocationId}`);
    }

    const currentLocation = getLocations()[this.location];
    if (!currentLocation.exits.has(newLocationId)) {
      throw new Error(
        `Cannot move to ${newLocationId} from ${this.location}. No exit available.`
      );
    }

    currentLocation.exit(this);
    const newLocation = getLocations()[newLocationId];
    newLocation.enter(this);

    if (this.definitionId === "player") {
      savePlayer(this as unknown as PlayerInstance);
    }
  }

  moveToRandomLocation(canChangeDepths = false) {
    const location = getLocations()[this.location];

    const validExits = Array.from(location.exits).filter((exit) => {
      if (canChangeDepths) return true;

      const targetLocation = getLocations()[exit];
      if (!targetLocation)
        throw new Error(
          `Invalid exit: ${exit} (comes from location ${location.id})`
        );
      if ("floor" in targetLocation != "floor" in location) return false;
      if (!("floor" in targetLocation)) return true;

      if (
        Array.from(targetLocation.entities).filter(
          (c) =>
            isTargetACreature(undefined as any, c) &&
            c.definitionId !== "player"
        ).length >= MAX_ENEMIES
      )
        return false;

      return (
        (targetLocation.floor as FloorInstance).depth ===
        ((location as DungeonLocation).floor as FloorInstance).depth
      );
    });

    if (validExits.length === 0) {
      return;
    }

    const randomExit =
      validExits[Math.floor(gameRandom() * validExits.length)];

    this.move(randomExit);
  }
}

// An interaction can open/update a menu, finish successfully without one,
// or reject the action while leaving the current menu in place.
export type InteractionResult = Interaction | undefined | GameCommandFailure;

export type Interaction = {
  entityId: ObjectId;
  type: "logOnly" | "crafting" | "container" | "reforge";
  state?: any;
  actions?: { id: string; text: string }[];
  title?: string;
  recipes?: Recipe[];
  inventory?: Inventory;
  guildStorageId?: ObjectId;
};
