import { MantineProvider, type CSSVariablesResolver } from "@mantine/core";
import "@mantine/core/styles.css";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { AccountMenu } from "./components/AccountMenu";
import { LoginPage } from "./components/LoginPage";
import { StorageStartup } from "./components/StorageStartup";
import { Workspace } from "./components/Workspace";
import type { Account } from "./features/auth/session";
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
  onLogout,
}: {
  account: Account;
  onLogout: () => void;
}) {
  const { storageState, storageError, retry, save, flush } =
    useWorkspaceStorage();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string>();
  const saveError =
    storageState.state === "ready" && storageState.save === "failed"
      ? "Local changes could not be saved."
      : undefined;
  const notice = error || saveError;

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
    onLogout();
  }

  return (
    <>
      <div inert={loggingOut}>
        {storageState.state === "ready" ? (
          <Workspace
            initial={storageState.workspace}
            accountControls={
              <AccountMenu
                username={account.username}
                disabled={loggingOut}
                onLogout={() => void logout()}
              />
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
          <span>Saving changes…</span>
        </div>
      )}
    </>
  );
}

export function App() {
  const auth = useAuth();
  return (
    <MantineProvider
      forceColorScheme="light"
      cssVariablesResolver={themeVariables}
    >
      {auth.account ? (
        <AuthenticatedWorkspace
          key={auth.account.username}
          account={auth.account}
          onLogout={auth.logout}
        />
      ) : (
        <LoginPage error={auth.loginError} onLogin={auth.login} />
      )}
    </MantineProvider>
  );
}
