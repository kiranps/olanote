import { MantineProvider, type CSSVariablesResolver } from "@mantine/core";
import "@mantine/core/styles.css";
import { LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { AccountMenu } from "./components/AccountMenu";
import { LoginPage } from "./components/LoginPage";
import { StorageStartup } from "./components/StorageStartup";
import { SyncControls } from "./components/SyncControls";
import { Workspace } from "./components/Workspace";
import type { Account } from "./features/auth/session";
import type { AuthSession } from "./repository/exapi/auth";
import { useAuth } from "./hooks/useAuth";
import { useWorkspaceStorage } from "./hooks/useWorkspaceStorage";
import "./index.css";

const themeVariables: CSSVariablesResolver = () => ({
  variables: {
    "--mantine-primary-color-filled": "var(--accent)",
    "--mantine-primary-color-filled-hover": "var(--accent-hover)",
    "--mantine-primary-color-light": "var(--accent-soft)",
    "--mantine-primary-color-light-color": "var(--accent)",
  },
  light: {
    "--mantine-color-body": "var(--canvas)",
    "--mantine-color-text": "var(--ink)",
    "--mantine-color-dimmed": "var(--muted)",
    "--mantine-color-placeholder": "var(--muted)",
    "--mantine-color-default": "var(--canvas)",
    "--mantine-color-default-color": "var(--ink)",
    "--mantine-color-default-border": "var(--line)",
    "--mantine-color-default-hover": "var(--hover)",
    "--mantine-color-anchor": "var(--accent)",
    "--mantine-color-error": "var(--error)",
  },
  dark: {},
});

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function AuthenticatedWorkspace({
  account,
  syncSession,
  onLogout,
}: {
  account: Account;
  syncSession?: AuthSession;
  onLogout: (message?: string) => Promise<void>;
}) {
  const {
    storageState,
    syncPending,
    storageError,
    retry,
    save,
    login,
    retrySync,
    dismissConflict,
    flush,
    syncBeforeLogout,
  } = useWorkspaceStorage(account.storageNamespace, syncSession);
  const [loggingOut, setLoggingOut] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const syncState =
    storageState.state === "ready" ? storageState.sync.state : undefined;

  useEffect(() => {
    if (syncState === "signed-out") setSignInOpen(true);
    else if (syncState === "synced" || syncState === "failed")
      setSignInOpen(false);
  }, [syncState]);
  const [error, setError] = useState<string>();
  const [dismissedSyncError, setDismissedSyncError] = useState<string>();
  const syncError =
    storageState.state === "ready" &&
    (storageState.sync.state === "failed" ||
      storageState.sync.state === "signed-out")
      ? storageState.sync.message ||
        "Cloud sync is unavailable. Please sign in again."
      : undefined;
  const saveError =
    storageState.state === "ready" && storageState.save === "failed"
      ? "Local changes could not be saved. Select Sync to retry."
      : undefined;
  const notice =
    error ||
    saveError ||
    (syncError !== dismissedSyncError ? syncError : undefined);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError(undefined);
    // Local writes must finish before the editor is unmounted.
    try {
      await flush();
    } catch (error) {
      setError(`Could not save local changes. ${errorMessage(error)}`);
      setLoggingOut(false);
      return;
    }

    let message: string | undefined;
    if (storageState.state === "ready") {
      try {
        await syncBeforeLogout();
      } catch (error) {
        message = `Logged out. Final sync failed. Local changes are saved on this device. ${errorMessage(error)}`;
      }
    }
    await onLogout(message);
  }

  return (
    <>
      <div inert={loggingOut}>
        {storageState.state === "ready" ? (
          <Workspace
            initial={storageState.workspace}
            revision={storageState.revision}
            syncControls={
              <SyncControls
                status={storageState.sync}
                saveState={storageState.save}
                pending={storageState.pending}
                busy={syncPending}
                conflicts={storageState.conflicts}
                onSignIn={() => setSignInOpen(true)}
                retry={() => {
                  setDismissedSyncError(undefined);
                  retrySync();
                }}
                dismiss={dismissConflict}
              />
            }
            accountControls={
              <AccountMenu
                username={account.username}
                disabled={loggingOut}
                status={storageState.sync}
                saveState={storageState.save}
                signInOpen={signInOpen}
                onSignInChange={setSignInOpen}
                onLogin={(credentials) => {
                  setDismissedSyncError(undefined);
                  login(credentials);
                }}
                onLogout={() => void logout()}
              />
            }
            notice={
              notice ? (
                <div className="workspace-notice" role="alert">
                  <span>
                    {error || saveError ? notice : `Working offline. ${notice}`}
                  </span>
                  {(!saveError || error) && (
                    <button
                      type="button"
                      className="workspace-notice-dismiss"
                      aria-label="Dismiss message"
                      onClick={() => {
                        setError(undefined);
                        setDismissedSyncError(syncError);
                      }}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ) : undefined
            }
            save={save}
          />
        ) : (
          <StorageStartup
            state={storageState.state}
            message={storageError}
            onRetry={retry}
            onLogout={() => void logout()}
          />
        )}
      </div>
      {loggingOut && (
        <div className="logout-overlay" role="status" aria-live="polite">
          <LoaderCircle
            size={22}
            className="login-spinner"
            aria-hidden="true"
          />
          <span>Saving changes and syncing…</span>
        </div>
      )}
    </>
  );
}

export function App() {
  const auth = useAuth();
  const [logoutNotice, setLogoutNotice] = useState<string>();
  return (
    <MantineProvider
      forceColorScheme="light"
      cssVariablesResolver={themeVariables}
    >
      {auth.loading ? (
        <StorageStartup state="loading" />
      ) : auth.account ? (
        <AuthenticatedWorkspace
          key={auth.account.storageNamespace}
          account={auth.account}
          syncSession={auth.syncSession}
          onLogout={async (message) => {
            const remoteError = await auth.logout();
            setLogoutNotice(
              [message, remoteError].filter(Boolean).join(" ") || undefined,
            );
          }}
        />
      ) : (
        <LoginPage
          busy={auth.loggingIn}
          error={auth.loginError}
          notice={logoutNotice}
          onLogin={(credentials) => {
            setLogoutNotice(undefined);
            auth.login(credentials);
          }}
        />
      )}
    </MantineProvider>
  );
}
