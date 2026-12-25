import { failure } from "@rmud3/core/types/gameCommand";
import { randomUUID } from "node:crypto";
import getSessionManager from "../SessionManager";
import { AsyncResource } from "node:async_hooks";
import { scheduleGameTimeout } from "@rmud3/core/gameTimers";
import getLocations from "@rmud3/core/locations";
import getPlayerManager, { spawnPlayer } from "@rmud3/core/PlayerManager";
import { PlayerSave } from "@rmud3/core/types/types";
import { EJSON, ObjectId } from "bson";
import getCollectionManager from "../getCollectionManager";
import { getWorldDb } from "../getMongoClient";
import CollectionId from "../types/CollectionId";
import {
  getDefaultPlayerAndProgress,
  PlayerInstance,
  PlayerProgress,
} from "@rmud3/core/types/entities/player";
import getSocketsByPlayerInstanceIds, { getSocket, setSocket } from "../getSocketsByPlayerInstanceIds";
import { TypedSocket } from "../types/socketioserverutils";
import { savePlayer } from "@rmud3/core/utils";
import LocationMap from "@rmud3/core/types/LocationMap";
import { getIo } from "@rmud3/core/ClientFriendlyIo";

export function startPlaySession(
  socket: TypedSocket,
  instance: PlayerInstance,
  progress: PlayerProgress
) {
  const session = socket.data.session;
  if (!socket.connected || !session || getSessionManager().getSession(session._id) !== session) return false;
  if (session.playerInstanceId && !session.playerInstanceId.equals(instance._id)) return false;
  const previous = getSocket(instance._id);
  if (previous && previous !== socket) {
    previous.disconnect(true);
    if (previous.data.session && previous.data.session !== socket.data.session) {
      getSessionManager().deleteSession(previous.data.session._id);
    }
  }
  if (!session.playerInstanceId) {
    session.playerInstanceId = instance._id;
    session.playerProgressId = progress._id;
    session.map = new LocationMap();
  }

  socket.data.observations?.clear();
  socket.data.selectionId = randomUUID();
  setSocket(instance._id, socket);

  const playerManager = getPlayerManager();
  playerManager.isOnline.set(instance._id.toString(), true);
  spawnPlayer(playerManager, instance, progress);
  return true;
}

