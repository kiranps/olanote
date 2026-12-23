import type { SyncMetadata, SyncUpdate } from "../../lib/sqlite-sync";

export type DatabaseResult<T> = { data: T; sync: SyncMetadata };

export const syncMessageType = "olanote-sync";
export const syncResultType = "olanote-sync-result";
export const syncErrorType = "olanote-sync-error";
export const syncUpdateType = "olanote-sync-update";

export type SyncRequest = {
  type: typeof syncMessageType;
  id: number;
  action: string;
  payload?: unknown;
};

export type SyncResult = {
  type: typeof syncResultType;
  id: number;
  sync: SyncMetadata;
};

export type SyncError = {
  type: typeof syncErrorType;
  id: number;
  message: string;
};

export type SyncUpdateMessage = {
  type: typeof syncUpdateType;
  requestId: number;
  update: SyncUpdate;
};

export type SyncResponse = SyncResult | SyncError | SyncUpdateMessage;
