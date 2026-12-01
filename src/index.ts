// The service: `bun src/index.ts`. Binds 127.0.0.1 on PORT; exposure is the Space's job.
import fs from "node:fs";
import path from "node:path";
import { createApp } from "./app";
import { APP, loadConfig, PORT_FILE } from "./config";

const cfg = loadConfig();
const app = createApp(cfg);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: cfg.port,
  // Bun closes a request idle for 10 s by default; uploads and snapshots can be quiet longer
  idleTimeout: 255,
  maxRequestBodySize: 64 * 1024 * 1024,
  development: false,
  fetch: (req, srv) => app.handle(req, srv),
});

// the CLI finds the service through this file (src/cli.ts)
const portFile = path.join(cfg.dataDir, PORT_FILE);
try { fs.writeFileSync(portFile, `${server.port}\n`); } catch (e) { console.error(`cannot write ${portFile}: ${e}`); }

const t = app.tools;
console.log(`${APP} listening on http://127.0.0.1:${server.port} (data ${cfg.dataDir})`);
console.log(`  model service: ${app.model.available() ? "yes" : "no (saving and browsing still work; no summaries)"}; ` +
  `chrome: ${t.chrome ? "yes" : "no"}; yt-dlp: ${t.ytdlp ? "yes" : "no"}; ffmpeg: ${t.ffmpeg ? "yes" : "no"}`);
app.start();

let stopping = false;
function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: stopping`);
  app.pipeline.stop();
  void server.stop();
  // work in flight is put back in the queue at the next start; give it a moment, never the 10 s limit
  setTimeout(() => { app.db.close(); process.exit(0); }, 500);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
