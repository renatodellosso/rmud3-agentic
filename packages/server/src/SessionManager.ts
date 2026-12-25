import { randomBytes } from "node:crypto";
import { gameNow, scheduleGameTimeout } from "@rmud3/core/gameTimers";
import { getSocket } from "./getSocketsByPlayerInstanceIds";
import { ObjectId } from "bson";
import Session from "./types/Session";
import { getSingleton } from "@rmud3/core/utils";
import LocationMap from "@rmud3/core/types/LocationMap";

export const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class SessionManager {
  private sessions: Map<string, Session>;

  constructor() {
    this.sessions = new Map<string, Session>();
  }

  public createSession(accountId: ObjectId): Session {
    const session: Session = {
      _id: randomBytes(32).toString("hex"),
      expiresAt: gameNow() + SESSION_LIFETIME_MS,
      accountId,
      playerProgressId: undefined,
      playerInstanceId: undefined,
      messages: [],
      chatMessages: [],
      interactions: [],
      map: new LocationMap()
    };

    this.sessions.set(session._id, session);
    const token = session._id;
    const expiry = scheduleGameTimeout(() => this.deleteSession(token), SESSION_LIFETIME_MS);
    expiry?.unref?.();
    return session;
  }

  public getSession(sessionId: string | undefined): Session | undefined {
    if (!sessionId) return undefined;
    const session = this.sessions.get(sessionId);
    if (session && session.expiresAt <= gameNow()) {
      this.deleteSession(sessionId);
      return undefined;
    }
    return session;
  }

  public deleteSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);
    if (session.playerInstanceId) {
      const socket = getSocket(session.playerInstanceId);
      if (socket?.data.session === session) socket.disconnect(true);
    }
    return true;
  }
}

const getSessionManager = () =>
  getSingleton<SessionManager>("sessionManager", () => new SessionManager())!;

export default getSessionManager;
