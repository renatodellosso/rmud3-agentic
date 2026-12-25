import React from "react";
import { client } from "lib/socket";

export function ConnectionManager() {
  function connect() {
    client.connect();
  }

  function disconnect() {
    client.disconnect();
  }

  return (
    <>
      <button onClick={connect}>Connect</button>
      <button onClick={disconnect}>Disconnect</button>
    </>
  );
}
