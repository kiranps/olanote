import { expect, test } from "bun:test";
import { gzip } from "../../lib/sqlite-sync/archive";
import { SyncHttpTransport } from "./sync-transport";
import { brokerUrl } from "./broker-url";

const objectKey = "changesets/example.bin.gz";

function setup(legacyManifest = false) {
  const calls: string[] = [];
  const now = () => Math.floor(Date.now() / 1000);
  let expiresAt = now() + 1800;
  let rejectNext = false;
  let storageStatus = 200;
  let count = 0;
  let downloadGeneration = 0;
  const transport = new SyncHttpTransport({
    fetch: async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method} ${url}`);
      if (url === brokerUrl("/storage/presign")) {
        return Response.json({
          url: `https://storage.example/${++count}`,
          headers: {},
          expiresAt,
          ...(legacyManifest
            ? { generation: String(count), crc32c: "checksum" }
            : {}),
        });
      }
      if (rejectNext) {
        rejectNext = false;
        return new Response(null, { status: 403 });
      }
      return new Response(await gzip(new Uint8Array([1, 2, 3])), {
        status: storageStatus,
        headers: {
          "x-goog-generation": String(++downloadGeneration),
          "x-goog-hash": "md5=example==, crc32c=checksum==",
        },
      });
    },
  });
  const authorize = (storageNamespace: string) =>
    transport.authorize({
      storageNamespace,
      accessToken: "token",
      expiresAt: now() + 3600,
    });
  authorize("alice");
  return {
    transport,
    calls,
    authorize,
    expireTicket: () => {
      expiresAt = now() + 10;
    },
    renewTicket: () => {
      expiresAt = now() + 1800;
    },
    rejectNext: () => {
      rejectNext = true;
    },
    setStorageStatus: (status: number) => {
      storageStatus = status;
    },
  };
}

test("reuses immutable object tickets separately for GET and PUT", async () => {
  const { transport, calls } = setup();
  await transport.getObject(objectKey);
  await transport.getObject(objectKey);
  await transport.putObject(objectKey, "data");
  await transport.putObject(objectKey, "data");
  expect(calls).toEqual([
    `POST ${brokerUrl("/storage/presign")}`,
    "GET https://storage.example/1",
    "GET https://storage.example/1",
    `POST ${brokerUrl("/storage/presign")}`,
    "PUT https://storage.example/2",
    "PUT https://storage.example/2",
  ]);
});

test("reuses latest manifest GET URLs but keeps generation-specific tickets fresh", async () => {
  const { transport, calls, expireTicket, renewTicket } = setup();
  expireTicket();
  await transport.getObject(objectKey);
  await transport.getObject(objectKey);
  renewTicket();
  const first = await transport.readManifest();
  const second = await transport.readManifest();
  expect(first?.crc32c).toBe("checksum==");
  expect(second?.generation).not.toBe(first?.generation);
  expect(calls.slice(-3)).toEqual([
    `POST ${brokerUrl("/storage/presign")}`,
    "GET https://storage.example/3",
    "GET https://storage.example/3",
  ]);
  await transport.putObject("manifest.json", "{}", "1");
  await transport.putObject("manifest.json", "{}", "1");
  expect(
    calls.filter((call) => call === `POST ${brokerUrl("/storage/presign")}`),
  ).toHaveLength(5);

  const legacy = setup(true);
  const legacyFirst = await legacy.transport.readManifest();
  const legacySecond = await legacy.transport.readManifest();
  expect(legacyFirst?.generation).toBe("1");
  expect(legacySecond?.generation).toBe("2");
  expect(
    legacy.calls.filter(
      (call) => call === `POST ${brokerUrl("/storage/presign")}`,
    ),
  ).toHaveLength(2);
});

test("refreshes rejected cached URLs and preserves conditional PUT failures", async () => {
  const { transport, calls, rejectNext, setStorageStatus } = setup();
  await transport.getObject(objectKey);
  rejectNext();
  await transport.getObject(objectKey);
  expect(calls.slice(-3)).toEqual([
    "GET https://storage.example/1",
    `POST ${brokerUrl("/storage/presign")}`,
    "GET https://storage.example/2",
  ]);
  await transport.putObject(objectKey, "data");
  setStorageStatus(412);
  expect(await transport.putObject(objectKey, "data")).toBe(false);
  expect(calls.at(-1)).toBe("PUT https://storage.example/3");
});

test("clears cached tickets when the namespace changes", async () => {
  const { transport, calls, authorize } = setup();
  await transport.getObject(objectKey);
  authorize("bob");
  await transport.getObject(objectKey);
  authorize("alice");
  await transport.getObject(objectKey);
  expect(
    calls.filter((call) => call === `POST ${brokerUrl("/storage/presign")}`),
  ).toHaveLength(3);
});
