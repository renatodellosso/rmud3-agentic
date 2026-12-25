import type { MembershipChange } from "@rmud3/core/types/Ability";
import { registerDispatch, type CommandContext, type Handler } from "../protocol/dispatch";
import { guildVersion } from "../protocol/guards";
import type { Mutation } from "@rmud3/sdk/protocol";
import { resolveCommand, abilityRef } from "../protocol/references";
import { getValidTargets } from "@rmud3/core/entityutils";
import { gameDate } from "@rmud3/core/gameTimers";
import getLocations from "@rmud3/core/locations";
import { LocationId } from "@rmud3/core/gamedata/rawLocations";
import {
  getPlayer,
  TypedSocket,
  updateGameState,
} from "../types/socketioserverutils";
import { Targetable } from "@rmud3/core/types/types";
import entities from "@rmud3/core/gamedata/entities";
import { getIo } from "@rmud3/core/ClientFriendlyIo";
import { areItemInstancesEqual, getFromOptionalFunc, restoreFieldsAndMethods, savePlayer } from "@rmud3/core/utils";
import { EJSON, ObjectId } from "bson";
import { ItemInstance } from "@rmud3/core/types/item";
import { ContainerInstance } from "@rmud3/core/types/entities/container";
import { DirectInventory } from "@rmud3/core/types/Inventory";
import getPlayerManager from "@rmud3/core/PlayerManager";
import Guild from "@rmud3/core/types/Guild";
import getSessionManager from "../SessionManager";
import { getSocket } from "../getSocketsByPlayerInstanceIds";
import type { GameCommand, GameCommandArgs } from "../types/socketiotypes";
import { failure, type GameCommandResult } from "@rmud3/core/types/gameCommand";

const text = (value: unknown): value is string => typeof value === "string";
const id = (value: unknown) => text(value) && ObjectId.isValid(value);
const index = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const item = (value: unknown) => !!value && typeof value === "object" &&
  "definitionId" in value && text(value.definitionId) &&
  "amount" in value && Number.isSafeInteger(value.amount) && Number(value.amount) > 0;

type Validator = (value: unknown) => boolean;
const validators: Record<GameCommand, Validator[]> = {
  requestGameState: [],
  move: [text],
  activateAbility: [text, value => Array.isArray(value) && value.every(text)],
  startInteraction: [id],
  interact: [id, value => text(value) || index(value)],
  equip: [item],
  unequip: [item],
  dropItem: [item],
  kickGuildMember: [id, id],
  chat: [text],
  quickLoot: [],
  pinRecipe: [id, index],
};

export function isGameCommand(event: string): event is GameCommand {
  return Object.prototype.hasOwnProperty.call(validators, event);
}

function checkPlayer(socket: TypedSocket) {
  const session = socket.data.session;
  if (!session || getSessionManager().getSession(session._id) !== session) {
    return failure("UNAUTHENTICATED");
  }
  if (!session.playerInstanceId || !session.playerProgressId) return failure("NO_PLAYER");
  if (getSocket(session.playerInstanceId) !== socket) return failure("NOT_OWNER");
  if (!getPlayerManager().getPlayerByInstanceId(session.playerInstanceId)) return failure("NO_PLAYER");
}

