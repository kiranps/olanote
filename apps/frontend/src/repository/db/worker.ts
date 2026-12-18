import { createModels } from "../models";
import type { ModelRegistry } from "./model";
import { openOpfsDatabase } from "./sqlite";
import type { DatabaseRequest, DatabaseResponse } from "./worker-protocol";

async function openDatabase(): Promise<ModelRegistry> {
  const { sqlite, db } = await openOpfsDatabase();
  try {
    return createModels({ sqlite, db });
  } catch (error) {
    db.close();
    throw error;
  }
}

const database = openDatabase();

function respond(response: DatabaseResponse) {
  globalThis.postMessage(response);
}

globalThis.addEventListener(
  "message",
  async ({ data }: MessageEvent<DatabaseRequest>) => {
    const { id, model, action, payload } = data;
    const notify = (event: string, payload?: unknown) =>
      respond({ id, type: "event", event, payload });
    try {
      const models = await database;
      const instance = models[model];
      if (!instance) throw new Error(`Unknown database model: ${model}`);
      const result = await instance.handle(action, payload, notify);
      respond({ id, type: "result", result });
    } catch (error) {
      respond({
        id,
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
