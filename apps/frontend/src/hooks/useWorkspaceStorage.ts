import { useEffect, useRef, useState } from "react";
import type { SyncCredentials } from "../lib/sync";
import type { WorkspaceChange } from "../lib/workspace/workspace-data";
import { WorkspaceStorage, type StorageState } from "../workspace-storage";

export function useWorkspaceStorage() {
  const [storageState, setStorageState] = useState<StorageState>({
    state: "loading",
  });
  const storage = useRef<WorkspaceStorage>(undefined);

  useEffect(() => {
    const client = new WorkspaceStorage(setStorageState);
    storage.current = client;
    // Skip the discarded effect during React's development remount.
    queueMicrotask(() => {
      if (storage.current === client) client.retry();
    });
    return () => {
      storage.current = undefined;
      client.dispose();
    };
  }, []);

  return {
    storageState,
    retry: () => storage.current?.retry(),
    save: (change: WorkspaceChange) => storage.current?.save(change),
    login: (credentials: SyncCredentials) =>
      storage.current?.login(credentials),
    retrySync: () => storage.current?.retrySync(),
    dismissConflict: (id: number) => storage.current?.dismissConflict(id),
  };
}
