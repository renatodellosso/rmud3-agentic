import { io, type Socket } from "socket.io-client";
import type { ClientEvents, ServerEvents } from "../protocol";

export type Transport = Socket<ServerEvents, ClientEvents>;

export function createTransport(url?: string): Transport {
  return io(url, {
    autoConnect: false,
    forceNew: true,
    auth: { protocol: 2 },
    retries: undefined,
  });
}
