import { gunzip } from "../../lib/sqlite-sync/archive";
import { SignedOutError, SyncRace } from "../../lib/sqlite-sync/errors";
import { manifestKey } from "../../lib/sqlite-sync/manifest";
import type {
  SyncAuthorization,
  SyncCredentials,
  SyncTransport,
} from "../../lib/sqlite-sync/types";

import type { AuthSession } from "./auth";
import { brokerUrl } from "./broker-url";

const emulatorUrl =
  import.meta.env.VITE_GCS_EMULATOR_URL ??
  (import.meta.env.DEV ? "http://localhost:4443" : "");

export type SyncSession = Pick<
  AuthSession,
  "storageNamespace" | "accessToken" | "expiresAt"
>;

type Ticket = {
  url: string;
  headers: Record<string, string>;
  expiresAt: number;
  generation?: string;
  crc32c?: string;
};

const ticketCacheLimit = 256;
const ticketExpiryMargin = 30;

const defaultEndpoints = {
  login: brokerUrl("/auth/login"),
  refresh: brokerUrl("/auth/refresh"),
  presign: brokerUrl("/storage/presign"),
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
  readonly #tickets = new Map<string, Ticket>();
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
    if (this.#session?.storageNamespace !== session.storageNamespace)
      this.#tickets.clear();
    this.#signedOut = false;
    this.#session = session;
  }

  #clearSession() {
    this.#tickets.clear();
    this.#session = undefined;
    this.#signedOut = true;
  }

  async #authenticate(path: string, credentials?: SyncCredentials) {
    const response = await this.#fetch(path, {
      method: "POST",
      credentials: "include",
      headers: credentials ? { "Content-Type": "application/json" } : undefined,
      body: credentials ? JSON.stringify(credentials) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) {
      this.#clearSession();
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
    this.authorize(session);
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
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#session?.accessToken}`,
        },
        body: JSON.stringify({ method, key, expectedGeneration }),
        signal: AbortSignal.timeout(15_000),
      });
    let namespace = this.#session?.storageNamespace;
    let response = await request();
    if (response.status === 401) {
      await this.#authenticate(this.#endpoints.refresh);
      namespace = this.#session?.storageNamespace;
      response = await request();
    }
    if (response.status === 401) {
      this.#clearSession();
      throw new SignedOutError(
        "Your session has expired. Please sign in again.",
      );
    }
    if (method === "GET" && key === manifestKey && response.status === 404)
      return;
    if (!response.ok) throw new Error("Could not obtain a storage URL.");
    const ticket = (await response.json()) as Ticket;
    if (namespace !== this.#session?.storageNamespace || !this.#session)
      throw new SignedOutError("The storage session has changed.");
    return ticket;
  }

  #storageFetch(ticket: Ticket, method: "GET" | "PUT", body?: BodyInit) {
    const headers = new Headers(ticket.headers);
    const url =
      ticket.url.startsWith("/") && emulatorUrl
        ? new URL(
            ticket.url.slice(1),
            emulatorUrl.endsWith("/") ? emulatorUrl : `${emulatorUrl}/`,
          ).href
        : ticket.url;
    return this.#fetch(url, {
      method,
      headers,
      body,
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  }

  #cacheKey(method: "GET" | "PUT", key: string, generation?: string) {
    if (!this.#session || (key === manifestKey && method === "PUT")) return;
    return JSON.stringify([
      this.#session.storageNamespace,
      method,
      key,
      generation,
    ]);
  }

  #rememberTicket(key: string, ticket: Ticket) {
    if (!(ticket.expiresAt > Date.now() / 1000 + ticketExpiryMargin)) return;
    this.#tickets.delete(key);
    this.#tickets.set(key, ticket);
    if (this.#tickets.size > ticketCacheLimit) {
      const oldest = this.#tickets.keys().next().value;
      if (oldest !== undefined) this.#tickets.delete(oldest);
    }
  }

  async #objectFetch(
    method: "GET" | "PUT",
    key: string,
    body?: BodyInit,
    generation?: string,
  ) {
    if (!this.#session || this.#session.expiresAt <= Date.now() / 1000 + 15) {
      await this.#authenticate(this.#endpoints.refresh);
    }
    const cacheKey =
      body instanceof ReadableStream
        ? undefined
        : this.#cacheKey(method, key, generation);
    if (cacheKey !== undefined) {
      const cached = this.#tickets.get(cacheKey);
      if (cached) {
        this.#tickets.delete(cacheKey);
        if (cached.expiresAt > Date.now() / 1000 + ticketExpiryMargin) {
          this.#rememberTicket(cacheKey, cached);
          const response = await this.#storageFetch(cached, method, body);
          if (response.status !== 401 && response.status !== 403)
            return { response, ticket: cached };
          if (this.#tickets.get(cacheKey) === cached)
            this.#tickets.delete(cacheKey);
          if (this.#cacheKey(method, key, generation) !== cacheKey)
            throw new SignedOutError("The storage session has changed.");
        }
      }
    }

    const ticket = await this.#ticket(method, key, generation);
    if (!ticket) return;
    const freshKey =
      body instanceof ReadableStream ||
      (key === manifestKey && ticket.generation !== undefined)
        ? undefined
        : this.#cacheKey(method, key, generation);
    if (freshKey !== undefined) this.#rememberTicket(freshKey, ticket);
    const response = await this.#storageFetch(ticket, method, body);
    if (
      freshKey !== undefined &&
      (response.status === 401 || response.status === 403) &&
      this.#tickets.get(freshKey) === ticket
    ) {
      this.#tickets.delete(freshKey);
    }
    return { response, ticket };
  }

  async readManifest() {
    const result = await this.#objectFetch("GET", manifestKey);
    if (!result) return;
    const { response, ticket } = result;
    if (response.status === 404 && ticket.generation === undefined) return;
    if (response.status === 404 || response.status === 412)
      throw new SyncRace();
    if (!response.ok)
      throw new Error("Could not download the remote manifest.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    // Older brokers can still issue generation-specific tickets.
    const generation =
      ticket.generation ?? response.headers.get("x-goog-generation");
    const crc32c =
      ticket.generation !== undefined
        ? ticket.crc32c
        : response.headers
            .get("x-goog-hash")
            ?.split(",")
            .map((hash) => hash.trim())
            .find((hash) => hash.startsWith("crc32c="))
            ?.slice("crc32c=".length);
    if (!generation || !/^[1-9]\d*$/.test(generation) || !crc32c)
      throw new Error(
        "Storage did not return the manifest generation and checksum. Check the bucket CORS configuration.",
      );
    return {
      bytes,
      generation,
      crc32c,
    };
  }

  async getObject(key: string) {
    const result = await this.#objectFetch("GET", key);
    if (!result) throw new Error("Missing storage URL.");
    const { response } = result;
    if (!response.ok)
      throw new Error(
        `Could not download ${key.startsWith("snapshots/") ? "a snapshot" : "a published changeset"}.`,
      );
    return gunzip(response);
  }

  async putObject(key: string, body: BodyInit, generation?: string) {
    const result = await this.#objectFetch("PUT", key, body, generation);
    if (!result) throw new Error("Missing storage URL.");
    const { response } = result;
    if (response.status === 412) return false;
    if (!response.ok) throw new Error("Could not upload to remote storage.");
    return true;
  }
}
