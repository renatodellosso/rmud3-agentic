import { AsyncResource } from "node:async_hooks";
import registerAuthListeners from "./registerAuthListeners";
import registerGameListeners from "./registerGameListeners";
import registerSaveListeners from "./registerSaveListeners";
import { TypedServer, TypedSocket } from "lib/types/socketioserverutils";

export default function registerListeners(io: TypedServer) {
  // Socket.IO can dispatch a packet from a different async resource than
  // the one that registered the listener, particularly on WebSocket upgrades.
  io.on("connection", AsyncResource.bind((socket: TypedSocket) => {
    socket.use(AsyncResource.bind((_packet, next) => next()));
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
