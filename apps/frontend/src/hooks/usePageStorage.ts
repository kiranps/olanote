import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import type { DatabaseConnection } from "../data/db";
import { PageStorage, type StorageState } from "../features/pages/persistence";
import type { PageChange } from "../features/pages/types";
import type { GcsSyncOptions } from "../lib/sqlite_sync";

export function usePageStorage() {
  const queryClient = useQueryClient();
  const id = useId();
  const [queryKey] = useState(() => ["pages", id] as const);
  const [storage, setStorage] = useState<PageStorage>();

  const { mutateAsync: persist } = useMutation({
    mutationFn: ({
      client,
      change,
    }: {
      client: DatabaseConnection["pages"];
      change: PageChange;
    }) => persistPageChange(client, change),
    networkMode: "always",
    retry: false,
    gcTime: 0,
  });

  useEffect(() => {
    const client = new PageStorage(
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
      if (!storage) throw new Error("Page storage is unavailable.");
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
    sync: async (options: GcsSyncOptions) => {
      if (!storage) throw new Error("Page storage is unavailable.");
      await storage.sync(options);
    },
    clear: async () => {
      if (!storage) throw new Error("Page storage is unavailable.");
      await storage.clear();
    },
    retry: () => {
      if (storageState.state === "ready") storage?.retry();
      else void query.refetch();
    },
    save: (change: PageChange) => storage?.save(change),
  };
}

async function persistPageChange(
  client: DatabaseConnection["pages"],
  change: PageChange,
) {
  switch (change.type) {
    case "create":
      await client.create(change.page);
      break;
    case "delete":
      await client.delete(change.id);
      break;
    case "move":
      await client.move(change.id, change.parentId, change.siblingIds);
      break;
    case "rename":
      await client.update(
        change.id,
        { title: change.title },
        { title: change.previous },
      );
      break;
    case "edit":
      await client.update(
        change.id,
        { document: change.document },
        { document: change.previous ?? [] },
      );
      break;
  }
  return client.list();
}
