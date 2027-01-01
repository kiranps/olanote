import type { ClientConfig } from "sqlocal";
import { SQLocalDrizzle } from "sqlocal/drizzle";

export {
  createRemoteSync,
  getBackendBaseUrl,
  syncWithGcs,
  type GcsSyncOptions,
} from "./gcs-sync";

export function createSQLiteSyncClient(
  config: Omit<ClientConfig, "processor">,
) {
  const processor = new Worker(
    new URL("./sqlite_sync_worker.ts", import.meta.url),
    { type: "module" },
  );
  return new SQLocalDrizzle({ ...config, processor });
}

export async function initializeSync(
  client: SQLocalDrizzle,
  table: string,
  flags = 0,
): Promise<void> {
  await client.sql`SELECT cloudsync_init(${table}, 'cls', ${flags})`;
}
