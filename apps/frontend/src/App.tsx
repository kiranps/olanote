import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AccountMenu } from "./components/AccountMenu";
import { LoginPage } from "./components/LoginPage";
import { StorageStartup } from "./components/StorageStartup";
import { Workspace } from "./components/Workspace";
import type { Account } from "./features/auth/session";
import { useAuth } from "./hooks/useAuth";
import { usePageStorage } from "./hooks/usePageStorage";
import { getSyncEndpoint } from "./lib/sqlite_sync/sync";
import "./index.css";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function AuthenticatedWorkspace({
  account,
  onLogout,
}: {
  account: Account;
  onLogout: () => void;
}) {
  const { storageState, storageError, retry, save, flush, sync, clear } =
    usePageStorage();
  const [loggingOut, setLoggingOut] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [revision, setRevision] = useState(0);
  const started = useRef(false);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const endpoint = getSyncEndpoint();
  endpoint.searchParams.set("username", account.username);
  const [error, setError] = useState<string>();
  const saveError =
    storageState.state === "ready" && storageState.save === "failed"
      ? "Local changes could not be saved."
      : undefined;
  const notice = error || saveError;

  function synchronize() {
    if (pending.current) return pending.current;
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    setSyncing(true);
    setError(undefined);
    const request = sync(endpoint.href)
      .then(() => setRevision((current) => current + 1))
      .finally(() => {
        pending.current = undefined;
        setSyncing(false);
      });
    pending.current = request;
    return request;
  }

  useEffect(() => {
    if (storageState.state !== "ready" || started.current) return;
    started.current = true;
    void synchronize().catch((error) =>
      setError(`Sync failed. ${errorMessage(error)}`),
    );
  });

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError(undefined);
    // Local writes must finish before the editor is unmounted.
    try {
      await flush();
      if (storageState.state === "ready") await synchronize();
      await clear();
    } catch (error) {
      setError(`Could not log out. ${errorMessage(error)}`);
      setLoggingOut(false);
      return;
    }
    onLogout();
  }

  return (
    <>
      <div inert={loggingOut || syncing}>
        {storageState.state === "ready" ? (
          <Workspace
            key={revision}
            initial={storageState.pages}
            accountControls={
              <>
                <button
                  type="button"
                  className="subpage-button sync-button"
                  aria-label={syncing ? "Syncing workspace" : "Sync workspace"}
                  aria-busy={syncing}
                  title="Sync workspace"
                  disabled={syncing || loggingOut}
                  onClick={() =>
                    void synchronize().catch((error) =>
                      setError(`Sync failed. ${errorMessage(error)}`),
                    )
                  }
                >
                  <RefreshCw
                    size={15}
                    className={syncing ? "login-spinner" : undefined}
                    aria-hidden="true"
                  />
                  <span aria-live="polite">
                    {syncing ? "Syncing…" : "Sync"}
                  </span>
                </button>
                <AccountMenu
                  username={account.username}
                  disabled={loggingOut}
                  onLogout={() => void logout()}
                />
              </>
            }
            notice={
              notice ? (
                <div className="workspace-notice" role="alert">
                  <span>{notice}</span>
                  {saveError && (
                    <button
                      type="button"
                      className="subpage-button"
                      onClick={retry}
                    >
                      Retry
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
            message={error || storageError}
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
          <span>Signing out…</span>
        </div>
      )}
    </>
  );
}

export function App() {
  const auth = useAuth();
  return auth.account ? (
    <AuthenticatedWorkspace
      key={auth.account.username}
      account={auth.account}
      onLogout={auth.logout}
    />
  ) : (
    <LoginPage error={auth.loginError} onLogin={auth.login} />
  );
}
