import * as os from "node:os";
import * as path from "node:path";
import { Server } from "../service/src/server/server";

const base = process.env.AGENT_TEAM_BASE_DIR;
if (!process.send || !base || os.homedir() !== path.join(base, "profile")) {
  throw new Error("Start the temporary server with npm run dev:demo");
}

const server = new Server(Number(process.env.AGENT_TEAM_PORT), base, path.join(base, "web"), {
  demo: true,
});

function stop() {
  server.close();
  process.exit(0);
}
process.once("disconnect", stop);
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
process.once("SIGHUP", stop);
void server.listening.then((port) => process.send?.(port));
