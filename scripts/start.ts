import { createGameServer, type GameServerOptions } from "@rmud3/server";
import { prepareWeb } from "@rmud3/web/node";

export const createApp = (options: GameServerOptions = {}) =>
  createGameServer({ ...options, web: prepareWeb });

if (require.main === module) {
  const server = createApp();
  const reportError = (error: unknown) => {
    console.error(error);
    process.exit(1);
  };
  const shutdown = () => {
    // Next development watchers can keep the CLI alive after app.close().
    server.stop().then(() => process.exit(0), reportError);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.start().then(({ port, socketPort }) => {
    console.log(`> HTTP listening on ${port}, Socket.IO on ${socketPort}`);
  }).catch(reportError);
}
