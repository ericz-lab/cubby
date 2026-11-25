// Puts the pieces together: database, files, optional tools, model client, sorter, pipeline and handler.
import type { Config } from "./config";
import { openDb } from "./db";
import { Files } from "./files";
import { modelClient, type ModelClient } from "./model";
import { createPipeline } from "./pipeline";
import { type AppDeps, createHandler } from "./server";
import { createClassifier } from "./taxonomy";
import { detectTools, type Tools } from "./tools";

export function createApp(cfg: Config, o: { model?: ModelClient; tools?: Tools; log?: Pick<Console, "log" | "error"> } = {}) {
  const db = openDb(cfg.dbFile);
  const files = new Files(cfg.filesDir);
  const tools = o.tools ?? detectTools(cfg);
  const model = o.model ?? modelClient(cfg.spaceApiUrl, cfg.spaceToken);
  const log = o.log ?? console;
  const classifier = createClassifier({ db, run: (prompt, { tag }) => model.run(prompt, { tag }), available: () => model.available(), log });
  const pipeline = createPipeline({ db, ctx: { files, tools, cfg }, model, classifier, log });
  const deps: AppDeps = { db, cfg, files, tools, model, classifier, pipeline };
  return { ...deps, handle: createHandler(deps), start() { pipeline.kick(); pipeline.kickVideos(); classifier.kick(); } };
}
