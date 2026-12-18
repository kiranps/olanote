import { useState } from "react";
import type {
  SyncConflict,
  SyncCredentials,
  SyncState,
} from "../lib/sqlite-sync";
import { SyncLoginForm } from "./SyncLoginForm";

type SyncControlsProps = {
  status: SyncState;
  conflicts: SyncConflict[];
  login: (credentials: SyncCredentials) => void;
  retry: () => void;
  dismiss: (id: number) => void;
};

function syncLabel(status: SyncState) {
  switch (status.state) {
    case "idle":
      return "Sync";
    case "signed-out":
      return "Sign in to sync";
    case "failed":
      return "Sync paused";
    case "synced":
      return "Synced";
    case "syncing":
      return "Syncing…";
  }
}

export function SyncControls({
  status,
  conflicts,
  login,
  retry,
  dismiss,
}: SyncControlsProps) {
  const [open, setOpen] = useState(false);
  const label = syncLabel(status);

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
            <SyncLoginForm
              message={
                status.state === "signed-out" ? status.message : undefined
              }
              onLogin={login}
            />
          )}
          {(status.state === "synced" || status.state === "idle") && (
            <button type="button" className="subpage-button" onClick={retry}>
              Sync now
            </button>
          )}
          {status.state === "syncing" && <p role="status">{label}</p>}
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
