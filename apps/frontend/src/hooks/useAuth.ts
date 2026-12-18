import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  forgetAccount,
  rememberAccount,
  restoreAccount,
} from "../features/auth/session";
import { loginAccount, logoutAccount } from "../repository/exapi/auth";

const authKey = ["auth", "account"] as const;

export function useAuth() {
  const queryClient = useQueryClient();
  const [loginError, setLoginError] = useState<string>();
  const [syncSession, setSyncSession] =
    useState<Awaited<ReturnType<typeof loginAccount>>>();
  const account = useQuery({
    queryKey: authKey,
    queryFn: restoreAccount,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const login = useMutation({
    mutationFn: loginAccount,
    networkMode: "always",
    retry: false,
    gcTime: 0,
    onError: (error) => setLoginError(error.message),
    onSuccess: (session) => {
      setSyncSession(session);
      queryClient.setQueryData(authKey, rememberAccount(session));
    },
  });

  async function logout() {
    let message: string | undefined;
    try {
      await logoutAccount();
    } catch (error) {
      message =
        error instanceof Error
          ? error.message
          : "Could not end the remote session.";
    } finally {
      forgetAccount();
      setSyncSession(undefined);
      login.reset();
      setLoginError(undefined);
      queryClient.setQueryData(authKey, null);
    }
    return message;
  }

  return {
    account: account.data ?? null,
    syncSession,
    loading: account.isPending,
    loggingIn: login.isPending,
    loginError,
    login: (credentials: Parameters<typeof loginAccount>[0]) => {
      setLoginError(undefined);
      login.mutate(credentials, { onSettled: () => login.reset() });
    },
    logout,
  };
}
