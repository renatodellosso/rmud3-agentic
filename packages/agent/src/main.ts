import { loadConfig } from "./config.js";
import { runSupervisor } from "./supervisor.js";

async function main() {
  const config = loadConfig();
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await runSupervisor(config, abort.signal);
}

main().catch(error => {
  console.error("Agent supervisor failed:", error);
  process.exit(1);
});
