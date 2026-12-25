import { getValidTargets } from "lib/entityutils";
import { gameDate } from "lib/gameTimers";
import getLocations from "lib/locations";
import { getAbilitySourceName } from "lib/types/Ability";
import { LocationId } from "lib/gamedata/rawLocations";
import {
  getPlayer,
  TypedSocket,
  updateGameState,
} from "lib/types/socketioserverutils";
import { Targetable } from "lib/types/types";
import entities from "lib/gamedata/entities";
import { getIo } from "lib/ClientFriendlyIo";
import { areItemInstancesEqual, getFromOptionalFunc, restoreFieldsAndMethods, savePlayer } from "lib/utils";
import { EJSON, ObjectId } from "bson";
import { ItemInstance } from "lib/types/item";
import { ContainerInstance } from "lib/types/entities/container";
import { DirectInventory } from "lib/types/Inventory";
import getPlayerManager from "lib/PlayerManager";
import Guild from "lib/types/Guild";

export default function registerGameListeners(socket: TypedSocket) {
  socket.on("requestGameState", () => {
    updateGameState(socket);
  });

  socket.on("move", (exitId: LocationId) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;


    const current = getLocations()[player.instance.location];
    if (!current.exits.has(exitId) || !getLocations()[exitId]) return;
    player.instance.move(exitId);

    const session = socket.data.session!;

    session.map.addLocation(exitId);
    session.map.visited[exitId] = true;

    updateGameState(socket);
  });

  socket.on(
    "activateAbility",
    (abilityName: string, sourceName: string, targetIds: string[]) => {
      const player = getPlayer(socket);

      const abilities = player.instance.getAbilities();

      const ability = abilities.find(
        (a) =>
          a.ability.name === abilityName &&
          getAbilitySourceName(a.source) === sourceName
      );

      if (!ability) {
        console.error(
          `Ability ${abilityName} with source ${sourceName} not found for player ${player.instance.name}`
        );
        return;
      }

      const { source } = ability;
      if (gameDate() < source.canActAt || player.instance.health <= 0) return;
      const count = getFromOptionalFunc(ability.ability.getTargetCount, player.instance, source);
      if (targetIds.length !== count || new Set(targetIds).size !== count) return;

      const room = getLocations()[player.instance.location];
      const validTargets = getValidTargets(player.instance, ability);
      const targets: Targetable[] = [];
      for (const id of targetIds) {
        const target = validTargets.find((candidate) =>
          candidate === room ? id === room.id : "_id" in candidate && candidate._id.toString() === id
        );
        if (!target) return;
        targets.push(target);
      }

      player.instance.activateAbility(ability.ability, targets, source);

      const session = socket.data.session!;
      session.map.addLocation(player.instance.location);
    }
  );

  socket.on("startInteraction", async (entityId: string) => {
    if (
      socket.data.session?.interactions.find(
        (i) => i.entityId.toString() === entityId
      )
    ) {
      return;
    }

    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;

    const entity = Array.from(
      getLocations()[player.instance.location].entities
    ).find((e) => e._id.toString() === entityId);

    if (!entity) {
      return;
    }

    const def = entities[entity.definitionId];

    if (!def.interact || (def.canInteract && !def.canInteract(entity, player.instance))) {
      return;
    }

    const interaction = await def.interact(
      entity,
      player.instance,
      undefined,
      undefined
    );

    if (!socket.connected) return;
    if (interaction &&
        (!def.canInteract || def.canInteract(entity, player.instance)) &&
        player.instance.location === entity.location &&
        !socket.data.session!.interactions.some((open) => open.entityId.equals(entity._id))) {
      socket.data.session!.interactions.push(interaction);
    }

    getIo().updateGameState(player.instance._id.toString());
  });

  socket.on("interact", async (entityId: string, action: any) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;

    const entity = Array.from(
      getLocations()[player.instance.location].entities
    ).find((e) => e._id.toString() === entityId);

    const interaction = socket.data.session?.interactions.find(
      (i) => i.entityId.toString() === entityId
    );

    if (!entity) {
      return;
    }

    if (!interaction) {
      return;
    }

    const def = entities[entity.definitionId];
    if (!def.interact || (def.canInteract && !def.canInteract(entity, player.instance))) {
      return;
    }

    if (typeof action === "number" && (!Number.isSafeInteger(action) || action < 0)) return;
    const newInteraction = await def.interact(
      entity,
      player.instance,
      interaction,
      action
    );

    if (!socket.connected || (def.canInteract && !def.canInteract(entity, player.instance)) ||
        player.instance.location !== entity.location ||
        !socket.data.session!.interactions.includes(interaction)) return;
    if (newInteraction) {
      const index = socket.data.session!.interactions.findIndex(
        (i) => i.entityId.toString() === entityId
      );

      socket.data.session!.interactions[index!] = newInteraction;
    } else
      socket.data.session!.interactions =
        socket.data.session!.interactions.filter(
          (i) => i.entityId.toString() !== entityId
        );

    getIo().updateGameState(player.instance._id.toString());
  });

  socket.on("equip", (item) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;

    if (
      player.instance.equipment.items.length >=
      player.instance.equipment.getCapacity(player.instance)
    ) {
      return;
    }

    const stored = item && player.instance.inventory.get(item);
    if (!stored || !player.instance.equipment.canEquip(player.instance, stored)) return;
    const equipped = new ItemInstance(
      stored.definitionId, 1, stored.reforge, stored.guildId, stored.guildName,
      stored.canActAt, stored.lastActedAt
    );
    player.instance.equipment.equip(player.instance, equipped);
    player.instance.inventory.remove(equipped);

    getIo().updateGameState(player.instance._id.toString());
    savePlayer(player.instance);
  });

  socket.on("unequip", (item) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;

    const equipped = item && player.instance.equipment.items.find(
      candidate => areItemInstancesEqual(candidate, item)
    );
    if (!equipped || !player.instance.equipment.unequip(equipped)) return;
    player.instance.inventory.add(equipped, true);

    getIo().updateGameState(player.instance._id.toString());
    savePlayer(player.instance);
  });

  socket.on("dropItem", (itemEjson) => {
    let item: ItemInstance;
    try {
      item = EJSON.parse(itemEjson) as ItemInstance;
    } catch {
      return;
    }
    if (!item || !Number.isSafeInteger(item.amount) || item.amount <= 0) return;

    const player = getPlayer(socket);

    if (player.instance.health <= 0) return;

    const location = getLocations()[player.instance.location];

    if (!player.instance.inventory.get(item)) {
      return;
    }

    if (item.amount <= 0) {
      return;
    }

    const foundItem = EJSON.parse(
      EJSON.stringify(player.instance.inventory.get(item))
    ) as ItemInstance;
    if (!foundItem) {
      return;
    }

    restoreFieldsAndMethods(
      foundItem,
      new ItemInstance(
        foundItem.definitionId,
        foundItem.amount,
        foundItem.reforge
      )
    );

    foundItem.amount = Math.min(foundItem.amount, item.amount);

    foundItem.amount = player.instance.inventory.remove(foundItem);

    if (foundItem.amount <= 0) {
      console.warn(
        `Cannot drop item ${foundItem.definitionId} with non-positive amount.`
      );
      return;
    }

    let itemAdded = false;

    for (let entity of Array.from(location.entities)) {
      let container: ContainerInstance = entity as ContainerInstance;

      if (container.name.includes(foundItem.getName())) {
        container.inventory.add(foundItem);
        container.name = `${foundItem.getName()} x${container.inventory.getCountById(
          foundItem.definitionId
        )}`;
        itemAdded = true;
      }
    }

    if (!itemAdded) {
      const inventory = new DirectInventory([foundItem]);
      const container = new ContainerInstance(
        location.id,
        `${foundItem.getName()} x${foundItem.amount}`,
        inventory,
        true
      );

      location.entities.add(container);
    }

    getIo().sendMsgToRoom(
      location.id,
      `${player.instance.name} dropped ${foundItem.getName()} x${
        foundItem.amount
      }.`
    );
    getIo().updateGameStateForRoom(location.id);
  });

  socket.on("kickGuildMember", async (guildId: string, memberId: string) => {
    const playerManager = getPlayerManager();

    const kicker = getPlayer(socket);
    const kickee = await playerManager.getInstanceById(
      new ObjectId(memberId),
      true
    );

    if (!kickee) {
      return;
    }

    const guild = await Guild.fromId(new ObjectId(guildId));

    if (!guild) {
      return;
    }

    if (!guild.members.some((id) => id.equals(kicker.instance._id))) {
      return;
    }

    if (!guild.owner || !kicker.instance._id.equals(guild.owner)) {
      return;
    }

    if (!kickee.guildId?.equals(guild._id) || kickee._id.equals(guild.owner) ||
        !guild.members.some((member) => member.equals(kickee._id))) return;

    kickee.guildId = undefined;
    guild.members = guild.members.filter(
      (member) => !member.equals(kickee._id)
    );

    await Guild.upsert(guild);
    savePlayer(kickee);

    const io = getIo();

    io.sendMsgToRoom(
      kicker.instance.location,
      `${kicker.instance.name} has kicked ${kickee.name} from the guild ${guild.name}.`
    );
    io.updateGameStateForRoom(kicker.instance.location);

    io.sendMsgToPlayer(
      kickee._id.toString(),
      `You have been kicked from the guild ${guild.name} by ${kicker.instance.name}.`
    );
    io.updateGameState(kickee._id.toString());
  });

  socket.on("chat", (message: string) => {
    const player = getPlayer(socket);

    if (!message || message.trim() === "") {
      return;
    }

    if (message.length > 400) {
      return;
    }

    getIo().addChatMessage(player.instance.name, message);
  });

  socket.on("quickLoot", () => {
    const player = getPlayer(socket);
    if (player.instance.health <= 0) return;
    const location = getLocations()[player.instance.location];

    if (!location) {
      return;
    }

    const containers = Array.from(location.entities).filter(
      (entity) => entity instanceof ContainerInstance
    ) as ContainerInstance[];

    for (const container of containers) {
      for (const item of [...container.inventory.getItems()]) {
        const transferredAmount = player.instance
          .getCraftingInventory()
          .add(item);

        if (!transferredAmount) continue;
        container.inventory.remove(
          restoreFieldsAndMethods(
            {
              ...item,
              amount: transferredAmount,
            },
            new ItemInstance(item.definitionId, transferredAmount)
          )
        );
      }
    }
  });

  socket.on("pinRecipe", (entityId: string, recipeIndex: number) => {
    const player = getPlayer(socket);
    const interaction = socket.data.session?.interactions.find(
      (i) => i.entityId.toString() === entityId
    );

    if (!interaction || !interaction.recipes) {
      return;
    }

    if (!Number.isInteger(recipeIndex) || recipeIndex < 0 || recipeIndex >= interaction.recipes.length) {
      return;
    }

    const recipe = interaction.recipes[recipeIndex];

    if (!recipe) {
      return;
    }

    player.instance.pinnedRecipe = recipe;

    getIo().updateGameState(player.instance._id.toString());
  });
}
