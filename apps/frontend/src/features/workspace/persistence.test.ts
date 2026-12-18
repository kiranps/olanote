import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { DatabaseConnection } from "../../repository/db/client";
import type { DatabaseResult } from "../../repository/db/worker-protocol";
import { WorkspaceStorage, type StorageState } from "./persistence";
import type { WorkspaceChange, WorkspaceData } from "./types";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let storage: WorkspaceStorage;

beforeEach(() => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: Object.assign(new EventTarget(), { setTimeout, clearTimeout }),
  });
});

afterEach(() => {
  storage.dispose();
  if (originalWindow)
    Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function snapshot(title: string, version = 0): DatabaseResult<WorkspaceData> {
  return {
    data: { pages: [{ id: "page", parentId: null, title }], documents: {} },
    sync: { version, pending: false, conflicts: [] },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function fixture() {
  const writes: WorkspaceChange[] = [];
  const requests: ReturnType<typeof deferred<DatabaseResult<WorkspaceData>>>[] =
    [];
  let result = snapshot("Original");
  let state: StorageState = { state: "loading" };
  const client: DatabaseConnection = {
    workspace: {
      load: async () => result,
      save: (change) => {
        writes.push(change);
        const request = deferred<DatabaseResult<WorkspaceData>>();
        requests.push(request);
        return request.promise;
      },
    },
    sync: {
      bind: async () => ({ data: undefined, sync: result.sync }),
      authorize: async () => ({ data: undefined, sync: result.sync }),
      status: async () => ({ data: undefined, sync: result.sync }),
      run: async (_credentials, notify) => {
        notify({ ...result.sync, status: { state: "syncing" } });
        result = snapshot("Remote", 1);
        notify({ ...result.sync, status: { state: "synced" } });
        return { data: undefined, sync: result.sync };
      },
      dismiss: async () => ({ data: undefined, sync: result.sync }),
    },
    dispose: () => {},
  };
  storage = new WorkspaceStorage(
    (next) => {
      state = next;
    },
    (client, change) => client.save(change),
    () => client,
  );
  return {
    writes,
    requests,
    get state() {
      return state;
    },
  };
}

const rename = (previous: string, title: string): WorkspaceChange => ({
  type: "rename",
  id: "page",
  previous,
  title,
});

test("persists changes in order and reconciles remote data after the queue drains", async () => {
  const f = fixture();
  await storage.load();
  storage.save(rename("Original", "First"));
  storage.save(rename("First", "Second"));
  expect(f.writes).toEqual([rename("Original", "First")]);

  await storage.retrySync();
  expect(f.state).toMatchObject({
    state: "ready",
    revision: 0,
    save: "saving",
  });

  f.requests[0]?.resolve(snapshot("First", 1));
  await tick();
  expect(f.writes).toEqual([
    rename("Original", "First"),
    rename("First", "Second"),
  ]);
  f.requests[1]?.resolve(snapshot("Second", 1));
  await tick();
  expect(f.state).toMatchObject({
    state: "ready",
    revision: 1,
    save: "saved",
    workspace: snapshot("Second", 1).data,
  });
});

test("retains the failed write and retries it before newer changes", async () => {
  const f = fixture();
  await storage.load();
  storage.save(rename("Original", "First"));
  storage.save(rename("First", "Second"));
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    f.requests[0]?.reject(new Error("Local storage unavailable"));
    await tick();
  } finally {
    log.mockRestore();
  }
  expect(f.state).toMatchObject({ state: "ready", save: "failed" });

  storage.retry();
  expect(f.writes).toEqual([
    rename("Original", "First"),
    rename("Original", "First"),
  ]);
  f.requests[1]?.resolve(snapshot("First"));
  await tick();
  expect(f.writes[2]).toEqual(rename("First", "Second"));
  f.requests[2]?.resolve(snapshot("Second"));
  await tick();
  expect(f.state).toMatchObject({ state: "ready", save: "saved" });
});
