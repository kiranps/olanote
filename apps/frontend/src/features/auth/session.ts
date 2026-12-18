import type { AuthSession } from "../../repository/exapi/auth";

const sessionKey = "olanote.auth.v1";
const storageKinds = ["sessionStorage", "localStorage"] as const;

export type Account = {
  username: string;
  storageNamespace: string;
  remember: boolean;
};

export function readAccount(): Account | null {
  for (const kind of storageKinds) {
    try {
      const raw = window[kind].getItem(sessionKey);
      if (!raw) continue;
      const account: unknown = JSON.parse(raw);
      if (
        account &&
        typeof account === "object" &&
        "username" in account &&
        typeof account.username === "string" &&
        "storageNamespace" in account &&
        typeof account.storageNamespace === "string" &&
        "remember" in account &&
        typeof account.remember === "boolean"
      ) {
        return {
          username: account.username,
          storageNamespace: account.storageNamespace,
          remember: account.remember,
        };
      }
    } catch {
      // Storage may be disabled; the user can still sign in for this visit.
    }
  }
  return null;
}

export function forgetAccount() {
  for (const kind of storageKinds) {
    try {
      window[kind].removeItem(sessionKey);
    } catch {}
  }
}

export function rememberAccount(session: AuthSession): Account {
  const account: Account = {
    username: session.username,
    storageNamespace: session.storageNamespace,
    remember: session.remember,
  };
  forgetAccount();
  try {
    (account.remember ? localStorage : sessionStorage).setItem(
      sessionKey,
      JSON.stringify(account),
    );
  } catch {
    // A storage restriction must not prevent the current session from opening.
  }
  return account;
}

export async function restoreAccount(): Promise<Account | null> {
  return readAccount();
}