export default function registerSaveListeners(socket: TypedSocket) {
  socket.on("getSaveSelectPageData", async (callback) => {
    if (!socket.data.session) {
      console.error("No session set for socket");
      callback(EJSON.stringify([]), "", false, "");
      return;
    }

    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);

    const accounts = await collectionManager
      .getCollection(CollectionId.Accounts)
      .findWithOneFilter({
        _id: socket.data.session.accountId,
      });

    if (!accounts || accounts.length === 0) {
      console.error("No account found for session");
      callback(EJSON.stringify([]), "", false, "");
      return;
    }

    const account = accounts[0];

    const progresses = await collectionManager
      .getCollection(CollectionId.PlayerProgresses)
      .find(
        {
          _id: { $in: account.playerProgresses },
        },
        undefined
      );

    const instances = await collectionManager
      .getCollection(CollectionId.PlayerInstances)
      .find(
        {
          _id: { $in: progresses.map((progress) => progress.playerInstanceId) },
        },
        undefined
      );

    const saves = progresses
      .map((progress) => {
        const instance = instances.find((instance) =>
          instance._id.equals(progress.playerInstanceId)
        );

        if (!instance) {
          console.error("No instance found for progress:", progress._id);
          return undefined;
        }

        return {
          instance,
          progress,
        };
      })
      .filter((save: PlayerSave | undefined) => save !== undefined);

    callback(
      socket.handshake.auth.protocol === 2
        ? JSON.stringify(saves.filter((save): save is PlayerSave => !!save).map(({ instance, progress }) => ({
            instance: { _id: instance._id.toString(), name: instance.name,
              saveName: instance.saveName, difficulty: instance.difficulty },
            progress: { _id: progress._id.toString() },
          })))
        : EJSON.stringify(saves),
      account.discordLinkCode,
      account.discordUserId !== undefined,
      account.primarySaveId?.toString()
    );
  });

  socket.on("setPrimarySave", async (instanceId: string) => {
    if (!socket.data.session) {
      console.error("No session set for socket");
      return;
    }

    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);
    const accountsCollection = collectionManager.getCollection(
      CollectionId.Accounts
    );

    const account = (
      await accountsCollection.findWithOneFilter({
        _id: socket.data.session.accountId,
      })
    )[0];

    const progresses = await collectionManager
      .getCollection(CollectionId.PlayerProgresses)
      .find(
        {
          _id: { $in: account.playerProgresses },
        },
        undefined
      );

    const instances = await collectionManager
      .getCollection(CollectionId.PlayerInstances)
      .find(
        {
          _id: { $in: progresses.map((progress) => progress.playerInstanceId) },
        },
        undefined
      );

    const instance = instances.find((i) => i._id.equals(instanceId));

    if (!instance) {
      console.error("No instance found for ID:", instanceId);
      return;
    }

    await collectionManager.updateSaveLinks(account, { primary: instance._id });
  });

  socket.on("createNewSave", async (saveName, difficulty, ready) => {
    const reply = typeof ready === "function" ? ready : undefined;
    if (!socket.data.session) {
      console.error("No session set for socket");
      reply?.(failure("UNAUTHENTICATED"));
      return;
    }

    try {
      const db = await getWorldDb();
      const collectionManager = getCollectionManager(db);

      const accountsCollection = collectionManager.getCollection(
        CollectionId.Accounts
      );

      const accounts = await accountsCollection.findWithOneFilter({
        _id: socket.data.session.accountId,
      });

      if (!accounts || accounts.length === 0) {
        console.error("No account found for session");
        reply?.(failure("NOT_FOUND"));
        return;
      }

      const account = accounts[0];

      const progressesCollection = collectionManager.getCollection(
        CollectionId.PlayerProgresses
      );

      const instancesCollection = collectionManager.getCollection(
        CollectionId.PlayerInstances
      );

      const { instance, progress } = getDefaultPlayerAndProgress(difficulty);
      instance.name = account!.username;
      instance.saveName = saveName;

      await Promise.all([instancesCollection.upsert(instance), progressesCollection.upsert(progress)]);

      await collectionManager.updateSaveLinks(account, { add: progress._id });

      if (startPlaySession(socket, instance, progress)) reply?.({ success: true });
      else reply?.(failure("NOT_OWNER"));
    } catch (error) {
      console.error("Failed to create save", error);
      reply?.(failure("INTERNAL_ERROR"));
    }
  });

  socket.on("selectSave", async (strProgressId: string, ready) => {
    const reply = typeof ready === "function" ? ready : undefined;
    if (!socket.data.session) {
      console.error("No session set for socket");
      reply?.(failure("UNAUTHENTICATED"));
      return;
    }

    try {
      const progressId = new ObjectId(strProgressId);

      const db = await getWorldDb();
      const collectionManager = getCollectionManager(db);

      const accountsCollection = collectionManager.getCollection(
        CollectionId.Accounts
      );

      const account = (
        await accountsCollection.findWithOneFilter({
          _id: socket.data.session?.accountId,
        })
      )[0];

      if (!account) {
        console.error("No account found for session");
        reply?.(failure("NOT_FOUND"));
        return;
      }

      if (!account.playerProgresses.find((p) => p.equals(progressId))) {
        console.error(
          `Progress ID ${progressId} not found in account's player progresses.`
        );
        reply?.(failure("FORBIDDEN"));
        return;
      }

      const progressesCollection = collectionManager.getCollection(
        CollectionId.PlayerProgresses
      );
      const progress = (
        await progressesCollection.findWithOneFilter({
          _id: progressId,
        })
      )[0];

      if (!progress) {
        console.error(`No progress found for ID: ${progressId}`);
        reply?.(failure("NOT_FOUND"));
        return;
      }

      const instancesCollection = collectionManager.getCollection(
        CollectionId.PlayerInstances
      );

      const instance = (
        await instancesCollection.findWithOneFilter({
          _id: progress.playerInstanceId,
        })
      )[0];

      if (!instance) {
        console.error(
          `No instance found for player instance ID: ${progress.playerInstanceId}`
        );
        reply?.(failure("NOT_FOUND"));
        return;
      }

      if (startPlaySession(socket, instance, progress)) reply?.({ success: true });
      else reply?.(failure("NOT_OWNER"));
    } catch (error) {
      console.error("Failed to select save", error);
      reply?.(failure("INTERNAL_ERROR"));
    }
  });

  socket.on("deleteSave", async (strProgressId: string) => {
    const progressId = new ObjectId(strProgressId);

    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);

    const accountsCollection = collectionManager.getCollection(
      CollectionId.Accounts
    );

    const account = (
      await accountsCollection.findWithOneFilter({
        _id: socket.data.session?.accountId,
      })
    )[0];

    if (!account) {
      console.error("No account found for session");
      return;
    }

    if (!account.playerProgresses.find((p) => p.equals(progressId))) {
      console.error(
        `Progress ID ${progressId} not found in account's player progresses.`
      );
      return;
    }

    const progressesCollection = collectionManager.getCollection(
      CollectionId.PlayerProgresses
    );

    const progress = (
      await progressesCollection.findWithOneFilter({
        _id: progressId,
      })
    )[0];

    if (!progress) {
      console.error(`No progress found for ID: ${progressId}`);
      return;
    }

    await progressesCollection.delete(progressId);

    await collectionManager.updateSaveLinks(account, { remove: progressId });

    // Find instance
    const instancesCollection = collectionManager.getCollection(
      CollectionId.PlayerInstances
    );

    const instance = (
      await instancesCollection.findWithOneFilter({
        _id: progress.playerInstanceId,
      })
    )[0];

    if (!instance) {
      console.error(
        `No instance found for player instance ID: ${progress.playerInstanceId}`
      );
      return;
    }

    // Delete instance
    await instancesCollection.delete(instance._id);
  });

  socket.on("disconnect", AsyncResource.bind(() => {
    if (!socket.data.session || !socket.data.session.playerInstanceId) {
      return;
    }

    const playerManager = getPlayerManager();
    const player = playerManager.getPlayerByInstanceId(
      socket.data.session.playerInstanceId!
    );

    if (!player || getSocket(player.instance._id) !== socket) return;
    playerManager.isOnline.set(player.instance._id.toString(), false);

    console.log(`Player ${player?.instance.name} disconnected. Saving...`);
    savePlayer(player!.instance);

    scheduleDisconnectedPlayerRemoval(player.instance, socket);
  }));
}

export function scheduleDisconnectedPlayerRemoval(instance: PlayerInstance, owner?: TypedSocket) {
  const playerManager = getPlayerManager();
  scheduleGameTimeout(() => {
    if (owner && getSocket(instance._id) !== owner) return;
    if (playerManager.isOnline.get(instance._id.toString())) return;
    console.log(
      `Player ${
        instance.name
      } has been inactive for 15 seconds. Removing player entity...`
    );

    getIo().sendMsgToRoom(
      instance.location,
      `${instance.name} has disconnected.`
    );
    getLocations()[instance.location].exit(instance);
    getSocketsByPlayerInstanceIds()?.delete(instance._id.toString());
  }, 15000);
}
