import type {
  SyncCredentials,
  SyncAuthorization,
  SyncMetadata,
  SyncUpdate,
} from "../../lib/sqlite-sync";
import type { ModelContracts } from "../models";
import type { Operation } from "./model";

export type DatabaseContracts = ModelContracts & {
  sync: {
    status: Operation<undefined, void>;
    bind: Operation<string, void>;
    authorize: Operation<SyncAuthorization, void>;
    run: Operation<SyncCredentials | undefined, void, SyncUpdate>;
    dismiss: Operation<number, void>;
  };
};

export type ServiceName = keyof DatabaseContracts;
export type ActionName<Service extends ServiceName> =
  keyof DatabaseContracts[Service] & string;
type Spec<Service extends ServiceName, Action extends ActionName<Service>> =
  DatabaseContracts[Service][Action] extends Operation<
    infer Payload,
    infer Result,
    infer Event
  >
    ? Operation<Payload, Result, Event>
    : never;

export type RequestPayload<
  S extends ServiceName,
  A extends ActionName<S>,
> = Spec<S, A>["payload"];
export type RequestResult<
  S extends ServiceName,
  A extends ActionName<S>,
> = Spec<S, A>["result"];
export type RequestEvent<S extends ServiceName, A extends ActionName<S>> = Spec<
  S,
  A
>["event"];

export type DatabaseResult<T> = { data: T; sync: SyncMetadata };

export type DatabaseRequest = {
  id: number;
  service: string;
  action: string;
  payload: unknown;
};

export type DatabaseResponse =
  | { id: number; type: "result"; result: DatabaseResult<unknown> }
  | { id: number; type: "event"; event: unknown }
  | { id: number; type: "error"; message: string };
