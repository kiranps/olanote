import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { DatabaseConnection } from "../../data/db";
import { PageStorage, type StorageState } from "./persistence";
import type { Page, PageChange } from "./types";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let storage: PageStorage;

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

function snapshot(title: string): Page[] {
  return [{ id: "page", parentId: null, title, document: [], sortOrder: 1 }];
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
  const writes: PageChange[] = [];
  const requests: ReturnType<typeof deferred<Page[]>>[] = [];
  const result = snapshot("Original");
  let state: StorageState = { state: "loading" };
  let cleared = false;
  const client: DatabaseConnection = {
    pages: {
      list: async () => result,
      get: async () => undefined,
      create: async () => {},
      update: async () => {},
      move: async () => {},
      delete: async () => {},
    },
    sync: async () => {},
    clear: async () => {
      cleared = true;
    },
    dispose: async () => {},
  };
  storage = new PageStorage(
    (next) => {
      state = next;
    },
    (_client, change) => {
      writes.push(change);
      const request = deferred<Page[]>();
      requests.push(request);
      return request.promise;
    },
    () => client,
  );
  return {
    writes,
    requests,
    get state() {
      return state;
    },
    get cleared() {
      return cleared;
    },
  };
}

const rename = (previous: string, title: string): PageChange => ({
  type: "rename",
  id: "page",
  previous,
  title,
});

test("persists changes in order and updates pages after the queue drains", async () => {
  const f = fixture();
  await storage.load();
  storage.save(rename("Original", "First"));
  storage.save(rename("First", "Second"));
  expect(f.writes).toEqual([rename("Original", "First")]);
  expect(f.state).toMatchObject({ state: "ready", save: "saving" });

  f.requests[0]?.resolve(snapshot("First"));
  await tick();
  expect(f.writes).toEqual([
    rename("Original", "First"),
    rename("First", "Second"),
  ]);
  f.requests[1]?.resolve(snapshot("Second"));
  await tick();
  expect(f.state).toMatchObject({
    state: "ready",
    save: "saved",
    pages: snapshot("Second"),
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

test("flushes pending writes before resolving", async () => {
  const f = fixture();
  await storage.load();
  storage.save(rename("Original", "First"));
  let flushed = false;
  const flush = storage.flush().then(() => {
    flushed = true;
  });
  await tick();
  expect(flushed).toBe(false);
  f.requests[0]?.resolve(snapshot("First"));
  await flush;
  expect(flushed).toBe(true);
});

test("clears local storage and closes the client", async () => {
  const f = fixture();
  await storage.load();
  await storage.clear();
  expect(f.cleared).toBe(true);
  await expect(storage.flush()).rejects.toThrow("Page storage was closed.");
});

test("coalesces delayed document edits and flushes the latest document", async () => {
  const f = fixture();
  await storage.load();
  const first = [{ type: "paragraph" as const, content: "First" }];
  const second = [{ type: "paragraph" as const, content: "Second" }];
  storage.save({ type: "edit", id: "page", document: first, previous: [] });
  storage.save({ type: "edit", id: "page", document: second, previous: first });
  expect(f.writes).toEqual([]);
  const flush = storage.flush();
  expect(f.writes).toEqual([
    { type: "edit", id: "page", document: second, previous: [] },
  ]);
  f.requests[0]?.resolve(
    snapshot("Original").map((page) => ({ ...page, document: second })),
  );
  await flush;
  expect(f.state).toMatchObject({ save: "saved" });
});
