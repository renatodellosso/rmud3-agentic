import { Difficulty } from "@rmud3/sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toolErr, toolOk } from "./format.js";
import type { ActionOutcome, GameHost } from "./host.js";

function toResult(outcome: ActionOutcome) {
  if (outcome.ok) return toolOk(outcome, outcome.summary);
  return toolErr(outcome);
}

const revisionSchema = z.number().int().positive()
  .describe("The revision number from your latest observe or action response.");

export function registerTools(server: McpServer, host: GameHost) {
  // --- Session & save lifecycle ---
  server.registerTool(
    "list_saves",
    {
      description: "List available character saves for this authenticated account.",
      inputSchema: {},
    },
    async () => {
      try {
        return toolOk({ ok: true, ...(await host.listSaves()) });
      } catch (error) {
        return toolErr({
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
          retryHint: "change_action",
        });
      }
    }
  );

  server.registerTool(
    "select_save",
    {
      description: "Attach to an existing character save and return the initial observation.",
      inputSchema: {
        progressId: z.string().min(1).describe("The progressId returned by list_saves."),
      },
    },
    async ({ progressId }) => {
      try {
        const res = await host.selectSave(progressId);
        return toolOk(res, res.summary);
      } catch (error) {
        return toolErr({
          code: "INVALID_ACTION",
          message: error instanceof Error ? error.message : String(error),
          retryHint: "change_action",
        });
      }
    }
  );

  server.registerTool(
    "create_save",
    {
      description: "Create a new character save and return the initial observation.",
      inputSchema: {
        saveName: z.string().min(1).describe("Display name for the save slot."),
        difficulty: z.enum(["Normal", "Hard", "VeryHard", "Insane"]),
      },
    },
    async ({ saveName, difficulty }) => {
      try {
        const res = await host.createSave(saveName, difficulty as Difficulty);
        return toolOk(res, res.summary);
      } catch (error) {
        return toolErr({
          code: "INVALID_ACTION",
          message: error instanceof Error ? error.message : String(error),
          retryHint: "change_action",
        });
      }
    }
  );

  if (host.allowAccountTools) {
    server.registerTool(
      "delete_save",
      {
        description: "Permanently delete a character save (account tools enabled).",
        inputSchema: {
          progressId: z.string().min(1),
        },
      },
      async ({ progressId }) => toolOk(host.deleteSave(progressId))
    );

    server.registerTool(
      "set_primary_save",
      {
        description: "Set the primary save instance ID for Discord linking.",
        inputSchema: {
          instanceId: z.string().min(1),
        },
      },
      async ({ instanceId }) => toolOk(host.setPrimarySave(instanceId))
    );
  }

  // --- Observation, status, recovery, waiting ---
  server.registerTool(
    "observe",
    {
      description: "Fetch a fresh authoritative game snapshot and open a single-use action turn fenced to its revision. If no save exists yet, call create_save first.",
      inputSchema: {
        includeMap: z.boolean().optional().describe("Include the visited room map (default true)."),
        includeVault: z.boolean().optional().describe("Include full vault inventory (default true)."),
        includeLog: z.boolean().optional().describe("Include full message and chat logs (default true)."),
      },
    },
    async ({ includeMap, includeVault, includeLog }) => {
      try {
        const res = await host.observe({ includeMap, includeVault, includeLog });
        return toolOk(res, res.summary);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const noSave = /no character save/i.test(message);
        return toolErr({
          code: noSave ? "NO_PLAYER" : "INTERNAL_ERROR",
          message,
          retryHint: noSave ? "change_action" : "wait_and_observe",
        });
      }
    }
  );

  server.registerTool(
    "get_status",
    {
      description: "Inspect connection state, active save, current revision, uncertainty flag, and recent events without consuming a turn.",
      inputSchema: {},
    },
    async () => toolOk({ ok: true, ...host.getStatus() })
  );

  server.registerTool(
    "reconcile",
    {
      description: "Query the outcome of an uncertain previous action before taking another action. Pass acceptUnknown: true only if you explicitly want to proceed after an expired/lost receipt.",
      inputSchema: {
        acceptUnknown: z.boolean().optional(),
      },
    },
    async ({ acceptUnknown }) => {
      try {
        return toolOk(await host.reconcile({ acceptUnknown }));
      } catch (error) {
        return toolErr({
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
          retryHint: "wait_and_observe",
        });
      }
    }
  );

  server.registerTool(
    "wait",
    {
      description: "Wait up to 10000ms (e.g. for cooldowns or timed effects) and then return a fresh observation.",
      inputSchema: {
        ms: z.number().int().min(0).max(host.maxWaitMs),
      },
    },
    async ({ ms }) => {
      try {
        const res = await host.wait(ms);
        return toolOk(res, res.summary);
      } catch (error) {
        return toolErr({
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
          retryHint: "wait_and_observe",
        });
      }
    }
  );

  // --- Movement & looting ---
  server.registerTool(
    "move",
    {
      description: "Move to an adjacent exit ID listed in location.exits.",
      inputSchema: {
        exitId: z.string().min(1),
        observedRevision: revisionSchema,
      },
    },
    async ({ exitId, observedRevision }) => toResult(await host.act(observedRevision, "move", exitId))
  );

  server.registerTool(
    "quick_loot",
    {
      description: "Loot items from all containers in the current room into your crafting inventory.",
      inputSchema: {
        observedRevision: revisionSchema,
      },
    },
    async ({ observedRevision }) => toResult(await host.act(observedRevision, "quickLoot"))
  );

  // --- Combat & abilities ---
  server.registerTool(
    "use_ability",
    {
      description: "Activate an ability (attack, heal, consumable, scroll, guild stone/menhir ability) using exact ability.id and targetIds from self.abilities.",
      inputSchema: {
        abilityId: z.string().min(1),
        targetIds: z.array(z.string().min(1)),
        observedRevision: revisionSchema,
      },
    },
    async ({ abilityId, targetIds, observedRevision }) =>
      toResult(await host.act(observedRevision, "activateAbility", abilityId, targetIds))
  );

  // --- Inventory & equipment ---
  server.registerTool(
    "equip_item",
    {
      description: "Equip an item from your inventory using its item.ref.",
      inputSchema: {
        itemRef: z.string().min(1),
        observedRevision: revisionSchema,
      },
    },
    async ({ itemRef, observedRevision }) =>
      toResult(await host.act(observedRevision, "equip", { ref: itemRef }))
  );

  server.registerTool(
    "unequip_item",
    {
      description: "Unequip an item from your equipment slots using its item.ref.",
      inputSchema: {
        itemRef: z.string().min(1),
        observedRevision: revisionSchema,
      },
    },
    async ({ itemRef, observedRevision }) =>
      toResult(await host.act(observedRevision, "unequip", { ref: itemRef }))
  );

  server.registerTool(
    "drop_item",
    {
      description: "Drop a positive quantity of an inventory item onto the ground in the current room.",
      inputSchema: {
        itemRef: z.string().min(1),
        amount: z.number().int().min(1),
        observedRevision: revisionSchema,
      },
    },
    async ({ itemRef, amount, observedRevision }) =>
      toResult(await host.act(observedRevision, "dropItem", { ref: itemRef }, amount))
  );

  // --- Interactions (all 5 menu types explicitly covered) ---
  server.registerTool(
    "start_interaction",
    {
      description: "Open an interactable entity in the current room. Pass the exact hex entityId string (NOT the display name). Some entities complete immediately and print output to Events without opening a menu.",
      inputSchema: {
        entityId: z.string().min(1).describe("Exact hex entityId from Entities (e.g. 6b2e...), NOT the entity name."),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, observedRevision }) =>
      toResult(await host.act(observedRevision, "startInteraction", entityId))
  );

  server.registerTool(
    "choose_interaction_action",
    {
      description: "Choose a string actionId from an open logOnly interaction menu. Only call this when Open interactions lists actionId values; pass only the actionId (e.g. 'readSign'), NOT the label text.",
      inputSchema: {
        entityId: z.string().min(1).describe("Exact hex entityId of the open interaction."),
        actionId: z.string().min(1).describe("Exact actionId string only (e.g. 'readSign'), NOT 'readSign:Read Sign'."),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, actionId, observedRevision }) =>
      toResult(await host.act(observedRevision, "interact", entityId, actionId))
  );

  server.registerTool(
    "craft_or_buy",
    {
      description: "Execute a recipe or shop purchase by 0-based index in an open crafting/shop interaction's recipes array.",
      inputSchema: {
        entityId: z.string().min(1),
        recipeIndex: z.number().int().min(0),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, recipeIndex, observedRevision }) =>
      toResult(await host.act(observedRevision, "interact", entityId, recipeIndex))
  );

  server.registerTool(
    "pin_recipe",
    {
      description: "Pin a recipe by 0-based index from an open crafting interaction.",
      inputSchema: {
        entityId: z.string().min(1),
        recipeIndex: z.number().int().min(0),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, recipeIndex, observedRevision }) =>
      toResult(await host.act(observedRevision, "pinRecipe", entityId, recipeIndex))
  );

  server.registerTool(
    "transfer_item",
    {
      description: "Transfer items with an open container interaction (vault, chest, guild storage). insert=true deposits from inventory; insert=false withdraws from container.",
      inputSchema: {
        entityId: z.string().min(1),
        itemRef: z.string().min(1),
        amount: z.number().int().min(1),
        insert: z.boolean(),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, itemRef, amount, insert, observedRevision }) =>
      toResult(await host.act(observedRevision, "interact", entityId, {
        item: { ref: itemRef },
        amount,
        insert,
      }))
  );

  server.registerTool(
    "reforge_equipment",
    {
      description: "Reforge an equipped item by 0-based index in self.equipment.items using an open reforge interaction.",
      inputSchema: {
        entityId: z.string().min(1),
        equipmentIndex: z.number().int().min(0),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, equipmentIndex, observedRevision }) =>
      toResult(await host.act(observedRevision, "interact", entityId, equipmentIndex))
  );

  server.registerTool(
    "close_interaction",
    {
      description: "Close an open crafting, shop, container, or reforge menu (sends 'exit'). For logOnly menus, use choose_interaction_action with one of interaction.actions[].id.",
      inputSchema: {
        entityId: z.string().min(1),
        observedRevision: revisionSchema,
      },
    },
    async ({ entityId, observedRevision }) =>
      toResult(await host.act(observedRevision, "interact", entityId, "exit"))
  );

  // --- Social & guilds ---
  server.registerTool(
    "chat",
    {
      description: "Send a chat message (independent of gameplay action turns).",
      inputSchema: {
        message: z.string().min(1).max(400),
      },
    },
    async ({ message }) => {
      const outcome = await host.chat(message);
      if (outcome.ok) return toolOk(outcome, "Chat message sent.");
      return toolErr(outcome);
    }
  );

  if (host.allowGuildKick) {
    server.registerTool(
      "kick_guild_member",
      {
        description: "Kick a member from a guild you own.",
        inputSchema: {
          guildId: z.string().min(1),
          memberId: z.string().min(1),
          observedRevision: revisionSchema,
        },
      },
      async ({ guildId, memberId, observedRevision }) =>
        toResult(await host.act(observedRevision, "kickGuildMember", guildId, memberId))
    );
  }
}
