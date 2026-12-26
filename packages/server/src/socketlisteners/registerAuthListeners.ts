import { signIn, createAccount } from "../auth";
import getCollectionManager from "../getCollectionManager";
import { getWorldDb } from "../getMongoClient";
import getSessionManager from "../SessionManager";
import { startPlaySession } from "./registerSaveListeners";
import { TypedSocket } from "../types/socketioserverutils";
import getPlayerManager from "@rmud3/core/PlayerManager";

export default function registerAuthListeners(socket: TypedSocket) {
  socket.on("signIn", async (email, password, callback) => {
    if (typeof callback !== "function") return;
    if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
      callback(undefined);
      return;
    }
    const db = await getWorldDb();

    const sessionId = await signIn(
      getCollectionManager(db)!,
      getSessionManager(),
      email,
      password
    );

    if (sessionId) {
      callback(sessionId);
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

    socket.data.session = session;
    callback(session._id, undefined);
  });

  socket.on("setSessionId", (sessionId, callback) => {
    if (typeof sessionId !== "string" || !/^[a-f0-9]{64}$/.test(sessionId)) {
      callback(false);
      return;
    }

    const sessionManager = getSessionManager();
    const session = sessionManager.getSession(sessionId);

    if (!session) {
      callback(false);
      return;
    }

    if (socket.data.session?.playerInstanceId &&
        socket.data.session !== session) {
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

      socket.data.session = session;
      callback(startPlaySession(socket, player.instance, player.progress));
      return;
    }

    socket.data.session = session;
    callback(true);
  });
}
