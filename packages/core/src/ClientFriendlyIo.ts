import { currentWorld } from "./worldState";


export default interface ClientFriendlyIo {
  resetPlayerMaps?(): void;
  sendMsgToRoom(room: string, msg: string): Promise<void>;
  sendMsgToPlayer(playerId: string, msg: string): Promise<void>;
  sendMsgToAll(msg: string): Promise<void>;
  updateGameState(playerId: string): Promise<void>;
  updateGameStateForRoom(roomId: string): Promise<void>;
  joinRoom(roomId: string, playerId: string): Promise<void>;
  leaveRoom(roomId: string, playerId: string): Promise<void>;
  emit(
    playerId: string,
    event: "tookDamage" | "died",
    ...args: any[]
  ): Promise<void>;
  clearMessages(playerId: string): Promise<void>;
  clearInteractions(playerId: string): Promise<void>;
  addChatMessage(playerName: string, message: string): Promise<void>;
}

export class DisabledIo implements ClientFriendlyIo {
  sendMsgToRoom(room: string, msg: string): Promise<void> {
    return Promise.resolve();
  }
  sendMsgToPlayer(playerId: string, msg: string): Promise<void> {
    return Promise.resolve();
  }
  sendMsgToAll(msg: string): Promise<void> {
    return Promise.resolve();
  }
  updateGameState(playerId: string): Promise<void> {
    return Promise.resolve();
  }
  updateGameStateForRoom(roomId: string): Promise<void> {
    return Promise.resolve();
  }
  joinRoom(roomId: string, playerId: string): Promise<void> {
    return Promise.resolve();
  }
  leaveRoom(roomId: string, playerId: string): Promise<void> {
    return Promise.resolve();
  }
  emit(
    playerId: string,
    event: "tookDamage" | "died",
    ...args: any[]
  ): Promise<void> {
    return Promise.resolve();
  }
  clearMessages(playerId: string): Promise<void> {
    return Promise.resolve();
  }
  clearInteractions(playerId: string): Promise<void> {
    return Promise.resolve();
  }
  addChatMessage(playerName: string, message: string): Promise<void> {
    return Promise.resolve();
  }
}

export function getIo(): ClientFriendlyIo {
  return currentWorld().io ?? new DisabledIo();
}
