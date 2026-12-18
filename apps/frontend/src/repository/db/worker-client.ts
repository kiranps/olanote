import type {
  DatabaseRequest,
  DatabaseResponse,
  DatabaseResult,
  ServiceName,
  ActionName,
  RequestPayload,
  RequestResult,
  RequestEvent,
} from "./worker-protocol";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onEvent?: (event: unknown) => void;
};

export class DatabaseWorkerClient {
  #worker?: Worker;
  #nextId = 0;
  #pending = new Map<number, Pending>();

  constructor(private readonly workerUrl = "/storage/database.worker.js") {}

  request<S extends ServiceName, A extends ActionName<S>>(
    service: S,
    action: A,
    payload: RequestPayload<S, A>,
    onEvent?: (event: RequestEvent<S, A>) => void,
  ): Promise<DatabaseResult<RequestResult<S, A>>> {
    const id = ++this.#nextId;
    return new Promise<DatabaseResult<RequestResult<S, A>>>(
      (resolve, reject) => {
        try {
          const worker = this.#openWorker();
          this.#pending.set(id, {
            resolve: (value) =>
              resolve(value as DatabaseResult<RequestResult<S, A>>),
            reject,
            onEvent: onEvent
              ? (event) => onEvent(event as RequestEvent<S, A>)
              : undefined,
          });
          worker.postMessage({
            id,
            service,
            action,
            payload,
          } satisfies DatabaseRequest);
        } catch (error) {
          this.#pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
    );
  }

  dispose() {
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#rejectAll(new Error("The database worker was stopped."));
  }

  #openWorker() {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL(this.workerUrl, location.origin), {
      type: "module",
    });
    worker.onmessage = ({ data }: MessageEvent<DatabaseResponse>) => {
      const pending = this.#pending.get(data.id);
      if (!pending) return;
      if (data.type === "event") {
        pending.onEvent?.(data.event);
        return;
      }
      this.#pending.delete(data.id);
      if (data.type === "error") pending.reject(new Error(data.message));
      else pending.resolve(data.result);
    };
    worker.onerror = (event) =>
      this.#fail(
        new Error(event.message || "The database worker failed to start."),
      );
    worker.onmessageerror = () =>
      this.#fail(
        new Error("The database worker returned an unreadable message."),
      );
    this.#worker = worker;
    return worker;
  }

  #fail(error: Error) {
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#rejectAll(error);
  }

  #rejectAll(error: Error) {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }
}
