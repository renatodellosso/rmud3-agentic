import { failure } from "@rmud3/core/types/gameCommand";
import { bucket } from "../protocol/dispatch";
import getSessionManager from "../SessionManager";
import { getSocket } from "../getSocketsByPlayerInstanceIds";
import Difficulty from "@rmud3/core/types/Difficulty";
import { ObjectId } from "bson";
import { AsyncResource } from "node:async_hooks";
import registerAuthListeners from "./registerAuthListeners";
import registerGameListeners, { isGameCommand } from "./registerGameListeners";
import registerSaveListeners from "./registerSaveListeners";
import { TypedServer, TypedSocket } from "../types/socketioserverutils";

const authOrSaveEvents = new Set([
  "signIn",
  "signUp",
  "getSaveSelectPageData",
  "selectSave",
  "createNewSave",
  "deleteSave",
  "setPrimarySave",
]);

function rejectRateLimited(event: string, args: unknown[]) {
  const callback = args.at(-1);
  if (typeof callback !== "function") return;
  if (event === "signIn") callback(undefined);
  else if (event === "signUp") callback(undefined, failure("RATE_LIMITED").message);
  else if (event === "getSaveSelectPageData") callback("[]", "", false, undefined);
  else if (event === "selectSave" || event === "createNewSave") callback(failure("RATE_LIMITED"));
}

export default function registerListeners(io: TypedServer) {
  // Socket.IO can dispatch a packet from a different async resource than
  // the one that registered the listener, particularly on WebSocket upgrades.
  io.on("connection", AsyncResource.bind((socket: TypedSocket) => {
    const allowAuthOrSave = bucket(30, 5);
    socket.use(AsyncResource.bind(([event, ...args], next) => {
      if (authOrSaveEvents.has(event) && !allowAuthOrSave()) {
        rejectRateLimited(event, args);
        return;
      }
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
  const ack = typeof args.at(-1) === "function" ? args.at(-1) as (result?: unknown) => void : undefined;
  // Gameplay listeners perform their own checks so rejections can be acknowledged.
  if (isGameCommand(event) || event === "execute" || event === "receipt") return true;
  const session = socket.data.session;
  if (session && getSessionManager().getSession(session._id) !== session) {
    if (event === "selectSave" || event === "createNewSave") ack?.(failure("UNAUTHENTICATED"));
    return false;
  }
  if (session?.playerInstanceId && getSocket(session.playerInstanceId) !== socket) {
    if (event === "selectSave" || event === "createNewSave") ack?.(failure("NOT_OWNER"));
    return false;
  }
  const validId = (id: unknown) => typeof id === "string" && ObjectId.isValid(id);
  if (session?.playerInstanceId &&
      ["signUp", "selectSave", "createNewSave"].includes(event)) {
    if (event === "selectSave" || event === "createNewSave") ack?.(failure("INVALID_ACTION"));
    return false;
  }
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
      if (!socket.data.session) {
        ack?.(failure("UNAUTHENTICATED"));
        return false;
      }
      if (!validId(first)) {
        ack?.(failure("INVALID_ARGUMENT"));
        return false;
      }
      return true;
    case "deleteSave":
    case "setPrimarySave":
      return !!socket.data.session && validId(first);
    case "createNewSave":
      if (!socket.data.session) {
        ack?.(failure("UNAUTHENTICATED"));
        return false;
      }
      if (typeof first !== "string" || !Object.values(Difficulty).includes(second as Difficulty)) {
        ack?.(failure("INVALID_ARGUMENT"));
        return false;
      }
      return true;
  }
  return true;
}
