const rememberedKey = "olanote.loggedIn";

export const localUsername = import.meta.env.VITE_LOCAL_USERNAME;
export const localPassword = import.meta.env.VITE_LOCAL_PASSWORD;

export type Credentials = {
  username: string;
  password: string;
};

export type Account = {
  username: string;
};

export function authenticate(
  credentials: Credentials,
  remember: boolean,
): Account | null {
  if (
    credentials.username !== localUsername ||
    credentials.password !== localPassword
  ) {
    return null;
  }
  if (remember) rememberLogin();
  return { username: localUsername };
}

export function restoreAccount(): Account | null {
  try {
    return localStorage.getItem(rememberedKey) === "1"
      ? { username: localUsername }
      : null;
  } catch {
    return null;
  }
}

export function rememberLogin() {
  try {
    localStorage.setItem(rememberedKey, "1");
  } catch {
    // A storage restriction must not prevent signing in for this visit.
  }
}

export function forgetLogin() {
  try {
    localStorage.removeItem(rememberedKey);
  } catch {}
}
