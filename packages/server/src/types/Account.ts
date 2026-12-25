import { ObjectId } from "bson";

type Account = {
  _id: ObjectId;
  email: string;
  username: string;
  password: string;
  createdAt: Date;
  playerProgresses: ObjectId[];
  discordLinkCode: string;
  discordUserId?: string;
  primarySaveId?: ObjectId;
};

export default Account;

export function getRandomDiscordLinkCode(): string {
  // Account credentials must stay independent of replayable world seeds.
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    (byte % 36).toString(36)
  ).join("");
}
