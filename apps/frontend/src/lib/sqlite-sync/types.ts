export type SyncCredentials = {
  username: string;
  password: string;
  remember?: boolean;
};

export type SyncAuthorization = {
  accessToken: string;
  expiresAt: number;
  storageNamespace: string;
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

// The application supplies the remote storage implementation.
export interface SyncTransport {
  readonly signedOut: boolean;
  readonly authenticated: boolean;
  login(credentials: SyncCredentials): Promise<void>;
  authorize?(session: SyncAuthorization): void;
  readManifest(): Promise<
    { bytes: Uint8Array; generation: string; crc32c: string } | undefined
  >;
  getObject(key: string): Promise<Uint8Array>;
  putObject(key: string, body: BodyInit, generation?: string): Promise<boolean>;
}
