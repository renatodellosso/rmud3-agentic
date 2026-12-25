import getSessionManager from "lib/SessionManager";
import { getSocket } from "lib/getSocketsByPlayerInstanceIds";
import Difficulty from "lib/types/Difficulty";
import { ObjectId } from "bson";
import { AsyncResource } from "node:async_hooks";
import registerAuthListeners from "./registerAuthListeners";
import registerGameListeners from "./registerGameListeners";
import registerSaveListeners from "./registerSaveListeners";
import { TypedServer, TypedSocket } from "lib/types/socketioserverutils";

export default function registerListeners(io: TypedServer) {
  // Socket.IO can dispatch a packet from a different async resource than
  // the one that registered the listener, particularly on WebSocket upgrades.
  io.on("connection", AsyncResource.bind((socket: TypedSocket) => {
    socket.use(AsyncResource.bind(([event, ...args], next) => {
      if (acceptPacket(socket, event, args)) next();
    }));
    console.log("New connection!");

    registerSocketListeners(socket);
  }));
}

function registerSocketListeners(socket: TypedSocket) {
  socket.on("hello", () => {
    console.log("Hello from client!");
    socket.emit("hello");
  });

  socket.on("ping", (callback) => {
    callback();
  });

  registerAuthListeners(socket);
  registerSaveListeners(socket);
  registerGameListeners(socket);
}

// Drop invalid commands before they reach handlers that expect a selected player.
// Valid acknowledgements still run even when no character has been selected.
function acceptPacket(socket: TypedSocket, event: string, args: unknown[]) {
  const [first, second, third] = args;
  const session = socket.data.session;
  if (session && getSessionManager().getSession(session._id) !== session) return false;
  if (session?.playerInstanceId && getSocket(session.playerInstanceId) !== socket) return false;
  const validId = (id: unknown) => typeof id === "string" && ObjectId.isValid(id);
  if (session?.playerInstanceId &&
      ["signUp", "selectSave", "createNewSave"].includes(event)) return false;
  switch (event) {
    case "hello":
      return true;
    case "ping":
    case "getSaveSelectPageData":
      return typeof first === "function";
    case "setSessionId":
      return typeof second === "function";
    case "signIn":
      return typeof first === "string" && typeof second === "string" && typeof third === "function";
    case "signUp":
      return typeof first === "string" && typeof second === "string" &&
        typeof third === "string" && typeof args[3] === "function";
    case "selectSave":
    case "deleteSave":
    case "setPrimarySave":
      return !!socket.data.session && validId(first);
    case "createNewSave":
      return !!socket.data.session && typeof first === "string" && Object.values(Difficulty).includes(second as Difficulty);
  }
  if (!socket.data.session?.playerInstanceId) return false;
  switch (event) {
    case "kickGuildMember":
      return validId(first) && validId(second);
    case "chat":
    case "move":
      return typeof first === "string";
    case "activateAbility":
      return typeof first === "string" && typeof second === "string" &&
        Array.isArray(third) && third.every((id) => typeof id === "string");
    case "startInteraction":
    case "interact":
    case "pinRecipe":
      return validId(first);
    default:
      return true;
  }
}
