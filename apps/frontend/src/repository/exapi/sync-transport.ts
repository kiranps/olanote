import { gunzip } from "../../lib/sqlite-sync/archive";
import { SignedOutError, SyncRace } from "../../lib/sqlite-sync/errors";
import { manifestKey } from "../../lib/sqlite-sync/manifest";
import type {
  SyncCredentials,
  SyncAuthorization,
  SyncTransport,
} from "../../lib/sqlite-sync/types";

import type { AuthSession } from "./auth";

export type SyncSession = Pick<
  AuthSession,
  "storageNamespace" | "accessToken" | "expiresAt"
>;

type Ticket = {
  url: string;
  headers: Record<string, string>;
  generation?: string;
  crc32c?: string;
};

const defaultEndpoints = {
  login: "/auth/login",
  refresh: "/auth/refresh",
  presign: "/storage/presign",
};

export type SyncFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SyncTransportOptions = {
  fetch?: SyncFetch;
  onSession?: (session: SyncSession) => void;
  endpoints?: Partial<Record<keyof typeof defaultEndpoints, string>>;
};

export class SyncHttpTransport implements SyncTransport {
  #session?: SyncSession;
  #signedOut = false;
  readonly #fetch: SyncFetch;
  readonly #onSession?: (session: SyncSession) => void;
  readonly #endpoints: typeof defaultEndpoints;

  constructor(options: SyncTransportOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#onSession = options.onSession;
    this.#endpoints = { ...defaultEndpoints, ...options.endpoints };
  }

  get signedOut() {
    return this.#signedOut;
  }

  get authenticated() {
    return this.#session !== undefined;
  }

  async login(credentials: SyncCredentials) {
    await this.#authenticate(this.#endpoints.login, credentials);
  }

  authorize(session: SyncAuthorization) {
    this.#onSession?.(session);
    this.#signedOut = false;
    this.#session = session;
  }

  async #authenticate(path: string, credentials?: SyncCredentials) {
    const response = await this.#fetch(path, {
      method: "POST",
      headers: credentials ? { "Content-Type": "application/json" } : undefined,
      body: credentials ? JSON.stringify(credentials) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) {
      this.#session = undefined;
      this.#signedOut = true;
      throw new SignedOutError(
        credentials
          ? "Username or password is incorrect."
          : "Your session has expired. Please sign in again.",
      );
    }
    if (!response.ok) {
      throw new Error(
        response.status === 429
          ? "Too many login attempts. Try again in a minute."
          : "The credential broker is unavailable.",
      );
    }
    const authSession = (await response.json()) as AuthSession;
    const session = {
      storageNamespace: authSession.storageNamespace,
      accessToken: authSession.accessToken,
      expiresAt: authSession.expiresAt,
    };
    this.#onSession?.(session);
    this.#signedOut = false;
    this.#session = session;
  }

  async #ticket(
    method: "GET" | "PUT",
    key: string,
    expectedGeneration?: string,
  ) {
    if (!this.#session || this.#session.expiresAt <= Date.now() / 1000 + 15) {
      await this.#authenticate(this.#endpoints.refresh);
    }
    const request = () =>
      this.#fetch(this.#endpoints.presign, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#session?.accessToken}`,
        },
        body: JSON.stringify({ method, key, expectedGeneration }),
        signal: AbortSignal.timeout(15_000),
      });
    let response = await request();
    if (response.status === 401) {
      await this.#authenticate(this.#endpoints.refresh);
      response = await request();
    }
    if (response.status === 401) {
      this.#session = undefined;
      this.#signedOut = true;
      throw new SignedOutError(
        "Your session has expired. Please sign in again.",
      );
    }
    if (method === "GET" && key === manifestKey && response.status === 404)
      return;
    if (!response.ok) throw new Error("Could not obtain a storage URL.");
    return (await response.json()) as Ticket;
  }

  #storageFetch(ticket: Ticket, method: "GET" | "PUT", body?: BodyInit) {
    return this.#fetch(ticket.url, {
      method,
      headers: ticket.headers,
      body,
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  }

  async readManifest() {
    const ticket = await this.#ticket("GET", manifestKey);
    if (!ticket) return;
    const response = await this.#storageFetch(ticket, "GET");
    if (response.status === 404 || response.status === 412)
      throw new SyncRace();
    if (!response.ok)
      throw new Error("Could not download the remote manifest.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!ticket.generation || !ticket.crc32c)
      throw new Error(
        "Storage did not return the manifest generation and checksum.",
      );
    return {
      bytes,
      generation: ticket.generation,
      crc32c: ticket.crc32c,
    };
  }

  async getObject(key: string) {
    const ticket = await this.#ticket("GET", key);
    if (!ticket) throw new Error("Missing storage URL.");
    const response = await this.#storageFetch(ticket, "GET");
    if (!response.ok)
      throw new Error(
        `Could not download ${key.startsWith("snapshots/") ? "a snapshot" : "a published changeset"}.`,
      );
    return gunzip(response);
  }

  async putObject(key: string, body: BodyInit, generation?: string) {
    const ticket = await this.#ticket("PUT", key, generation);
    if (!ticket) throw new Error("Missing storage URL.");
    const response = await this.#storageFetch(ticket, "PUT", body);
    if (response.status === 412) return false;
    if (!response.ok) throw new Error("Could not upload to remote storage.");
    return true;
  }
}
