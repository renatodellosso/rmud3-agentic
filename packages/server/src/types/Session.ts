import { ObjectId } from "bson";
import { Interaction } from "@rmud3/core/types/entity";
import LocationMap from "@rmud3/core/types/LocationMap";

type Session = {
  _id: string;
  expiresAt: number;
  accountId: ObjectId;
  playerProgressId: ObjectId | undefined;
  playerInstanceId: ObjectId | undefined;
  messages: string[];
  chatMessages: { user: string; message: string }[];
  interactions: Interaction[];
  map: LocationMap;
};

export default Session;
