import { useEffect } from "react";
import { client } from "../socket";

export default function useRedirectIfSessionIdIsPresent() {
  useEffect(() => {
    const sessionId = localStorage.getItem("sessionId");
    if (sessionId) {
      client.resume(sessionId).then((success) => {
        if (success) {
          window.location.href = "/selectSave";
        }
      });
    }
  }, []);
}
