import next from "next";
import type { RequestListener } from "node:http";

export async function prepareWeb(dev: boolean) {
  const app = next({ dir: __dirname + "/..", dev, turbopack: dev });
  await app.prepare();
  const handle: RequestListener = app.getRequestHandler();
  return { handle, close: () => app.close() };
}
