import type { GameState } from "@rmud3/sdk";
import { client, onGameCommandError } from "../socket";
import { useEffect, useState } from "react";

export default function useGameState() {
  const [state, setState] = useState<GameState | undefined>(client.state);
  const [error, setError] = useState<Error>();

  useEffect(() => {
    let disposed = false;
    function append(message: string) {
      setState(previous => previous && {
        ...previous, messages: [...previous.messages, message].slice(-100),
      });
    }
    const dispose = [
      client.on("snapshot", setState),
      client.on("addMessage", append),
      onGameCommandError(append),
    ];
    const token = localStorage.getItem("sessionId");
    async function load() {
      if (!token || !await client.resume(token)) {
        localStorage.removeItem("sessionId");
        location.href = "/signin";
        return;
      }
      if (!disposed) await client.observe();
    }
    load().catch(error => { if (!disposed) setError(error); });
    return () => {
      disposed = true;
      dispose.forEach(off => off());
    };
  }, []);
  if (error) throw error;
  return state;
}
