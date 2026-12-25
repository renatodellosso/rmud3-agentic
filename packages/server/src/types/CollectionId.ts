import Account from "./Account";
import { PlayerInstance, PlayerProgress } from "@rmud3/core/types/entities/player";
import Guild from "@rmud3/core/types/Guild";
import { BuyOrder } from "@rmud3/core/types/types";

enum CollectionId {
  Accounts = "Accounts",
  PlayerInstances = "PlayerInstances",
  PlayerProgresses = "PlayerProgress",
  Guilds = "Guilds",
  BuyOrders = "BuyOrders",
}

export default CollectionId;

export type CollectionIdToType<T extends CollectionId> = {
  [CollectionId.Accounts]: Account;
  [CollectionId.PlayerInstances]: PlayerInstance;
  [CollectionId.PlayerProgresses]: PlayerProgress;
  [CollectionId.Guilds]: Guild;
  [CollectionId.BuyOrders]: BuyOrder;
}[T];