export default function registerGameListeners(socket: TypedSocket) {
  const handlers = new Map<Mutation, Handler>();
  function on<K extends Mutation>(
    event: K,
    run: (context: CommandContext, ...args: GameCommandArgs[K]) =>
      GameCommandResult | Promise<GameCommandResult>
  ) {
    handlers.set(event, (packet, context) => {
      const args = resolveCommand(socket, event, packet);
      const checks = validators[event];
      if (!args || args.length !== checks.length || !checks.every((test, i) => test(args[i]))) {
        return failure("INVALID_ARGUMENT");
      }
      const instance = getPlayer(socket).instance;
      const apply = async () => {
        const denied = context.guard();
        if (denied) return denied;
        return run(context, ...args as GameCommandArgs[K]);
      };
      if (event === "kickGuildMember") return Guild.exclusive(new ObjectId(String(args[0])), apply);
      if ((event === "startInteraction" || event === "interact") && instance.guildId) {
        return Guild.exclusive(instance.guildId, apply);
      }
      return apply();
    });
  }

  registerDispatch(socket, handlers, checkPlayer);

  on("move", async ({ publish }, exitId: LocationId) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return failure("DEAD");

    const current = getLocations()[player.instance.location];
    if (!current.exits.has(exitId) || !getLocations()[exitId]) return failure("INVALID_EXIT");
    player.instance.move(exitId);

    const session = socket.data.session!;

    session.map.addLocation(exitId);
    session.map.visited[exitId] = true;

    publish(() => updateGameState(socket));
    return { success: true };
  });

  on(
    "activateAbility",
    async ({ guard }, abilityName: string, targetIds: string[]) => {
      const player = getPlayer(socket);

      const abilities = player.instance.getAbilities();

      const ability = abilities.find(a => abilityRef(a) === abilityName);

      if (!ability) return failure("UNKNOWN_ABILITY");

      const perform = async (guild?: Guild): Promise<GameCommandResult> => {
        const change: MembershipChange = { guild };
        const { source } = ability;
        if (player.instance.health <= 0) return failure("DEAD");
        if (gameDate() < source.canActAt) return failure("COOLDOWN");
        const count = getFromOptionalFunc(ability.ability.getTargetCount, player.instance, source);
        if (targetIds.length !== count || new Set(targetIds).size !== count) return failure("INVALID_TARGET");

        const room = getLocations()[player.instance.location];
        const validTargets = getValidTargets(player.instance, ability);
        const targets: Targetable[] = [];
        for (const id of targetIds) {
          const target = validTargets.find((candidate) =>
            candidate === room ? id === room.id : "_id" in candidate && candidate._id.toString() === id
          );
          if (!target) return failure("INVALID_TARGET");
          targets.push(target);
        }

        if (!player.instance.activateAbility(ability.ability, targets, source, change)) {
          return failure("ABILITY_FAILED");
        }

        if (change.changed) await Guild.upsert(change.changed);
        const session = socket.data.session!;
        session.map.addLocation(player.instance.location);
        return { success: true };
      };

      const guildId = ability.ability.guildToJoin;
      if (!guildId) return perform();
      return Guild.exclusive(guildId, async () => {
        const guild = await Guild.fromId(guildId);
        const denied = guard();
        if (denied) return denied;
        if (!guild) return failure("NOT_FOUND");
        if (player.instance.guildId || !player.instance.getAbilities().some(a => abilityRef(a) === abilityName)) {
          return failure("STALE_STATE");
        }
        return perform(guild);
      });
    }
  );

  on("startInteraction", async ({ guard, publish }, entityId) => {
    const { instance } = getPlayer(socket);
    if (instance.health <= 0) return failure("DEAD");
    const alreadyOpen = () => socket.data.session!.interactions.some(entry => entry.entityId.toString() === entityId);
    if (alreadyOpen()) return failure("ALREADY_OPEN");
    const room = getLocations()[instance.location];
    const entity = Array.from(room.entities).find(e => e._id.toString() === entityId);
    if (!entity) return failure("NOT_FOUND");
    const def = entities[entity.definitionId];
    if (!def.interact || (def.canInteract && !def.canInteract(entity, instance))) {
      return failure("FORBIDDEN");
    }

    const interaction = await def.interact(entity, instance, undefined, undefined, guard);
    if (interaction && "success" in interaction) return interaction;
    if (!socket.connected || instance.location !== room.id || !room.entities.has(entity) ||
        (def.canInteract && !def.canInteract(entity, instance))) return failure("STALE_INTERACTION");
    // Some interactions, such as reading the quest board, complete immediately.
    if (interaction) {
      if (alreadyOpen()) return failure("ALREADY_OPEN");
      socket.data.session!.interactions.push(interaction);
    }
    publish(() => updateGameState(socket));
    return { success: true };
  });

  on("interact", async ({ guard, publish }, entityId, action) => {
    const { instance } = getPlayer(socket);
    if (instance.health <= 0) return failure("DEAD");
    const room = getLocations()[instance.location];
    const entity = Array.from(room.entities).find(e => e._id.toString() === entityId);
    if (!entity) return failure("NOT_FOUND");
    const session = socket.data.session!;
    const interaction = session.interactions.find(i => i.entityId.toString() === entityId);
    if (!interaction) return failure("NOT_OPEN");
    const def = entities[entity.definitionId];
    if (!def.interact || (def.canInteract && !def.canInteract(entity, instance))) {
      return failure("FORBIDDEN");
    }
    if (interaction.actions && !interaction.actions.some(option => option.id === action)) {
      return failure("INVALID_ACTION");
    }

    const next = await def.interact(entity, instance, interaction, action, guard);
    if (next && "success" in next) return next;
    const position = session.interactions.indexOf(interaction);
    if (!socket.connected || instance.location !== room.id || position < 0) {
      // A transfer or purchase may already have committed. Do not reopen a
      // closed interaction or tell the caller a committed effect was rejected.
      return { success: true };
    }
    if (next) session.interactions[position] = next;
    else session.interactions.splice(position, 1);
    publish(() => updateGameState(socket));
    return { success: true };
  });

  on("equip", async ({ publish }, item) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return failure("DEAD");

    if (
      player.instance.equipment.items.length >=
      player.instance.equipment.getCapacity(player.instance)
    ) {
      return failure("NO_SPACE");
    }

    const stored = item && player.instance.inventory.get(item);
    if (!stored) return failure("ITEM_NOT_FOUND");
    if (!player.instance.equipment.canEquip(player.instance, stored)) return failure("CANNOT_EQUIP");
    const equipped = new ItemInstance(
      stored.definitionId, 1, stored.reforge, stored.guildId, stored.guildName,
      stored.canActAt, stored.lastActedAt
    );
    if (!player.instance.equipment.equip(player.instance, equipped)) return failure("CANNOT_EQUIP");
    player.instance.inventory.remove(equipped);

    publish(() => getIo().updateGameState(player.instance._id.toString()));
    savePlayer(player.instance);
    return { success: true };
  });

  on("unequip", async ({ publish }, item) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return failure("DEAD");

    const equipped = item && player.instance.equipment.items.find(
      candidate => areItemInstancesEqual(candidate, item)
    );
    if (!equipped || !player.instance.equipment.unequip(equipped)) return failure("ITEM_NOT_FOUND");
    player.instance.inventory.add(equipped, true);

    publish(() => getIo().updateGameState(player.instance._id.toString()));
    savePlayer(player.instance);
    return { success: true };
  });

  on("dropItem", async ({ publish }, item) => {
    const player = getPlayer(socket);

    if (player.instance.health <= 0) return failure("DEAD");

    const location = getLocations()[player.instance.location];

    const stored = player.instance.inventory.get(item);
    if (!stored) return failure("ITEM_NOT_FOUND");
    const foundItem = EJSON.parse(EJSON.stringify(stored)) as ItemInstance;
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
      return failure("ITEM_NOT_FOUND");
    }

    let itemAdded = false;

    for (const container of Array.from(location.entities)) {
      if (container instanceof ContainerInstance && container.name.includes(foundItem.getName())) {
        container.inventory.add(foundItem);
        container.name = `${foundItem.getName()} x${container.inventory.getCountById(
          foundItem.definitionId
        )}`;
        itemAdded = true;
        break;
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

    publish(() => getIo().sendMsgToRoom(
      location.id,
      `${player.instance.name} dropped ${foundItem.getName()} x${
        foundItem.amount
      }.`
    ));
    savePlayer(player.instance);
    publish(() => getIo().updateGameStateForRoom(location.id));
    return { success: true };
  });

  on("kickGuildMember", async ({ guard, command, publish }, guildId: string, memberId: string) => {
    const playerManager = getPlayerManager();

    const kicker = getPlayer(socket);
    const kickee = await playerManager.getInstanceById(
      new ObjectId(memberId),
      true
    );

    if (!kickee) {
      return failure("NOT_FOUND");
    }

    const guild = await Guild.fromId(new ObjectId(guildId));

    if (!guild) return failure("NOT_FOUND");
    const denied = guard();
    if (denied) return denied;
    if (!kicker.instance.guildId?.equals(guild._id)) return failure("FORBIDDEN");
    if (command.guard !== guildVersion(guild)) return failure("STALE_STATE");

    if (!guild.members.some((id) => id.equals(kicker.instance._id))) {
      return failure("FORBIDDEN");
    }

    if (!guild.owner || !kicker.instance._id.equals(guild.owner)) {
      return failure("FORBIDDEN");
    }

    if (!kickee.guildId?.equals(guild._id) || kickee._id.equals(guild.owner) ||
        !guild.members.some((member) => member.equals(kickee._id))) return failure("FORBIDDEN");

    guild.members = guild.members.filter(
      (member) => !member.equals(kickee._id)
    );

    await Guild.upsert(guild);
    kickee.guildId = undefined;
    savePlayer(kickee);

    const io = getIo();

    publish(() => io.sendMsgToRoom(
      kicker.instance.location,
      `${kicker.instance.name} has kicked ${kickee.name} from the guild ${guild.name}.`
    ));
    publish(() => io.updateGameStateForRoom(kicker.instance.location));

    if (getSocket(kickee._id)?.connected) {
      publish(() => io.sendMsgToPlayer(
        kickee._id.toString(),
        `You have been kicked from the guild ${guild.name} by ${kicker.instance.name}.`
      ));
      publish(() => io.updateGameState(kickee._id.toString()));
    }
    return { success: true };
  });

  on("chat", async (_, message: string) => {
    const player = getPlayer(socket);

    if (!message.trim() || message.length > 400) {
      return failure("INVALID_MESSAGE");
    }

    await getIo().addChatMessage(player.instance.name, message);
    return { success: true };
  });

  on("quickLoot", async ({ publish }) => {
    const player = getPlayer(socket);
    if (player.instance.health <= 0) return failure("DEAD");
    const location = getLocations()[player.instance.location];

    if (!location) {
      return failure("NOT_FOUND");
    }

    const containers = Array.from(location.entities).filter(
      (entity) => entity instanceof ContainerInstance
    ) as ContainerInstance[];

    if (!containers.some(container => container.inventory.getItems().length)) return failure("NOTHING_TO_LOOT");
    let looted = 0;
    for (const container of containers) {
      for (const item of [...container.inventory.getItems()]) {
        const transferredAmount = player.instance
          .getCraftingInventory()
          .add(item);

        if (!transferredAmount) continue;
        looted += transferredAmount;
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
    if (!looted) return failure("NO_SPACE");
    savePlayer(player.instance);
    publish(() => getIo().updateGameStateForRoom(location.id));
    return { success: true };
  });

  on("pinRecipe", async ({ publish }, entityId, recipeIndex) => {
    const player = getPlayer(socket);
    if (player.instance.health <= 0) return failure("DEAD");
    const interaction = socket.data.session?.interactions.find(
      (i) => i.entityId.toString() === entityId
    );

    if (!interaction || !interaction.recipes) {
      return failure("NOT_OPEN");
    }

    if (recipeIndex >= interaction.recipes.length) {
      return failure("INVALID_ACTION");
    }

    const room = getLocations()[player.instance.location];
    const entity = Array.from(room.entities).find(e => e._id.toString() === entityId);
    if (!entity) return failure("STALE_INTERACTION");
    const recipe = interaction.recipes[recipeIndex];

    if (!recipe) return failure("INVALID_ACTION");

    player.instance.pinnedRecipe = recipe;

    publish(() => getIo().updateGameState(player.instance._id.toString()));
    return { success: true };
  });

  // Bare mutation events are retired, including on connections that omit
  // version negotiation. No argument format can bypass command admission.
  for (const event of handlers.keys()) {
    socket.on(event, (...args: unknown[]) => {
      const ack = args.at(-1);
      if (typeof ack === "function") ack(failure("INVALID_ARGUMENT"));
    });
  }
}
