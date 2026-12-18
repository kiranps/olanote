import { Popover } from "@mantine/core";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Cloud,
  CloudCheck,
  CloudOff,
  CloudUpload,
  HardDrive,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import type {
  SyncConflict,
  SyncCredentials,
  SyncState,
} from "../lib/sqlite-sync";
import type { SaveState } from "../repository/models/workspace/workspace-storage";
import { SyncLoginForm } from "./SyncLoginForm";

type SyncControlsProps = {
  status: SyncState;
  saveState: SaveState;
  pending: boolean;
  conflicts: SyncConflict[];
  login: (credentials: SyncCredentials) => void;
  retry: () => void;
  retrySave: () => void;
  dismiss: (id: number) => void;
};

function cloudStatus(status: SyncState, pending: boolean) {
  switch (status.state) {
    case "idle":
      return {
        label: "Local only",
        description: "Sign in to sync your workspace across devices.",
        Icon: CloudOff,
        tone: "neutral",
      };
    case "signed-out":
      return {
        label: "Sign in to sync",
        description: "Your workspace is saved on this device.",
        Icon: CloudOff,
        tone: "neutral",
      };
    case "syncing":
      return {
        label: "Syncing",
        description: "Checking for changes and updating cloud storage.",
        Icon: RefreshCw,
        tone: "busy",
      };
    case "failed":
      return {
        label: "Sync paused",
        description: status.message,
        Icon: CloudOff,
        tone: "warning",
      };
    case "synced":
      return pending
        ? {
            label: "Changes to sync",
            description: "Local changes are ready to upload.",
            Icon: CloudUpload,
            tone: "neutral",
          }
        : {
            label: "Synced",
            description: "Your workspace is up to date as of the last sync.",
            Icon: CloudCheck,
            tone: "success",
          };
  }
}

function localStatus(saveState: SaveState) {
  switch (saveState) {
    case "saving":
      return { label: "Saving changes", Icon: RefreshCw, tone: "busy" };
    case "failed":
      return { label: "Save failed", Icon: AlertCircle, tone: "warning" };
    case "saved":
      return { label: "Saved on this device", Icon: Check, tone: "success" };
  }
}

export function SyncControls({
  status,
  saveState,
  pending,
  conflicts,
  login,
  retry,
  retrySave,
  dismiss,
}: SyncControlsProps) {
  const [open, setOpen] = useState(false);
  const [loginExpanded, setLoginExpanded] = useState(false);
  const remote = cloudStatus(status, pending || saveState !== "saved");
  const local = localStatus(saveState);
  const syncing = status.state === "syncing";
  const blocked = saveState !== "saved" || syncing;
  const display = saveState === "saved" ? remote : local;
  const showLogin =
    status.state === "signed-out" ||
    (loginExpanded && status.state !== "synced");

  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value) setLoginExpanded(false);
  }

  return (
    <Popover
      opened={open}
      onChange={changeOpen}
      position="bottom-end"
      offset={8}
      width={336}
      trapFocus
      returnFocus
      classNames={{ dropdown: "sync-panel" }}
    >
      <Popover.Target>
        <button
          type="button"
          className="sync-trigger"
          data-tone={display.tone}
          aria-label={`Workspace sync, ${display.label}${
            conflicts.length ? `, ${conflicts.length} conflicts` : ""
          }`}
          onClick={() => changeOpen(!open)}
        >
          <display.Icon size={17} strokeWidth={1.8} aria-hidden="true" />
          <span className="sync-trigger-label">{display.label}</span>
          {conflicts.length > 0 && (
            <span className="sync-conflict-count">{conflicts.length}</span>
          )}
          <ChevronDown className="sync-chevron" size={14} aria-hidden="true" />
        </button>
      </Popover.Target>
      <Popover.Dropdown aria-label="Workspace sync">
        <div className="sync-panel-heading">
          <Cloud size={18} strokeWidth={1.8} aria-hidden="true" />
          <h2>Workspace sync</h2>
        </div>
        <div className="sync-status-row">
          <HardDrive size={18} strokeWidth={1.7} aria-hidden="true" />
          <div className="sync-status-copy">
            <span className="sync-status-title">Local storage</span>
            <span className="sync-status-detail" role="status">
              {local.label}
            </span>
          </div>
          <local.Icon
            className="sync-status-icon"
            data-tone={local.tone}
            size={17}
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </div>
        {saveState === "failed" && (
          <button className="sync-action" type="button" onClick={retrySave}>
            Retry local save
          </button>
        )}
        <div className="sync-status-row">
          <Cloud size={18} strokeWidth={1.7} aria-hidden="true" />
          <div className="sync-status-copy">
            <span className="sync-status-title">{remote.label}</span>
            <span className="sync-status-detail" role="status">
              {remote.description}
            </span>
          </div>
          <remote.Icon
            className="sync-status-icon"
            data-tone={remote.tone}
            size={17}
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </div>
        {!showLogin && (
          <button
            className="sync-action sync-primary"
            type="button"
            onClick={retry}
            disabled={blocked}
          >
            <RefreshCw size={15} aria-hidden="true" />
            {syncing
              ? "Syncing…"
              : status.state === "failed"
                ? "Retry sync"
                : "Sync now"}
          </button>
        )}
        {(status.state === "idle" || status.state === "failed") &&
          !showLogin && (
            <button
              type="button"
              className="sync-text-button"
              onClick={() => setLoginExpanded(true)}
              disabled={blocked}
            >
              {status.state === "failed" ? "Sign in again" : "Sign in"}
            </button>
          )}
        {showLogin && (
          <>
            <SyncLoginForm
              message={
                status.state === "signed-out" ? status.message : undefined
              }
              disabled={blocked}
              onLogin={(credentials) => {
                setLoginExpanded(true);
                login(credentials);
              }}
            />
            {(status.state === "idle" || status.state === "failed") && (
              <button
                type="button"
                className="sync-text-button"
                onClick={() => setLoginExpanded(false)}
              >
                Back to sync
              </button>
            )}
          </>
        )}
        {conflicts.length > 0 && (
          <section className="sync-conflicts" aria-label="Sync conflicts">
            <div className="sync-conflict-heading">
              <AlertCircle size={16} aria-hidden="true" />
              <h3>
                {conflicts.length}{" "}
                {conflicts.length === 1 ? "conflict" : "conflicts"} to review
              </h3>
            </div>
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
        )}
      </Popover.Dropdown>
    </Popover>
  );
}
