import { Modal } from "@mantine/core";
import { AlertCircle, CloudCheck, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { SyncConflict, SyncState } from "../lib/sqlite-sync";
import type { SaveState } from "../features/workspace/persistence";

type SyncControlsProps = {
  status: SyncState;
  saveState: SaveState;
  pending: boolean;
  busy: boolean;
  conflicts: SyncConflict[];
  onSignIn: () => void;
  retry: () => void;
  dismiss: (id: number) => void;
};

export function SyncControls({
  status,
  saveState,
  pending,
  busy,
  conflicts,
  onSignIn,
  retry,
  dismiss,
}: SyncControlsProps) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const syncing = busy || status.state === "syncing";
  const synced =
    !syncing && status.state === "synced" && !pending && saveState === "saved";
  const label = syncing ? "Syncing" : synced ? "Synced" : "Sync";
  const Icon = synced ? CloudCheck : RefreshCw;
  const tone = syncing
    ? "busy"
    : synced
      ? "success"
      : status.state === "failed" || saveState === "failed"
        ? "warning"
        : "neutral";

  useEffect(() => {
    if (conflicts.length === 0) setReviewOpen(false);
  }, [conflicts.length]);

  return (
    <>
      <button
        type="button"
        className="sync-trigger"
        data-tone={tone}
        disabled={syncing}
        aria-label={
          syncing
            ? "Syncing workspace"
            : synced
              ? "Workspace synced, sync again"
              : "Sync workspace"
        }
        onClick={
          status.state === "signed-out" && saveState === "saved"
            ? onSignIn
            : retry
        }
      >
        <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
        <span className="sync-trigger-label">{label}</span>
      </button>
      {conflicts.length > 0 && (
        <button
          type="button"
          className="sync-conflict-trigger"
          aria-label={`Review ${conflicts.length} sync conflicts`}
          onClick={() => setReviewOpen(true)}
        >
          <AlertCircle size={16} aria-hidden="true" />
          <span>{conflicts.length}</span>
        </button>
      )}
      <Modal
        opened={reviewOpen}
        onClose={() => setReviewOpen(false)}
        title="Sync conflicts"
        centered
        size="md"
        classNames={{ content: "sync-review-modal" }}
      >
        <section className="sync-conflicts" aria-label="Sync conflicts">
          <p>Your local edits are saved for review.</p>
          {conflicts.map(({ id, detail }) => (
            <details key={id} className="sync-conflict">
              <summary>Review local edit</summary>
              <pre>{detail}</pre>
              <button
                type="button"
                className="sync-text-button"
                onClick={() => dismiss(id)}
                disabled={syncing}
              >
                Dismiss
              </button>
            </details>
          ))}
        </section>
      </Modal>
    </>
  );
}
