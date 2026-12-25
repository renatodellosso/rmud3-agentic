/** @jest-environment node */
import { createGameWorld } from "../src/world";
import { jest } from "@jest/globals";
import { setSingleton } from "@rmud3/core/utils";
import type { ChatInputCommandInteraction, ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import commands from "../src/discord/commands";
import button from "../src/discord/buttons";
import modal from "../src/discord/modals";

test("the link command checks the supplied code and writes the Discord ID only for a match", async () => {
  const world = createGameWorld({ seed: "discord", persistence: "mongo" });
  try {
    await world.run(async () => {
      const account = { _id: "owner", discordLinkCode: "test-code" };
      const findOne = jest.fn(async ({ discordLinkCode }) => discordLinkCode === account.discordLinkCode ? account : null);
      const updateOne = jest.fn();
      const collection = jest.fn(() => ({ findOne, updateOne }));
      setSingleton("mongoDb", Promise.resolve({ collection }) as unknown as Promise<import("mongodb").Db>);
      const reply = jest.fn();
      const interaction = {
        user: { id: "12345", globalName: "Tester" },
        options: { getString: () => "wrong" },
        reply,
      };
      await commands.link.handler(interaction as unknown as ChatInputCommandInteraction);
      expect(reply).toHaveBeenCalledWith(expect.stringMatching(/invalid code/i));
      expect(updateOne).not.toHaveBeenCalled();
      interaction.options.getString = () => account.discordLinkCode;
      await commands.link.handler(interaction as unknown as ChatInputCommandInteraction);
      expect(collection).toHaveBeenCalledWith("Accounts");
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledWith({ _id: account._id }, { $set: { discordUserId: "12345" } });
      expect(reply).toHaveBeenLastCalledWith(expect.stringContaining("<@12345>"));
    });
  } finally {
    await world.close();
  }
});

test("Discord handles ping, unknown buttons and incomplete orders without connecting to the gateway", async () => {
  const reply = jest.fn();
  await commands.ping.handler({ reply } as unknown as ChatInputCommandInteraction);
  expect(reply).toHaveBeenCalledWith("Pong!");
  button({ customId: "missing-123", reply } as unknown as ButtonInteraction);
  expect(reply).toHaveBeenLastCalledWith({ content: expect.stringMatching(/valid action/i), ephemeral: true });
  modal({
    customId: "buyOrderModal",
    fields: { getTextInputValue: () => "" },
    reply,
  } as unknown as ModalSubmitInteraction);
  expect(reply).toHaveBeenLastCalledWith({ content: expect.stringMatching(/fill in all fields/i), ephemeral: true });
});
