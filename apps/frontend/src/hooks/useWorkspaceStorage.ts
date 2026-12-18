import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { SyncAuthorization, SyncCredentials } from "../lib/sqlite-sync";
import { persistWorkspaceChange } from "../repository/models/workspace/client";
import type { WorkspaceChange } from "../features/workspace/types";
import {
  WorkspaceStorage,
  type StorageState,
} from "../features/workspace/persistence";

export function useWorkspaceStorage(
  namespace: string,
  authorization?: SyncAuthorization,
) {
  const queryClient = useQueryClient();
  const id = useId();
  const [queryKey] = useState(() => ["workspace", id] as const);
  const [storage, setStorage] = useState<WorkspaceStorage>();
  const started = useRef<WorkspaceStorage>(undefined);

  const { mutateAsync: persist } = useMutation({
    mutationFn: persistWorkspaceChange,
    networkMode: "always",
    retry: false,
    gcTime: 0,
  });

  useEffect(() => {
    const client = new WorkspaceStorage(
      (state) => queryClient.setQueryData(queryKey, state),
      (client, change) => persist({ client, change }),
    );
    setStorage(client);
    return () => {
      client.dispose();
      queryClient.removeQueries({ queryKey, exact: true });
    };
  }, [queryClient, queryKey, persist]);

  const query = useQuery({
    queryKey,
    queryFn: () => {
      if (!storage) throw new Error("Workspace storage is unavailable.");
      return storage.load(namespace, authorization);
    },
    enabled: storage !== undefined,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const sync = useMutation({
    mutationFn: async (credentials?: SyncCredentials) => {
      if (!storage) throw new Error("Workspace storage is unavailable.");
      await storage.flush();
      return credentials ? storage.login(credentials) : storage.retrySync();
    },
    networkMode: "always",
    gcTime: 0,
  });

  const dismiss = useMutation({
    mutationFn: (id: number) => {
      if (!storage) throw new Error("Workspace storage is unavailable.");
      return storage.dismissConflict(id);
    },
    networkMode: "always",
  });

  const storageState: StorageState = query.data ?? {
    state: query.isError ? "unavailable" : "loading",
  };

  useEffect(() => {
    if (
      storageState.state !== "ready" ||
      !storage ||
      started.current === storage
    )
      return;
    started.current = storage;
    sync.mutate(undefined);
  }, [storage, storageState.state, sync.mutate]);

  return {
    storageState,
    syncPending: sync.isPending,
    storageError:
      query.error instanceof Error ? query.error.message : undefined,
    flush: () => storage?.flush() ?? Promise.resolve(),
    syncBeforeLogout: () =>
      storage?.syncBeforeLogout() ??
      Promise.reject(new Error("Workspace storage is unavailable.")),
    retry: () => {
      if (storageState.state === "ready") storage?.retry();
      else void query.refetch();
    },
    save: (change: WorkspaceChange) => storage?.save(change),
    login: (credentials: SyncCredentials) =>
      sync.mutate(
        { ...credentials, remember: true },
        { onSettled: () => sync.reset() },
      ),
    retrySync: () => sync.mutate(undefined, { onSettled: () => sync.reset() }),
    dismissConflict: (id: number) => dismiss.mutate(id),
  };
}
