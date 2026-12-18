export type SyncCredentials = {
  username: string;
  password: string;
};

export type SyncState =
  | { state: "idle" }
  | { state: "signed-out"; message?: string }
  | { state: "syncing" }
  | { state: "synced" }
  | { state: "failed"; message: string };

export type SyncConflict = { id: number; detail: string };

export type SyncBatch = {
  version: number;
  key: string;
  bytes: Uint8Array;
};

export type SyncCandidate = {
  key: string;
  through: number;
  generation: string;
  version: number;
  bytes: Uint8Array<ArrayBuffer>;
};

export type SyncSnapshot = {
  close(): void;
};

export type SyncWorkspace<TSnapshot extends SyncSnapshot = SyncSnapshot> = {
  readonly schemaVersion: number;
  readonly version: number;
  bind(binding: string): void;
  initialSnapshot(): Uint8Array<ArrayBuffer>;
  openSnapshot(
    bytes: Uint8Array,
    version: number,
    writable?: boolean,
  ): TSnapshot;
  receiptKey(snapshot: TSnapshot, version: number): string | undefined;
  install(
    version: number,
    snapshot: TSnapshot | undefined,
    batches: SyncBatch[],
  ): void;
  checkpoint(
    snapshot: TSnapshot,
    batches: SyncBatch[],
  ): Uint8Array<ArrayBuffer>;
  stage(generation: string, version: number): SyncCandidate | undefined;
};
