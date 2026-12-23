export const databaseMessageType = "olanote-db";
export const databaseResultType = "olanote-db-result";
export const databaseErrorType = "olanote-db-error";

export type DatabaseAction =
  "ready" | "write:begin" | "write:commit" | "write:abort";

export type DatabaseRequest = {
  type: typeof databaseMessageType;
  id: number;
  action: DatabaseAction;
};

export type DatabaseResultMessage = {
  type: typeof databaseResultType;
  id: number;
};

export type DatabaseErrorMessage = {
  type: typeof databaseErrorType;
  id: number;
  message: string;
};

export type DatabaseResponse = DatabaseResultMessage | DatabaseErrorMessage;
