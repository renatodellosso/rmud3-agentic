import { jest, test, expect } from "@jest/globals";
import { client, onGameCommandError, sendFrom } from "../lib/socket";

test("display rejections and stop notifying unmounted views", async () => {
  client.disconnect();
  const result = { success: false, code: "INVALID_MESSAGE", message: "Empty chat" } as const;
  const command = jest.spyOn(client, "command").mockResolvedValue(result);
  const report = jest.fn();
  const dispose = onGameCommandError(report);
  expect(await sendFrom(undefined, "chat", "")).toEqual(result);
  expect(command).toHaveBeenCalledWith("chat", "");
  dispose();
  await sendFrom(undefined, "chat", "");
  expect(report.mock.calls).toEqual([[result.message]]);
  command.mockRestore();
});
