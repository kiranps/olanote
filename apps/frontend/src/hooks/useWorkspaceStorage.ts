import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import type { WorkspaceRepository } from "../data/repositories/workspace.repo";
import {
  type StorageState,
  WorkspaceStorage,
} from "../features/workspace/persistence";
import type { WorkspaceChange } from "../features/workspace/types";

export function useWorkspaceStorage() {
  const queryClient = useQueryClient();
  const id = useId();
  const [queryKey] = useState(() => ["workspace", id] as const);
  const [storage, setStorage] = useState<WorkspaceStorage>();

  const { mutateAsync: persist } = useMutation({
    mutationFn: ({
      client,
      change,
    }: {
      client: Pick<WorkspaceRepository, "save">;
      change: WorkspaceChange;
    }) => client.save(change),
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

  const storageState: StorageState = query.data ?? {
    state: query.isError ? "unavailable" : "loading",
  };

  return {
    storageState,
    storageError:
      query.error instanceof Error ? query.error.message : undefined,
    flush: () => storage?.flush() ?? Promise.resolve(),
    retry: () => {
      if (storageState.state === "ready") storage?.retry();
      else void query.refetch();
    },
    save: (change: WorkspaceChange) => storage?.save(change),
  };
}
