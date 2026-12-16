import { useState } from "react";
import type { SyncConflict, SyncState } from "./workspace-data";

type Props = {
  status: SyncState;
  conflicts: SyncConflict[];
  login: (credentials: { username: string; password: string }) => void;
  retry: () => void;
  dismiss: (id: number) => void;
};

export function SyncControls({
  status,
  conflicts,
  login,
  retry,
  dismiss,
}: Props) {
  const [open, setOpen] = useState(false);
  const label =
    status.state === "signed-out"
      ? "Sign in to sync"
      : status.state === "failed"
        ? "Sync paused"
        : status.state === "synced"
          ? "Synced"
          : status.state === "checking"
            ? "Checking sync…"
            : "Syncing…";

  return (
    <div className="sync-controls">
      <button
        type="button"
        className="subpage-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {label}
        {conflicts.length > 0 ? ` · ${conflicts.length} to review` : ""}
      </button>
      {open && (
        <section className="sync-panel" aria-label="Workspace sync">
          {status.state === "failed" && (
            <>
              <p role="status">{status.message}</p>
              <button type="button" className="subpage-button" onClick={retry}>
                Retry sync
              </button>
            </>
          )}
          {(status.state === "signed-out" || status.state === "failed") && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const data = new FormData(form);
                login({
                  username: String(data.get("username")),
                  password: String(data.get("password")),
                });
                form.reset();
              }}
            >
              {status.state === "signed-out" && status.message && (
                <p role="alert">{status.message}</p>
              )}
              <label>
                Username
                <input name="username" autoComplete="username" required />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <button type="submit" className="subpage-button">
                Sign in
              </button>
            </form>
          )}
          {status.state === "synced" && (
            <button type="button" className="subpage-button" onClick={retry}>
              Sync now
            </button>
          )}
          {(status.state === "syncing" || status.state === "checking") && (
            <p role="status">{label}</p>
          )}
          {conflicts.map(({ id, detail }) => (
            <details key={id}>
              <summary>Review local edit</summary>
              <pre>{detail}</pre>
              <button
                type="button"
                className="subpage-button"
                onClick={() => dismiss(id)}
              >
                Dismiss
              </button>
            </details>
          ))}
        </section>
      )}
    </div>
  );
}
