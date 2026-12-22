import type { SyncCredentials } from "../../lib/sqlite-sync";
import { brokerUrl } from "./broker-url";

export type AuthSession = {
  username: string;
  appName: string;
  databaseName: string;
  storageNamespace: string;
  accessToken: string;
  expiresAt: number;
  remember: boolean;
};

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function request(path: string, credentials?: SyncCredentials) {
  let response: Response;
  try {
    response = await fetch(brokerUrl(path), {
      method: "POST",
      credentials: "include",
      headers: credentials ? { "Content-Type": "application/json" } : undefined,
      body: credentials ? JSON.stringify(credentials) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AuthError(
      "Unable to reach the sign-in server. Please try again.",
    );
  }
  if (!response.ok) {
    throw new AuthError(
      response.status === 401
        ? credentials
          ? "Username or password is incorrect."
          : "Your session has expired. Please sign in again."
        : response.status === 429
          ? "Too many login attempts. Try again in a minute."
          : "The sign-in server is unavailable. Please try again.",
      response.status,
    );
  }
  return response;
}

export async function loginAccount(credentials: SyncCredentials) {
  return (await (
    await request("/auth/login", { ...credentials, remember: true })
  ).json()) as AuthSession;
}

export async function logoutAccount() {
  await request("/auth/logout");
}
