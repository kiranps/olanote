import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import type { SyncCredentials } from "../lib/sqlite-sync";
import { persistWorkspaceChange } from "../repository/models/workspace/workspace-api";
import type { WorkspaceChange } from "../repository/models/workspace/workspace-data";
import {
  WorkspaceStorage,
  type StorageState,
} from "../repository/models/workspace/workspace-storage";

export function useWorkspaceStorage() {
  const queryClient = useQueryClient();
  const id = useId();
  const [queryKey] = useState(() => ["workspace", id] as const);
  const [storage, setStorage] = useState<WorkspaceStorage>();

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
      return storage.load();
    },
    enabled: storage !== undefined,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const sync = useMutation({
    mutationFn: (credentials?: SyncCredentials) => {
      if (!storage) throw new Error("Workspace storage is unavailable.");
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

  return {
    storageState,
    retry: () => {
      if (storageState.state === "ready") storage?.retry();
      else void query.refetch();
    },
    save: (change: WorkspaceChange) => storage?.save(change),
    login: (credentials: SyncCredentials) =>
      sync.mutate(credentials, { onSettled: () => sync.reset() }),
    retrySync: () => sync.mutate(undefined, { onSettled: () => sync.reset() }),
    dismissConflict: (id: number) => dismiss.mutate(id),
  };
}
