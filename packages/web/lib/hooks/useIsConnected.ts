import { useState, useEffect } from "react";
import { client } from "../socket";

export function useIsConnected() {
  const [isConnected, setIsConnected] = useState(client.connected);

  useEffect(() => {
    function onConnect() {
      setIsConnected(true);
    }

    function onDisconnect() {
      setIsConnected(false);
    }

    const offConnect = client.on("connect", onConnect);
    const offDisconnect = client.on("disconnect", onDisconnect);

    return () => {
      offConnect();
      offDisconnect();
    };
  }, []);

  return isConnected;
}
