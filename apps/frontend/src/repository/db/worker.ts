import { openDatabase } from "./database";
import type { DatabaseRequest, DatabaseResponse } from "./worker-protocol";

const database = openDatabase();

function respond(response: DatabaseResponse) {
  globalThis.postMessage(response);
}

globalThis.addEventListener(
  "message",
  async ({ data }: MessageEvent<DatabaseRequest>) => {
    const { id, service, action, payload } = data;
    try {
      const {
        services,
        plugins: { sync },
      } = await database;
      // The RPC boundary is the only place where the typed action map is dynamic.
      if (!Object.hasOwn(services, service))
        throw new Error(`Unknown database service: ${service}`);
      const handlers = services[service as keyof typeof services];
      if (!Object.hasOwn(handlers, action))
        throw new Error(`Unknown database action: ${action}`);
      const handle = (
        handlers as unknown as Record<
          string,
          (payload: unknown, notify: (event: unknown) => void) => unknown
        >
      )[action];
      if (!handle) throw new Error(`Unknown database action: ${action}`);
      const notify = (event: unknown) => respond({ id, type: "event", event });
      const value = handle(payload, notify);
      const result = value instanceof Promise ? await value : value;
      respond({
        id,
        type: "result",
        result: { data: result, sync: sync.metadata() },
      });
    } catch (error) {
      respond({
        id,
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
