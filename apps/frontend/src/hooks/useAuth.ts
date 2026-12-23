import { useState } from "react";
import {
  authenticate,
  forgetLogin,
  restoreAccount,
  type Account,
  type Credentials,
} from "../features/auth/session";

export function useAuth() {
  const [account, setAccount] = useState<Account | null>(restoreAccount);
  const [loginError, setLoginError] = useState<string>();

  function login(credentials: Credentials, remember: boolean) {
    const next = authenticate(credentials, remember);
    if (!next) {
      setLoginError("Username or password is incorrect.");
      return;
    }
    setLoginError(undefined);
    setAccount(next);
  }

  function logout() {
    forgetLogin();
    setLoginError(undefined);
    setAccount(null);
  }

  return { account, loginError, login, logout };
}
