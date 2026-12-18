export type VersionedKey = { version: number; key: string };

export type Manifest = {
  version: number;
  schemaVersion: number;
  snapshot: VersionedKey;
  changesets: VersionedKey[];
};

export const checkpointInterval = 100;
export const manifestKey = "manifest.json";
const batchKey =
  /^changesets\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.bin\.gz$/;

export function snapshotKey(version: number) {
  return `snapshots/${String(version).padStart(8, "0")}.sqlite.gz`;
}

export function parseManifest(text: string, schemaVersion: number): Manifest {
  const manifest = JSON.parse(text) as Manifest;
  if (
    manifest?.schemaVersion !== schemaVersion ||
    !Number.isSafeInteger(manifest.version) ||
    !Number.isSafeInteger(manifest.snapshot?.version) ||
    manifest.snapshot.version < 0 ||
    manifest.snapshot.version > manifest.version ||
    manifest.snapshot.version % checkpointInterval !== 0 ||
    manifest.snapshot.key !== snapshotKey(manifest.snapshot.version) ||
    !Array.isArray(manifest.changesets) ||
    manifest.changesets.length !== manifest.version - manifest.snapshot.version
  ) {
    throw new Error("The remote workspace manifest is incompatible.");
  }
  const keys = new Set<string>();
  for (const [index, batch] of manifest.changesets.entries()) {
    if (
      batch?.version !== manifest.snapshot.version + index + 1 ||
      !batchKey.test(batch.key) ||
      keys.has(batch.key)
    ) {
      throw new Error("The remote workspace has an invalid changeset history.");
    }
    keys.add(batch.key);
  }
  return manifest;
}
