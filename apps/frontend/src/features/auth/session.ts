import type { AuthSession } from "../../repository/exapi/auth";

const sessionKey = "olanote.auth.v1";
const storageKinds = ["localStorage", "sessionStorage"] as const;

export type Account = {
  username: string;
  storageNamespace: string;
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
        typeof account.storageNamespace === "string"
      ) {
        const restored = {
          username: account.username,
          storageNamespace: account.storageNamespace,
        };
        if (kind === "sessionStorage") persistAccount(restored);
        return restored;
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

function persistAccount(account: Account) {
  try {
    localStorage.setItem(sessionKey, JSON.stringify(account));
    sessionStorage.removeItem(sessionKey);
  } catch {
    // A storage restriction must not prevent the current session from opening.
  }
}

export function rememberAccount(session: AuthSession): Account {
  const account: Account = {
    username: session.username,
    storageNamespace: session.storageNamespace,
  };
  forgetAccount();
  persistAccount(account);
  return account;
}

export async function restoreAccount(): Promise<Account | null> {
  return readAccount();
}
