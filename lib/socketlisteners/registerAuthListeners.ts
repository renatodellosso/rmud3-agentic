import { signIn, createAccount } from "lib/auth";
import getCollectionManager from "lib/getCollectionManager";
import { getWorldDb } from "lib/getMongoClient";
import getSessionManager from "lib/SessionManager";
import { ObjectId } from "bson";
import { TypedSocket } from "lib/types/socketioserverutils";
import getSocketsByPlayerInstanceIds from "lib/getSocketsByPlayerInstanceIds";
import getPlayerManager from "lib/PlayerManager";

export default function registerAuthListeners(socket: TypedSocket) {
  socket.on("signIn", async (email, password, callback) => {
    const db = await getWorldDb();

    const sessionId = await signIn(
      getCollectionManager(db)!,
      getSessionManager(),
      email,
      password
    );

    if (sessionId) {
      console.log("Sign in successful! User:", email, "Session ID:", sessionId);
      callback(sessionId.toString());
    } else {
      console.log("Sign in failed! User:", email);
      callback(undefined);
    }
  });

  socket.on("signUp", async (email, username, password, callback) => {
    const db = await getWorldDb();
    const collectionManager = getCollectionManager(db);

    const accountOrError = await createAccount(
      collectionManager,
      email,
      username,
      password
    );

    if (typeof accountOrError === "string") {
      console.log("Sign up failed! User:", email, "Error:", accountOrError);
      callback(undefined, accountOrError);
      return;
    }

    const sessionManager = getSessionManager();

    const session = sessionManager.createSession(accountOrError._id);

    console.log("Sign up successful! User:", email, "Session ID:", session._id);
    socket.data.session = session;
    callback(session._id.toString(), undefined);
  });

  socket.on("setSessionId", (sessionId, callback) => {
    if (typeof sessionId !== "string" || !ObjectId.isValid(sessionId)) {
      callback(false);
      return;
    }

    const sessionManager = getSessionManager();
    const session = sessionManager.getSession(new ObjectId(sessionId));

    if (!session) {
      console.error("Invalid session ID:", sessionId);
      callback(false);
      return;
    }

    if (socket.data.session?.playerInstanceId &&
        !socket.data.session._id.equals(session._id)) {
      callback(false);
      return;
    }

    if (session.playerInstanceId) {
      const playerManager = getPlayerManager();
      const player = playerManager?.getPlayerByInstanceId(
        session.playerInstanceId
      );

      if (!player) {
        console.error(
          `No player found for instance ID: ${session.playerInstanceId}`
        );
        callback(false);
        return;
      }

      const previous = getSocketsByPlayerInstanceIds()?.get(session.playerInstanceId.toString());
      if (previous && previous !== socket) previous.disconnect(true);
      getSocketsByPlayerInstanceIds()?.set(session.playerInstanceId.toString(), socket);
      playerManager.isOnline.set(session.playerInstanceId.toString(), true);
      socket.join(player.instance.location);
    }

    socket.data.session = session;
    callback(true);
  });
}
